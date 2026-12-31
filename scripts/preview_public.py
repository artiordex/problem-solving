# 파일명: preview_public.py
# 경로: scripts/preview_public.py
# 목적: 편집자가 선택한 공개 집계 또는 서지 파일에서 검토용 구역과 근거를 구성하고 원본을 저장하지 않음
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import import_public as public
from import_public import InputError, PublicImportError


def bibliography(payload):
    papers = []
    seen = set()
    for index, row in enumerate(public.research_records(payload)):
        record = public._provider_record(row, index)
        provider = record["provider"]
        identifier = public._provider_identity(record, index)
        identity = public._source_id("public_study", f"{provider}|{identifier}")
        if identity in seen:
            raise PublicImportError(
                "duplicate_research_record", "문헌 식별자가 중복됩니다. 원본 레코드를 확인하세요"
            )
        seen.add(identity)
        papers.append(
            {
                "id": identity,
                "provider": provider,
                "title": record["title"],
                "locator": record["url"],
                "date": public._published_date(record.get("published_date"), index),
            }
        )
    return papers


def prepare(request):
    action = request.get("action") if isinstance(request, dict) else None
    if action not in ("catalog", "study", "aggregate"):
        raise PublicImportError("invalid_action", "집계 또는 문헌을 선택하세요")
    fields = {"action", "text"}
    if action != "catalog":
        fields.update({"project", "details"})
    public._obj(request, fields, "공개 파일 검토")
    if not isinstance(request["text"], str):
        raise PublicImportError("invalid_input", "공개 JSON 파일이 필요합니다")
    payload = public.decode_json(request["text"].encode("utf-8"), "공개 입력")
    if action == "catalog":
        return {"papers": bibliography(payload)}
    project = request["project"]
    details = request["details"]
    meta = {"schema": 1, "researchSummaries": [], "aggregate": None, "cases": []}
    if action == "study":
        public._obj(details, {"id", "date", "finding", "caveat"}, "문헌 검토")
        papers = bibliography(payload)
        index = next((n for n, item in enumerate(papers) if item["id"] == details["id"]), None)
        if index is None:
            raise PublicImportError(
                "unknown_paper", "선택한 문헌이 파일과 다릅니다. 목록을 다시 확인하세요"
            )
        row = public.research_records(payload)[index]
        item = public._provider_record(row, index)
        meta["researchSummaries"] = [
            {
                "recordIndex": 0,
                "provider": item["provider"],
                "identifier": public._provider_identity(item, index),
                **{key: details[key] for key in ("date", "finding", "caveat")},
            }
        ]
        merged, counts = public._merge(project, meta, None, [row])
    else:
        meta["aggregate"] = details
        merged, counts = public._merge(project, meta, payload, None)
    compact = json.dumps(
        {"project": merged, "revision": public.MAX_SAFE_REVISION},
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    if len(compact.encode("utf-8")) > public.MAX_OUTPUT_BYTES:
        raise PublicImportError(
            "output_too_large", "결과가 저장 가능한 크기를 넘습니다. 자료 범위를 줄여 주세요"
        )
    return {"project": merged, "counts": counts}


def main():
    try:
        raw = sys.stdin.buffer.read(public.MAX_OUTPUT_BYTES + 1)
        if len(raw) > public.MAX_OUTPUT_BYTES:
            raise PublicImportError(
                "input_too_large", "공개 파일 검토는 요청 전체가 256 KiB 이하여야 합니다"
            )
        request = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=public._reject_duplicate_keys,
            parse_constant=public._reject_constant,
        )
        if isinstance(request, dict) and public._has_pii(request.get("details", {})):
            raise PublicImportError("pii_blocked", "개인 식별 정보를 제거해 주세요")
        print(json.dumps(prepare(request), ensure_ascii=False, allow_nan=False, separators=(",", ":")))
        return 0
    except (InputError, PublicImportError) as exc:
        error = {"code": exc.code, "message": exc.message}
    except (ValueError, TypeError, RecursionError):
        error = {"code": "invalid_input", "message": "입력 항목과 UTF-8 JSON 형식을 확인하세요"}
    print(json.dumps({"error": error}, ensure_ascii=False))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
