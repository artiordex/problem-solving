"""
=============================================================================
파일명: acceptance.py
경로: tests/acceptance.py
목적: 합성 행정동의 평가·확정·인계와 접근 제한을 HTTP 공개 계약으로 확인함
작성자: AI전략팀
작성일: 2026-12-27
수정일: 2026-12-27
=============================================================================

루트에서 python3 tests/acceptance.py 실행함
서버 파일은 KSOLVE_BIN 또는 server/target/debug/ksolve 경로를 사용함
"""

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from copy import deepcopy
from datetime import datetime, timedelta
from http.client import HTTPConnection
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BINARY = Path(os.getenv("KSOLVE_BIN", ROOT / "server/target/debug/ksolve")).resolve()
HOST = "127.0.0.1"
PROJECTS = "/api/projects"
BLOCKED = (409, 422)


class ServerCase(unittest.TestCase):
    """시험마다 별도 데이터 폴더와 키를 사용하며 재시작할 때만 같은 폴더를 유지함"""

    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="ksolve-test-")))
        self.start()
        self.keys = {
            role: (self.data / f"{role}.key").read_text(encoding="utf-8").strip()
            for role in ("viewer", "editor")
        }
        self.assertTrue(all(self.keys.values()) and self.keys["viewer"] != self.keys["editor"])
        self.demo = self.api("GET", "/api/demo")
        self.assertEqual(self.demo["mode"], "synthetic")

    def start(self):
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            self.port = probe.getsockname()[1]
        # 개발 서버의 키와 DB 경로, 프록시 설정은 상속하지 않음
        self.server = subprocess.Popen(
            [BINARY],
            cwd=ROOT,
            env={
                "HOME": str(self.data),
                "PATH": os.defpath,
                "PYTHONDONTWRITEBYTECODE": "1",
                "KSOLVE_DATA_DIR": str(self.data),
                "KSOLVE_PORT": str(self.port),
                "KSOLVE_PYTHON": getattr(self, "python", sys.executable),
                "KSOLVE_WEB_CHANNEL": os.getenv("KSOLVE_WEB_CHANNEL", "default"),
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self.stop)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            self.assertIsNone(self.server.poll(), "로컬 시험 서버가 준비 전에 종료됨")
            try:
                self.assertIs(self.api("GET", "/api/health")["ok"], True)
                return
            except ConnectionRefusedError:
                time.sleep(0.05)
        self.fail("로컬 시험 서버 준비 시간 10초 초과")

    def stop(self):
        if self.server.poll() is None:
            self.server.terminate()
            try:
                self.server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.server.kill()
                self.server.wait(timeout=5)

    def api(self, method, path, data=None, *, role=None, status=200, origin=None, request_id=None):
        """프록시와 리다이렉트를 거치지 않고 시험 서버의 응답 상태·오류 구조를 검사함"""
        headers = {"Origin": origin or f"http://{HOST}:{self.port}"}
        if role:
            headers["Authorization"] = f"Bearer {self.keys[role]}"
        if request_id is not None:
            headers["Idempotency-Key"]=request_id
        body = None
        if data is not None:
            headers["Content-Type"] = "application/json"
            body = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        conn = HTTPConnection(HOST, self.port, timeout=10)
        try:
            try:
                conn.request(method, path, body, headers)
            except BrokenPipeError:
                # 서버가 과대 본문을 읽기 전에 보낸 HTTP 413 응답도 반드시 검사함
                if status != 413:
                    raise
            response = conn.getresponse()
            raw = response.read()
        finally:
            conn.close()
        context = f"{method} {path} ({role or 'anonymous'})"
        self.assertIn(response.status, (status,) if isinstance(status, int) else status, context)
        self.assertEqual(response.headers.get_content_type(), "application/json", context)
        result = json.loads(raw.decode("utf-8"))
        if response.status >= 400:
            self.assertTrue(result["error"]["code"].strip(), context)
            self.assertRegex(result["error"]["message"], "[가-힣]", context)
        return result

    def create(self, project):
        record = self.api("POST", PROJECTS, {"project": project}, role="editor", status=(200, 201))
        self.assertEqual((record["revision"], record["status"]), (1, "draft"))
        self.assertEqual(record["project"], project)
        self.assertEqual(datetime.fromisoformat(record["updatedAt"]).utcoffset(), timedelta(0))
        return f"{PROJECTS}/{record['id']}", record

    def evaluate(self, project, *, ready):
        result = self.api("POST", "/api/evaluate", project)
        self.assertIs(result["ready"], ready)
        blockers = [issue for issue in result["issues"] if issue["blocking"]]
        self.assertEqual(bool(blockers), not ready)
        for issue in blockers:
            for field in ("step", "path", "code", "message"):
                self.assertTrue(issue[field].strip())
        return result

    def comparison(self):
        """두 대안의 도달 인구 합계가 같고 구역별 분포는 다른 사례를 구성함"""
        project = deepcopy(self.demo)
        left, right = project["zones"][:2]
        left.update(total=100, unserved=20)
        right.update(total=200, unserved=30)
        project["zones"] = [left, right]
        first, second = project["options"][:2]
        project["options"] = [first, second]
        project["budget"] = 1200
        first.update(cost=1100, reach={left["id"]: 20, right["id"]: 8})
        second.update(cost=1200, reach={left["id"]: 10, right["id"]: 18})
        project["decision"].update(optionId=second["id"], reason="같은 수혜 규모에서 최저 해소율이 높음")
        return project


class Acceptance(ServerCase):
    def test_equal_reach_different_equity(self):
        project = self.comparison()
        result = self.evaluate(project, ready=True)
        self.assertEqual(result, self.evaluate(project, ready=True))
        self.assertEqual(result["baseline"], {"total": 300, "unserved": 50, "rate": 16.7})
        by_id = {option["id"]: option for option in result["options"]}
        first, second = [by_id[opt["id"]] for opt in project["options"]]
        for option in (first, second):
            self.assertIs(option["verified"], True)
            self.assertIs(option["affordable"], True)
            self.assertEqual((option["reached"], option["remaining"]), (28, 22))
        # 8/30과 10/20이 각 안의 최저 해소율이며 구역별 수혜·잔여 수를 따로 확인함
        self.assertEqual((first["equity"], second["equity"]), (26.7, 50))
        for option, expected in [(first, [(20, 0, 100), (8, 22, 26.7)]),
                                 (second, [(10, 10, 50), (18, 12, 60)])]:
            zones = {z["id"]: (z["reached"], z["remaining"], z["rate"]) for z in option["zones"]}
            self.assertEqual([zones[z["id"]] for z in project["zones"]], expected)
        self.assertEqual(self.api("GET", PROJECTS, role="editor")["projects"], [])

    def test_zero_and_missing(self):
        project = self.comparison()
        for zone in project["zones"]:
            zone["unserved"] = 0
            for option in project["options"]:
                option["reach"][zone["id"]] = 0
        no_gap = self.evaluate(project, ready=False)
        self.assertEqual(no_gap["baseline"], {"total": 300, "unserved": 0, "rate": 0})
        for option in no_gap["options"]:
            self.assertIsNone(option["equity"])
            for zone in option["zones"]:
                self.assertIsNone(zone["rate"])
        project["zones"][0]["unserved"] = None
        missing = self.evaluate(project, ready=False)
        self.assertIsNone(missing["baseline"]["unserved"])
        self.assertIsNone(missing["baseline"]["rate"])

    def test_comparability(self):
        for field, value in [("sourceId", ""), ("date", "2001-01-01"), ("unit", "가구"),
                             ("boundary", "합성 경계 B"), ("denominator", "다른 모집단")]:
            with self.subTest(field=field):
                project = self.comparison()
                project["zones"][1][field] = value
                held = self.evaluate(project, ready=False)
                self.assertIsNone(held["baseline"]["rate"])
                for option in held["options"]:
                    self.assertIs(option["verified"], False)

    def test_unverified_effect_and_budget(self):
        for field in ("assumption", "limitation", "sourceId", "period", "reach", "budget"):
            with self.subTest(field=field):
                project = self.comparison()
                chosen = project["options"][1]
                if field == "budget":
                    project["budget"] -= 1
                elif field == "reach":
                    chosen["reach"][project["zones"][0]["id"]] = None
                else:
                    chosen[field] = "다른 기간" if field == "period" else ""
                held = self.evaluate(project, ready=False)
                option = next(row for row in held["options"] if row["id"] == chosen["id"])
                if field == "budget":
                    self.assertIs(option["affordable"], False)
                else:
                    self.assertIs(option["verified"], False)
                    self.assertIsNone(option["reached"])
                    self.assertIsNone(option["equity"])
                path, draft = self.create(project)
                self.assertEqual(draft["analysis"], held)
                self.api("POST", path + "/finalize", {"revision": 1}, role="editor", status=BLOCKED)
                self.api("GET", path + "/handoff", role="viewer", status=BLOCKED)

    def test_permissions(self):
        for role in self.keys:
            self.assertEqual(self.api("GET", "/api/session", role=role)["role"], role)
        self.api("GET", PROJECTS, status=401)
        self.api("POST", PROJECTS, {"project": self.demo}, status=401)
        self.api("POST", PROJECTS, {"project": self.demo}, role="viewer", status=403)
        self.api("POST", PROJECTS, {"project": self.demo}, role="editor",
                 origin="http://127.0.0.1:1", status=403)
        self.assertEqual(self.api("GET", PROJECTS, role="viewer")["projects"], [])
        path, draft = self.create(self.demo)
        for suffix in ("", "/history", "/history/1", "/handoff"):
            self.api("GET", path + suffix, status=401)
        self.api("PUT", path, {"revision": 1, "project": self.demo}, role="viewer", status=403)
        self.api("POST", path + "/finalize", {"revision": 1}, role="viewer", status=403)
        self.assertEqual(self.api("GET", path, role="viewer"), draft)
        self.api("GET", path + "/handoff", role="editor", status=BLOCKED)
        self.api("GET", path + "/history/99", role="viewer", status=404)

    def test_input_integrity(self):
        # 판정과 분석값은 서버가 생성하며 사용자 입력으로 대체할 수 없음
        for field, value in [("status", "confirmed"), ("analysis", {"ready": True})]:
            with self.subTest(field=field):
                self.api("POST", PROJECTS, {"project": self.demo, field: value},
                         role="editor", status=422)
        duplicate = self.comparison()
        duplicate["zones"][1]["id"] = duplicate["zones"][0]["id"]
        for name, project in [
            ("중복 구역", duplicate),
            ("예산 타입", {**self.demo, "budget": True}),
            ("허용되지 않은 필드", {**self.demo, "ready": True}),
            ("합성 연락처", {**self.demo, "problem": "fixture@example.invalid"}),
        ]:
            with self.subTest(name=name):
                self.api("POST", PROJECTS, {"project": project}, role="editor", status=422)
        oversized = json.dumps({"project": self.demo}).encode().ljust(256 * 1024 + 1)
        self.api("POST", PROJECTS, oversized, role="editor", status=413)
        self.assertEqual(self.api("GET", PROJECTS, role="viewer")["projects"], [])

    def test_revision_history_and_restart(self):
        path, first = self.create(self.demo)
        self.assertIs(first["analysis"]["ready"], True)
        finalize = path + "/finalize"
        confirmed = self.api("POST", finalize, {"revision": 1}, role="editor")
        self.assertEqual((confirmed["revision"], confirmed["status"]), (2, "confirmed"))
        self.assertEqual(confirmed["analysis"], first["analysis"])
        self.api("POST", finalize, {"revision": 1}, role="editor", status=409)
        self.api("POST", finalize, {"revision": 2}, role="editor", status=409)
        self.api("PUT", path, {"revision": 1, "project": self.demo}, role="editor", status=409)

        # 재시작 이전의 키로 확정본과 인계본을 다시 조회함
        self.stop()
        self.start()
        self.assertEqual(self.api("GET", path + "/handoff", role="viewer"), confirmed)
        self.assertEqual(self.api("GET", path, role="editor"), confirmed)
        changed = deepcopy(self.demo)
        changed["zones"][0]["unserved"] = None
        edited = self.api("PUT", path, {"revision": 2, "project": changed}, role="editor")
        self.assertEqual((edited["revision"], edited["status"]), (3, "draft"))
        self.assertIs(edited["analysis"]["ready"], False)
        self.api("POST", finalize, {"revision": 3}, role="editor", status=BLOCKED)
        self.api("GET", path + "/handoff", role="viewer", status=BLOCKED)

        # 확정본 복원도 새 초안이며 이전 버전의 판정과 입력을 보존함
        prior = self.api("GET", path + "/history/2", role="viewer")
        self.assertEqual(prior, confirmed)
        restored = self.api("PUT", path, {"revision": 3, "project": prior["project"]}, role="editor")
        self.assertEqual((restored["revision"], restored["status"]), (4, "draft"))
        self.assertEqual(restored["analysis"], first["analysis"])
        self.api("GET", path + "/handoff", role="viewer", status=BLOCKED)
        self.api("POST", finalize, {"revision": 2}, role="editor", status=409)
        history = self.api("GET", path + "/history", role="viewer")["versions"]
        self.assertCountEqual([item["revision"] for item in history], [1, 2, 3, 4])
        listing = self.api("GET", PROJECTS, role="viewer")["projects"]
        self.assertEqual(listing, [next(item for item in history if item["revision"] == 4)])
        for revision, snapshot in enumerate([first, confirmed, edited, restored], start=1):
            self.assertEqual(self.api("GET", f"{path}/history/{revision}", role="viewer"), snapshot)


if __name__ == "__main__":
    if not BINARY.is_file():
        raise SystemExit("서버 실행 파일이 없음 — KSOLVE_BIN 또는 server/target/debug/ksolve 확인 필요")
    unittest.main(verbosity=2)
