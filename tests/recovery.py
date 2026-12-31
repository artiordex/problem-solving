# 파일명: recovery.py
# 경로: tests/recovery.py
# 목적: 임시 저장소에서 백업·장애·경쟁 저장·예제 격리 경계를 실제로 확인함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from pathlib import Path
from http.client import HTTPConnection
import re
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from acceptance import ROOT, PROJECTS, ServerCase


class Recovery(ServerCase):
    def folder(self):
        return Path(self.enterContext(tempfile.TemporaryDirectory(prefix="ksolve-backup-")))

    def records(self, command, source, destination, *, ok=True):
        result = subprocess.run(
            [sys.executable, "-I", ROOT / "scripts/records.py", command, source, destination],
            check=False, timeout=12, capture_output=True, text=True, cwd=ROOT
        )
        self.assertEqual(result.returncode, 0 if ok else 1, result.stderr)
        return result.stdout

    def test_online_backup_and_restore_to_new_instance(self):
        store = self.folder()
        backup = store / 'first.sqlite3'
        restored = store / 'restored'
        path, first = self.create(self.demo)
        second = self.api("POST", path + "/finalize", {"revision": 1}, role="editor")
        self.assertIn('이력 2건', self.records('backup', self.data, backup))
        self.assertEqual(backup.stat().st_mode & 0o077, 0)
        changed = deepcopy(self.demo)
        changed["title"] = "백업 이후 변경"
        self.api("PUT", path, {"revision": 2, "project": changed}, role="editor")
        self.records('backup', self.data, backup, ok=False)
        self.records('restore', backup, self.data, ok=False)
        self.assertEqual(self.api("GET", path, role="viewer")["revision"], 3)
        self.stop()
        self.records('restore', backup, restored)
        self.assertFalse((restored / 'editor.key').exists())
        self.data = restored
        self.start()
        for role in ("editor", "viewer"):
            self.api("GET", path, role=role, status=401)
            self.keys[role] = (self.data / (role+'.key')).read_text().strip()
        self.assertEqual(self.api("GET", path + "/handoff", role="editor"), second)
        self.assertEqual(self.api("GET", path + "/history/1", role="viewer"), first)
        self.assertEqual(len(self.api("GET", path + "/history", role="viewer")["versions"]), 2)

    def test_invalid_backups_fail_without_exposing_or_replacing_a_target(self):
        store = self.folder()
        for name, content in [('invalid', b'not a SQLite file'), ('empty', b'')]:
            source = store / name
            source.write_bytes(content)
            self.records('restore', source, store / 'restored', ok=False)
            self.assertFalse((store / 'restored').exists())
        self.create(self.demo)
        self.records('backup', self.data, store / 'mismatch')
        with closing(sqlite3.connect(store / 'mismatch')) as conn:
            conn.execute('UPDATE projects SET current_revision=2')
            conn.commit()
        self.records('restore', store / 'mismatch', store / 'restored', ok=False)
        self.assertFalse((store / 'restored').exists())

    def test_two_writers_keep_one_winner(self):
        path, original = self.create(self.demo)
        def change(title):
            project = {**self.demo, "title":title}
            return self.api("PUT", path, {"revision":1,"project":project},
                            role="editor", status=(200, 409))
        with ThreadPoolExecutor(max_workers=2) as writers:
            results = list(writers.map(change, ["합성 수정 갑", "합성 수정 을"]))
        winners = [record for record in results if 'error' not in record]
        self.assertEqual(len(winners), 1)
        self.assertEqual(winners[0]['revision'], 2)
        self.assertEqual(self.api("GET",path,role="editor"), winners[0])
        self.assertEqual(self.api("GET",path+"/history/1",role="editor"), original)

    def test_restore_refuses_invalid_past_analysis_before_creating_folder(self):
        path, draft = self.create(self.demo)
        self.api("POST",path+"/finalize",{"revision":1},role='editor')
        folder = self.folder()
        snapshot = folder / "fixture.sqlite3"
        self.records("backup",self.data,snapshot)
        for corruption in ("baseline","id","zones","rate","count"):
            with self.subTest(corruption=corruption):
                analysis = deepcopy(draft["analysis"])
                option = analysis["options"][0]
                if corruption == "baseline":
                    analysis["baseline"] = {}
                elif corruption == "id":
                    option["zones"][0]["id"] = 'other'
                elif corruption == "zones":
                    del option["zones"]
                elif corruption == "rate":
                    option["equity"] = 101
                else:
                    option["remaining"] = True
                # 합성 임시 사본에서 물리 무결성은 유지한 채 과거 분석만 손상시킴
                with closing(sqlite3.connect(snapshot)) as db:
                    trigger = db.execute("SELECT sql FROM sqlite_master WHERE name='versions_no_update'").fetchone()[0]
                    db.execute('DROP TRIGGER versions_no_update')
                    db.execute('UPDATE versions SET analysis_json=? WHERE revision=1', (json.dumps(analysis),))
                    db.execute(trigger)
                    db.commit()
                self.records("restore",snapshot,folder/"restored",ok=False)
                self.assertFalse((folder/"restored").exists())
        self.assertEqual(self.api('GET',path+'/history/1',role='viewer'),draft)

    def test_recover_unavailable_engine(self):
        path, draft = self.create(self.demo)
        self.stop()
        self.python = os.fspath(self.data / "absent-python")
        self.start()
        self.api('POST', path+'/finalize', {"revision":1}, role='editor', status=503)
        self.api('PUT', path, {"project":self.demo,"revision":1}, role='editor', status=503)
        self.assertEqual(self.api('GET', path, role="viewer"), draft)
        self.stop()
        self.python = sys.executable
        self.start()
        confirmed = self.api('POST', path+'/finalize', {"revision":1}, role='editor')
        self.assertEqual(confirmed['revision'], 2)
        self.assertEqual(confirmed['status'], 'confirmed')

    def test_invalid_modes_and_duplicate_keys_preserve_current_revision(self):
        path, draft = self.create(self.demo)
        request = {"revision":1, "project":{**self.demo, "mode":"public"}}
        self.api("PUT", path, request, role="editor", status=409)
        raw = ('{"title":"중복",'+json.dumps(self.demo, ensure_ascii=False)[1:]).encode()
        self.api("POST", "/api/evaluate", raw, status=422)
        self.assertEqual(self.api('GET',path,role='viewer'), draft)
        self.assertEqual(len(self.api('GET',PROJECTS,role='editor')['projects']), 1)

    def test_launch_helper_and_one_time_viewer_session(self):
        # 운영체제의 실제 브라우저 실행만 가로채고 연결 코드의 발급·사용은 실제 서버에서 수행함
        launcher = """
import os, pathlib, runpy, sys, webbrowser
def capture(url):
    pathlib.Path(os.environ['CAPTURE']).write_text(url)
    return True
webbrowser.open_new_tab = capture
sys.argv = ['scripts/open.py', 'viewer']
runpy.run_path(sys.argv[0], run_name='__main__')
"""
        target = self.folder() / 'launch'
        def open_viewer(directory):
            return subprocess.run(
                [sys.executable, '-I', '-c', launcher], cwd=ROOT, timeout=10, capture_output=True,
                env={'PATH':os.defpath, 'CAPTURE':str(target), 'KSOLVE_PORT':str(self.port),
                     'KSOLVE_DATA_DIR':str(directory)}
            )
        wrong = self.folder()
        for name in ('workspace.id', 'viewer.key'):
            file = wrong / name
            file.write_text('f'*64 if name.endswith('.key') else 'a'*64)
            file.chmod(0o600)
        self.assertEqual(open_viewer(wrong).returncode, 1)
        self.assertFalse(target.exists())
        result = open_viewer(self.data)
        self.assertEqual(result.returncode, 0)
        url = target.read_text()
        self.assertTrue(url.startswith(f'http://127.0.0.1:{self.port}/#ticket=launch_'))
        self.assertFalse(any(key in url or key.encode() in result.stdout+result.stderr for key in self.keys.values()))
        self.keys['ticket'] = url.split('#ticket=')[1]
        self.api('GET', PROJECTS, role='ticket', status=401)
        def claim(_):
            return self.api('POST','/api/session',role='ticket',status=(200,401))
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(claim, range(2)))
        tokens = [v['token'] for v in results if 'token' in v]
        self.assertEqual(len(tokens), 1)
        self.keys['tab'] = tokens[0]
        self.assertEqual(self.api('GET','/api/session',role='tab')['role'], 'viewer')
        self.api('POST',PROJECTS,{'project':self.demo},role='tab',status=403)
        self.api('POST','/api/session',role='tab',status=401)
        self.api('POST','/api/launch',role='tab',status=401)
        self.api('DELETE','/api/session',role='tab')
        self.api('GET',PROJECTS,role='tab',status=401)

    def test_temporary_sessions_end_at_restart(self):
        self.keys['tab'] = self.api('POST','/api/session',role='editor')['token']
        self.assertEqual(self.api('GET','/api/session',role='tab')['role'], 'editor')
        self.api('POST',PROJECTS,{'project':self.demo},role='tab',status=201)
        self.stop()
        self.start()
        self.api('GET',PROJECTS,role='tab',status=401)
        self.assertEqual(len(self.api('GET',PROJECTS,role='editor')['projects']), 1)

    def test_failed_projection_update_rolls_back_version_and_retry(self):
        path, draft = self.create(self.demo)
        database = self.data / 'ksolve.sqlite3'
        with closing(sqlite3.connect(database)) as conn:
            # 합성 저장소에서 버전 INSERT 뒤에 발생하는 최신본 UPDATE 오류를 재현함
            conn.execute("""
                CREATE TRIGGER temporary_failure BEFORE UPDATE ON projects
                BEGIN SELECT RAISE(ABORT,'temporary failure'); END
            """)
            self.api('POST',path+'/finalize',{'revision':1},role='editor',status=503)
            self.assertEqual(self.api('GET',path,role='viewer'), draft)
            self.assertEqual(conn.execute("SELECT count(*) FROM versions").fetchone()[0],1)
            conn.execute("DROP TRIGGER temporary_failure")
        confirmed = self.api('POST',path+'/finalize',{'revision':1},role='editor')
        self.assertEqual(confirmed['revision'],2)
        self.assertEqual(self.api('GET',path+'/handoff',role='viewer'),confirmed)

    def test_only_named_build_assets_cache_and_keys_are_not_served(self):
        def fetch(path, status):
            conn = HTTPConnection('127.0.0.1', self.port, timeout=10)
            try:
                conn.request('GET',path)
                reply = conn.getresponse()
                content = reply.read()
                self.assertEqual(reply.status,status)
                self.assertFalse(any(key.encode() in content for key in self.keys.values()))
                return content, reply.headers
            finally:
                conn.close()
        for route in ('/api/health','/api/demo','/'):
            data, headers = fetch(route,200)
            self.assertEqual(headers.get('Cache-Control'),'no-store')
            self.assertIn("frame-ancestors 'none'",headers.get('Content-Security-Policy',''))
        scripts = re.findall(rb'src="(/assets/[^"]+\.js)"',data)
        self.assertTrue(scripts)
        for script in scripts:
            _, headers = fetch(script.decode('ascii'),200)
            self.assertIn('immutable',headers['Cache-Control'])
        for route in ('/editor.key','/.ksolve/viewer.key','/ksolve.sqlite3','/engine/evaluate.py'):
            fetch(route,404)


if __name__ == '__main__':
    unittest.main(verbosity=2)
