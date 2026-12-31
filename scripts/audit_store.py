#!/usr/bin/env python3
# 파일명: audit_store.py
# 경로: scripts/audit_store.py
# 목적: 저장 이력 전체를 읽기 전용으로 현재 분석기와 대조함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

"""Ksolve 저장 이력을 현재 로컬 분석기로 재현하고 차이만 요약함"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
from pathlib import Path
import sqlite3
import sys
import time
from typing import Any, Iterable


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "engine"))

import records  # noqa: E402
from evaluate import evaluate_project  # noqa: E402


DB_NAME = "ksolve.sqlite3"
MAX_STORE_BYTES = 64 * 1024 * 1024
MAX_PROJECTS = 250
MAX_VERSIONS = 2_000
MAX_PROJECT_JSON_BYTES = 256 * 1024
MAX_ANALYSIS_JSON_BYTES = 4 * 1024 * 1024
MAX_REVIEW_JSON_BYTES = 64 * 1024
MAX_SECONDS = 120.0
MAX_SAMPLES = 20
PROGRESS_INTERVAL = 10_000


class AuditLimitError(ValueError):
    """입력 저장소가 감사 자원 상한을 넘었음"""


@dataclass(frozen=True)
class Mismatch:
    project_tag: str
    revision: int
    categories: tuple[str, ...]


@dataclass(frozen=True)
class AuditReport:
    projects: int
    versions: int
    changed_versions: int
    numeric: int
    evidence: int
    decision: int
    evaluation_failed: int
    current_basis_projects: int
    samples: tuple[Mismatch, ...]


def _source_db(source: Path) -> Path:
    """폴더 또는 DB 파일을 확인하고 마지막 경로 요소의 심볼릭 링크를 거부함"""
    if source.is_symlink():
        raise ValueError("source link")
    if source.is_dir():
        candidate = source / DB_NAME
    else:
        candidate = source
    if candidate.is_symlink() or not candidate.is_file():
        raise ValueError("database file")
    return candidate.resolve(strict=True)


def _store_size(db_path: Path) -> int:
    total = 0
    for suffix in ("", "-wal", "-shm", "-journal"):
        path = Path(str(db_path) + suffix)
        try:
            if path.is_symlink():
                raise ValueError("sidecar link")
            if path.exists():
                total += path.stat().st_size
        except OSError as exc:
            raise ValueError("sidecar stat") from exc
    return total


def _check_store_size(db_path: Path) -> None:
    if _store_size(db_path) > MAX_STORE_BYTES:
        raise AuditLimitError("store bytes")


def _preflight(conn: sqlite3.Connection, db_path: Path, started: float) -> tuple[int, int]:
    """DB 크기와 JSON 상한을 본문을 읽기 전에 확인함"""
    _check_store_size(db_path)
    project_count = conn.execute("SELECT count(*) FROM projects").fetchone()[0]
    version_count = conn.execute("SELECT count(*) FROM versions").fetchone()[0]
    if type(project_count) is not int or type(version_count) is not int:
        raise ValueError("count type")
    if project_count > MAX_PROJECTS or version_count > MAX_VERSIONS:
        raise AuditLimitError("record count")
    largest = conn.execute(
        "SELECT coalesce(max(length(CAST(project_json AS BLOB))),0), "
        "coalesce(max(length(CAST(analysis_json AS BLOB))),0) FROM versions"
    ).fetchone()
    if largest[0] > MAX_PROJECT_JSON_BYTES or largest[1] > MAX_ANALYSIS_JSON_BYTES:
        raise AuditLimitError("record bytes")
    version_columns = {row[1] for row in conn.execute("PRAGMA table_info(versions)")}
    if "review_json" in version_columns:
        review_bytes = conn.execute(
            "SELECT coalesce(max(length(CAST(review_json AS BLOB))),0) FROM versions"
        ).fetchone()[0]
        if review_bytes > MAX_REVIEW_JSON_BYTES:
            raise AuditLimitError("review bytes")
    if time.monotonic() - started > MAX_SECONDS:
        raise AuditLimitError("duration")
    return project_count, version_count


def _number_signature(analysis: dict[str, Any]) -> tuple[Any, ...]:
    baseline = analysis["baseline"]
    option_values = tuple(
        (
            result["id"],
            result["reached"],
            result["remaining"],
            result["equity"],
            tuple(
                (zone["id"], zone["reached"], zone["remaining"], zone["rate"])
                for zone in result["zones"]
            ),
        )
        for result in analysis["options"]
    )
    return (
        baseline["total"], baseline["unserved"], baseline["rate"], option_values,
    )


def _evidence_signature(analysis: dict[str, Any]) -> tuple[Any, ...]:
    issues = tuple(
        (
            item["step"], item["path"], item["code"], item["blocking"],
            hashlib.sha256(item["message"].encode("utf-8")).digest(),
        )
        for item in analysis["issues"]
    )
    verification = tuple((item["id"], item["verified"]) for item in analysis["options"])
    return issues, verification


def _decision_signature(analysis: dict[str, Any]) -> tuple[Any, ...]:
    return (
        analysis["ready"],
        tuple((item["id"], item["affordable"]) for item in analysis["options"]),
    )


def _project_tag(project_id: str) -> str:
    digest = hashlib.sha256(b"ksolve-audit-v1\0" + project_id.encode("utf-8")).hexdigest()
    return digest[:12]


def _same_analysis(stored: dict[str, Any], current: dict[str, Any]) -> tuple[str, ...]:
    categories: list[str] = []
    if _number_signature(stored) != _number_signature(current):
        categories.append("numeric")
    if _evidence_signature(stored) != _evidence_signature(current):
        categories.append("evidence")
    if _decision_signature(stored) != _decision_signature(current):
        categories.append("decision")
    return tuple(categories)


def _iter_versions(conn: sqlite3.Connection) -> Iterable[tuple[str, int, str, str, str, int]]:
    query = """
      SELECT v.project_id, v.revision, v.status, v.project_json, v.analysis_json,
             p.current_revision
        FROM versions v JOIN projects p ON p.id=v.project_id
       ORDER BY v.project_id, v.revision
    """
    yield from conn.execute(query)


def _audit_connection(
    conn: sqlite3.Connection,
    db_path: Path,
    started: float,
) -> AuditReport:
    projects, version_limit = _preflight(conn, db_path, started)
    # Public 저장소 계약 검사에는 review_json이 있으면 검증하고, 없는 v1도 읽도록 맡김
    checked_projects, checked_versions = records.check(conn)
    if (checked_projects, checked_versions) != (projects, version_limit):
        raise ValueError("count changed")

    changed_versions = numeric = evidence = decision = evaluation_failed = current_basis_projects = 0
    samples: list[Mismatch] = []
    seen_versions = 0
    for project_id, revision, status, project_text, analysis_text, current_revision in _iter_versions(conn):
        if (
            not isinstance(project_id, str)
            or type(revision) is not int
            or revision < 1
            or type(current_revision) is not int
            or not isinstance(status, str)
        ):
            raise ValueError("version identity")
        if time.monotonic() - started > MAX_SECONDS:
            raise AuditLimitError("duration")
        if seen_versions % 16 == 0:
            _check_store_size(db_path)
        seen_versions += 1
        project = records.validate_project(records.record_json(project_text))
        stored = records.record_json(analysis_text)
        try:
            current = evaluate_project(project)
            records.check_analysis(project, current, "draft")
            categories = _same_analysis(stored, current)
        except MemoryError:
            raise
        except KeyboardInterrupt:
            raise
        except Exception:
            categories = ("evaluation_failed",)
        if time.monotonic() - started > MAX_SECONDS:
            raise AuditLimitError("duration")

        if not categories:
            continue
        changed_versions += 1
        if "numeric" in categories:
            numeric += 1
        if "evidence" in categories:
            evidence += 1
        if "decision" in categories:
            decision += 1
        if "evaluation_failed" in categories:
            evaluation_failed += 1
        if revision == current_revision:
            current_basis_projects += 1
        if len(samples) < MAX_SAMPLES:
            samples.append(Mismatch(_project_tag(project_id), revision, categories))

    if seen_versions != version_limit:
        raise ValueError("version count changed")
    return AuditReport(
        projects=projects,
        versions=version_limit,
        changed_versions=changed_versions,
        numeric=numeric,
        evidence=evidence,
        decision=decision,
        evaluation_failed=evaluation_failed,
        current_basis_projects=current_basis_projects,
        samples=tuple(samples),
    )


def audit_store(source: Path) -> AuditReport:
    """고정된 SQLite 읽기 스냅샷에서 모든 버전을 검사함"""
    db_path = _source_db(Path(source))
    started = time.monotonic()
    _check_store_size(db_path)
    uri = db_path.as_uri() + "?mode=ro"
    with sqlite3.connect(uri, uri=True, timeout=1.0, isolation_level=None) as conn:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.execute("PRAGMA cache_size=-2048")
        conn.execute("PRAGMA mmap_size=0")
        conn.execute("BEGIN")
        # 첫 읽기로 이후 검사 전체를 같은 WAL 스냅샷에 고정함
        conn.execute("SELECT count(*) FROM sqlite_master").fetchone()

        progress_calls = 0

        def progress() -> int:
            nonlocal progress_calls
            progress_calls += 1
            if time.monotonic() - started > MAX_SECONDS:
                return 1
            if progress_calls % 100 == 0:
                try:
                    return int(_store_size(db_path) > MAX_STORE_BYTES)
                except (OSError, ValueError):
                    return 1
            return 0

        conn.set_progress_handler(progress, PROGRESS_INTERVAL)
        return _audit_connection(conn, db_path, started)


def _format_report(report: AuditReport) -> str:
    lines = [
        "Ksolve 저장 이력 재현성 검사",
        f"점검 연구 {report.projects}건 · 버전 {report.versions}건",
        f"불일치 버전 {report.changed_versions}건 · 수치 {report.numeric}건 · 자료 {report.evidence}건 · 판정 {report.decision}건 · 재평가 실패 {report.evaluation_failed}건",
        f"현재 기준 영향 연구 {report.current_basis_projects}건",
    ]
    if report.samples:
        lines.append("검토 식별자 (최대 20건)")
        for item in report.samples:
            categories = ",".join(item.categories)
            lines.append(f"- {item.project_tag} · 버전 {item.revision} · {categories}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args == ["--help"] or args == ["-h"]:
        print("사용법: python3 -I scripts/audit_store.py <데이터 폴더 또는 DB 파일>")
        return 0
    if len(args) != 1:
        print("사용법: python3 -I scripts/audit_store.py <데이터 폴더 또는 DB 파일>", file=sys.stderr)
        return 2
    try:
        report = audit_store(Path(args[0]))
    except KeyboardInterrupt:
        print("감사 중단 · 저장소는 변경되지 않았습니다", file=sys.stderr)
        return 130
    except (sqlite3.Error, OSError, ValueError, TypeError, RecursionError, OverflowError, MemoryError):
        print("감사 실패 · 저장소 형식·무결성·자원 제한을 확인하세요", file=sys.stderr)
        return 2
    except Exception:
        print("감사 실패 · 저장소 형식·무결성·자원 제한을 확인하세요", file=sys.stderr)
        return 2
    print(_format_report(report))
    return 1 if report.changed_versions else 0


if __name__ == "__main__":
    raise SystemExit(main())
