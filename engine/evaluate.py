#!/usr/bin/env python3
# 파일명: evaluate.py
# 경로: engine/evaluate.py
# 목적: Ksolve JSON 입력을 오프라인 검증하고 비교 가능한 분석 결과를 계산함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27
"""Ksolve JSON 입력을 로컬에서 검증하고 비교 가능한 분석 결과를 출력함"""

from __future__ import annotations

import datetime as _datetime
import json
import re
import sys
import unicodedata
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP
from typing import Any


MAX_INPUT_BYTES = 1_000_000
MAX_STRING_CHARS = 10_000
MAX_RECORDS = 100
MAX_OPTIONS = 50
MAX_INTEGER = 999_999_999
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}\Z", re.ASCII)
_EMAIL = re.compile(r"(?i)(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}(?![A-Z0-9._%+-])")
_RRN = re.compile(r"(?<!\d)\d{6}[- ]?[1-4]\d{6}(?!\d)")
_LONG_ID = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")
_PHONE = re.compile(
    r"(?<!\d)(?:\+?82[- ]?0?10|01[016789])[- .]?\d{3,4}[- .]?\d{4}(?!\d)"
    r"|(?<!\d)(?:02|0[3-6][1-5]?)[- .]?\d{3,4}[- .]?\d{4}(?!\d)"
)
_LABELED_NAME = re.compile(
    r"(?:성명|실명|담당자)\s*[:=：]\s*[가-힣]{2,4}(?![가-힣])"
    r"|(?:^|[\n,;])\s*이름\s*[:=：]\s*[가-힣]{2,4}(?![가-힣])"
)
_SYNTHETIC_SOURCE = re.compile(
    r"(?:^|[^\w가-힣])합성(?:$|[^\w가-힣])|\bsynthetic\b|\bfictional\b|\bsimulated\b"
    r"|(?:^|[^\w가-힣])합성(?:자료|데이터|시나리오|사례|문헌|연구|조사|통계|집계|예제|관측)"
    r"|가상\s*(?:자료|데이터|시나리오|사례|문헌|연구|조사|통계|집계)",
    re.IGNORECASE,
)
_RESTRICTED = re.compile(
    r"비공개|대외비|개인\s*메모리|(?:^|[^a-z0-9])L3(?:$|[^a-z0-9])"
    r"|(?:secret|(?:access|api|service)[_ -]?key|access[_ -]?token|password)\s*[:=]\s*\S+"
    r"|[?&#](?:token|signature|authorization|auth)\s*=\s*\S+"
    r"|https?://[^/?#\s]+@",
    re.IGNORECASE,
)

PROJECT_FIELDS = {
    "schema", "mode", "title", "region", "dong", "field", "problem", "period",
    "budget", "date", "boundary", "denominator", "sources", "zones", "causes", "options", "decision",
}
SOURCE_FIELDS = {"id", "name", "locator", "date", "kind", "finding", "caveat"}
ZONE_FIELDS = {"id", "name", "total", "unserved", "sourceId", "date", "boundary", "denominator", "unit"}
CAUSE_FIELDS = {"id", "group", "text", "sourceId", "question"}
OPTION_FIELDS = {"id", "name", "cost", "period", "sourceId", "assumption", "limitation", "reach"}
DECISION_FIELDS = {"optionId", "reason", "pilot", "metric", "stop", "owner"}


class InputError(ValueError):
    """안전하고 일정한 CLI 오류 계약을 위한 입력 오류임"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise InputError("invalid_json", "JSON 객체에 중복 필드가 있습니다")
        result[key] = value
    return result


def _reject_constant(_value: str) -> None:
    raise InputError("invalid_json", "JSON 숫자 형식이 올바르지 않습니다")


def _strings(value: Any, *, depth: int = 0):
    if depth > 40:
        raise InputError("invalid_schema", "중첩 깊이가 허용 범위를 넘었습니다")
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from _strings(child, depth=depth + 1)
    elif isinstance(value, list):
        for child in value:
            yield from _strings(child, depth=depth + 1)


def _contains_pii(value: Any) -> bool:
    for text in _strings(value):
        text = unicodedata.normalize("NFKC", text)
        if _EMAIL.search(text) or _RRN.search(text) or _LONG_ID.search(text) or _PHONE.search(text):
            return True
        if _LABELED_NAME.search(text):
            return True
    return False


def is_restricted_text(text: str) -> bool:
    """공개 입력에서 비공개 표기와 URL 등에 포함된 접근정보를 제외함"""
    return bool(_RESTRICTED.search(unicodedata.normalize("NFKC", text)))


def _object(value: Any, fields: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != fields:
        raise InputError("invalid_schema", f"{label} 필드 구성이 올바르지 않습니다")
    return value


def _string(value: Any, label: str, *, identifier: bool = False) -> str:
    if not isinstance(value, str):
        raise InputError("invalid_schema", f"{label}은 문자열이어야 합니다")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise InputError("invalid_schema", "문자열 인코딩이 올바르지 않습니다") from error
    if any(
        char in "\u115f\u1160\u3164\uffa0\u2800"
        or unicodedata.category(char) in ("Cf", "Cs")
        or (unicodedata.category(char) == "Cc" and char not in "\t\n\r")
        for char in value
    ):
        raise InputError("invalid_schema", f"{label}에 제어·서식 문자를 사용할 수 없습니다")
    if len(value) > MAX_STRING_CHARS:
        raise InputError("invalid_schema", "문자열 길이가 허용 범위를 넘었습니다")
    if identifier and (not value or not _ID.fullmatch(value)):
        raise InputError("invalid_schema", f"{label} 형식이 올바르지 않습니다")
    return value


def _integer(value: Any, label: str, *, nullable: bool = False) -> int | None:
    if nullable and value is None:
        return None
    if type(value) is not int or not 0 <= value <= MAX_INTEGER:
        raise InputError("invalid_schema", f"{label}은 0..{MAX_INTEGER} 범위의 정수 또는 null이어야 합니다")
    return value


def _iso_date(value: str, label: str) -> None:
    if not value:
        return
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise InputError("invalid_schema", f"{label}은 YYYY-MM-DD 또는 빈 문자열이어야 합니다")
    try:
        _datetime.date.fromisoformat(value)
    except ValueError as error:
        raise InputError("invalid_schema", f"{label}이 실제 달력 날짜가 아닙니다") from error


def _records(value: Any, label: str, limit: int = MAX_RECORDS) -> list[dict[str, Any]]:
    if not isinstance(value, list) or len(value) > limit:
        raise InputError("invalid_schema", f"{label} 목록이 허용 범위를 넘었거나 배열이 아닙니다")
    return value


def _unique_ids(records: list[dict[str, Any]], label: str) -> None:
    ids = [record["id"] for record in records]
    if len(ids) != len(set(ids)):
        raise InputError("invalid_schema", f"{label} id가 중복되었습니다")


def validate_project(project: Any) -> dict[str, Any]:
    """입력과 로컬 복구 양쪽에서 사용하는 v1 문서의 구조와 개인정보를 확인함"""
    project = _object(project, PROJECT_FIELDS, "Project")
    if type(project["schema"]) is not int or project["schema"] != 1:
        raise InputError("invalid_schema", "schema는 정수 1이어야 합니다")
    if project["mode"] not in ("synthetic", "public"):
        raise InputError("invalid_schema", "mode 값이 올바르지 않습니다")
    for key in ("title", "region", "dong", "field", "problem", "period", "date", "boundary", "denominator"):
        _string(project[key], f"Project.{key}")
    if not project["title"].strip():
        raise InputError("invalid_schema", "Project.title은 비어 있을 수 없습니다")
    _iso_date(project["date"], "Project.date")
    _integer(project["budget"], "Project.budget", nullable=True)

    sources = _records(project["sources"], "sources")
    for source in sources:
        _object(source, SOURCE_FIELDS, "Source")
        _string(source["id"], "Source.id", identifier=True)
        for key in ("name", "locator", "date", "finding", "caveat"):
            _string(source[key], f"Source.{key}")
        _iso_date(source["date"], "Source.date")
        if source["kind"] not in ("data", "study", "case"):
            raise InputError("invalid_schema", "Source.kind 값이 올바르지 않습니다")
    _unique_ids(sources, "Source")

    zones = _records(project["zones"], "zones")
    for zone in zones:
        _object(zone, ZONE_FIELDS, "Zone")
        _string(zone["id"], "Zone.id", identifier=True)
        for key in ("name", "sourceId", "date", "boundary", "denominator", "unit"):
            _string(zone[key], f"Zone.{key}")
        _iso_date(zone["date"], "Zone.date")
        if zone["sourceId"] and not _ID.fullmatch(zone["sourceId"]):
            raise InputError("invalid_schema", "Zone.sourceId 형식이 올바르지 않습니다")
        _integer(zone["total"], "Zone.total", nullable=True)
        _integer(zone["unserved"], "Zone.unserved", nullable=True)
    _unique_ids(zones, "Zone")

    causes = _records(project["causes"], "causes")
    for cause in causes:
        _object(cause, CAUSE_FIELDS, "Cause")
        _string(cause["id"], "Cause.id", identifier=True)
        for key in ("group", "text", "sourceId", "question"):
            _string(cause[key], f"Cause.{key}")
        if cause["sourceId"] and not _ID.fullmatch(cause["sourceId"]):
            raise InputError("invalid_schema", "Cause.sourceId 형식이 올바르지 않습니다")
    _unique_ids(causes, "Cause")

    options = _records(project["options"], "options", MAX_OPTIONS)
    zone_ids = {zone["id"] for zone in zones}
    for option in options:
        _object(option, OPTION_FIELDS, "Option")
        _string(option["id"], "Option.id", identifier=True)
        for key in ("name", "period", "sourceId", "assumption", "limitation"):
            _string(option[key], f"Option.{key}")
        if option["sourceId"] and not _ID.fullmatch(option["sourceId"]):
            raise InputError("invalid_schema", "Option.sourceId 형식이 올바르지 않습니다")
        _integer(option["cost"], "Option.cost", nullable=True)
        reach = option["reach"]
        if not isinstance(reach, dict) or set(reach) != zone_ids:
            raise InputError("invalid_schema", "Option.reach는 모든 Zone id를 한 번씩 포함해야 합니다")
        for value in reach.values():
            _integer(value, "Option.reach 값", nullable=True)
    _unique_ids(options, "Option")

    decision = _object(project["decision"], DECISION_FIELDS, "Decision")
    for key in DECISION_FIELDS:
        _string(decision[key], f"Decision.{key}")
    if decision["optionId"] and not _ID.fullmatch(decision["optionId"]):
        raise InputError("invalid_schema", "Decision.optionId 형식이 올바르지 않습니다")

    if _contains_pii(project):
        raise InputError("pii_blocked", "개인 식별 정보가 감지되어 입력을 처리하지 않았습니다")
    return project


def _percent(numerator: int, denominator: int) -> float | None:
    if denominator == 0:
        return None
    value = (Decimal(numerator) * Decimal(100) / Decimal(denominator)).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP
    )
    return float(value)


class IssueCollection(list[dict[str, Any]]):
    """응답 순서를 유지하면서 중복 진단 키를 상수 시간에 확인함"""

    def __init__(self) -> None:
        super().__init__()
        self.seen: set[tuple[str, str]] = set()


def _issue(issues: IssueCollection, step: str, path: str, code: str, message: str, blocking: bool = True) -> None:
    key = (path, code)
    if key in issues.seen:
        return
    issues.seen.add(key)
    issues.append({"step": step, "path": path, "code": code, "message": message, "blocking": blocking})


def _preview(text: str, limit: int = 25) -> str:
    compact = " ".join(text.split())
    if len(compact) <= limit:
        return compact
    return compact[:limit].rstrip() + "…"


def _name_key(value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", value).split()).casefold()


def _item_label(kind: str, index: int, name: str) -> str:
    preview = _preview(name)
    return f"{kind} {index + 1}" + (f" ‘{preview}’" if preview else "")


def evaluate_project(raw_project: Any) -> dict[str, Any]:
    """프로젝트 JSON을 검증하고 집계 가능한 관측치와 시나리오를 계산함"""
    project = validate_project(raw_project)
    if any(is_restricted_text(text) for text in _strings(project)):
        raise InputError("restricted_input", "비공개 자료나 접근정보를 처리할 수 없습니다. 공개 집계·문헌만 사용하세요")
    issues = IssueCollection()
    source_by_id = {source["id"]: source for source in project["sources"]}
    option_results: list[dict[str, Any]] = []

    # 필수 설명은 draft 입력으로 보존하되 집행 가능한 판정에서는 차단함
    for key, label in (
        ("region", "지역"), ("dong", "행정동"), ("field", "분야"), ("problem", "문제 정의"),
        ("period", "비교 기간"), ("boundary", "행정 경계"), ("denominator", "분모 정의"),
    ):
        if not project[key].strip():
            _issue(issues, "project", f"project.{key}", "required", f"프로젝트 {label}을 입력해야 실행안 확정이 가능합니다")
    if project["budget"] is None:
        _issue(issues, "project", "project.budget", "budget_missing", "프로젝트 예산을 입력해야 선택안의 감당 가능성을 판정할 수 있습니다")
    if not project["date"]:
        _issue(issues, "project", "project.date", "date_missing", "프로젝트 기준일을 입력해야 기준 집계를 계산할 수 있습니다")

    # 한 자료를 모든 구역과 여러 대안에서 참조해도 본문·한계 검사는 한 번만 수행함
    invalid_sources: set[str] = set()
    required_metadata = {
        "name": "자료명", "locator": "출처 위치", "date": "기준일",
        "finding": "확인한 내용", "caveat": "한계",
    }
    if not any(source["kind"] == "data" for source in project["sources"]):
        _issue(issues, "evidence", "sources", "observation_source_missing", "지역 진단에 사용할 관측 자료를 먼저 등록하세요")
    for index, source in enumerate(project["sources"]):
        source_path = f"sources[{index}]"
        label = _item_label("자료", index, source["name"])
        for field, field_name in required_metadata.items():
            if not source[field].strip():
                _issue(issues, "evidence", f"{source_path}.{field}", "source_metadata_missing",
                       f"{label} · {field_name} 항목을 입력하세요")
                invalid_sources.add(source["id"])
        if project["mode"] == "public" and any(
            _SYNTHETIC_SOURCE.search(unicodedata.normalize("NFKC",source[field])) for field in required_metadata
        ):
            _issue(issues, "evidence", f"{source_path}.locator", "synthetic_in_public",
                   f"공개 모드에서 {label}에 합성·가상 자료 표시가 있어 근거로 쓸 수 없습니다")
            invalid_sources.add(source["id"])

    def source_usable(source_id: str, expected_kind: str | None, path: str, step: str, context: str) -> bool:
        source = source_by_id.get(source_id)
        if source is None:
            _issue(issues, step, path, "source_missing", f"{context}에 연결할 근거 자료를 출처 목록에서 선택하세요")
            return False
        if expected_kind and source["kind"] != expected_kind:
            _issue(issues, step, path, "source_kind", f"{context}에는 관측 자료를 근거로 연결하세요")
            return False
        return source_id not in invalid_sources

    baseline_ok = bool(project["zones"]) and bool(project["date"].strip() and project["boundary"].strip() and project["denominator"].strip())
    if not project["zones"]:
        _issue(issues, "diagnosis", "zones", "zone_missing", "서로 겹치지 않는 진단 구역을 최소 한 개 입력해야 합니다")
        baseline_ok = False
    seen_names: set[str] = set()
    first_zone: dict[str, Any] | None = None
    for index, zone in enumerate(project["zones"]):
        prefix = f"zones[{index}]"
        zone_label = _item_label("구역", index, zone["name"])
        zone_ok = True
        if not zone["name"].strip():
            _issue(issues, "diagnosis", f"{prefix}.name", "zone_name_missing", f"{zone_label}의 이름을 입력해야 합니다")
            zone_ok = False
        elif _name_key(zone["name"]) in seen_names:
            _issue(issues, "diagnosis", f"{prefix}.name", "zone_name_duplicate", f"{zone_label}의 이름이 다른 구역과 중복됩니다")
            zone_ok = False
        else:
            seen_names.add(_name_key(zone["name"]))
        for field, label in (("date", "기준일"), ("boundary", "행정 경계판"), ("denominator", "분모 정의")):
            if not zone[field].strip():
                _issue(issues, "diagnosis", f"{prefix}.{field}", "comparison_metadata_missing", f"{zone_label}의 {label}을 입력해야 비교할 수 있습니다")
                zone_ok = False
        if zone["unit"] != "명":
            _issue(issues, "diagnosis", f"{prefix}.unit", "unit_mismatch", f"{zone_label}의 인원 단위는 명이어야 합니다")
            zone_ok = False
        if zone["date"] and project["date"] and zone["date"] != project["date"]:
            _issue(issues, "diagnosis", f"{prefix}.date", "date_mismatch", f"{zone_label}의 기준일이 프로젝트 기준일과 다릅니다")
            zone_ok = False
        if zone["boundary"] and project["boundary"] and zone["boundary"] != project["boundary"]:
            _issue(issues, "diagnosis", f"{prefix}.boundary", "boundary_mismatch", f"{zone_label}의 행정 경계판이 프로젝트 기준과 다릅니다")
            zone_ok = False
        if zone["denominator"] and project["denominator"] and zone["denominator"] != project["denominator"]:
            _issue(issues, "diagnosis", f"{prefix}.denominator", "denominator_mismatch", f"{zone_label}의 분모 정의가 프로젝트 기준과 다릅니다")
            zone_ok = False
        if first_zone is None:
            first_zone = zone
        else:
            for field, label in (("date", "기준일"), ("boundary", "경계판"), ("denominator", "분모 정의")):
                if zone[field] != first_zone[field]:
                    _issue(issues, "diagnosis", f"{prefix}.{field}", "zone_comparison_mismatch", f"{zone_label}의 {label}이 앞 구역과 달라 비교를 보류합니다")
                    zone_ok = False
        if zone["total"] is None or zone["unserved"] is None:
            _issue(issues, "diagnosis", prefix, "observation_missing", f"{zone_label}의 전체 분모와 미지원 인원을 입력해야 합니다. 미입력은 0명과 다릅니다")
            zone_ok = False
        elif zone["unserved"] > zone["total"]:
            _issue(issues, "diagnosis", f"{prefix}.unserved", "unserved_exceeds_total", f"{zone_label}의 미지원 인원이 전체 분모를 넘었습니다")
            zone_ok = False
        source = source_by_id.get(zone["sourceId"]) if zone["sourceId"] else None
        source_valid = source_usable(zone["sourceId"], "data", f"{prefix}.sourceId", "diagnosis", zone_label)
        if source is not None and zone["date"] and source["date"] and source["date"] != zone["date"]:
            _issue(issues, "diagnosis", f"{prefix}.sourceId", "source_date_mismatch", f"{zone_label}에 연결한 관측 자료의 기준일이 구역 기준일과 다릅니다")
            source_valid = False
        if not source_valid:
            _issue(issues, "diagnosis", f"{prefix}.sourceId", "zone_source_invalid", f"{zone_label}에 연결한 관측 자료를 확인해야 기준 집계를 계산할 수 있습니다")
            zone_ok = False
        baseline_ok = baseline_ok and zone_ok

    if len(project["zones"]) < 1:
        baseline_ok = False
    baseline = {"total": None, "unserved": None, "rate": None}
    if baseline_ok:
        total = sum(zone["total"] for zone in project["zones"] if zone["total"] is not None)
        unserved = sum(zone["unserved"] for zone in project["zones"] if zone["unserved"] is not None)
        baseline = {"total": total, "unserved": unserved, "rate": _percent(unserved, total)}
        if unserved == 0:
            _issue(issues, "diagnosis", "zones", "no_unserved_population", "모든 구역의 기존 미지원 인원이 0명이므로 개입을 확정할 수 없습니다")

    if not project["causes"]:
        _issue(issues, "causes", "causes", "cause_missing", "원인 가설을 최소 한 개 입력해야 합니다")
    seen_causes: set[str] = set()
    for index, cause in enumerate(project["causes"]):
        prefix = f"causes[{index}]"
        cause_label = _item_label("원인 가설", index, cause["group"] or cause["text"])
        if not cause["group"].strip():
            _issue(issues, "causes", f"{prefix}.group", "cause_group_missing", f"{cause_label}의 상위 범주를 입력해야 합니다")
        if not cause["text"].strip():
            _issue(issues, "causes", f"{prefix}.text", "cause_text_missing", f"{cause_label}의 가설 내용을 입력해야 합니다")
        key = _name_key(cause["text"])
        if key and key in seen_causes:
            _issue(issues, "causes", f"{prefix}.text", "cause_duplicate",
                   f"{cause_label}과 같은 내용의 가설이 이미 있습니다. 범주가 겹치는지 확인하세요", blocking=False)
        seen_causes.add(key)
        source_valid = True
        if cause["sourceId"]:
            source_valid = source_usable(cause["sourceId"], None, f"{prefix}.sourceId", "causes", cause_label)
        elif not cause["question"].strip():
            source_valid = False
            _issue(issues, "causes", f"{prefix}.question", "cause_support_missing", f"{cause_label}에 연결할 자료 또는 검증할 질문이 필요합니다")
        if cause["sourceId"] and not source_valid and not cause["question"].strip():
            _issue(issues, "causes", f"{prefix}.question", "cause_support_missing", f"{cause_label}에 유효한 자료 또는 검증할 질문이 필요합니다")

    period = project["period"].strip()
    option_valid: dict[str, bool] = {}
    option_name_keys = [_name_key(option["name"]) for option in project["options"]]
    option_name_counts = Counter(key for key in option_name_keys if key)
    option_label_by_id = {
        option["id"]: _item_label("대안", index, option["name"])
        for index, option in enumerate(project["options"])
    }
    zone_label_by_id = {
        zone["id"]: _item_label("구역", index, zone["name"])
        for index, zone in enumerate(project["zones"])
    }
    for index, option in enumerate(project["options"]):
        prefix = f"options[{index}]"
        option_label = option_label_by_id[option["id"]]
        valid = True
        normalized_name = option_name_keys[index]
        if normalized_name and option_name_counts[normalized_name] > 1:
            _issue(issues, "options", f"{prefix}.name", "option_name_duplicate", f"{option_label}의 이름이 공백을 정리한 뒤 다른 대안과 같습니다")
            valid = False
        for field, label in (("name", "이름"), ("period", "비교 기간"), ("assumption", "가정"), ("limitation", "한계")):
            if not option[field].strip():
                _issue(issues, "options", f"{prefix}.{field}", "option_metadata_missing", f"{option_label}의 {label}을 입력해야 대안 효과를 비교할 수 있습니다")
                valid = False
        if option["cost"] is None:
            _issue(issues, "options", f"{prefix}.cost", "cost_missing", f"{option_label}의 비용을 입력해야 예산을 비교할 수 있습니다")
            valid = False
        if not period:
            _issue(issues, "options", f"{prefix}.period", "project_period_missing", f"프로젝트 비교 기간이 비어 있어 {option_label}의 기간을 검증할 수 없습니다")
            valid = False
        elif option["period"].strip() and option["period"].strip() != period:
            _issue(issues, "options", f"{prefix}.period", "period_mismatch", f"{option_label}의 비교 기간이 프로젝트 기간과 다릅니다")
            valid = False
        if not source_usable(option["sourceId"], None, f"{prefix}.sourceId", "options", option_label):
            valid = False
        if baseline_ok:
            for zone in project["zones"]:
                reached = option["reach"][zone["id"]]
                zone_label = zone_label_by_id[zone["id"]]
                if reached is None:
                    _issue(issues, "options", f"{prefix}.reach.{zone['id']}", "reach_missing", f"{option_label}의 {zone_label} 해소 인원을 입력해야 합니다. 미입력은 0명과 다릅니다")
                    valid = False
                elif reached > zone["unserved"]:
                    _issue(issues, "options", f"{prefix}.reach.{zone['id']}", "reach_exceeds_unserved", f"{option_label}의 {zone_label} 해소 인원이 기존 미지원 인원을 넘습니다")
                    valid = False
        else:
            valid = False
        option_valid[option["id"]] = valid
        affordable: bool | None = None
        if option["cost"] is not None and project["budget"] is not None:
            affordable = option["cost"] <= project["budget"]
            if not affordable:
                selected = option["id"] == project["decision"]["optionId"]
                _issue(
                    issues, "options", f"{prefix}.cost", "selected_over_budget" if selected else "over_budget_option",
                    f"선택한 {option_label}의 비용이 총예산을 초과합니다" if selected else f"{option_label}의 비용이 프로젝트 예산을 초과합니다",
                    blocking=selected,
                )
        zones_result: list[dict[str, Any]] = []
        reached_total: int | None = None
        remaining_total: int | None = None
        equity: float | None = None
        verified = bool(baseline_ok and valid)
        if verified:
            reached_total = sum(option["reach"][zone["id"]] for zone in project["zones"])
            remaining_total = baseline["unserved"] - reached_total
            zone_rates: list[float] = []
            for zone in project["zones"]:
                zone_reached = option["reach"][zone["id"]]
                zone_remaining = zone["unserved"] - zone_reached
                zone_rate = _percent(zone_reached, zone["unserved"])
                if zone["unserved"] > 0 and zone_rate is not None:
                    zone_rates.append(zone_rate)
                zones_result.append({"id": zone["id"], "reached": zone_reached, "remaining": zone_remaining, "rate": zone_rate})
            equity = min(zone_rates) if zone_rates else None
        else:
            zones_result = [{"id": zone["id"], "reached": None, "remaining": None, "rate": None} for zone in project["zones"]]
        option_results.append({
            "id": option["id"], "verified": verified, "affordable": affordable,
            "reached": reached_total, "remaining": remaining_total, "equity": equity, "zones": zones_result,
        })

    if len(project["options"]) < 2:
        _issue(issues, "options", "options", "options_minimum", "동일 기준으로 비교할 대안이 최소 두 개 필요합니다")

    decision = project["decision"]
    selected: dict[str, Any] | None = None
    if not decision["optionId"].strip():
        _issue(issues, "decision", "decision.optionId", "decision_option_missing", "확정할 대안을 선택해야 합니다")
    else:
        selected = next((option for option in project["options"] if option["id"] == decision["optionId"]), None)
        if selected is None:
            _issue(issues, "decision", "decision.optionId", "decision_option_unknown", "선택한 대안이 비교 목록에 없습니다")
        elif not option_valid.get(selected["id"], False):
            _issue(issues, "decision", "decision.optionId", "decision_option_unverified", f"선택한 {option_label_by_id[selected['id']]}의 근거 또는 비교 기준을 보완해야 합니다")
        if selected is not None and project["budget"] is not None and selected["cost"] is not None and selected["cost"] > project["budget"]:
            # 옵션별 경고와 별도로 선택안의 확정 차단 사유를 고정된 결정 경로에 남김
            _issue(issues, "decision", "decision.optionId", "selected_over_budget", f"선택한 {option_label_by_id[selected['id']]}의 비용이 총예산 이내여야 확정할 수 있습니다")
    for field, label in (
        ("reason", "선택 사유"), ("pilot", "실험 계획"), ("metric", "성공 지표"),
        ("stop", "중단 기준"), ("owner", "담당 기관"),
    ):
        if not decision[field].strip():
            _issue(issues, "decision", f"decision.{field}", "decision_metadata_missing", f"실행안의 {label}을 입력해야 확정할 수 있습니다")

    ready = not any(issue["blocking"] for issue in issues)
    return {"ready": ready, "issues": issues, "baseline": baseline, "options": option_results}


def _error(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


def main() -> int:
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
        if len(raw) > MAX_INPUT_BYTES:
            raise InputError("invalid_schema", "입력 크기가 허용 범위를 넘었습니다")
        try:
            source_text = raw.decode("utf-8", errors="strict")
        except UnicodeDecodeError as error:
            raise InputError("invalid_json", "입력이 UTF-8 JSON이 아닙니다") from error
        try:
            payload = json.loads(source_text, object_pairs_hook=_unique_object, parse_constant=_reject_constant)
        except InputError:
            raise
        except (json.JSONDecodeError, RecursionError) as error:
            raise InputError("invalid_json", "입력이 올바른 JSON이 아닙니다") from error
        result = evaluate_project(payload)
        output = result
        exit_code = 0
    except InputError as error:
        output = _error(error.code, error.message)
        exit_code = 2
    except Exception:
        output = _error("internal_error", "분석 엔진 내부 오류가 발생했습니다")
        exit_code = 1
    sys.stdout.write(json.dumps(output, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
