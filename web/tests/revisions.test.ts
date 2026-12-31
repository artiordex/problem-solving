/*
 * 파일명: revisions.test.ts
 * 경로: web/tests/revisions.test.ts
 * 목적: 복원 미리보기의 누락·0·항목 순서·원자료 변경과 참조 연결을 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Project } from '../src/model.ts'
import { changedFields } from '../src/revisions.ts'
const p: Project = JSON.parse(readFileSync(new URL('../../fixtures/demo.json', import.meta.url), 'utf8'))

test('같은 입력과 단순 순서 변경은 자료 삭제나 신규 등록으로 표시하지 않음', () => {
  const copy = structuredClone(p)
  assert.deepEqual(changedFields(p, copy), [])
  copy.zones.reverse()
  const changes = changedFields(p, copy)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].rows[0].label, '표시 순서')
})
test('미지원 0, 미입력, 구역 삭제를 따로 표시함', () => {
  const source = structuredClone(p)
  source.zones[0].unserved = 0
  source.options[0].reach.coast = 0
  const next = structuredClone(source)
  next.zones[0].unserved = null
  next.options[0].reach.coast = null
  next.zones.pop()
  delete next.options[0].reach.hill
  const changes = changedFields(source, next).flatMap((d) => d.rows)
  assert.equal(changes.filter((row) => row.before === '0명' && row.after === '미입력').length, 2)
  assert.equal(changes.filter((row) => row.after === '구역 없음').length, 1)
  assert.equal(changes.filter((row) => row.after === '없음').length, 1)
})
test('행 식별자로 연결한 문헌과 선택 근거 변화를 찾음', () => {
  const next = structuredClone(p)
  next.sources[2].caveat = '선택한 지역에 적용 가능한지 미확인'
  next.causes[0].sourceId = next.sources[2].id
  next.decision.reason = '변경된 근거를 재검토함'
  const d = changedFields(p, next)
  assert.equal(d.length, 3)
  assert.equal(d[0].rows[0].after, next.sources[2].caveat)
  assert.equal(d[1].rows[0].before, '[2] ' + p.sources[1].name)
  assert.equal(d[1].rows[0].after, '[3] ' + next.sources[2].name)
  assert.equal(d[2].rows[0].after, next.decision.reason)
})
