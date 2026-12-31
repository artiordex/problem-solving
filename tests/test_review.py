# 파일명: test_review.py
# 경로: tests/test_review.py
# 목적: 근거 변경 후 명시적인 항목별 재검토·보존·기존 스키마 전환과 선택 기능의 권한을 검증함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import sqlite3
import subprocess
import sys
import unittest
from contextlib import closing
from copy import deepcopy

from acceptance import PROJECTS, ROOT, ServerCase


class ChangedEvidence(ServerCase):
    def update(self, path, rev, project):
        return self.api("PUT", path, {"revision": rev, "project": project}, role="editor")

    def test_source_change_propagates_and_survives_restart(self):
        path, original = self.create(self.demo)
        p = deepcopy(self.demo)
        p["sources"][1]["finding"] = "보행 관련 근거를 제외함"
        draft = self.update(path, 1, p)
        self.assertEqual(draft["project"]["options"], original["project"]["options"])
        affected = {it["key"] for it in draft["review"]}
        self.assertEqual(affected, {"causes/walk_access", "options/shade_pods", "decision"})
        self.assertEqual(draft["analysis"], original["analysis"])
        p["title"] = "제목만 변경한 합성 연구"
        saved = self.update(path, 2, p)
        self.assertEqual(saved["review"], draft["review"])
        self.stop()
        self.start()
        self.assertEqual(self.api("GET", path, role="viewer"), saved)
        ids = sorted(affected)
        for reviewed in (None, [], ids[:-1], ids + [ids[0]], ["other"], ids + [3]):
            body = {"revision": 3}
            if reviewed is not None:
                body["reviewed"] = reviewed
            self.api("POST", path + "/finalize", body, role="editor", status=422)
        self.api("GET", path + "/handoff", role="viewer", status=409)
        confirmed = self.api("POST", path + "/finalize", {"revision": 3, "reviewed": ids}, role="editor")
        self.assertEqual(confirmed["review"], draft["review"])
        self.assertEqual(confirmed, self.api("GET", path + "/handoff", role="viewer"))
        self.assertNotIn("review", self.update(path, 4, p))
        self.assertEqual(self.api("GET", path + "/history/1", role="viewer"), original)

    def test_changed_baseline_evidence_carries_into_estimates(self):
        path, _ = self.create(self.demo)
        p = deepcopy(self.demo)
        p["sources"][0]["locator"] = "fixtures/demo.json#revised"
        draft = self.update(path, 1, p)
        flags = {i["key"]: i["reason"] for i in draft["review"]}
        for z in p["zones"]:
            self.assertEqual(flags["zones/" + z["id"]], "source")
        for o in p["options"]:
            self.assertEqual(flags["options/" + o["id"]], "baseline")
        self.assertIn("decision", flags)

    def test_observed_zone_change_marks_baseline_and_all_option_estimates(self):
        path, _ = self.create(self.demo)
        p = deepcopy(self.demo)
        p["zones"][0]["unserved"] -= 1
        draft = self.update(path, 1, p)
        flags = {item["key"]: item["reason"] for item in draft["review"]}
        self.assertEqual(flags["zones/coast"], "baseline")
        for option in p["options"]:
            self.assertEqual(flags["options/" + option["id"]], "baseline")
        self.assertEqual(flags["decision"], "comparison")

    def test_selected_and_unselected_reach_changes_require_review(self):
        path, _ = self.create(self.demo)
        p = deepcopy(self.demo)
        selected = p["decision"]["optionId"]
        unselected = next(option["id"] for option in p["options"] if option["id"] != selected)
        selected_option = next(option for option in p["options"] if option["id"] == selected)
        other_option = next(option for option in p["options"] if option["id"] == unselected)
        self.assertEqual(
            (selected_option["reach"]["coast"], selected_option["reach"]["foothill"]),
            (40, 50),
        )
        selected_option["reach"]["coast"] = 0
        selected_option["reach"]["foothill"] = 0
        other_option["reach"]["coast"] = 0
        other_option["reach"]["foothill"] = 0

        draft = self.update(path, 1, p)
        flags = {item["key"]: item["reason"] for item in draft["review"]}
        self.assertEqual(flags["options/" + selected], "estimate")
        self.assertEqual(flags["options/" + unselected], "estimate")
        self.assertEqual(flags["decision"], "comparison")
        self.api("POST", path + "/finalize", {"revision": 2}, role="editor", status=422)

    def test_cause_text_and_verification_question_reset_decision_review(self):
        path, _ = self.create(self.demo)
        p = deepcopy(self.demo)
        cause = p["causes"][0]
        cause["text"] += " 새 내용"
        cause["question"] += " 추가 측정 질문"
        draft = self.update(path, 1, p)
        flags = {item["key"]: item["reason"] for item in draft["review"]}
        self.assertEqual(flags["causes/" + cause["id"]], "context")
        self.assertEqual(flags["decision"], "comparison")
        self.api("POST", path + "/finalize", {"revision": 2}, role="editor", status=422)

    def test_copy_preserves_review_with_revision_one(self):
        path, _ = self.create(self.demo)
        p = deepcopy(self.demo)
        p["options"][2]["reach"]["coast"] = 0
        p["options"][2]["reach"]["foothill"] = 0
        copied = self.api(
            "POST",
            path + "/history/1/copy",
            {"project": p},
            role="editor",
            status=201,
        )
        self.assertEqual(copied["revision"], 1)
        self.assertTrue(all(item["since"] == 1 for item in copied["review"]))
        keys = {item["key"] for item in copied["review"]}
        self.assertTrue({"options/shade_pods", "decision"}.issubset(keys))
        copy_path = PROJECTS + "/" + copied["id"]
        self.api("POST", copy_path + "/finalize", {"revision": 1}, role="editor", status=422)
        confirmed = self.api(
            "POST",
            copy_path + "/finalize",
            {"revision": 1, "reviewed": sorted(keys)},
            role="editor",
        )
        self.assertEqual(confirmed["status"], "confirmed")

    def test_initially_empty_project_can_be_filled_without_recheck(self):
        empty = deepcopy(self.demo)
        empty["zones"] = []
        empty["causes"] = []
        empty["options"] = []
        empty["decision"]["optionId"] = ""
        path, _ = self.create(empty)

        draft = self.update(path, 1, deepcopy(self.demo))
        self.assertNotIn("review", draft)
        confirmed = self.api("POST", path + "/finalize", {"revision": 2}, role="editor")
        self.assertEqual(confirmed["status"], "confirmed")

    def test_unused_reference_does_not_reset_decision(self):
        p = deepcopy(self.demo)
        p["sources"].append({**p["sources"][1], "id": "unused"})
        path, _ = self.create(p)
        p["sources"][-1]["finding"] = "연결되지 않은 합성 자료 설명"
        self.assertNotIn("review", self.update(path, 1, p))
        confirmed = self.api("POST", path + "/finalize", {"revision": 2}, role="editor")
        self.assertEqual(confirmed["status"], "confirmed")
        p["budget"] = 2200
        review = self.update(path, 3, p)["review"]
        self.assertEqual(review, [{"key": "decision", "reason": "comparison", "since": 4}])

    def test_legacy_records_can_be_reopened_and_backed_up(self):
        path, first = self.create(self.demo)
        self.stop()
        # 이 시험에서만 생성한 빈 검토 목록의 DB로 구버전 모양을 재현함
        with closing(sqlite3.connect(self.data / "ksolve.sqlite3")) as con:
            con.execute("ALTER TABLE versions DROP COLUMN review_json")
            con.commit()
        self.start()
        self.assertEqual(self.api("GET", path, role="viewer"), first)
        p = deepcopy(self.demo)
        p["budget"] = 2050
        draft = self.update(path, 1, p)
        self.assertEqual(len(draft["review"]), 1)
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                ROOT / "scripts/records.py",
                "backup",
                self.data,
                self.data / "snapshot.sqlite3",
            ],
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_disabled_advisory_is_separate_from_evaluation_and_writes(self):
        path, first = self.create(self.demo)
        for method in ("GET", "POST"):
            for role, code in ((None, 401), ("viewer", 403)):
                self.api(
                    method, "/api/advisory", {} if method == "POST" else None, role=role, status=code
                )
        self.assertFalse(self.api("GET", "/api/advisory", role="editor")["enabled"])
        self.api(
            "POST",
            "/api/advisory",
            {"project": self.demo, "sourceIds": ["study_hours"]},
            role="editor",
            status=503,
        )
        self.assertEqual(self.api("GET", path, role="editor"), first)


if __name__ == "__main__":
    unittest.main()
