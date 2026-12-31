# 파일명: test_deployment.py
# 경로: tests/test_deployment.py
# 목적: 포트·화면 빌드·대용량 저장 이력·재시도·검토 API가 실패할 때도 기존 데이터가 보존되는지 확인함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

from acceptance import BINARY, PROJECTS, ROOT, ServerCase
from performance import large_draft

sys.path.insert(0, str(ROOT / "scripts"))
from build_web import check_folder, publish


class BuildIsolation(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="ksolve-buildtest-")))
        self.web = self.root / "web"
        self.web.mkdir()
        self.original = self.web / "dist"
        self.original.mkdir()
        (self.original / "index.html").write_text("이전 화면")
        self.other = check_folder(self.root, "preview", self.root / "data")

    def test_channel_and_data_overlap_prevents_publication(self):
        for folder in [self.web, self.web / "dist", self.other / "temp", self.root]:
            with self.assertRaises(ValueError):
                check_folder(self.root, "default", folder)
        self.assertEqual((self.original / "index.html").read_text(), "이전 화면")

    def test_incomplete_build_preserves_previous_html(self):
        stage = self.web / "stage"
        stage.mkdir()
        (stage / "index.html").write_text("새 화면")
        (stage / "NOTICES.txt").write_text("고지")
        with self.assertRaises(ValueError):
            publish(stage, self.original)
        self.assertEqual((self.original / "index.html").read_text(), "이전 화면")
        (stage / "assets").mkdir()
        (stage / "assets" / "view-hash.js").write_text("true")
        publish(stage, self.other)
        self.assertEqual((self.other / "index.html").read_text(), "새 화면")
        self.assertEqual((self.original / "index.html").read_text(), "이전 화면")

    def test_custom_files_in_a_build_directory_are_protected(self):
        marker = self.original / "work-in-progress.txt"
        marker.write_text("작업 기록")
        with self.assertRaises(ValueError):
            check_folder(self.root, "default", self.root / "private")
        self.assertEqual(marker.read_text(), "작업 기록")


class ServiceReliability(ServerCase):
    def test_conflicting_copy_preserves_reviews_and_requires_new_approval(self):
        path, _ = self.create(self.demo)
        base = deepcopy(self.demo)
        base["sources"][1]["finding"] = "가상 보행 관련 근거 수정"
        original = self.api("PUT", path, {"revision": 1, "project": base}, role="editor")
        latest = self.api(
            "PUT", path, {"revision": 2, "project": {**base, "title": "최신 예제"}}, role="editor"
        )
        updated = deepcopy(base)
        updated["sources"][2]["finding"] = "가상 연장 근거 수정"
        self.api("PUT", path, {"revision": 2, "project": updated}, role="editor", status=409)
        endpoint = path + "/history/2/copy"
        body = {"project": updated}
        self.api("POST", endpoint, body, role="viewer", status=403)
        self.api("POST", path + "/history/8/copy", body, role="editor", status=404)
        request_id = str(uuid4())
        copied = self.api("POST", endpoint, body, role="editor", status=201, request_id=request_id)
        self.assertEqual(self.api("POST", endpoint, body, role="editor", request_id=request_id), copied)
        self.api("POST", PROJECTS, body, role="editor", request_id=request_id, status=409)
        copied_path = PROJECTS + "/" + copied["id"]
        self.assertEqual((1, "draft"), (copied["revision"], copied["status"]))
        self.assertEqual({1}, {item["since"] for item in copied["review"]})
        reviewed = {item["key"] for item in copied["review"]}
        self.assertTrue({item["key"] for item in original["review"]} < reviewed)
        self.api("POST", copied_path + "/finalize", {"revision": 1}, role="editor", status=422)
        self.stop()
        self.start()
        self.assertEqual(self.api("GET", copied_path, role="viewer"), copied)
        self.assertEqual(self.api("GET", path, role="viewer"), latest)
        self.api(
            "POST",
            copied_path + "/finalize",
            {"revision": 1, "reviewed": sorted(reviewed)},
            role="editor",
        )
        audit = subprocess.run(
            [sys.executable, "-I", ROOT / "scripts/audit_store.py", self.data],
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(audit.returncode, 0, audit.stderr)

    def check_command(self, success):
        check = subprocess.run(
            [ROOT / "run.sh", "preview", "check"],
            env={
                "PATH": os.environ["PATH"],
                "KSOLVE_PREVIEW_PORT": str(self.port),
                "KSOLVE_PREVIEW_DIR": str(self.data),
                "KSOLVE_PYTHON": sys.executable,
            },
            cwd=ROOT,
            timeout=25,
            capture_output=True,
            text=True,
        )
        self.assertEqual(check.returncode == 0, success)
        self.assertEqual("합성 분석 통과" in check.stdout, success)
        for key in self.keys.values():
            self.assertNotIn(key, check.stdout + check.stderr)

    def test_readiness_detects_engine_failure_and_recovers_without_saving(self):
        endpoint = "/api/readiness"
        self.api("GET", endpoint, status=401)
        self.api("GET", endpoint, role="viewer", status=403)
        self.check_command(True)
        self.stop()
        self.python = "/bin/false"
        self.start()
        self.assertTrue(self.api("GET", "/api/health")["ok"])
        self.api("GET", endpoint, role="editor", status=503)
        self.check_command(False)
        self.stop()
        self.python = sys.executable
        self.start()
        self.assertEqual(
            self.api("GET", endpoint, role="editor"),
            {"ok": True, "syntheticAnalysis": True, "latestVersions": True},
        )
        self.assertEqual(self.api("GET", PROJECTS, role="viewer"), {"projects": []})

    def test_readiness_detects_stale_summary_and_keeps_immutable_history(self):
        path, original = self.create(self.demo)
        self.check_command(True)
        with closing(sqlite3.connect(self.data / "ksolve.sqlite3")) as database:
            database.execute("UPDATE projects SET title = ?", ("이전 요약",))
            database.commit()
        self.api("GET", "/api/readiness", role="editor", status=503)
        self.check_command(False)
        self.assertEqual(self.api("GET", path + "/history/1", role="viewer"), original)

    def test_missing_volume_does_not_create_a_second_empty_store(self):
        path, original = self.create(self.demo)
        db = self.data / "ksolve.sqlite3"
        parked = self.data / "parked.sqlite3"
        db.rename(parked)
        self.api("GET", "/api/readiness", role="editor", status=503)
        self.api("GET", PROJECTS, role="viewer", status=503)
        self.assertFalse(db.exists())
        self.stop()
        attempt = subprocess.run(
            [BINARY],
            env={"PATH": os.defpath, "KSOLVE_PORT": str(self.port), "KSOLVE_DATA_DIR": str(self.data)},
            cwd=ROOT,
            timeout=8,
            capture_output=True,
        )
        self.assertNotEqual(attempt.returncode, 0)
        self.assertFalse(db.exists())
        parked.rename(db)
        self.start()
        self.check_command(True)
        self.assertEqual(self.api("GET", path, role="viewer"), original)

    def test_concurrent_creation_retry_returns_one_copy(self):
        request_id = str(uuid4())

        def post(_):
            return self.api(
                "POST",
                PROJECTS,
                {"project": self.demo},
                role="editor",
                status=(200, 201),
                request_id=request_id,
            )

        with ThreadPoolExecutor(max_workers=3) as pool:
            first, second, third = pool.map(post, range(3))
        self.assertEqual(first, second)
        self.assertEqual(first, third)
        self.assertEqual(first["id"], request_id)
        self.assertEqual(len(self.api("GET", PROJECTS, role="editor")["projects"]), 1)
        changed = {**self.demo, "title": "이름이 다른 합성 연구"}
        self.api(
            "POST", PROJECTS, {"project": changed}, role="editor", status=409, request_id=request_id
        )
        self.api(
            "POST", PROJECTS, {"project": self.demo}, role="editor", status=422, request_id="invalid"
        )
        self.stop()
        self.start()
        self.assertEqual(post(0), first)
        path = PROJECTS + "/" + request_id
        self.api("PUT", path, {"project": changed, "revision": 1}, role="editor")
        self.api(
            "POST", PROJECTS, {"project": self.demo}, role="editor", status=409, request_id=request_id
        )
        self.assertEqual(len(self.api("GET", path + "/history", role="editor")["versions"]), 2)

    def test_occupied_port_leaves_other_folder_untouched(self):
        new_path = self.data / "not-created"
        attempt = subprocess.run(
            [BINARY],
            env={"PATH": os.defpath, "KSOLVE_PORT": str(self.port), "KSOLVE_DATA_DIR": str(new_path)},
            cwd=ROOT,
            timeout=8,
            capture_output=True,
        )
        self.assertNotEqual(attempt.returncode, 0)
        self.assertFalse(new_path.exists())
        self.assertEqual(self.api("GET", "/api/demo"), self.demo)

    def test_shutdown_finishes_with_readable_state(self):
        path, first = self.create(self.demo)
        self.stop()
        self.assertEqual(self.server.returncode, 0)
        self.start()
        self.assertEqual(self.api("GET", path, role="editor"), first)

    def test_maximum_missing_matrix_audits_all_versions(self):
        sample = large_draft(self.demo, missing=True)
        path, record = self.create(sample)
        self.assertGreater(len(json.dumps(record["analysis"], ensure_ascii=False).encode()), 512 * 1024)
        self.assertFalse(record["analysis"]["ready"])
        result = subprocess.run(
            [sys.executable, "-I", ROOT / "scripts/audit_store.py", self.data],
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("버전 1건", result.stdout)
        self.assertNotIn(sample["title"], result.stdout)
        self.assertEqual(self.api("GET", path, role="editor"), record)

    def test_public_input_preview_is_editor_only_and_never_creates_records(self):
        body = {
            "action": "catalog",
            "text": (ROOT / "fixtures/sources/kpick_research.example.json").read_text(),
        }
        self.api("POST", "/api/public-input", body, status=401)
        self.api("POST", "/api/public-input", body, role="viewer", status=403)
        response = self.api("POST", "/api/public-input", body, role="editor")
        self.assertEqual(len(response["papers"]), 3)
        self.assertEqual(response["papers"][1]["date"], "2025")
        self.assertEqual(self.api("GET", PROJECTS, role="editor"), {"projects": []})
        bad = {"action": "catalog", "text": '{"records":[],"records":[]}'}
        self.api("POST", "/api/public-input", bad, role="editor", status=422)


if __name__ == "__main__":
    unittest.main()
