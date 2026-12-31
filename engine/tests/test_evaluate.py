# 파일명: test_evaluate.py
# 경로: engine/tests/test_evaluate.py
# 목적: Ksolve 분석 엔진의 JSON 입력 경계와 확정 차단을 검증함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27
"""Ksolve 분석 엔진의 입력 경계와 확정 차단 회귀 시험임"""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "engine" / "evaluate.py"
FIXTURE = ROOT / "fixtures" / "demo.json"


def load_demo() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def run_cli(project: dict | bytes) -> subprocess.CompletedProcess:
    if isinstance(project, bytes):
        raw = project
    else:
        raw = json.dumps(project, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return subprocess.run(
        [sys.executable, "-I", str(ENGINE)],
        input=raw,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=ROOT,
        check=False,
    )


class EvaluateCliTests(unittest.TestCase):
    def test_demo_is_ready_and_metrics_are_reproducible(self) -> None:
        completed = run_cli(load_demo())
        self.assertEqual(completed.returncode, 0, completed.stderr.decode("utf-8"))
        result = json.loads(completed.stdout)
        self.assertTrue(result["ready"])
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["baseline"], {"total": 4250, "unserved": 325, "rate": 7.6})
        self.assertEqual(
            [(row["id"], row["reached"], row["remaining"], row["equity"]) for row in result["options"]],
            [
                ("extend_hours", 125, 200, 36.4),
                ("mobile_shade", 145, 180, 27.3),
                ("shade_pods", 190, 135, 44.4),
            ],
        )
        self.assertTrue(all(row["verified"] and row["affordable"] for row in result["options"]))

    def test_null_observation_holds_aggregate_but_zero_is_preserved(self) -> None:
        missing = load_demo()
        missing["zones"][0]["unserved"] = None
        missing_result = json.loads(run_cli(missing).stdout)
        self.assertFalse(missing_result["ready"])
        self.assertEqual(missing_result["baseline"], {"total": None, "unserved": None, "rate": None})
        self.assertTrue(any(issue["code"] == "observation_missing" for issue in missing_result["issues"]))

        zeros = load_demo()
        for zone in zeros["zones"]:
            zone["unserved"] = 0
        for option in zeros["options"]:
            option["reach"] = {zone["id"]: 0 for zone in zeros["zones"]}
        zero_result = json.loads(run_cli(zeros).stdout)
        self.assertFalse(zero_result["ready"])
        self.assertEqual(zero_result["baseline"], {"total": 4250, "unserved": 0, "rate": 0.0})
        self.assertTrue(any(issue["code"] == "no_unserved_population" for issue in zero_result["issues"]))
        self.assertTrue(all(row["equity"] is None for row in zero_result["options"]))

    def test_boundary_mismatch_blocks_all_derived_comparisons(self) -> None:
        project = load_demo()
        project["zones"][1]["boundary"] = "해솔동 가상 생활권 경계판 v2 (2026-07-01)"
        result = json.loads(run_cli(project).stdout)
        self.assertFalse(result["ready"])
        self.assertEqual(result["baseline"], {"total": None, "unserved": None, "rate": None})
        self.assertTrue(all(row["reached"] is None and not row["verified"] for row in result["options"]))
        issue = next(issue for issue in result["issues"] if issue["code"] == "boundary_mismatch")
        self.assertEqual(issue["step"], "diagnosis")
        self.assertEqual(issue["path"], "zones[1].boundary")
        self.assertIn("산록 생활권", issue["message"])
        self.assertIn("행정 경계판", issue["message"])
        self.assertNotIn("foothill", issue["message"])

    def test_missing_source_is_a_diagnosis_issue_not_a_cli_rejection(self) -> None:
        project = load_demo()
        project["zones"][0]["sourceId"] = "missing_source"
        completed = run_cli(project)
        self.assertEqual(completed.returncode, 0)
        result = json.loads(completed.stdout)
        self.assertFalse(result["ready"])
        self.assertEqual(result["baseline"]["total"], None)
        self.assertTrue(any(issue["step"] == "diagnosis" and issue["path"] == "zones[0].sourceId" for issue in result["issues"]))
        issue = next(issue for issue in result["issues"] if issue["code"] == "source_missing")
        self.assertIn("해안 생활권", issue["message"])
        self.assertIn("근거 자료", issue["message"])
        self.assertNotIn("missing_source", issue["message"])

    def test_reach_over_old_unserved_holds_only_that_option(self) -> None:
        project = load_demo()
        project["options"][0]["reach"]["coast"] = 91
        completed = run_cli(project)
        self.assertEqual(completed.returncode, 0)
        result = json.loads(completed.stdout)
        self.assertFalse(result["ready"])
        invalid_option = result["options"][0]
        self.assertFalse(invalid_option["verified"])
        self.assertIsNone(invalid_option["reached"])
        self.assertTrue(result["options"][1]["verified"])
        issue = next(issue for issue in result["issues"] if issue["code"] == "reach_exceeds_unserved")
        self.assertEqual(issue["step"], "options")
        self.assertEqual(issue["path"], "options[0].reach.coast")
        self.assertIn("기존 쉼터 저녁 연장", issue["message"])
        self.assertIn("해안 생활권", issue["message"])
        self.assertIn("해소 인원", issue["message"])
        self.assertNotIn("extend_hours", issue["message"])
        self.assertNotIn("reach", issue["message"])

    def test_missing_project_period_holds_all_option_estimates(self) -> None:
        project = load_demo()
        project["period"] = ""
        result = json.loads(run_cli(project).stdout)
        self.assertFalse(result["ready"])
        self.assertTrue(all(not row["verified"] and row["reached"] is None for row in result["options"]))
        issue = next(issue for issue in result["issues"] if issue["path"] == "options[2].period")
        self.assertIn("쉼터 2곳 신설과 안내 개선", issue["message"])
        self.assertIn("프로젝트 비교 기간", issue["message"])
        self.assertNotIn("shade_pods", issue["message"])

    def test_only_selected_over_budget_option_blocks_readiness(self) -> None:
        project = load_demo()
        project["budget"] = 700
        result = json.loads(run_cli(project).stdout)
        self.assertFalse(result["ready"])
        self.assertTrue(all(row["verified"] and row["affordable"] is False for row in result["options"]))
        warnings = [issue for issue in result["issues"] if issue["code"] == "over_budget_option"]
        self.assertEqual(len(warnings), 2)
        self.assertTrue(all(not issue["blocking"] for issue in warnings))
        selected_issues = [issue for issue in result["issues"] if issue["code"] == "selected_over_budget"]
        self.assertTrue(selected_issues)
        self.assertTrue(all(issue["blocking"] for issue in selected_issues))

    def test_source_and_zone_numbers_do_not_trigger_pii_detection(self) -> None:
        project = load_demo()
        project["sources"][0]["name"] = "2026년 3차 가상 기초자료"
        project["sources"][0]["finding"] = "시설 이름: 한여름쉼터, 2026년 3차 기준 집계"
        project["zones"][0]["name"] = "3단계 해안 생활권 2026"
        completed = run_cli(project)
        self.assertEqual(completed.returncode, 0)
        self.assertTrue(json.loads(completed.stdout)["ready"])

    def test_pii_is_rejected_without_echoing_the_value(self) -> None:
        for secret in ("010-1234-5678", "person@example.org", "900101-1234567", "성명: 홍길동"):
            with self.subTest(secret=secret):
                project = load_demo()
                project["problem"] = f"지역 자료를 확인할 때 {secret} 정보를 썼음"
                completed = run_cli(project)
                self.assertEqual(completed.returncode, 2)
                error = json.loads(completed.stdout)
                self.assertEqual(error["error"]["code"], "pii_blocked")
                self.assertNotIn(secret, completed.stdout.decode("utf-8"))

    def test_public_mode_rejects_explicit_synthetic_evidence(self) -> None:
        project = load_demo()
        project["mode"] = "public"
        result = json.loads(run_cli(project).stdout)
        self.assertFalse(result["ready"])
        self.assertEqual(result["baseline"]["total"], None)
        self.assertTrue(any(issue["code"] == "synthetic_in_public" for issue in result["issues"]))

    def test_public_mode_allows_complexity_and_simulation_wording(self) -> None:
        project = load_demo()
        project["mode"] = "public"
        for source in project["sources"]:
            for key in ("name", "finding", "caveat"):
                source[key] = source[key].replace("합성", "").replace("가상", "실제")
        project["sources"][1]["name"] = "도시재생 복합성 분석"
        project["sources"][1]["finding"] = "정책 시뮬레이션과 민원 자료를 함께 검토함"
        result = json.loads(run_cli(project).stdout)
        self.assertTrue(result["ready"])
        self.assertFalse(any(issue["code"] == "synthetic_in_public" for issue in result["issues"]))

    def test_invisible_format_character_is_guarded(self) -> None:
        for target in ("locator", "assumption", "decision.reason"):
            with self.subTest(target=target):
                project = load_demo()
                if target == "locator":
                    project["sources"][0]["locator"] = "\u200b"
                elif target == "assumption":
                    project["options"][2]["assumption"] = "\u200b"
                else:
                    project["decision"]["reason"] = "\u200b"
                completed = run_cli(project)
                self.assertEqual(completed.returncode, 2)
                self.assertEqual(json.loads(completed.stdout)["error"]["code"], "invalid_schema")

    def test_duplicate_option_names_after_whitespace_normalization_block_comparison(self) -> None:
        project = load_demo()
        project["options"][2]["name"] = "  기존   쉼터 저녁 연장  "
        result = json.loads(run_cli(project).stdout)
        self.assertFalse(result["ready"])
        self.assertFalse(result["options"][0]["verified"])
        self.assertFalse(result["options"][2]["verified"])
        self.assertTrue(result["options"][1]["verified"])
        duplicate_issues = [issue for issue in result["issues"] if issue["code"] == "option_name_duplicate"]
        self.assertEqual({issue["path"] for issue in duplicate_issues}, {"options[0].name", "options[2].name"})
        self.assertTrue(all("기존 쉼터 저녁 연장" in issue["message"] for issue in duplicate_issues))
        self.assertTrue(all("extend_hours" not in issue["message"] and "shade_pods" not in issue["message"] for issue in duplicate_issues))

    def test_schema_errors_exit_two(self) -> None:
        cases = []
        extra = load_demo()
        extra["extra"] = True
        cases.append(extra)
        boolean_number = load_demo()
        boolean_number["budget"] = True
        cases.append(boolean_number)
        float_number = load_demo()
        float_number["zones"][0]["total"] = 1.0
        cases.append(float_number)
        too_large = load_demo()
        too_large["budget"] = 1_000_000_000
        cases.append(too_large)
        invalid_source_date = load_demo()
        invalid_source_date["sources"][1]["date"] = "2025-02-30"
        cases.append(invalid_source_date)
        for project in cases:
            with self.subTest(project=project.get("budget")):
                completed = run_cli(project)
                self.assertEqual(completed.returncode, 2)
                self.assertIn("error", json.loads(completed.stdout))

    def test_duplicate_json_key_is_rejected(self) -> None:
        completed = run_cli(b'{"schema":1,"schema":1}')
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(json.loads(completed.stdout)["error"]["code"], "invalid_json")

    def test_missing_observation_source_and_reused_metadata(self) -> None:
        project = load_demo()
        project["sources"][0]["locator"] = ""
        project["sources"][0]["caveat"] = ""
        result = json.loads(run_cli(project).stdout)
        missing = [i["path"] for i in result["issues"] if i["code"] == "source_metadata_missing"]
        self.assertEqual(missing, ["sources[0].locator", "sources[0].caveat"])
        self.assertFalse(result["ready"])
        self.assertIsNone(result["baseline"]["total"])
        project["sources"] = project["sources"][1:]
        result = json.loads(run_cli(project).stdout)
        self.assertTrue(any(i["code"] == "observation_source_missing" for i in result["issues"]))

    def test_duplicate_cause_prompts_review_without_inventing_a_new_effect(self) -> None:
        project = load_demo()
        project["causes"][1]["text"] = "  " + project["causes"][0]["text"].replace(" ", "  ")
        result = json.loads(run_cli(project).stdout)
        self.assertTrue(result["ready"])
        self.assertTrue(any(i["code"] == "cause_duplicate" and not i["blocking"] for i in result["issues"]))
        self.assertEqual(result["options"][2]["reached"], 190)

    def test_hangul_fillers_cannot_substitute_for_evidence(self) -> None:
        project = load_demo()
        project["options"][1]["limitation"] = "\u3164"
        result = run_cli(project)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(json.loads(result.stdout)["error"]["code"], "invalid_schema")


if __name__ == "__main__":
    unittest.main()
