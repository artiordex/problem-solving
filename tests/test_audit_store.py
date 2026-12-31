# 파일명: test_audit_store.py
# 경로: tests/test_audit_store.py
# 목적: 읽기 전용 이력 감사의 재현·불일치·실패 경계를 검증함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

from __future__ import annotations

import contextlib
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "engine"))

import audit_store  # noqa: E402
from evaluate import evaluate_project  # noqa: E402


FIXTURE = ROOT / "fixtures" / "demo.json"


def synthetic_project(title: str, offset: int = 0) -> dict:
    project = json.loads(FIXTURE.read_text(encoding="utf-8"))
    project["mode"] = "synthetic"
    project["title"] = title
    for index, source in enumerate(project["sources"], start=1):
        source["name"] = f"합성 기준 자료 {index}"
        source["locator"] = f"합성 지역 집계 경로 {index}"
        source["finding"] = f"합성 집계 결과 {index}"
        source["caveat"] = f"합성 값 검증 한계 {index}"
    if offset:
        zone = project["zones"][0]
        zone["unserved"] += offset
        for option in project["options"]:
            option["reach"][zone["id"]] = min(
                option["reach"][zone["id"]] + offset,
                zone["unserved"],
            )
    return project


def create_store(
    path: Path,
    *,
    revision_count: int = 2,
    project_id: str = "synthetic_project",
    include_review_json: bool = True,
) -> None:
    projects = [synthetic_project("합성 감사 연구", 0)]
    if revision_count > 1:
        projects.append(synthetic_project("합성 감사 연구 개정", 1))
    projects = projects[:revision_count]
    latest = projects[-1]
    current_revision = len(projects)
    current_time = f"2026-12-27T00:00:{current_revision:02d}Z"
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(
            """
            CREATE TABLE projects (
                id TEXT PRIMARY KEY,
                current_revision INTEGER NOT NULL CHECK (current_revision > 0),
                status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
                updated_at TEXT NOT NULL,
                title TEXT NOT NULL,
                region TEXT NOT NULL,
                dong TEXT NOT NULL,
                field TEXT NOT NULL
            );
            CREATE TABLE versions (
                project_id TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK (revision > 0),
                status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
                updated_at TEXT NOT NULL,
                title TEXT NOT NULL,
                region TEXT NOT NULL,
                dong TEXT NOT NULL,
                field TEXT NOT NULL,
                project_json TEXT NOT NULL,
                analysis_json TEXT NOT NULL,
                PRIMARY KEY (project_id, revision),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT
            );
            CREATE TRIGGER projects_no_delete
              BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'retained'); END;
            CREATE TRIGGER versions_no_delete
              BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'retained'); END;
            CREATE TRIGGER versions_no_update
              BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT, 'immutable'); END;
            """
        )
        if include_review_json:
            conn.execute("ALTER TABLE versions ADD COLUMN review_json TEXT NOT NULL DEFAULT '[]'")
        conn.execute(
            "INSERT INTO projects VALUES (?, ?, 'draft', ?, ?, ?, ?, ?)",
            (
                project_id,
                current_revision,
                current_time,
                latest["title"],
                latest["region"],
                latest["dong"],
                latest["field"],
            ),
        )
        for revision, project in enumerate(projects, start=1):
            updated_at = f"2026-12-27T00:00:{revision:02d}Z"
            analysis = evaluate_project(project)
            conn.execute(
                "INSERT INTO versions "
                "(project_id, revision, status, updated_at, title, region, dong, field, project_json, analysis_json) "
                "VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)",
                (
                    project_id,
                    revision,
                    updated_at,
                    project["title"],
                    project["region"],
                    project["dong"],
                    project["field"],
                    json.dumps(project, ensure_ascii=False, separators=(",", ":")),
                    json.dumps(analysis, ensure_ascii=False, separators=(",", ":")),
                ),
            )


class AuditStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="ksolve-audit-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.database = self.root / "ksolve.sqlite3"
        create_store(self.database)

    def test_clean_history_is_reproduced_from_one_read_only_snapshot(self) -> None:
        before = hashlib.sha256(self.database.read_bytes()).digest()
        report = audit_store.audit_store(self.root)
        after = hashlib.sha256(self.database.read_bytes()).digest()
        self.assertEqual(before, after)
        self.assertEqual((report.projects, report.versions), (1, 2))
        self.assertEqual(report.changed_versions, 0)
        self.assertEqual(report.current_basis_projects, 0)
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = audit_store.main([str(self.root)])
        self.assertEqual(code, 0)
        self.assertIn("점검 연구 1건 · 버전 2건", stdout.getvalue())
        self.assertNotIn("합성 감사 연구", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")

    def test_numeric_change_counts_history_and_current_basis(self) -> None:
        original = audit_store.evaluate_project

        def changed(project: dict) -> dict:
            analysis = original(project)
            analysis["baseline"]["total"] += 1
            return analysis

        with mock.patch.object(audit_store, "evaluate_project", side_effect=changed):
            report = audit_store.audit_store(self.database)
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = audit_store.main([str(self.database)])
        self.assertEqual(report.numeric, 2)
        self.assertEqual(report.changed_versions, 2)
        self.assertEqual(report.current_basis_projects, 1)
        self.assertEqual(code, 1)
        self.assertIn("수치 2건", stdout.getvalue())
        self.assertNotIn("합성 감사 연구", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")

    def test_evidence_and_decision_changes_are_reported_without_text(self) -> None:
        original = audit_store.evaluate_project

        def changed(project: dict) -> dict:
            analysis = original(project)
            analysis["issues"].append(
                {
                    "step": "evidence",
                    "path": "sources[0].finding",
                    "code": "basis_changed",
                    "message": "민감 자료명 및 설명이 포함될 수 있는 문장",
                    "blocking": True,
                }
            )
            analysis["ready"] = False
            return analysis

        with mock.patch.object(audit_store, "evaluate_project", side_effect=changed):
            report = audit_store.audit_store(self.database)
            output = audit_store._format_report(report)
        self.assertEqual(report.evidence, 2)
        self.assertEqual(report.decision, 2)
        self.assertNotIn("민감 자료명", output)
        self.assertNotIn("합성 감사 연구", output)

    def test_re_evaluation_error_is_a_mismatch_and_not_a_partial_success(self) -> None:
        with mock.patch.object(audit_store, "evaluate_project", side_effect=ValueError("synthetic private detail")):
            report = audit_store.audit_store(self.database)
        self.assertEqual(report.evaluation_failed, 2)
        self.assertEqual(report.changed_versions, 2)
        self.assertEqual(report.current_basis_projects, 1)

    def test_corrupt_store_fails_closed_without_echoing_path_or_content(self) -> None:
        with sqlite3.connect(self.database) as conn:
            conn.execute("DROP TRIGGER versions_no_update")
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = audit_store.main([str(self.root / "성명-홍길동-개인자료.sqlite3")])
        self.assertEqual(code, 2)
        rendered = stdout.getvalue() + stderr.getvalue()
        self.assertNotIn("홍길동", rendered)
        self.assertNotIn("개인자료", rendered)
        self.assertNotIn("합성 감사 연구", rendered)

    def test_interrupt_returns_cancellation_status_and_safe_message(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(audit_store, "evaluate_project", side_effect=KeyboardInterrupt):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = audit_store.main([str(self.database)])
        self.assertEqual(code, 130)
        self.assertEqual(stdout.getvalue(), "")
        self.assertNotIn("synthetic_project", stderr.getvalue())
        self.assertNotIn("합성 감사 연구", stderr.getvalue())

    def test_version_cap_stops_before_audit(self) -> None:
        with mock.patch.object(audit_store, "MAX_VERSIONS", 1):
            with self.assertRaises(audit_store.AuditLimitError):
                audit_store.audit_store(self.database)

    def test_project_json_cap_stops_before_audit(self) -> None:
        with mock.patch.object(audit_store, "MAX_PROJECT_JSON_BYTES", 1):
            with self.assertRaises(audit_store.AuditLimitError):
                audit_store.audit_store(self.database)

    def test_review_json_column_with_default_is_accepted(self) -> None:
        report = audit_store.audit_store(self.database)
        self.assertEqual(report.versions, 2)
        with sqlite3.connect(self.database) as conn:
            review = conn.execute("SELECT review_json FROM versions LIMIT 1").fetchone()[0]
        self.assertEqual(review, "[]")

    def test_v1_store_without_review_json_remains_readable(self) -> None:
        old_database = self.root / "v1.sqlite3"
        create_store(old_database, include_review_json=False)
        report = audit_store.audit_store(old_database)
        self.assertEqual((report.projects, report.versions), (1, 2))
        self.assertEqual(report.changed_versions, 0)


if __name__ == "__main__":
    unittest.main()
