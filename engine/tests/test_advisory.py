# 파일명: test_advisory.py
# 경로: engine/tests/test_advisory.py
# 목적: 공개 범위와 자료별 격리, 형식·출처·고유 수치의 보수적 차단 규칙을 로컬에서 검사함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import json
import subprocess
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))
import advisory as advice
import evaluate

SAMPLE = {
    "group": "이용 시간",
    "hypothesis": "이른 종료로 이용이 어려울 수 있음",
    "question": "퇴근 직후에도 이용할 수 있는가?",
    "name": "시간 연장",
    "assumption": "추가 운영 인력이 필요함",
    "limitation": "휴일은 제외함",
    "pilot": "평일 이용 현황을 시범 전후로 비교함",
}


class Advisory(unittest.TestCase):
    def setUp(self):
        self.project = json.loads((ROOT / "fixtures/demo.json").read_text(encoding="utf-8"))
        self.request = {"project": self.project, "sourceIds": ["study_hours", "case_failed"]}

    def test_only_allowed_fields_reach_generation(self):
        prompt, ids = advice.select_input(self.request)
        self.assertEqual(ids, self.request["sourceIds"])
        self.assertEqual(set(prompt), {"problem", "mode", "sources"})
        self.assertEqual(
            [s["name"] for s in prompt["sources"]], [s["name"] for s in self.project["sources"][2:]]
        )
        for source in prompt["sources"]:
            self.assertEqual(set(source), {"name", "finding", "kind", "caveat"})

    def test_unavailable_incomplete_or_duplicated_reference_rejected(self):
        for ids in [
            [],
            ["bad"],
            [{}],
            ["study_hours"] * 2,
            ["study_hours", "study_access", "case_failed"],
        ]:
            with self.subTest(ids=ids), self.assertRaises(evaluate.InputError):
                advice.select_input({**self.request, "sourceIds": ids})
        for field in ("finding", "name", "date", "locator", "caveat"):
            request = deepcopy(self.request)
            request["project"]["sources"][2][field] = ""
            with self.subTest(field=field), self.assertRaises(evaluate.InputError):
                advice.select_input(request)

    def test_structured_result_allows_no_new_cost_causality_or_identifiers(self):
        result = advice.verify_output({"ideas": [SAMPLE]}, ["study_hours"])
        self.assertEqual(result["ideas"][0]["sourceId"], "study_hours")
        bad = [
            {**SAMPLE, "sourceId": "other"},
            {**SAMPLE, "cost": 50},
            {**SAMPLE, "question": "단정한 문장"},
        ]
        for term in (
            "실제 30명에게 효과",
            "대상은 두 명",
            "효과가 입증됨",
            "반드시 향상됨",
            "예시 https://invalid.test",
            "예시\n문장",
            "가상 메일@example.invalid",
        ):
            bad.append({**SAMPLE, "pilot": term})
        for item in bad:
            with self.subTest(item=item), self.assertRaises(evaluate.InputError):
                advice.verify_output({"ideas": [item]}, ["study_hours"])

    def test_private_or_oversized_text_stops_before_model(self):
        for text in (
            "비공개 자료",
            "대외비",
            "[L3]",
            "개인 메모리",
            "https://invalid.test",
            "자료" * 1000,
        ):
            self.project["problem"] = text
            with self.subTest(text=text[:14]), self.assertRaises(evaluate.InputError):
                advice.select_input(self.request)

    def test_model_is_opt_in_and_malformed_json_is_not_echoed(self):
        for env, raw in [
            ({}, json.dumps(self.request, ensure_ascii=False).encode()),
            ({"KSOLVE_LOCAL_AI": "1"}, b'{"x":1,"x":2}'),
        ]:
            res = subprocess.run(
                [sys.executable, "-I", str(ROOT / "engine/advisory.py")],
                input=raw,
                env=env,
                capture_output=True,
                timeout=5,
            )
            self.assertEqual(res.returncode, 2)
            self.assertIn("error", json.loads(res.stdout))
            self.assertNotIn("해솔동", res.stdout.decode())
            self.assertFalse(res.stderr)

    def test_toolkit_adapter_separates_inputs_and_host_assigns_identifiers(self):
        calls = []
        checks = []

        def filtered(text, **settings):
            self.assertEqual(settings["pii_mode"], "block")
            self.assertEqual(settings["classification"], "L1")
            checks.append(text)
            return text, None

        def fake(messages, **kwargs):
            self.assertEqual(kwargs["model"], advice.MODEL)
            self.assertFalse(kwargs["schema"]["additionalProperties"])
            calls.append(json.loads(messages[1]["content"]))
            return SimpleNamespace(
                structured={**SAMPLE, "name": "안내 개선" if len(calls) == 2 else "시간 연장"}
            )

        modules = {
            "toolkit.llm": SimpleNamespace(
                complete_ollama=fake, preflight=SimpleNamespace(check_cloud_preflight=filtered)
            ),
            "toolkit.text": SimpleNamespace(
                compile_domain_pack=lambda **kw: SimpleNamespace(rule_count=1, prefix_text="규칙")
            ),
        }
        with (
            patch.dict(sys.modules, modules),
            patch.object(advice, "LocalClient", return_value=object()),
        ):
            result = advice.suggest(self.request)
        self.assertEqual(len(checks), 2)
        self.assertEqual(len(calls), 2)
        for index, call in enumerate(calls):
            self.assertEqual(len(call["sources"]), 1)
            self.assertEqual(call["sources"][0]["name"], self.project["sources"][index + 2]["name"])
            self.assertEqual(result["ideas"][index]["sourceId"], self.request["sourceIds"][index])
            self.assertNotIn("locator", call["sources"][0])

    def test_mixed_synthetic_and_public_material(self):
        self.project["mode"] = "public"
        source = self.project["sources"][0]
        source.update(locator="공개 집계", finding="관측 집계", caveat="누락 검토")
        for name, blocked in [
            ("합성자료", True),
            ("합성데이터", True),
            ("합성시나리오", True),
            ("복합성 분석", False),
        ]:
            source["name"] = name
            issues = evaluate.evaluate_project(self.project)["issues"]
            self.assertEqual(
                any(
                    i["code"] == "synthetic_in_public" and i["path"] == "sources[0].locator"
                    for i in issues
                ),
                blocked,
            )


if __name__ == "__main__":
    unittest.main()
