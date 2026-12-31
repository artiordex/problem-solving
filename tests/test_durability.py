# 파일명: test_durability.py
# 경로: tests/test_durability.py
# 목적: 임시 SQLite 작업자의 비정상 종료와 사본 게시·동기화 실패에서 마지막 확정본을 보존하는지 확인함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

from contextlib import closing
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from acceptance import ROOT, ServerCase

sys.path.insert(0, str(ROOT / "scripts"))
import records

# 임시 폴더의 독립 작업자만 정리 없이 종료함 · 부모의 서버나 기존 사용자 DB는 건드리지 않음
WORKER = r"""
import os, sqlite3, sys
db = sqlite3.connect("file:ksolve.sqlite3?mode=rw", uri=True)
assert db.execute('PRAGMA journal_mode').fetchone()[0] == 'wal'
db.execute("BEGIN")
assert db.execute("SELECT current_revision FROM projects").fetchall() == [(1,)]
print("reader", flush=True)
assert sys.stdin.readline().strip() == "commit"
db.rollback()
db.execute("BEGIN IMMEDIATE")
db.execute("UPDATE projects SET current_revision=3, title='미완료 변경'")
print("pending", flush=True)
assert sys.stdin.readline().strip() == "exit"
os._exit(73)
"""


class Durability(ServerCase):
    def setUp(self):
        super().setUp()
        self.store = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="ksolve-media-")))
        self.db = self.data / records.NAME

    def test_wal_preserves_last_commit_after_an_interrupted_writer_and_busy_backup(self):
        path, first = self.create(self.demo)
        with subprocess.Popen(
            [sys.executable, "-I", "-c", WORKER],
            cwd=self.data,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        ) as worker:
            try:
                self.assertEqual(worker.stdout.readline().strip(), "reader")
                latest = self.api("POST", path + "/finalize", {"revision": 1}, role="editor")
                self.assertEqual(latest["revision"], 2)
                self.stop()
                print("commit", file=worker.stdin, flush=True)
                self.assertEqual(worker.stdout.readline().strip(), "pending")
                # 아직 병합되지 않은 WAL에 확정 v2가 있고 아직 커밋하지 않은 v3은 백업 대상에서 빠져야 함
                self.assertGreater((self.data / (records.NAME + "-wal")).stat().st_size, 32)
                backup = self.store / "active.sqlite3"
                self.assertEqual(records.snapshot(self.db, backup), (1, 2))
                print("exit", file=worker.stdin, flush=True)
                self.assertEqual(worker.wait(timeout=8), 73)
            finally:
                worker.stdin.close()
        self.start()
        self.assertEqual(self.api("GET", path + "/history/1", role="viewer"), first)
        self.assertEqual(self.api("GET", path + "/handoff", role="viewer"), latest)
        self.assertEqual(
            self.api("GET", "/api/projects", role="viewer")["projects"][0]["title"], self.demo["title"]
        )
        self.assertTrue(self.api("GET", "/api/readiness", role="editor")["ok"])
        stored = self.api(
            "PUT",
            path,
            {"revision": 2, "project": {**self.demo, "title": "복구 후 편집"}},
            role="editor",
        )
        self.assertEqual(stored["revision"], 3)
        with closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as conn:
            self.assertEqual(records.check(conn), (1, 2))
            self.assertEqual(
                conn.execute("SELECT status,current_revision FROM projects").fetchone(), ("confirmed", 2)
            )

    def test_link_failure_allows_retry_and_preserves_a_concurrent_file(self):
        self.create(self.demo)
        target = self.store / "restored"
        with patch.object(records.os, "link", side_effect=OSError("링크 미지원")):
            with self.assertRaises(OSError):
                records.snapshot(self.db, target, restore=True)
        self.assertFalse(target.exists())
        self.assertEqual(records.snapshot(self.db, target, restore=True), (1, 1))

        other = self.store / "occupied"

        def occupied(_incoming, output):
            output.write_bytes(b"other")
            raise FileExistsError

        with patch.object(records.os, "link", side_effect=occupied):
            with self.assertRaises(FileExistsError):
                records.snapshot(self.db, other, restore=True)
        self.assertEqual((other / records.NAME).read_bytes(), b"other")

    def test_directory_sync_error_is_reported_after_publication_without_overwriting(self):
        path, first = self.create(self.demo)
        sync = os.fsync

        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError
            sync(fd)

        backup = self.store / "candidate.sqlite3"
        with patch.object(records.os, "fsync", side_effect=fail_directory):
            with self.assertRaisesRegex(ValueError, "동기화"):
                records.snapshot(self.db, backup)
        with self.assertRaisesRegex(ValueError, "이미 존재"):
            records.snapshot(self.db, backup)
        with closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as conn:
            self.assertEqual(records.check(conn), (1, 1))
        self.assertEqual(self.api("GET", path, role="viewer"), first)


if __name__ == "__main__":
    unittest.main()
