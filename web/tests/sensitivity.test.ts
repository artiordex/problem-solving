/*
 * 파일명: sensitivity.test.ts
 * 경로: web/tests/sensitivity.test.ts
 * 목적: 달성률 경계·구역별 내림·비용 올림·판정 보류를 독립 예시와 전수 대조함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sensitivity } from '../src/sensitivity.ts'
import type { Project, Analysis, Result } from '../src/model.ts'

function sample() {
  const p: Project = JSON.parse(
    readFileSync(new URL('../../fixtures/demo.json', import.meta.url), 'utf8'),
  )
  const a: Analysis = {
    baseline: { total: 4250, unserved: 325, rate: 7.6 },
    ready: true,
    issues: [],
    options: p.options.map((o, i): Result => ({
      id: o.id,
      reached: [125, 145, 190][i],
      affordable: true,
      verified: true,
      zones: [],
      remaining: null,
      equity: null,
    })),
  }
  return { p, a }
}
test('달성률 77%에서는 비교안 아래로 떨어지고 78%부터 총해소 인원이 앞섬', () => {
  const { p, a } = sample()
  const run = (v: number) => sensitivity(p, a, 'shade_pods', 'mobile_shade', v, 0)!
  assert.equal(run(100).headroom, 100)
  assert.equal(run(100).equity, 44.4)
  assert.equal(run(77).reached, 144)
  assert.equal(run(77).difference, -1)
  assert.equal(run(78).difference, 2)
  assert.equal(run(78).threshold, 78)
  assert.equal(run(0).remaining, 325)
})
test('비용과 구역별 인원은 보수적으로 처리하고 계산 뒤 연구를 그대로 둠', () => {
  const { p, a } = sample()
  p.options[2].cost = 2001
  const before = structuredClone({ p, a })
  const s = sensitivity(p, a, 'shade_pods', 'mobile_shade', 75, 5)!
  assert.equal(s.reached, 141)
  assert.equal(s.cost, 2102)
  assert.equal(s.headroom, -2)
  assert.deepEqual({ p, a }, before)
})
test('역전 불가·0 기준·입력 보류·과대 가정의 결과를 구분함', () => {
  const { p, a } = sample()
  const run = () => sensitivity(p, a, 'extend_hours', 'shade_pods', 100, 0)
  assert.equal(run()!.threshold, null)
  a.options[2].reached = 0
  assert.equal(run()!.threshold, 0)
  assert.equal(sensitivity(p, a, 'extend_hours', 'shade_pods', 101, 0), null)
  assert.equal(sensitivity(p, a, 'extend_hours', 'shade_pods', 70, -1), null)
  a.options[0].verified = false
  assert.equal(run(), null)
  a.options[0].verified = true
  p.options[0].reach.coast = null
  assert.equal(run(), null)
})
test('0명에서 200명까지 인원별 최소 달성률이 모든 정수 백분율을 열거한 결과와 일치함', () => {
  const { p, a } = sample()
  for (let target = 0; target <= 200; target++) {
    a.options[1].reached = target
    const scenario = sensitivity(p, a, 'shade_pods', 'mobile_shade', 100, 0)!
    const expected = Array.from({ length: 101 }, (_, i) => i).find(
      (r) => [40, 50, 45, 55].reduce((sum, n) => sum + Math.trunc((n * r) / 100), 0) >= target,
    )
    assert.equal(scenario.threshold, expected ?? null)
  }
})
