/*
 * 파일명: model.ts
 * 경로: web/src/model.ts
 * 목적: 연구 자료와 분석 응답의 계약 및 편집 불변식을 정의함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

export type Role = 'editor' | 'viewer' | 'guest'
export const steps = ['project', 'evidence', 'diagnosis', 'causes', 'options', 'decision'] as const
export type Step = (typeof steps)[number]
export type Page = Step | 'home'
export const labels: Record<Page, string> = {
  home: '연구 개요',
  project: '문제 정의',
  evidence: '근거와 사례',
  diagnosis: '지역 진단',
  causes: '원인 가설',
  options: '대안 비교',
  decision: '실행안',
}
export const kinds = { data: '관측 자료', study: '연구 문헌', case: '실행 사례' }
export type Source = {
  id: string
  name: string
  locator: string
  date: string
  kind: keyof typeof kinds
  finding: string
  caveat: string
}
export type Count = number | null
export type Zone = {
  id: string
  name: string
  total: Count
  unserved: Count
  sourceId: string
  date: string
  boundary: string
  denominator: string
  unit: string
}
export type Cause = { id: string; group: string; text: string; sourceId: string; question: string }
export type Option = {
  id: string
  name: string
  cost: Count
  period: string
  sourceId: string
  assumption: string
  limitation: string
  reach: Record<string, Count>
}
export type Decision = {
  optionId: string
  reason: string
  pilot: string
  metric: string
  stop: string
  owner: string
}
export type Project = {
  schema: 1
  mode: 'synthetic' | 'public'
  title: string
  region: string
  dong: string
  field: string
  problem: string
  period: string
  budget: Count
  date: string
  boundary: string
  denominator: string
  sources: Source[]
  zones: Zone[]
  causes: Cause[]
  options: Option[]
  decision: Decision
}
export type Issue = { step: Step; path: string; code: string; message: string; blocking: boolean }
export type Result = {
  id: string
  verified: boolean
  affordable: boolean | null
  reached: Count
  remaining: Count
  equity: Count
  zones: { id: string; reached: Count; remaining: Count; rate: Count }[]
}
export type Analysis = {
  ready: boolean
  issues: Issue[]
  baseline: { total: Count; unserved: Count; rate: Count }
  options: Result[]
}
export type Summary = Pick<Project, 'title' | 'region' | 'dong' | 'field'> & {
  id: string
  revision: number
  status: 'draft' | 'confirmed'
  updatedAt: string
}
export type ReviewItem = {
  key: string
  reason: 'source' | 'context' | 'baseline' | 'estimate' | 'comparison'
  since: number
}
export type Saved = Summary & { project: Project; analysis: Analysis; review?: ReviewItem[] }
// 내부 식별자가 공공자료의 긴 식별 번호 필터와 겹치지 않게 함
export const uid = () =>
  'k' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).match(/.{4}/g)!.join('g')
export const emptyDecision = (): Decision => ({
  optionId: '',
  reason: '',
  pilot: '',
  metric: '',
  stop: '',
  owner: '',
})
export const emptyProject = (): Project => ({
  schema: 1,
  mode: 'public',
  title: '',
  region: '',
  dong: '',
  field: '',
  problem: '',
  period: '',
  budget: null,
  date: '',
  boundary: '',
  denominator: '',
  sources: [],
  zones: [],
  causes: [],
  options: [],
  decision: emptyDecision(),
})
export const newZone = (p: Project): Zone => ({
  id: uid(),
  name: '',
  total: null,
  unserved: null,
  unit: '명',
  sourceId: '',
  date: p.date,
  boundary: p.boundary,
  denominator: p.denominator,
})
export const newOption = (p: Project): Option => ({
  id: uid(),
  name: '',
  cost: null,
  sourceId: '',
  period: p.period,
  assumption: '',
  limitation: '',
  reach: Object.fromEntries(p.zones.map((z) => [z.id, null])),
})
export const newSource = (): Source => ({
  id: uid(),
  name: '',
  locator: '',
  date: '',
  kind: 'data',
  finding: '',
  caveat: '',
})
export const newCause = (): Cause => ({ id: uid(), group: '', text: '', sourceId: '', question: '' })
export const replaceRow = <T extends { id: string }>(rows: T[], row: T): T[] =>
  rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row]
export const without = <T extends { id: string }>(rows: T[], id: string) =>
  rows.filter((r) => r.id !== id)

// 새 구역에 검증되지 않은 0을 주입하지 않으며 이름 변경으로 기존 연결이 끊어지지 않게 함
export function syncZones(p: Project, zones: Zone[]): Project {
  return {
    ...p,
    zones,
    options: p.options.map((o) => ({
      ...o,
      reach: Object.fromEntries(zones.map((z) => [z.id, o.reach[z.id] ?? null])),
    })),
  }
}
export function sourceUses(p: Project, id: string) {
  return [...p.options, ...p.zones, ...p.causes].filter((item) => item.sourceId === id).length
}
export function removeOption(p: Project, id: string): Project {
  return {
    ...p,
    options: without(p.options, id),
    decision: p.decision.optionId === id ? emptyDecision() : p.decision,
  }
}
export const fmt = (n: Count | undefined, suffix = '') =>
  n == null ? '미확인' : n.toLocaleString('ko-KR') + suffix
export const pct = (n: Count | undefined) => fmt(n, '%')
export const observedUnit = (zone: Pick<Zone, 'unit'>) => zone.unit.trim() || ' (단위 미입력)'
export const fullName = (p: Pick<Project, 'region' | 'dong'>) =>
  [p.region, p.dong].filter(Boolean).join(' ') || '지역 미입력'
export const localTime = (timestamp: string) =>
  new Date(timestamp).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const sourcePosition = (p: Project, id: string) => {
  const index = p.sources.findIndex((s) => s.id === id)
  return index < 0 ? null : index + 1
}
export const sourceName = (p: Project, id: string) => {
  const position = sourcePosition(p, id)
  const source = p.sources[position == null ? -1 : position - 1]
  return source ? `[${position}] ${source.name || '근거 미연결'}` : '근거 미연결'
}
export const sourceDetails = (p: Project, id: string) => {
  const position = sourcePosition(p, id)
  const source = p.sources[position == null ? -1 : position - 1]
  return source
    ? `${sourceName(p, id)} · ${kinds[source.kind]} · ${source.date || '날짜 미입력'} · ${source.locator || '출처 미입력'}`
    : '근거 미연결'
}
export const sourceChoiceLabel = (p: Project, id: string, choices: Source[] = p.sources) => {
  const position = sourcePosition(p, id)
  const source = p.sources[position == null ? -1 : position - 1]
  if (!source) return '근거 미연결'
  const titleKey = source.name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
  const duplicate = choices.some(
    (item) =>
      item.id !== source.id &&
      item.kind === source.kind &&
      item.date === source.date &&
      item.name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase() === titleKey,
  )
  return `${kinds[source.kind]} · ${sourceName(p, id)} (${source.date || '날짜 미입력'})${duplicate ? ` · ${source.locator || '출처 위치 미입력'}` : ''}`
}
export const nameOf = (p: Project, id: string) =>
  p.options.find((o) => o.id === id)?.name || '대안 미선택'
export const blocks = (analysis: Analysis | null) => analysis?.issues.filter((i) => i.blocking) ?? []
