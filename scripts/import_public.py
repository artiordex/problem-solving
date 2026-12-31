#!/usr/bin/env python3
# 파일명: import_public.py
# 경로: scripts/import_public.py
# 목적: 로컬 공개자료 JSON을 Ksolve 검토용 v1 Project 사본에 안전하게 반영함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27
"""공개 응답 파일과 Kpick 서지 JSON을 검토용 Ksolve JSON으로 가져옴"""

from __future__ import annotations

import argparse
import copy
import hashlib
import ipaddress
import json
import os
import re
import sys
import tempfile
import unicodedata
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from engine.evaluate import (  # noqa: E402
    InputError,
    evaluate_project,
    is_restricted_text,
    validate_project,
)

MAX_FILE_BYTES = 2_000_000
MAX_OUTPUT_BYTES = 256 * 1024
MAX_SAFE_REVISION = 9_007_199_254_740_991
MAX_IMPORTED_RECORDS = 100
MAX_INTEGER = 999_999_999
PROVIDERS = frozenset(("kipris_plus", "kci", "riss", "crossref", "openalex", "arxiv", "pubmed"))
RECORD_IDENTIFIERS = {
    "kci": ("id", "kci_id"),
    "riss": ("id", "riss_id"),
    "crossref": ("doi", "id"),
    "openalex": ("id", "openalex_id"),
    "arxiv": ("id", "arxiv_id"),
    "pubmed": ("id", "pmid"),
}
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
_SENSITIVE_QUERY = re.compile(
    r"(?:api|service)[_-]?key|token|secret|password|authorization", re.IGNORECASE
)


class PublicImportError(ValueError):
    """개인정보를 노출하지 않는 가져오기 오류임"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise PublicImportError("duplicate_json_key", "JSON 객체에 중복 필드가 있습니다")
        result[key] = value
    return result


def _reject_constant(_value: str) -> None:
    raise PublicImportError("invalid_json", "JSON에 유한하지 않은 숫자를 사용할 수 없습니다")


def _has_pii(value: Any, key: str = "") -> bool:
    stack = [(value, key.casefold(), 0)]
    while stack:
        current, current_key, depth = stack.pop()
        if depth > 40:
            raise PublicImportError("input_depth", "JSON 중첩 깊이가 허용 범위를 넘었습니다")
        if current_key in {
            "성명",
            "연락처",
            "실명",
            "주민등록번호",
            "휴대전화",
            "전화번호",
            "이메일",
            "email",
            "personal_name",
            "phone",
            "mobile_phone",
            "resident_number",
            "full_name",
        }:
            return True
        if _SENSITIVE_QUERY.fullmatch(current_key):
            raise PublicImportError("restricted_input", "공개 입력에 접근정보 필드가 있습니다")
        if isinstance(current, dict):
            stack.extend(
                (child, child_key.casefold(), depth + 1) for child_key, child in current.items()
            )
        elif isinstance(current, list):
            stack.extend((child, current_key, depth + 1) for child in current)
        elif isinstance(current, str):
            current = unicodedata.normalize("NFKC", current)
            if is_restricted_text(current):
                if current_key in {"url", "locator"}:
                    raise PublicImportError(
                        "private_locator",
                        "비공개 주소 또는 접근정보가 담긴 원문 위치를 사용할 수 없습니다",
                    )
                raise PublicImportError(
                    "restricted_input", "공개 입력에 비공개 자료나 접근정보 표기가 있습니다"
                )
            if _EMAIL.search(current) or _RRN.search(current) or _PHONE.search(current):
                return True
            if _LONG_ID.search(current):
                # 공개 특허 서지 식별자는 구분자를 포함해 13자리 이상일 수 있으며 내부 ID로 축약함
                if current_key not in {"document_number", "application_number", "identifier"}:
                    return True
            if _LABELED_NAME.search(current):
                return True
        elif type(current) is int and 10**12 <= abs(current) < 10**19:
            return True
    return False


def _read_json(path: Path, label: str) -> Any:
    try:
        if path.is_symlink():
            raise PublicImportError(
                "input_link_rejected", f"{label}은 심볼릭 링크가 아닌 일반 파일이어야 합니다"
            )
        resolved = path.resolve(strict=True)
        if not resolved.is_file():
            raise PublicImportError("input_not_file", f"{label} 경로가 일반 파일이 아닙니다")
        with resolved.open("rb") as file:
            raw = file.read(MAX_FILE_BYTES + 1)
    except PublicImportError:
        raise
    except OSError as error:
        raise PublicImportError("input_unavailable", f"{label} 파일을 읽을 수 없습니다") from error
    return decode_json(raw, label)


def decode_json(raw: bytes, label: str) -> Any:
    """웹과 CLI가 같은 중복 키·자료 범위 검사를 적용함"""
    if len(raw) > MAX_FILE_BYTES:
        raise PublicImportError(
            "input_too_large", f"{label} 파일이 {MAX_FILE_BYTES}바이트 한도를 넘었습니다"
        )
    try:
        text = raw.decode("utf-8", errors="strict")
        value = json.loads(
            text, object_pairs_hook=_reject_duplicate_keys, parse_constant=_reject_constant
        )
    except PublicImportError:
        raise
    except (UnicodeDecodeError, ValueError, RecursionError) as error:
        raise PublicImportError("invalid_json", f"{label}은 UTF-8 JSON 파일이어야 합니다") from error
    if _has_pii(value):
        raise PublicImportError(
            "pii_blocked", f"{label}에서 개인 식별 정보를 감지해 가져오기를 중단했습니다"
        )
    return value


def _obj(value: Any, fields: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != fields:
        raise PublicImportError("invalid_metadata", f"{label} 필드 구성이 올바르지 않습니다")
    return value


def _text(value: Any, label: str, *, required: bool = True, max_chars: int = 10_000) -> str:
    if not isinstance(value, str):
        raise PublicImportError("invalid_metadata", f"{label}은 문자열이어야 합니다")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise PublicImportError(
            "invalid_metadata", f"{label}의 문자 인코딩이 올바르지 않습니다"
        ) from error
    if len(value) > max_chars:
        raise PublicImportError("invalid_metadata", f"{label} 길이가 허용 범위를 넘었습니다")
    if required and not value.strip():
        raise PublicImportError("metadata_missing", f"{label}을 입력해야 합니다")
    return value


def _date(value: Any, label: str, *, required: bool = True) -> str:
    text = _text(value, label, required=required, max_chars=10)
    if not text:
        return ""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        raise PublicImportError("invalid_date", f"{label}은 YYYY-MM-DD 또는 빈 문자열이어야 합니다")
    try:
        import datetime

        datetime.date.fromisoformat(text)
    except ValueError as error:
        raise PublicImportError("invalid_date", f"{label}이 실제 달력 날짜가 아닙니다") from error
    return text


def _norm(text_value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text_value).split()).casefold()


def _public_url(value: Any, label: str) -> str:
    text = _text(value, label, max_chars=4_000)
    try:
        parts = urlsplit(text)
        hostname = parts.hostname
        if (
            parts.scheme.lower() not in ("http", "https")
            or not hostname
            or parts.username
            or parts.password
        ):
            raise ValueError
        _ = parts.port
        lowered = hostname.encode("idna").decode("ascii").casefold().rstrip(".")
        if lowered in ("localhost",) or lowered.endswith((".local", ".internal", ".localhost")):
            raise ValueError
        labels = lowered.split(".")
        if len(labels) < 2 or any(
            not label
            or len(label) > 63
            or label.startswith("-")
            or label.endswith("-")
            or not re.fullmatch(r"[a-z0-9-]+", label)
            for label in labels
        ):
            raise ValueError
        try:
            ipaddress.ip_address(lowered)
        except ValueError:
            pass
        else:
            raise ValueError
        if any(
            _SENSITIVE_QUERY.search(key) for key, _ in parse_qsl(parts.query, keep_blank_values=True)
        ):
            raise ValueError
        if _SENSITIVE_QUERY.search(parts.fragment):
            raise ValueError
    except (ValueError, UnicodeError) as error:
        raise PublicImportError(
            "private_locator", f"{label}은 자격정보나 로컬 주소가 없는 공개 HTTP(S) 주소여야 합니다"
        ) from error
    return text


def _integer_or_missing(value: Any, label: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, str):
        candidate = value.strip()
        if not candidate:
            return None
        if not re.fullmatch(r"\d+", candidate):
            raise PublicImportError("invalid_count", f"{label}은 0 이상의 정수 또는 빈 값이어야 합니다")
        number = int(candidate)
    elif type(value) is int:
        number = value
    else:
        raise PublicImportError("invalid_count", f"{label}은 0 이상의 정수 또는 빈 값이어야 합니다")
    if not 0 <= number <= MAX_INTEGER:
        raise PublicImportError("invalid_count", f"{label}이 0..{MAX_INTEGER} 범위를 벗어났습니다")
    return number


def _lookup(value: Any, path: str, label: str, *, allow_root: bool = False) -> Any:
    path = _text(path, f"{label} 경로", required=not allow_root, max_chars=256)
    if not path:
        if allow_root:
            return value
        raise PublicImportError("field_path_missing", f"{label} 경로를 지정해야 합니다")
    current = value
    for component in path.split("."):
        if isinstance(current, dict) and component in current:
            current = current[component]
        elif isinstance(current, list) and component.isdigit() and int(component) < len(current):
            current = current[int(component)]
        else:
            raise PublicImportError(
                "field_path_missing", f"{label}에서 지정한 JSON 필드를 찾을 수 없습니다"
            )
    return current


def _source_id(prefix: str, identity: str) -> str:
    digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]
    return f"{prefix}_{digest}"


def _provider_record(record: Any, index: int) -> dict[str, Any]:
    if not isinstance(record, dict):
        raise PublicImportError("invalid_research_record", f"문헌 {index + 1}번 항목이 객체가 아닙니다")
    normalized: dict[str, Any] = {}
    for key, value in record.items():
        if not isinstance(key, str):
            raise PublicImportError(
                "invalid_research_record", f"문헌 {index + 1}번 항목의 필드명이 문자열이 아닙니다"
            )
        folded = key.casefold()
        if folded in normalized:
            raise PublicImportError(
                "duplicate_record_field",
                f"문헌 {index + 1}번 항목에 대소문자만 다른 중복 필드가 있습니다",
            )
        normalized[folded] = value
    provider = normalized.get("provider")
    if not isinstance(provider, str) or provider.casefold() not in PROVIDERS:
        raise PublicImportError(
            "unsupported_provider", f"문헌 {index + 1}번의 제공처가 Kpick 공개 문헌 계약에 없습니다"
        )
    normalized["provider"] = provider.casefold()
    normalized["title"] = _text(normalized.get("title"), f"문헌 {index + 1}번 제목")
    normalized["url"] = _public_url(normalized.get("url"), f"문헌 {index + 1}번 원문 주소")
    return normalized


def _provider_identity(record: dict[str, Any], index: int) -> str:
    provider = record["provider"]
    if provider == "kipris_plus":
        parts = [record.get(key) for key in ("jurisdiction", "document_number", "kind_code")]
        if any(not isinstance(part, str) or not part.strip() for part in parts):
            raise PublicImportError(
                "record_id_missing", f"문헌 {index + 1}번 특허에는 관할·공보 번호·공보 종류가 필요합니다"
            )
        optional = record.get("application_number", "")
        if optional is None:
            optional = ""
        if not isinstance(optional, str):
            raise PublicImportError(
                "invalid_record_id", f"문헌 {index + 1}번 출원 번호 형식이 올바르지 않습니다"
            )
        return "|".join([*(part.strip().casefold() for part in parts), optional.strip().casefold()])
    candidates = RECORD_IDENTIFIERS[provider]
    raw_id = next((record.get(key) for key in candidates if record.get(key) not in (None, "")), None)
    if provider == "pubmed" and isinstance(raw_id, int) and type(raw_id) is int and raw_id > 0:
        raw_id = str(raw_id)
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise PublicImportError("record_id_missing", f"문헌 {index + 1}번에 제공처 식별자가 없습니다")
    identifier = raw_id.strip()
    if provider == "crossref":
        identifier = re.sub(
            r"^https?://(?:dx\.)?doi\.org/", "", identifier, flags=re.IGNORECASE
        ).casefold()
        if not re.fullmatch(r"10\.\d{4,9}/\S+", identifier):
            raise PublicImportError(
                "invalid_record_id", f"문헌 {index + 1}번 DOI 형식이 올바르지 않습니다"
            )
    if provider == "openalex":
        if re.fullmatch(r"https?://openalex\.org/W\d+/?", identifier, re.IGNORECASE):
            identifier = re.sub(r"https?://openalex\.org/", "", identifier, flags=re.IGNORECASE).rstrip(
                "/"
            )
        if not re.fullmatch(r"W\d+", identifier, re.IGNORECASE):
            raise PublicImportError(
                "invalid_record_id", f"문헌 {index + 1}번 OpenAlex 저작물 ID 형식이 올바르지 않습니다"
            )
    if provider == "pubmed" and not re.fullmatch(r"[1-9]\d*", identifier):
        raise PublicImportError("invalid_record_id", f"문헌 {index + 1}번 PMID는 양의 정수여야 합니다")
    if provider == "arxiv":
        version = record.get("version")
        if isinstance(version, int) and type(version) is int and version > 0:
            version = str(version)
        if version not in (None, ""):
            if not isinstance(version, str) or not re.fullmatch(
                r"v?\d+", version.strip(), re.IGNORECASE
            ):
                raise PublicImportError(
                    "invalid_record_id", f"문헌 {index + 1}번 arXiv 판본 형식이 올바르지 않습니다"
                )
            version_number = version.strip().casefold().removeprefix("v")
            if int(version_number) < 1:
                raise PublicImportError(
                    "invalid_record_id", f"문헌 {index + 1}번 arXiv 판본 번호는 1 이상이어야 합니다"
                )
            found_version = re.search(r"v(\d+)$", identifier, re.IGNORECASE)
            if found_version and found_version.group(1) != version_number:
                raise PublicImportError(
                    "record_id_conflict", f"문헌 {index + 1}번 arXiv ID와 판본 필드가 다릅니다"
                )
            if not found_version:
                identifier += "v" + version.strip().casefold().removeprefix("v")
    return identifier.casefold()


def _published_date(value: Any, index: int) -> str:
    if value in (None, ""):
        return ""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}(?:-\d{2}(?:-\d{2})?)?", value):
        raise PublicImportError(
            "invalid_published_date", f"문헌 {index + 1}번 발행일은 연·월·일 형식이어야 합니다"
        )
    if int(value[:4]) == 0:
        raise PublicImportError(
            "invalid_published_date", f"문헌 {index + 1}번 발행 연도가 올바르지 않습니다"
        )
    if len(value) >= 7 and not 1 <= int(value[5:7]) <= 12:
        raise PublicImportError(
            "invalid_published_date", f"문헌 {index + 1}번 발행 월이 올바르지 않습니다"
        )
    if len(value) == 10:
        return _date(value, f"문헌 {index + 1}번 발행일")
    return value


def research_records(research_payload: Any) -> list[dict[str, Any]]:
    if isinstance(research_payload, list):
        records = research_payload
    elif (
        isinstance(research_payload, dict)
        and set(research_payload) == {"records"}
        and isinstance(research_payload["records"], list)
    ):
        records = research_payload["records"]
    else:
        raise PublicImportError(
            "invalid_research_file", "Kpick 문헌 파일은 JSON 배열 또는 records 배열 객체여야 합니다"
        )
    if not records or len(records) > MAX_IMPORTED_RECORDS:
        raise PublicImportError(
            "record_count", f"Kpick 문헌 파일은 1..{MAX_IMPORTED_RECORDS}건이어야 합니다"
        )
    return records


def _study_sources(research_payload: Any, summaries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    records = research_records(research_payload)
    if len(summaries) != len(records):
        raise PublicImportError("summary_count", "모든 문헌에 인덱스별 요약과 한계가 하나씩 필요합니다")
    by_index: dict[int, dict[str, Any]] = {}
    for summary in summaries:
        _obj(
            summary, {"recordIndex", "provider", "identifier", "date", "finding", "caveat"}, "문헌 요약"
        )
        index = summary["recordIndex"]
        if type(index) is not int or not 0 <= index < len(records) or index in by_index:
            raise PublicImportError(
                "summary_index", "문헌 요약의 recordIndex가 중복되었거나 범위를 벗어났습니다"
            )
        if not isinstance(summary["provider"], str) or not isinstance(summary["identifier"], str):
            raise PublicImportError(
                "summary_identity", f"문헌 {index + 1}번 요약에 제공처와 원문 식별자가 필요합니다"
            )
        by_index[index] = summary
    sources: list[dict[str, Any]] = []
    identities: set[str] = set()
    for index, raw_record in enumerate(records):
        record = _provider_record(raw_record, index)
        provider_identity = _provider_identity(record, index)
        summary = by_index[index]
        summary_provider = summary["provider"].strip().casefold()
        summary_identity = summary["identifier"].strip().casefold()
        if summary_provider != record["provider"] or summary_identity != provider_identity:
            raise PublicImportError(
                "summary_identity_mismatch",
                f"문헌 {index + 1}번 요약의 제공처·원문 식별자가 Kpick 레코드와 일치하지 않습니다",
            )
        identity = f"{record['provider']}|{provider_identity}"
        if identity in identities:
            raise PublicImportError(
                "duplicate_research_record",
                f"문헌 {index + 1}번은 같은 제공처 식별자가 앞 항목과 중복됩니다",
            )
        identities.add(identity)
        published = _published_date(record.get("published_date"), index)
        exact_date = _date(summary["date"], f"문헌 {index + 1}번 확인된 발행일", required=False)
        if published and len(published) == 10 and exact_date and exact_date != published:
            raise PublicImportError(
                "published_date_conflict",
                f"문헌 {index + 1}번 발행일이 서지정보와 수동 메타데이터에서 다릅니다",
            )
        if published and len(published) < 10 and exact_date and not exact_date.startswith(published):
            raise PublicImportError(
                "published_date_conflict", f"문헌 {index + 1}번 발행일이 원자료의 연·월과 맞지 않습니다"
            )
        source_date = exact_date or (published if len(published) == 10 else "")
        finding = _text(summary["finding"], f"문헌 {index + 1}번 요약")
        caveat = _text(summary["caveat"], f"문헌 {index + 1}번 한계")
        date_note = f"원자료 발행일 표기 · {published}" if published else "원자료 발행일 미제공"
        provider_note = f"서지 제공처 · {record['provider']} · 공개 식별 필드는 출처 ID로 축약 보관"
        sources.append(
            {
                "id": _source_id("public_study", identity),
                "name": record["title"],
                "locator": record["url"],
                "date": source_date,
                "kind": "study",
                "finding": f"{provider_note} · {date_note} · 수동 검토 요약 · {finding}",
                "caveat": caveat,
            }
        )
    return sources


def _case_sources(cases: Any) -> list[dict[str, Any]]:
    if not isinstance(cases, list) or len(cases) > MAX_IMPORTED_RECORDS:
        raise PublicImportError("case_count", f"사례 목록은 0..{MAX_IMPORTED_RECORDS}건이어야 합니다")
    result: list[dict[str, Any]] = []
    identities: set[str] = set()
    for index, case in enumerate(cases):
        _obj(case, {"name", "locator", "date", "finding", "caveat"}, "수동 사례")
        name = _text(case["name"], f"사례 {index + 1}번 이름")
        locator = _public_url(case["locator"], f"사례 {index + 1}번 출처 주소")
        date_value = _date(case["date"], f"사례 {index + 1}번 기준일", required=False)
        finding = _text(case["finding"], f"사례 {index + 1}번 요약")
        caveat = _text(case["caveat"], f"사례 {index + 1}번 한계")
        identity = f"{locator}|{date_value}|{name}"
        if identity in identities:
            raise PublicImportError(
                "duplicate_case", f"사례 {index + 1}번이 같은 출처·이름으로 중복됩니다"
            )
        identities.add(identity)
        result.append(
            {
                "id": _source_id("public_case", identity),
                "name": name,
                "locator": locator,
                "date": date_value,
                "kind": "case",
                "finding": finding,
                "caveat": caveat,
            }
        )
    return result


def _scope_check(project: dict[str, Any], scope: Any) -> None:
    _obj(
        scope, {"region", "dong", "date", "boundary", "denominator", "unit"}, "공공자료 범위 메타데이터"
    )
    fields = ("region", "dong", "date", "boundary", "denominator")
    for field in fields:
        _text(scope[field], f"공공자료 범위의 {field}")
        if project[field] != scope[field]:
            raise PublicImportError(
                "scope_mismatch", f"공공자료 범위의 {field}가 기존 프로젝트 기준과 다릅니다"
            )
    _date(scope["date"], "공공자료 범위 기준일")
    if scope["unit"] != "명":
        raise PublicImportError("unit_mismatch", "공공 집계 인원 단위는 명이어야 합니다")


def _aggregate_zones(
    payload: Any, aggregate: Any, project: dict[str, Any]
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    _obj(
        aggregate,
        {"recordsPath", "totalCountPath", "complete", "scope", "fields", "source"},
        "집계 자료 매핑",
    )
    if aggregate["complete"] is not True:
        raise PublicImportError(
            "incomplete_export", "응답 파일 전체 범위를 확인한 뒤 complete를 true로 지정해야 합니다"
        )
    _scope_check(project, aggregate["scope"])
    fields = aggregate["fields"]
    _obj(fields, {"region", "dong", "zone", "total", "unserved", "date", "unit"}, "집계 필드 매핑")
    for key, value in fields.items():
        _text(value, f"집계 필드 매핑 {key}", max_chars=256)
    source_meta = aggregate["source"]
    _obj(source_meta, {"name", "locator", "date", "finding", "caveat"}, "관측 자료 출처")
    source_date = _date(source_meta["date"], "관측 자료 기준일")
    if source_date != aggregate["scope"]["date"]:
        raise PublicImportError("source_date_mismatch", "관측 자료 기준일이 프로젝트 기준일과 다릅니다")
    source_locator = _public_url(source_meta["locator"], "관측 자료 출처 주소")
    source = {
        "id": _source_id("public_data", source_locator + "|" + source_date),
        "name": _text(source_meta["name"], "관측 자료명"),
        "locator": source_locator,
        "date": source_date,
        "kind": "data",
        "finding": _text(source_meta["finding"], "관측 자료 요약"),
        "caveat": _text(source_meta["caveat"], "관측 자료 한계"),
    }
    records_path = _text(aggregate["recordsPath"], "집계 행 경로", required=False, max_chars=256)
    raw_records = _lookup(payload, records_path, "집계 행", allow_root=True)
    if isinstance(raw_records, dict):
        records = [raw_records]
    elif isinstance(raw_records, list):
        records = raw_records
    else:
        raise PublicImportError("records_not_array", "매핑한 집계 행은 객체 또는 객체 배열이어야 합니다")
    if not records or len(records) > MAX_IMPORTED_RECORDS:
        raise PublicImportError("record_count", f"집계 응답은 1..{MAX_IMPORTED_RECORDS}건이어야 합니다")
    total_count_path = _text(
        aggregate["totalCountPath"], "전체 건수 경로", required=False, max_chars=256
    )
    if not total_count_path and isinstance(payload, dict):
        known_count_paths = _find_total_count_paths(payload)
        if len(known_count_paths) > 1:
            raise PublicImportError(
                "count_path_ambiguous", "totalCount가 여러 경로에 있어 전체 건수 경로를 명시해야 합니다"
            )
        if known_count_paths:
            total_count_path = known_count_paths[0]
    if total_count_path:
        total_count = _integer_or_missing(
            _lookup(payload, total_count_path, "전체 건수"), "응답 전체 건수"
        )
        if total_count is None or total_count != len(records):
            raise PublicImportError(
                "partial_export", "응답 전체 건수와 가져올 행 수가 달라 일부 페이지만 있을 수 있습니다"
            )

    zones: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise PublicImportError(
                "invalid_aggregate_record", f"집계 {index + 1}번 행이 객체가 아닙니다"
            )
        values = {
            key: _lookup(record, field_path, f"집계 {index + 1}번 {key}")
            for key, field_path in fields.items()
        }
        for key in ("region", "dong", "zone", "date", "unit"):
            if not isinstance(values[key], str):
                raise PublicImportError(
                    "invalid_aggregate_record", f"집계 {index + 1}번 {key} 값은 문자열이어야 합니다"
                )
        for key, project_key in (("region", "region"), ("dong", "dong")):
            if _norm(values[key]) != _norm(project[project_key]):
                raise PublicImportError(
                    "scope_mismatch", f"집계 {index + 1}번 행의 지역·행정동이 프로젝트와 다릅니다"
                )
        zone_name = _text(values["zone"], f"집계 {index + 1}번 구역명")
        zone_key = _norm(zone_name)
        if zone_key in seen_names:
            raise PublicImportError(
                "duplicate_zone", f"집계 {index + 1}번 구역명이 파일 안에서 중복됩니다"
            )
        seen_names.add(zone_key)
        raw_date = values["date"].strip()
        normalized_date = raw_date
        if re.fullmatch(r"\d{8}", raw_date):
            normalized_date = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}"
        normalized_date = _date(normalized_date, f"집계 {index + 1}번 기준일")
        if normalized_date != project["date"]:
            raise PublicImportError("scope_mismatch", f"집계 {index + 1}번 기준일이 프로젝트와 다릅니다")
        if values["unit"].strip() != aggregate["scope"]["unit"]:
            raise PublicImportError("unit_mismatch", f"집계 {index + 1}번 인원 단위가 명이 아닙니다")
        zone_id = _source_id("public_zone", zone_key)
        zones.append(
            {
                "id": zone_id,
                "name": zone_name,
                "total": _integer_or_missing(values["total"], f"집계 {index + 1}번 전체 분모"),
                "unserved": _integer_or_missing(values["unserved"], f"집계 {index + 1}번 미지원 인원"),
                "sourceId": source["id"],
                "date": normalized_date,
                "boundary": aggregate["scope"]["boundary"],
                "denominator": aggregate["scope"]["denominator"],
                "unit": "명",
            }
        )
    return source, zones


def _find_total_count_paths(payload: dict[str, Any]) -> list[str]:
    """응답 JSON 안의 명시적 totalCount 필드를 발견해 누락 우회를 막음"""
    found: list[str] = []
    stack: list[tuple[Any, str]] = [(payload, "")]
    while stack:
        current, prefix = stack.pop()
        if isinstance(current, dict):
            for key, child in current.items():
                path = f"{prefix}.{key}" if prefix else key
                if key.casefold() == "totalcount":
                    found.append(path)
                if isinstance(child, (dict, list)):
                    stack.append((child, path))
        elif isinstance(current, list):
            for index, child in enumerate(current):
                if isinstance(child, (dict, list)):
                    stack.append((child, f"{prefix}.{index}" if prefix else str(index)))
    return found


def _merge(
    project_raw: Any, metadata: Any, aggregate_payload: Any | None, research_payload: Any | None
) -> tuple[dict[str, Any], dict[str, int]]:
    project = validate_project(project_raw)
    if project["mode"] != "public":
        raise PublicImportError(
            "mode_mismatch", "공개 자료는 public 모드 프로젝트에만 가져올 수 있습니다"
        )
    _obj(metadata, {"schema", "aggregate", "researchSummaries", "cases"}, "가져오기 메타데이터")
    if type(metadata["schema"]) is not int or metadata["schema"] != 1:
        raise PublicImportError("invalid_metadata", "가져오기 메타데이터 schema는 정수 1이어야 합니다")
    if not isinstance(metadata["researchSummaries"], list) or not isinstance(metadata["cases"], list):
        raise PublicImportError("invalid_metadata", "문헌 요약과 수동 사례는 배열이어야 합니다")
    aggregate_meta = metadata["aggregate"]
    if (aggregate_payload is None) != (aggregate_meta is None):
        raise PublicImportError(
            "aggregate_pair_required", "집계 파일과 집계 매핑 메타데이터를 함께 지정해야 합니다"
        )
    if (research_payload is None) != (len(metadata["researchSummaries"]) == 0):
        raise PublicImportError(
            "research_pair_required", "문헌 파일과 문헌 요약 메타데이터를 함께 지정해야 합니다"
        )
    if aggregate_payload is None and research_payload is None and not metadata["cases"]:
        raise PublicImportError("empty_import", "집계 자료, 문헌 또는 수동 사례 중 하나가 필요합니다")

    additions: list[dict[str, Any]] = []
    zones: list[dict[str, Any]] = []
    if aggregate_payload is not None:
        aggregate_source, zones = _aggregate_zones(aggregate_payload, aggregate_meta, project)
        additions.append(aggregate_source)
    if research_payload is not None:
        additions.extend(_study_sources(research_payload, metadata["researchSummaries"]))
    elif metadata["researchSummaries"]:
        raise PublicImportError("research_pair_required", "문헌 요약은 문헌 파일과 함께 지정해야 합니다")
    additions.extend(_case_sources(metadata["cases"]))

    existing_source_ids = {source["id"] for source in project["sources"]}
    imported_ids: set[str] = set()
    for source in additions:
        if source["id"] in existing_source_ids or source["id"] in imported_ids:
            raise PublicImportError(
                "source_collision",
                "가져올 출처 식별자가 기존 프로젝트 또는 다른 가져오기 항목과 겹칩니다",
            )
        imported_ids.add(source["id"])
    if len(project["sources"]) + len(additions) > MAX_IMPORTED_RECORDS:
        raise PublicImportError(
            "source_limit", f"기존 자료를 포함해 출처는 {MAX_IMPORTED_RECORDS}개까지 허용됩니다"
        )

    existing_zone_keys = {_norm(zone["name"]) for zone in project["zones"]}
    for zone in zones:
        if _norm(zone["name"]) in existing_zone_keys or any(
            zone["id"] == item["id"] for item in project["zones"]
        ):
            raise PublicImportError(
                "zone_collision",
                "가져올 구역명이 기존 프로젝트와 겹칩니다. 기존 연결은 바꾸지 않았습니다",
            )
        existing_zone_keys.add(_norm(zone["name"]))
    if len(project["zones"]) + len(zones) > MAX_IMPORTED_RECORDS:
        raise PublicImportError(
            "zone_limit", f"기존 구역을 포함해 구역은 {MAX_IMPORTED_RECORDS}개까지 허용됩니다"
        )

    merged = copy.deepcopy(project)
    merged["sources"].extend(additions)
    merged["zones"].extend(zones)
    if zones:
        new_ids = {zone["id"] for zone in zones}
        for option in merged["options"]:
            for zone_id in new_ids:
                option["reach"][zone_id] = None
    validate_project(merged)
    analysis = evaluate_project(merged)
    counts = {
        "sourcesAdded": len(additions),
        "zonesAdded": len(zones),
        "issues": len(analysis["issues"]),
    }
    return merged, counts


def _write_new(path: Path, project: dict[str, Any]) -> None:
    output = path.absolute()
    if output.exists() or output.is_symlink():
        raise PublicImportError(
            "output_exists", "출력 파일이 이미 있습니다. 기존 파일은 덮어쓰지 않았습니다"
        )
    if not output.parent.exists() or not output.parent.is_dir():
        raise PublicImportError("output_directory_missing", "출력 폴더가 없습니다")
    payload = (json.dumps(project, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    save_wrapper = json.dumps(
        {"project": project, "revision": MAX_SAFE_REVISION},
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    if len(payload) > MAX_OUTPUT_BYTES or len(save_wrapper) > MAX_OUTPUT_BYTES:
        raise PublicImportError(
            "output_too_large",
            f"결과 JSON과 최대 revision 저장 래퍼는 각각 {MAX_OUTPUT_BYTES}바이트 이하여야 합니다",
        )
    temporary: str | None = None
    try:
        descriptor, temporary = tempfile.mkstemp(
            prefix=".ksolve-import-", suffix=".tmp", dir=output.parent
        )
        with os.fdopen(descriptor, "wb") as file:
            file.write(payload)
            file.flush()
            os.fsync(file.fileno())
        os.link(temporary, output)
        os.unlink(temporary)
        temporary = None
    except FileExistsError as error:
        raise PublicImportError(
            "output_exists", "출력 파일이 이미 있습니다. 기존 파일은 덮어쓰지 않았습니다"
        ) from error
    except OSError as error:
        raise PublicImportError(
            "write_failed", "검토용 JSON을 원자적으로 저장하지 못했습니다"
        ) from error
    finally:
        if temporary is not None:
            try:
                os.unlink(temporary)
            except OSError:
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="로컬 공개 JSON을 별도 Ksolve 검토 초안으로 가져옴")
    parser.add_argument("--project", required=True, type=Path, help="기존 Ksolve v1 Project JSON")
    parser.add_argument("--metadata", required=True, type=Path, help="명시적 범위·필드 매핑·요약 JSON")
    parser.add_argument("--aggregate", type=Path, help="다운로드해 둔 공개 집계 JSON")
    parser.add_argument("--research", type=Path, help="Kpick 공개 문헌 JSON")
    parser.add_argument("--output", required=True, type=Path, help="새 검토용 Project JSON 경로")
    args = parser.parse_args(argv)
    try:
        inputs = [args.project, args.metadata]
        if args.aggregate:
            inputs.append(args.aggregate)
        if args.research:
            inputs.append(args.research)
        output_path = args.output.absolute()
        collision_path = args.output.resolve(strict=False)
        resolved_inputs = {path.resolve(strict=True) for path in inputs}
        if output_path.exists() or output_path.is_symlink():
            raise PublicImportError(
                "output_exists", "출력 파일이 이미 있습니다. 기존 파일은 덮어쓰지 않았습니다"
            )
        if collision_path in resolved_inputs:
            raise PublicImportError("path_collision", "출력 파일 경로가 입력 파일과 같습니다")
        project = _read_json(args.project, "기존 프로젝트")
        metadata = _read_json(args.metadata, "가져오기 메타데이터")
        aggregate = _read_json(args.aggregate, "공개 집계") if args.aggregate else None
        research = _read_json(args.research, "Kpick 문헌") if args.research else None
        merged, counts = _merge(project, metadata, aggregate, research)
        _write_new(output_path, merged)
        sys.stdout.write(
            json.dumps(
                {"created": True, "output": str(output_path), **counts},
                ensure_ascii=False,
                separators=(",", ":"),
            )
            + "\n"
        )
        return 0
    except InputError as error:
        output = {"error": {"code": error.code, "message": error.message}}
        sys.stdout.write(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n")
        return 2
    except PublicImportError as error:
        output = {"error": {"code": error.code, "message": error.message}}
        sys.stdout.write(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n")
        return 2
    except OSError:
        output = {
            "error": {"code": "input_unavailable", "message": "입력 경로를 열거나 확인할 수 없습니다"}
        }
        sys.stdout.write(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
