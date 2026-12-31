/*
 * 파일명: handoffChecks.ts
 * 경로: web/src/handoffChecks.ts
 * 목적: Kdoc 인계 전 확정본의 근거·비용·구역별 산출값 일치 여부 및 부품 한도를 검토함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import type { Project, Saved } from './model.ts'

export class HandoffError extends Error {}

// Kdoc 공개 조립 계약의 최대 표 행은 머리행을 포함함
export const limits = { rows: 2000, columns: 64, cells: 40000, text: 1000000, bytes: 4 * 1024 * 1024 }

function check(ok: unknown): asserts ok {
  if (!ok)
    throw new HandoffError(
      '실행안의 근거 또는 구역별 추정치와 저장된 분석이 일치하지 않습니다. 최신본을 확인하고 다시 확정해 주세요',
    )
}

const present = (s: unknown) => typeof s === 'string' && !!s.trim()
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
// 모든 입력은 9자리 이내이고 100구역 합계의 2,000배도 안전한 정수 범위임
const rate = (n: number, d: number) => (d === 0 ? null : Math.floor((n * 2000 + d) / (d * 2)) / 10)

export function checkHandoff(record: Saved) {
  const { project: p, analysis: a } = record
  const d = p.decision
  check(record.status === 'confirmed' && a.ready && !a.issues.some((i) => i.blocking))
  check(
    [
      p.title,
      p.region,
      p.field,
      p.dong,
      p.date,
      p.boundary,
      p.period,
      p.denominator,
      p.problem,
      ...Object.values(d),
    ].every(present),
  )
  check(
    p.zones.length > 0 &&
      p.causes.length > 0 &&
      p.options.length >= 2 &&
      a.options.length === p.options.length,
  )
  check(count(p.budget))
  const sources = new Map(p.sources.map((s) => [s.id, s]))
  check(sources.size === p.sources.length)
  for (const s of p.sources) check([s.name, s.date, s.finding, s.locator, s.caveat].every(present))
  for (const c of p.causes) {
    check(present(c.text) && present(c.group))
    check(c.sourceId ? sources.has(c.sourceId) : present(c.question))
  }

  let total = 0,
    unserved = 0
  check(new Set(p.zones.map((z) => z.id)).size === p.zones.length)
  for (const z of p.zones) {
    const data = sources.get(z.sourceId)
    check(data?.kind === 'data' && data.date === p.date)
    check(
      z.boundary === p.boundary &&
        z.denominator === p.denominator &&
        z.date === p.date &&
        z.unit === '명',
    )
    check(present(z.name) && count(z.total) && count(z.unserved) && z.unserved <= z.total)
    unserved += z.unserved
    total += z.total
  }
  check(
    unserved > 0 &&
      a.baseline.unserved === unserved &&
      a.baseline.total === total &&
      a.baseline.rate === rate(unserved, total),
  )

  const results = new Map(a.options.map((o) => [o.id, o]))
  check(results.size === p.options.length && p.options.some((o) => o.id === d.optionId))
  for (const o of p.options) {
    const analysis = results.get(o.id)
    check(analysis?.verified && count(o.cost) && analysis.affordable === o.cost <= p.budget)
    check(o.id !== d.optionId || analysis.affordable)
    check(
      sources.has(o.sourceId) &&
        present(o.name) &&
        present(o.assumption) &&
        present(o.limitation) &&
        o.period.trim() === p.period.trim(),
    )
    const byId = new Map(analysis.zones.map((z) => [z.id, z]))
    check(byId.size === p.zones.length && analysis.zones.length === p.zones.length)
    let reached = 0,
      equity = 100
    for (const area of p.zones) {
      const zone = byId.get(area.id)
      const n = o.reach[area.id]
      const current = area.unserved
      check(
        count(n) &&
          count(current) &&
          n <= current &&
          zone?.reached === n &&
          zone.remaining === current - n,
      )
      check(zone.rate === rate(n, current))
      if (zone.rate != null) equity = Math.min(equity, zone.rate)
      reached += n
    }
    check(
      analysis.reached === reached &&
        analysis.remaining === unserved - reached &&
        analysis.equity === equity,
    )
  }
}

export function prepareNames(project: Project, plain: (value: string) => string) {
  const aliases: string[] = []
  // 전각 치환이 같은 표시명을 만들거나 긴 이름이 반복되면 해당 종류 전체를 번호와 범례로 구분함
  function names<T extends { name: string }>(items: T[], group: string, repeated: number) {
    const rendered = items.map((v) => plain(v.name))
    const crowded = rendered.reduce((n, s) => n + s.length, 0) * repeated > 250000
    if (!crowded && new Set(rendered).size === items.length) return items
    return items.map((item, index) => {
      const code = group + ' ' + String(index + 1).padStart(2, '0')
      aliases.push('- ' + code + ' · ' + rendered[index] + ' · 원본 순서 ' + (index + 1))
      return { ...item, name: code }
    })
  }
  const zones = names(project.zones, '구역', project.options.length)
  const options = names(project.options, '대안', project.zones.length)
  return { project: { ...project, zones, options }, aliases }
}

export function checkAssembly(md: string) {
  if (md.length > limits.text || new TextEncoder().encode(md).byteLength > limits.bytes)
    throw new HandoffError('Kdoc 문서 전체 길이 한도를 초과했습니다. 긴 설명을 줄이고 다시 확정하세요')
  let cells = 0
  for (const table of md.split('\n\n').filter((t) => t.startsWith('| '))) {
    const rows = table.split('\n')
    const columns = rows[0].split('|').length - 2
    cells += (rows.length - 1) * columns
    if (rows.length - 1 > limits.rows || columns > limits.columns || cells > limits.cells)
      throw new HandoffError('Kdoc 조립 표 한도를 초과했습니다. 구역 또는 대안 수를 조정하세요')
  }
  return md
}
