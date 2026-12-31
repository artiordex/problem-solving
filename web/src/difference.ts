/*
 * 파일명: difference.ts
 * 경로: web/src/difference.ts
 * 목적: 검증된 두 대안의 비용과 구역별 해소 인원 차이를 비교해 총량에 가려진 감소 구역을 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { fmt } from './model.ts'
import type { Analysis, Project } from './model.ts'

export function difference(p: Project, a: Analysis, focusId: string, otherId: string) {
  if (focusId === otherId || a.baseline.unserved == null) return null
  const focus = p.options.find((o) => o.id === focusId)
  const other = p.options.find((o) => o.id === otherId)
  const first = a.options.find((o) => o.id === focusId)
  const second = a.options.find((o) => o.id === otherId)
  if (
    !first?.verified ||
    !second?.verified ||
    focus?.cost == null ||
    other?.cost == null ||
    first.reached == null ||
    second.reached == null ||
    !p.period.trim() ||
    focus.period.trim() !== p.period.trim() ||
    other.period.trim() !== p.period.trim()
  )
    return null
  // 순서가 바뀌어도 서로 다른 구역을 비교하지 않도록 ID로 대응함
  const left = new Map(first.zones.map((z) => [z.id, z.reached]))
  const right = new Map(second.zones.map((z) => [z.id, z.reached]))
  const zones: { name: string; id: string; first: number; second: number; change: number }[] = []
  for (const z of p.zones) {
    const f = left.get(z.id)
    const s = right.get(z.id)
    if (f == null || s == null) return null
    zones.push({ id: z.id, name: z.name, first: f, second: s, change: f - s })
  }
  const losses = zones.filter((z) => z.change < 0).sort((l, r) => l.change - r.change)
  const equity =
    first.equity == null || second.equity == null
      ? null
      : (Math.round(first.equity * 10) - Math.round(second.equity * 10)) / 10
  return { zones, losses, cost: focus.cost - other.cost, reached: first.reached - second.reached, equity }
}

export const delta = (n: number | null, suffix: string) =>
  (n != null && n > 0 ? '+' : '') + fmt(n, suffix)
export function lossSummary(losses: { name: string; change: number }[]) {
  if (!losses.length) return '예상 해소 인원이 줄어드는 구역 없음'
  const names = losses
    .slice(0, 3)
    .map((z) => z.name + ' ' + delta(z.change, '명'))
    .join(', ')
  return (
    '예상 해소 인원이 줄어드는 구역 · ' +
    names +
    (losses.length > 3 ? ' 외 ' + (losses.length - 3) + '곳' : '')
  )
}
