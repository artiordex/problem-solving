/*
 * 파일명: ReviewChecklist.tsx
 * 경로: web/src/ReviewChecklist.tsx
 * 목적: 확정 전 변경된 근거가 영향을 미친 관측·가설·대안과 선택 이유를 항목별로 다시 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useId, useRef, useState } from 'react'
import { fmt, observedUnit, sourceName } from './model.ts'
import type { Analysis, Option, Project, Result, ReviewItem } from './model.ts'

const reasons: Record<ReviewItem['reason'], string> = {
  source: '참조한 근거가 바뀌었습니다',
  context: '지역·문제·원인 가설 또는 검증 질문이 바뀌었습니다',
  baseline: '관측값 또는 구역의 근거가 바뀌었습니다',
  estimate: '구역별 추정 인원, 가정·한계 또는 비교 기간이 바뀌었습니다',
  comparison: '비교에 사용한 근거 또는 조건이 바뀌었습니다',
}

function explanation(key: string, p: Project, a: Analysis) {
  const [group, id] = key.split('/')
  if (group === 'decision')
    return ['선택 근거와 실험 기준', p.decision.reason, p.decision.metric + ' · ' + p.decision.stop]
  if (group === 'causes') {
    const c = p.causes.find((c) => c.id === id)!
    return [
      '가설 · ' + c.group,
      '가설 내용 · ' + c.text,
      '검증 질문 · ' + c.question,
      '근거 자료 · ' + sourceName(p, c.sourceId),
    ]
  }
  if (group === 'zones') {
    const z = p.zones.find((z) => z.id === id)!
    return [
      '관측 구역 · ' + z.name,
      '관측 전체 ' + fmt(z.total, observedUnit(z)) + ' · 관측 미지원 ' + fmt(z.unserved, observedUnit(z)),
      '근거 자료 · ' + sourceName(p, z.sourceId),
    ]
  }
  const o = p.options.find((o) => o.id === id)!
  const result = a.options.find((o) => o.id === id)
  return [
    '대안 · ' + o.name,
    '추정 집계 · 해소 ' +
      fmt(result?.reached, '명') +
      ' · 잔여 ' +
      fmt(result?.remaining, '명') +
      ' · 비용 ' +
      fmt(o.cost, '만 원'),
    '추정 가정 · ' + o.assumption,
    '한계 · ' + o.limitation,
    '근거 자료 · ' + sourceName(p, o.sourceId),
  ]
}

const pageSize = 5
function Range({
  title,
  count,
  start,
  setStart,
}: {
  title: string
  count: number
  start: number
  setStart: (start: number) => void
}) {
  if (count <= pageSize) return null
  return (
    <div className="row wrap review-range">
      <button
        type="button"
        className="text-btn"
        aria-label={'이전 ' + title}
        disabled={start === 0}
        onClick={() => setStart(start - pageSize)}
      >
        이전
      </button>
      <select
        aria-label={title + ' 범위'}
        value={start}
        onChange={(e) => setStart(Number(e.target.value))}
      >
        {Array.from({ length: Math.ceil(count / pageSize) }, (_, i) => {
          const offset = i * pageSize
          return (
            <option key={offset} value={offset}>
              {offset + 1}~{Math.min(offset + pageSize, count)} / {count}건
            </option>
          )
        })}
      </select>
      <button
        type="button"
        className="text-btn"
        aria-label={'다음 ' + title}
        disabled={start + pageSize >= count}
        onClick={() => setStart(start + pageSize)}
      >
        다음
      </button>
    </div>
  )
}

function ZoneEstimates({
  zones,
  option,
  result,
}: {
  zones: Project['zones']
  option: Option
  result?: Result
}) {
  const [start, setStart] = useState(0)
  return (
    <div className="estimate-review">
      {zones.length > pageSize && <small>구역별 관측과 추정 · {zones.length}개 구역</small>}
      <Range title={option.name + ' 구역'} count={zones.length} start={start} setStart={setStart} />
      <div aria-live="polite">
        {zones.slice(start, start + pageSize).map((z) => {
          const row = result?.zones.find((v) => v.id === z.id)
          return (
            <small key={z.id}>
              {z.name} · 관측 전체 {fmt(z.total, observedUnit(z))} · 관측 미지원{' '}
              {fmt(z.unserved, observedUnit(z))} · 대안 추정 해소 {fmt(option.reach[z.id] ?? null, '명')}{' '}
              · 계산 잔여 {fmt(row?.remaining, '명')}
            </small>
          )
        })}
      </div>
    </div>
  )
}

type Props = {
  items: ReviewItem[]
  p: Project
  a: Analysis
  checked?: string[]
  onChange?: (items: string[]) => void
}
export function ReviewChecklist({ items, p, a, checked = [], onChange }: Props) {
  // 구역 100개 × 대안 50개의 상세 숫자는 보이는 범위만 그리며 체크한 항목은 버전 단위로 유지함
  const [start, setStart] = useState(0)
  const prefix = useId()
  const root = useRef<HTMLDivElement>(null)
  const visible = items.slice(start, start + pageSize)
  const remaining = items.findIndex((item) => !checked.includes(item.key))
  function firstUnchecked() {
    if (remaining < 0) return
    setStart(Math.floor(remaining / pageSize) * pageSize)
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLInputElement>('input[type=checkbox]:not(:checked)')?.focus(),
    )
  }
  const affected = new Set(visible.filter((item) => item.reason === 'source').map((item) => item.key))
  const evidence = new Set(
    [
      ...p.zones.filter((z) => affected.has('zones/' + z.id)),
      ...p.causes.filter((c) => affected.has('causes/' + c.id)),
      ...p.options.filter((o) => affected.has('options/' + o.id)),
    ].map((row) => row.sourceId),
  )
  return (
    <div className="stack compact rechecks" ref={root}>
      {items.length > pageSize && (
        <div className="row wrap between">
          <Range title="재검토" start={start} setStart={setStart} count={items.length} />
          {onChange && (
            <button className="text-btn" type="button" disabled={remaining < 0} onClick={firstUnchecked}>
              첫 미확인 항목으로
            </button>
          )}
        </div>
      )}
      {p.sources
        .filter((s) => evidence.has(s.id))
        .map((s) => (
          <div className="well" key={s.id}>
            <strong>변경된 근거 · {sourceName(p, s.id)}</strong>
            <p>{s.finding}</p>
            <p>한계 · {s.caveat}</p>
            <p className="muted">
              {s.date} · {s.locator}
            </p>
          </div>
        ))}
      {visible.map((item) => {
        const [title, ...rest] = explanation(item.key, p, a)
        const id = prefix + item.key
        const option = item.key.startsWith('options/')
          ? p.options.find((o) => 'options/' + o.id === item.key)
          : null
        return (
          <div key={item.key} className="check-item">
            {onChange && (
              <input
                id={id}
                type="checkbox"
                aria-label={title + ' 재검토 완료'}
                checked={checked.includes(item.key)}
                onChange={(e) =>
                  onChange(
                    e.target.checked ? [...checked, item.key] : checked.filter((k) => k !== item.key),
                  )
                }
              />
            )}
            <div className="review-content">
              <strong>{onChange ? <label htmlFor={id}>{title}</label> : title}</strong>
              <small className="amber">
                v{item.since} · {reasons[item.reason]}
              </small>
              {rest.filter(Boolean).map((s, i) => (
                <small key={i}>{s}</small>
              ))}
              {option && (
                <ZoneEstimates
                  zones={p.zones}
                  option={option}
                  result={a.options.find((r) => r.id === option.id)}
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
