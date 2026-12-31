/*
 * 파일명: sensitivity.ts
 * 경로: web/src/sensitivity.ts
 * 목적: 가정 달성률과 비용 상승에 따른 예산 여유·잔여 인원 및 비교안에 필요한 최소 달성률을 산정함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import type { Project, Analysis } from './model.ts'

function percentage(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 100
}

// 구역마다 일부 인원을 지원할 수 없으므로 해소 인원은 내림, 만 원 단위 비용은 올림함
export function sensitivity(
  p: Project,
  a: Analysis,
  focus: string,
  other: string,
  realized: number,
  increase: number,
) {
  if (
    focus === other ||
    !percentage(realized) ||
    !percentage(increase) ||
    p.budget == null ||
    a.baseline.unserved == null
  )
    return null
  const trial = p.options.find((o) => o.id === focus)
  const result = a.options.find((o) => o.id === focus)
  const comparison = a.options.find((o) => o.id === other)
  if (
    !result?.verified ||
    !comparison?.verified ||
    comparison.reached == null ||
    trial?.cost == null ||
    !p.zones.length
  )
    return null
  const counts: number[] = []
  let reached = 0
  let equity: number | null = null
  for (const zone of p.zones) {
    const base = zone.unserved
    const goal = trial.reach[zone.id]
    if (base == null || goal == null || goal < 0 || goal > base) return null
    counts.push(goal)
    const actual = Math.floor((goal * realized) / 100)
    reached += actual
    if (base > 0) {
      const rate = Math.floor((actual * 2000 + base) / (base * 2)) / 10
      equity = equity === null ? rate : Math.min(rate, equity)
    }
  }
  const cost = Math.ceil((trial.cost * (100 + increase)) / 100)
  const target = comparison.reached
  const total = (rate: number) => counts.reduce((s, count) => s + Math.floor((count * rate) / 100), 0)
  // 정수 백분율에서 비교안의 예상 해소 인원 이상이 되는 최초 지점임
  let low = 0,
    high = 101
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (total(mid) >= target) high = mid
    else low = mid + 1
  }
  return {
    cost,
    headroom: p.budget - cost,
    reached,
    remaining: a.baseline.unserved - reached,
    equity,
    difference: reached - target,
    threshold: low <= 100 ? low : null,
    comparableBudget: comparison.affordable,
  }
}

export function thresholdText(threshold: number | null) {
  return threshold == null
    ? '기존 예상치의 100%를 달성해도 비교안의 총해소 인원에 미치지 못함'
    : '비교안 이상의 총해소 인원에 필요한 최소 달성률 ' + threshold + '%'
}
