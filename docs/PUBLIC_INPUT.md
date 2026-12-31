<!--
파일명: PUBLIC_INPUT.md
경로: docs/PUBLIC_INPUT.md
목적: 공개 집계와 연구 레코드를 로컬에서 검토하고 새 연구 초안으로 가져오는 경로를 설명함
작성자: AI전략팀
작성일: 2026-12-27
수정일: 2026-12-27
-->

# 공개자료 로컬 가져오기

## Agent

- 범위 = 사용자가 확인한 공개 집계 JSON · 공개 연구자료 목록 · 공개 사례 메타데이터
- 진입 = [화면](../web/src/PublicInput.tsx) · [미리보기](../scripts/preview_public.py) · [파일 변환](../scripts/import_public.py)
- 계약 = KMCP `data_go_catalog.query_public_records`는 응답 필드가 제공기관마다 다를 수 있어 집계 경로를 지정함 · [Kpick 공개 문헌 레코드](../../web-pick/docs/research-records.md)는 제공처와 원문 식별자를 대조함
- 경계 = 파일만 처리함 · 외부 검색·원문 열기·크롤링·다른 앱의 코드 호출은 수행하지 않음 · 개인 정보·비공개 자료·L3·개인 메모리는 파일에 포함하지 않음

## Human

### 화면에서 한 건씩 검토

1. 편집자로 **새 연구**에서 공개자료를 선택함 · 관측 기준일, 행정동 경계, 분모를 먼저 정함
2. **근거와 사례 → 공개 파일 검토**에서 UTF-8 JSON을 엶 · 파일과 연구와 요청을 합쳐 256 KiB 이내로 제한함
3. 집계는 행 경로와 전체 건수 경로, 지역·행정동·구역·대상 인원·미지원 인원·기준일·단위 필드를 지정함 · 모든 페이지가 들어 있고 관측 기준이 일치하는지 확인함
4. 문헌은 자료 한 건을 선택하고 원문에 근거해 확인한 내용과 한계를 직접 적음 · 발행 연도만 있는 경우 날짜를 추정하지 않음
5. **추가 내용 확인**에서 출처, 구역 수, 확인할 항목을 살펴본 뒤 적용함 · 변경을 저장해야 버전으로 남음 · 추가 구역의 기존 대안별 추정은 미입력 상태로 남음

화면의 한 요청보다 큰 파일은 아래 도구로 로컬에서 변환한 뒤 결과를 **JSON 가져오기**로 확인함

### 제공처별 검증

- 집계 경로는 마침표로 필드를 구분함 · 최상위 배열은 빈 경로를 사용함 · [실행 가능한 매핑 예제](../fixtures/sources/import_metadata.example.json)의 `aggregate`를 참고함
- `scope`의 지역·행정동·기준일·경계·분모와 출처의 기준일을 기존 연구와 대조함 · 단위는 명이며 행별 구역명은 고유해야 함 · 인원은 0 이상 정수 또는 결측인 `null`을 사용함
- `totalCount`가 하나면 자동으로 찾고 여러 개면 `totalCountPath`로 지정함 · 4건 중 3건만 있는 응답 등은 보류함 · 전체 건수 정보가 없는 배열은 사용자가 직접 확인한 경우에만 `complete`를 `true`로 설정함
- 문헌은 배열 또는 `{"records":[…]}` 형식을 지원함 · `recordIndex`는 0부터 시작함 · `researchSummaries`의 `provider`와 `identifier`가 원자료와 일치해야 함
- `arxiv`는 ID와 판본을 결합함 · `crossref`는 DOI 접두어를 제거하고 소문자로 통일함 · `kipris_plus`는 `jurisdiction|document_number|kind_code|application_number` 순서이며 마지막 값은 생략 가능함 · `openalex`, `kci`, `riss`, `pubmed`는 제공처별 ID를 사용함
- 발행일 전체가 확인된 경우에만 `YYYY-MM-DD`를 입력함 · 부분 날짜는 연·월을 보존하며 정확한 발행일을 독립적으로 확인한 경우에만 보완함 · 수정일은 발행일로 사용하지 않음
- 다른 문헌의 제목과 날짜가 같아도 연구 내 자료 번호와 원문 위치로 구분함 · 번호는 해당 버전의 자료 순서임

### 명령줄에서 일괄 변환

프로젝트 루트에서 다음과 같이 실행함 · 제공된 파일은 형식과 보류 동작을 확인하기 위한 합성 예제이며 실제 출처나 효과의 근거로 사용할 수 없음

```bash
inputs=fixtures/sources
destination=$(mktemp -d)
python3 -I scripts/import_public.py \
  --project "$inputs/public_project.example.json" \
  --metadata "$inputs/import_metadata.example.json" \
  --aggregate "$inputs/data_go_response.example.json" \
  --research "$inputs/kpick_research.example.json" \
  --output "$destination/review-draft.json"
```

예제는 출처 5건, 구역 3건을 추가하고 확인 항목 12건을 남김 · 기존 파일을 덮어쓰지 않음

| 입력 | 계약 |
| --- | --- |
| `--project` | `public` 모드 Ksolve v1 Project JSON |
| `--metadata` | `schema` 1, `aggregate`, `researchSummaries`, `cases` 네 필드 |
| `--aggregate` | 생략하면 메타데이터의 `aggregate`를 `null`로 둠 |
| `--research` | 생략하면 `researchSummaries`를 빈 배열로 둠 |
| `--output` | 존재하지 않는 새 파일 경로 · 검토용 Project 사본을 생성함 |

입력 파일은 각각 UTF-8 2,000,000바이트까지 허용함 · 결합 결과와 최대 버전 번호를 포함한 저장 요청은 각각 256 KiB 이내여야 함
심볼릭 링크 입력, 중복 JSON 키, 중복 자료·구역, 불완전한 응답을 거부함 · 오류 시 종료 코드 2를 반환함
일부 식별자나 민감한 주소를 거부해도 원문의 공개 여부, 인용 권한, 수치의 정확성까지 확인할 수는 없음
