/*
 * 파일명: sourceLabels.test.ts
 * 경로: web/tests/sourceLabels.test.ts
 * 목적: 동명 출처를 Kdoc과 같은 목록 번호와 원문 위치로 식별함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { sourceChoiceLabel, sourceDetails, sourceName, sourcePosition } from '../src/model.ts'
import type { Project, Source } from '../src/model.ts'

const project = (): Project => {
  const value = JSON.parse(
    readFileSync(new URL('../../fixtures/demo.json', import.meta.url), 'utf8'),
  ) as Project
  const source = (id: string, kind: Source['kind'], date: string, locator: string): Source => ({
    id,
    kind,
    name: '동일한 공개 문헌',
    date,
    locator,
    finding: '합성 검토용 근거',
    caveat: '합성 자료의 한계',
  })
  value.sources = [
    source('same_first', 'study', '2026-01-03', 'https://example.org/paper-first'),
    source('same_second', 'study', '2026-01-03', 'https://example.org/paper-second'),
    source('different_date', 'study', '2026-01-04', 'https://example.org/paper-date'),
    source('different_kind', 'case', '2026-01-03', 'https://example.org/case'),
  ]
  return value
}

test('출처 연결 표시는 Kdoc과 같은 전체 목록 순번을 붙임', () => {
  const value = project()
  assert.equal(sourcePosition(value, 'same_first'), 1)
  assert.equal(sourcePosition(value, 'same_second'), 2)
  assert.equal(sourceName(value, 'same_first'), '[1] 동일한 공개 문헌')
  assert.equal(sourceName(value, 'same_second'), '[2] 동일한 공개 문헌')
  assert.equal(sourceName(value, 'missing_source'), '근거 미연결')
})

test('선택창은 같은 유형·제목·날짜일 때만 원문 위치를 덧붙임', () => {
  const value = project()
  const first = sourceChoiceLabel(value, 'same_first')
  const second = sourceChoiceLabel(value, 'same_second')
  assert.ok(first.includes('[1] 동일한 공개 문헌'))
  assert.ok(first.endsWith('https://example.org/paper-first'))
  assert.ok(second.includes('[2] 동일한 공개 문헌'))
  assert.ok(second.endsWith('https://example.org/paper-second'))
  assert.ok(!sourceChoiceLabel(value, 'different_date').includes('https://'))
  assert.ok(!sourceChoiceLabel(value, 'different_kind').includes('https://'))
})

test('근거 세부 정보는 번호·유형·날짜·원문 위치를 함께 표시함', () => {
  const value = project()
  const details = sourceDetails(value, 'same_second')
  assert.equal(
    details,
    '[2] 동일한 공개 문헌 · 연구 문헌 · 2026-01-03 · https://example.org/paper-second',
  )
  assert.equal(sourceDetails(value, 'missing_source'), '근거 미연결')
})
