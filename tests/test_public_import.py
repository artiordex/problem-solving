#!/usr/bin/env python3
# 파일명: test_public_import.py
# 경로: tests/test_public_import.py
# 목적: 공개자료 로컬 가져오기 계약과 실패 시 원자성을 검증함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27
"""합성 파일로 로컬 공개자료 가져오기 경계를 확인함"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures" / "sources"
SCRIPT = ROOT / "scripts" / "import_public.py"


class PublicImportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="ksolve-public-import-")
        self.work = Path(self.temp.name)
        for name in (
            "public_project.example.json",
            "import_metadata.example.json",
            "data_go_response.example.json",
            "kpick_research.example.json",
        ):
            shutil.copyfile(FIXTURES / name, self.work / name)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def read(self, name: str) -> Any:
        return json.loads((self.work / name).read_text(encoding="utf-8"))

    def write(self, name: str, value: Any) -> None:
        (self.work / name).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    def run_cli(
        self, *, output: Path | None = None, extra: list[str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        output = output or self.work / "review.json"
        command = [
            sys.executable,
            "-I",
            str(SCRIPT),
            "--project",
            str(self.work / "public_project.example.json"),
            "--metadata",
            str(self.work / "import_metadata.example.json"),
            "--aggregate",
            str(self.work / "data_go_response.example.json"),
            "--research",
            str(self.work / "kpick_research.example.json"),
            "--output",
            str(output),
        ]
        if extra:
            command.extend(extra)
        return subprocess.run(command, cwd=ROOT, text=True, capture_output=True, check=False)

    def error_code(self, result: subprocess.CompletedProcess[str]) -> str:
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout)["error"]["code"]

    def test_full_synthetic_import_creates_separate_valid_project(self) -> None:
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["sourcesAdded"], 5)
        self.assertEqual(summary["zonesAdded"], 3)
        self.assertTrue((self.work / "review.json").is_file())

        imported = self.read("review.json")
        self.assertEqual(imported["mode"], "public")
        self.assertEqual(imported["sources"][0]["id"], "existing_data")
        self.assertEqual(imported["zones"][0]["id"], "zone_core")
        self.assertEqual([zone["unserved"] for zone in imported["zones"][1:]], [120, 0, 0])
        new_zone_ids = {zone["id"] for zone in imported["zones"][1:]}
        for option in imported["options"]:
            self.assertTrue(new_zone_ids <= set(option["reach"]))
            self.assertTrue(all(option["reach"][zone_id] is None for zone_id in new_zone_ids))
        self.assertNotIn("10-2025-0000123", json.dumps(imported, ensure_ascii=False))
        self.assertNotIn("10-2026-0000456", json.dumps(imported, ensure_ascii=False))

    def test_kpick_partial_date_stays_unknown_and_is_explained(self) -> None:
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        imported = self.read("review.json")
        partial = next(
            source for source in imported["sources"] if source["name"].startswith("[합성 예시] 지역별")
        )
        exact = next(
            source for source in imported["sources"] if source["name"].startswith("[합성 예시] 공공시설")
        )
        self.assertEqual(partial["date"], "")
        self.assertIn("원자료 발행일 표기 · 2025", partial["finding"])
        self.assertEqual(exact["date"], "2026-01-03")

    def test_summary_identity_blocks_when_kpick_order_changes(self) -> None:
        research = self.read("kpick_research.example.json")
        research["records"][1]["published_date"] = "2026-01-03"
        research["records"][0], research["records"][1] = research["records"][1], research["records"][0]
        self.write("kpick_research.example.json", research)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "summary_identity_mismatch")
        self.assertFalse((self.work / "review.json").exists())

    def test_missing_counts_remain_null_and_zero_remains_zero(self) -> None:
        aggregate = self.read("data_go_response.example.json")
        aggregate["response"]["body"]["items"]["item"][1]["unserved_count"] = None
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        zones = self.read("review.json")["zones"]
        self.assertEqual(zones[2]["unserved"], None)
        self.assertEqual(zones[3]["unserved"], 0)
        self.assertEqual(zones[3]["total"], 0)

    def test_personal_identifier_blocks_without_creating_output(self) -> None:
        metadata = self.read("import_metadata.example.json")
        metadata["cases"][0]["caveat"] = "합성 검증 문자열 000000-1000000"
        self.write("import_metadata.example.json", metadata)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "pii_blocked")
        self.assertFalse((self.work / "review.json").exists())

    def test_duplicate_json_keys_are_rejected(self) -> None:
        (self.work / "import_metadata.example.json").write_text(
            '{"schema":1,"schema":1}', encoding="utf-8"
        )
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "duplicate_json_key")
        self.assertFalse((self.work / "review.json").exists())

    def test_region_scope_mismatch_blocks_without_output(self) -> None:
        aggregate = self.read("data_go_response.example.json")
        aggregate["response"]["body"]["items"]["item"][0]["region_name"] = "다른시"
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "scope_mismatch")
        self.assertFalse((self.work / "review.json").exists())

    def test_person_unit_mismatch_blocks_without_output(self) -> None:
        aggregate = self.read("data_go_response.example.json")
        aggregate["response"]["body"]["items"]["item"][0]["person_unit"] = "명/시간"
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "unit_mismatch")
        self.assertFalse((self.work / "review.json").exists())

    def test_non_complete_or_count_mismatch_response_is_rejected(self) -> None:
        metadata = self.read("import_metadata.example.json")
        metadata["aggregate"]["complete"] = False
        self.write("import_metadata.example.json", metadata)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "incomplete_export")

        metadata["aggregate"]["complete"] = True
        self.write("import_metadata.example.json", metadata)
        aggregate = self.read("data_go_response.example.json")
        aggregate["response"]["body"]["totalCount"] = 4
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "partial_export")

    def test_known_total_count_path_is_checked_when_mapping_is_blank(self) -> None:
        metadata = self.read("import_metadata.example.json")
        metadata["aggregate"]["totalCountPath"] = ""
        self.write("import_metadata.example.json", metadata)
        aggregate = self.read("data_go_response.example.json")
        aggregate["response"]["body"]["totalCount"] = 4
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "partial_export")

    def test_pure_array_keeps_manual_complete_confirmation(self) -> None:
        metadata = self.read("import_metadata.example.json")
        metadata["aggregate"]["recordsPath"] = ""
        metadata["aggregate"]["totalCountPath"] = ""
        self.write("import_metadata.example.json", metadata)
        aggregate = self.read("data_go_response.example.json")
        self.write("data_go_response.example.json", aggregate["response"]["body"]["items"]["item"])
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads(result.stdout)["zonesAdded"], 3)

    def test_unmapped_multiple_total_count_fields_require_explicit_path(self) -> None:
        metadata = self.read("import_metadata.example.json")
        metadata["aggregate"]["totalCountPath"] = ""
        self.write("import_metadata.example.json", metadata)
        aggregate = self.read("data_go_response.example.json")
        aggregate["totalCount"] = 3
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "count_path_ambiguous")

    def test_duplicate_zone_name_is_rejected(self) -> None:
        aggregate = self.read("data_go_response.example.json")
        rows = aggregate["response"]["body"]["items"]["item"]
        rows[1]["area_label"] = rows[0]["area_label"]
        self.write("data_go_response.example.json", aggregate)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "duplicate_zone")
        self.assertFalse((self.work / "review.json").exists())

    def test_private_or_tokenized_locator_is_rejected(self) -> None:
        research = self.read("kpick_research.example.json")
        research["records"][0]["url"] = "https://example.org/paper?access_token=synthetic"
        self.write("kpick_research.example.json", research)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "private_locator")
        self.assertFalse((self.work / "review.json").exists())

    def test_unsupported_kpick_provider_is_rejected(self) -> None:
        research = self.read("kpick_research.example.json")
        research["records"][0]["provider"] = "unknown_catalog"
        self.write("kpick_research.example.json", research)
        result = self.run_cli()
        self.assertEqual(self.error_code(result), "unsupported_provider")
        self.assertFalse((self.work / "review.json").exists())

    def test_existing_output_is_never_overwritten(self) -> None:
        output = self.work / "review.json"
        output.write_text("keep-existing-content", encoding="utf-8")
        result = self.run_cli(output=output)
        self.assertEqual(self.error_code(result), "output_exists")
        self.assertEqual(output.read_text(encoding="utf-8"), "keep-existing-content")

    def test_output_path_cannot_replace_input(self) -> None:
        source = self.work / "public_project.example.json"
        before = source.read_bytes()
        result = self.run_cli(output=source)
        self.assertEqual(self.error_code(result), "output_exists")
        self.assertEqual(source.read_bytes(), before)

    def test_dangling_output_symlink_is_rejected_without_following_target(self) -> None:
        output = self.work / "review-link.json"
        target = self.work / "target.json"
        try:
            output.symlink_to(target)
        except (NotImplementedError, OSError):
            self.skipTest("현재 파일시스템에서 심볼릭 링크를 만들 수 없습니다")
        result = self.run_cli(output=output)
        self.assertEqual(self.error_code(result), "output_exists")
        self.assertTrue(output.is_symlink())
        self.assertFalse(target.exists())

    def test_missing_input_has_structured_error_without_traceback(self) -> None:
        result = self.run_cli(extra=["--metadata", str(self.work / "missing.json")])
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stderr, "")
        self.assertEqual(json.loads(result.stdout)["error"]["code"], "input_unavailable")

    def test_pretty_project_and_max_revision_wrapper_obey_256_kibibyte_limit(self) -> None:
        research = {"records": []}
        summaries = []
        for index in range(27):
            identifier = f"W{index + 1:011d}"
            research["records"].append(
                {
                    "provider": "openalex",
                    "title": f"합성 검증 문헌 {index + 1}",
                    "url": f"https://example.org/ksolve-synthetic/paper-{index + 1}",
                    "openalex_id": identifier,
                    "published_date": "2026-01-03",
                }
            )
            summaries.append(
                {
                    "recordIndex": index,
                    "provider": "openalex",
                    "identifier": identifier.casefold(),
                    "date": "2026-01-03",
                    "finding": "요" * 3300,
                    "caveat": "합성 검증용입니다.",
                }
            )
        self.write("kpick_research.example.json", research)
        metadata = self.read("import_metadata.example.json")
        metadata["aggregate"] = None
        metadata["researchSummaries"] = summaries
        metadata["cases"] = []
        self.write("import_metadata.example.json", metadata)
        command = [
            sys.executable,
            "-I",
            str(SCRIPT),
            "--project",
            str(self.work / "public_project.example.json"),
            "--metadata",
            str(self.work / "import_metadata.example.json"),
            "--research",
            str(self.work / "kpick_research.example.json"),
            "--output",
            str(self.work / "review.json"),
        ]
        result = subprocess.run(command, cwd=ROOT, text=True, capture_output=True, check=False)
        self.assertEqual(self.error_code(result), "output_too_large")
        self.assertFalse((self.work / "review.json").exists())

    def test_unmapped_restricted_columns_never_become_sources(self):
        for key, value, code in (
            ("추가정보", "대외비", "restricted_input"),
            ("추가정보", "[L3] 문서", "restricted_input"),
            ("phone", "연락처 예시", "pii_blocked"),
            ("serviceKey", "입력 불가", "restricted_input"),
            ("extra", 1234567890123, "pii_blocked"),
        ):
            with self.subTest(field=key):
                obj = json.loads((FIXTURES / "data_go_response.example.json").read_text(encoding="utf8"))
                obj["response"]["body"][key] = value
                self.write("data_go_response.example.json", obj)
                result = self.run_cli()
                self.assertEqual(self.error_code(result), code)
                self.assertNotIn(str(value), result.stdout)
                self.assertFalse((self.work / "review.json").exists())


if __name__ == "__main__":
    unittest.main()
