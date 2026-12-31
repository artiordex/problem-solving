/*
 * 파일명: scenario_matrix.mts
 * 경로: tests/scenario_matrix.mts
 * 목적: 동일한 서버 응답을 웹 인계 로직으로 렌더링하고 민감도 교차 검증과 손상된 수치의 차단을 검사함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { renderHandoff } from '../web/src/handoff.ts'
import { HandoffError } from '../web/src/handoffChecks.ts'
import { sensitivity } from '../web/src/sensitivity.ts'
import type { Saved } from '../web/src/model.ts'

let count = 0
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const {
    record,
    realized,
    increase,
    expected,
  }: {
    record: Saved
    realized: number
    increase: number
    expected: unknown
  } = JSON.parse(line)
  const { project, analysis } = record
  const md = renderHandoff(record)
  assert.ok(md.includes('합성 예제'))
  assert.ok(md.includes('채택안 · 가상 실험안 0'))
  assert.deepEqual(sensitivity(project, analysis, 'trial0', 'trial1', realized, increase), expected)
  const result = analysis.options[0]
  assert.ok(result.reached != null)
  result.reached++
  assert.throws(() => renderHandoff(record), HandoffError)
  count++
}
console.log(count)
