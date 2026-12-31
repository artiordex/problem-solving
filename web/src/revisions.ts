/*
 * 파일명: revisions.ts
 * 경로: web/src/revisions.ts
 * 목적: 저장 버전 사이의 입력 차이를 행 식별자와 단위에 맞춰 대조하고 표시 순서 변화는 따로 구분함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { fmt, sourceName, nameOf, kinds } from './model.ts'
import type { Project } from './model.ts'

type Row = { label: string; before: string; after: string }
export type Change = { title: string; rows: Row[] }
const scalar = (n: string | number | null | undefined, unit = '') =>
  typeof n === 'number' ? fmt(n, unit) : n || '미입력'

export function changedFields(from: Project, to: Project) {
  const result: Change[] = []
  function section(title: string) {
    const rows: Row[] = []
    return (
      label: string,
      a: string | number | null | undefined,
      b: string | number | null | undefined,
      unit = '',
      shown?: [string, string],
    ) => {
      if (a === b) return
      if (!rows.length) result.push({ title, rows })
      rows.push({ label, before: shown?.[0] ?? scalar(a, unit), after: shown?.[1] ?? scalar(b, unit) })
    }
  }
  const meta = section('문제 정의와 비교 기준')
  for (const [key, label] of [
    ['title', '제목'],
    ['region', '지역'],
    ['dong', '행정동'],
    ['field', '분야'],
    ['problem', '문제'],
    ['period', '기간'],
    ['date', '관측 기준일'],
    ['boundary', '경계'],
    ['denominator', '분모'],
  ] as const)
    meta(label, from[key], to[key])
  meta('예산 상한', from.budget, to.budget, '만 원')

  function compare<T extends { id: string }>(
    title: string,
    a: T[],
    b: T[],
    name: (x: T) => string,
    fields: (before: T, after: T, row: ReturnType<typeof section>) => void,
  ) {
    const old = new Map(a.map((row) => [row.id, row]))
    const next = new Map(b.map((row) => [row.id, row]))
    const prior = a.filter((r) => next.has(r.id)).map((r) => r.id)
    const after = b.filter((r) => old.has(r.id)).map((r) => r.id)
    if (prior.some((id, i) => after[i] !== id)) section(title)('표시 순서', '기존 순서', '순서 변경')
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const x = old.get(id),
        y = next.get(id)
      const row = section(title + ' · ' + (name((x ?? y)!) || '이름 미입력'))
      if (!x || !y) row('등록 상태', x ? '포함' : '없음', y ? '포함' : '없음')
      else fields(x, y, row)
    }
  }
  const sources = (x: string, y: string): [string, string] => [
    x ? sourceName(from, x) : '미연결',
    y ? sourceName(to, y) : '미연결',
  ]
  compare(
    '근거',
    from.sources,
    to.sources,
    (r) => r.name,
    (x, y, row) => {
      row('자료명', x.name, y.name)
      row('유형', kinds[x.kind], kinds[y.kind])
      row('원문 위치', x.locator, y.locator)
      row('기준일', x.date, y.date)
      row('확인 내용', x.finding, y.finding)
      row('한계', x.caveat, y.caveat)
    },
  )
  compare(
    '구역',
    from.zones,
    to.zones,
    (r) => r.name,
    (x, y, row) => {
      row('이름', x.name, y.name)
      row('관측 자료', x.sourceId, y.sourceId, '', sources(x.sourceId, y.sourceId))
      row('단위', x.unit, y.unit)
      row('대상', x.total, y.total, '', [scalar(x.total, x.unit), scalar(y.total, y.unit)])
      row('미지원', x.unserved, y.unserved, '', [scalar(x.unserved, x.unit), scalar(y.unserved, y.unit)])
      row('기준일', x.date, y.date)
      row('경계', x.boundary, y.boundary)
      row('분모', x.denominator, y.denominator)
    },
  )
  compare(
    '가설',
    from.causes,
    to.causes,
    (r) => r.group,
    (x, y, row) => {
      row('범주', x.group, y.group)
      row('가설', x.text, y.text)
      row('검증 질문', x.question, y.question)
      row('참조 자료', x.sourceId, y.sourceId, '', sources(x.sourceId, y.sourceId))
    },
  )
  const zoneNames = new Map([...from.zones, ...to.zones].map((z) => [z.id, z.name]))
  compare(
    '대안',
    from.options,
    to.options,
    (r) => r.name,
    (x, y, row) => {
      row('대안명', x.name, y.name)
      row('비용', x.cost, y.cost, '만 원')
      row('기간', x.period, y.period)
      row('근거', x.sourceId, y.sourceId, '', sources(x.sourceId, y.sourceId))
      row('가정', x.assumption, y.assumption)
      row('한계', x.limitation, y.limitation)
      for (const id of new Set([...Object.keys(x.reach), ...Object.keys(y.reach)])) {
        const count = (v: number | null | undefined) => (v === undefined ? '구역 없음' : scalar(v, '명'))
        row((zoneNames.get(id) || '이름 미입력') + ' 예상 해소', x.reach[id], y.reach[id], '', [
          count(x.reach[id]),
          count(y.reach[id]),
        ])
      }
    },
  )
  const d = section('선택안과 실험')
  d('선택안', from.decision.optionId, to.decision.optionId, '', [
    nameOf(from, from.decision.optionId),
    nameOf(to, to.decision.optionId),
  ])
  for (const [key, label] of [
    ['reason', '선택 근거'],
    ['owner', '실행 주체'],
    ['pilot', '방법과 일정'],
    ['metric', '성공 기준'],
    ['stop', '중단 기준'],
  ] as const)
    d(label, from.decision[key], to.decision[key])
  return result
}
