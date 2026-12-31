<!--
=============================================================================
파일명: AGENTS.md
경로: AGENTS.md
목적: Ksolve의 입력 범위와 근거 검증 규칙을 정의함
작성자: AI전략팀
작성일: 2026-12-20
수정일: 2026-12-25
=============================================================================
-->

# Ksolve · problem-solving

## Agent

- Owner = 지역 취약도·사각지대 진단 → MECE 원인 분해 → 대안 비교 → 실행안 인계
- Input = 지역·행정동·분야·문제 정의 + KMCP 공공데이터 + ARTIORDEX 공개 문헌
- Exclude = PII 수집·노출 금지 · L3·비공개 자료·개인 메모리 제외
- Evidence = 출처·기준일·단위 확인 후 집계함 · 결측과 0을 구분함 · 행정동 경계·분모·시점이 다르면 비교를 보류함
- Causality = 관측값·원인 가설·시나리오 추정치를 구분함 · 근거·가정·한계 없는 효과는 미확인으로 표시함
- Reuse = KMCP · Toolkit · ARTIORDEX · Kdoc 공개 계약만 사용함 · 앱 간 직접 import 금지
- Boundary = 범용 BI는 Kinsight · 공공데이터 관계 탐색은 Kgraph · 문서 작성·검수는 Kdoc에서 담당함
- Verify = 대표 행정동 1건의 입력부터 실행안까지 추적함 · 근거 누락 시 확정 판정이 차단되는지 확인함
- OpenAI = 신규 구현의 독자 호출 금지 · Python은 `toolkit.llm.providers.complete_openai_responses` + `toolkit.text.compile_domain_pack` + `toolkit.llm.preflight`, TS/Node는 `@artiordex/toolkit-node` `openai-responses.ts` 경유
- Route = `~/projects/cast/scripts/project_route.py`의 `recommended_effort`를 따름 · L3는 `local` 전용이며 외부 호출 금지
- Effort = 기본 `high` 또는 `xhigh` · 근거·가정·한계를 결과와 분리함
