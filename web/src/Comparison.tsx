/*
 * 파일명: Comparison.tsx
 * 경로: web/src/Comparison.tsx
 * 목적: 한정 예산의 대안별 형평성·남은 사각지대를 대조하고 실험 및 인계 조건을 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Check,
  ChevronRight,
  Download,
  FileCheck2,
  Info,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react'
import { blocks, fmt, fullName, nameOf, newOption, pct, sourceName, observedUnit } from './model.ts'
import type { Option, Result, ReviewItem } from './model.ts'
import { ReviewChecklist } from './ReviewChecklist.tsx'
import { Blank, Issues, Modal, Next, PageTitle, SectionTitle, Tag } from './ui.tsx'
import type { Lab } from './ui.tsx'
import { Facts } from './Research.tsx'
import { Tradeoffs } from './Tradeoffs.tsx'
import { DecisionDialog, OptionDialog } from './Editors.tsx'

function BudgetLab({ lab: { p, a } }: { lab: Lab }) {
  const base = p.budget
  const [cap, setCap] = useState<number | null>(null)
  const max = Math.max(base ?? 0, ...p.options.map((o) => o.cost ?? 0))
  const budget = cap == null ? base : Math.min(cap, max)
  const eligible = p.options.filter((o) => {
    const result = a.options.find((v) => v.id === o.id)
    return result?.verified && o.cost != null && budget != null && o.cost <= budget
  })
  function leading(key: 'reached' | 'equity') {
    const best = Math.max(...eligible.map((o) => a.options.find((r) => r.id === o.id)?.[key] ?? -1))
    if (!(best >= 0)) return '비교 보류'
    const winners = eligible.filter((o) => a.options.find((r) => r.id === o.id)?.[key] === best)
    return winners.map((o) => o.name).join(' · ') + ' (' + fmt(best, key === 'reached' ? '명' : '%') + ')'
  }
  if (base == null || max === 0 || p.options.length < 2 || a.options.filter((r) => r.verified).length < 2)
    return null
  return (
    <section className="card slider-lab">
      <SectionTitle
        title="예산을 바꿔 보면"
        desc="저장된 예산과 선택안에 영향을 주지 않는 모의 비교입니다"
        action={
          <button className="text-btn" disabled={cap === null} onClick={() => setCap(null)}>
            원래 예산으로
          </button>
        }
      />
      <div className="slider-row">
        <div>
          <span className="small-title">
            <SlidersHorizontal />
            가정 예산
          </span>
          <b>{fmt(budget, '만 원')}</b>
        </div>
        <input
          type="range"
          aria-label="가정 예산"
          aria-valuetext={fmt(budget, '만 원')}
          value={budget ?? 0}
          min="0"
          max={max}
          step="1"
          onChange={(e) => setCap(Number(e.target.value))}
        />
        <Tag kind="blue">{eligible.length}개 가능</Tag>
      </div>
      <div className="two compact">
        <div className="well">
          <strong>예상 해소 인원이 가장 많은 대안</strong>
          <p>{leading('reached')}</p>
        </div>
        <div className="well">
          <strong>구역별 최저 해소율이 가장 높은 대안</strong>
          <p>{leading('equity')}</p>
        </div>
      </div>
    </section>
  )
}
function ResultTag({ r }: { r?: Result }) {
  if (!r?.verified) return <Tag kind="hold">효과 미확인</Tag>
  if (r.affordable === false) return <Tag kind="hold">예산 초과</Tag>
  if (r.affordable == null) return <Tag kind="muted">예산 미확인</Tag>
  return <Tag kind="check">예산 이내</Tag>
}
function ZonesTable({ lab: { p, a }, o }: { lab: Lab; o: Option }) {
  const r = a.options.find((r) => r.id === o.id)
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={o.name + ' 구역별 추정치'}>
      <table className="small-table">
        <thead>
          <tr>
            <th>구역</th>
            <th>기준 미지원</th>
            <th>예상 해소 입력</th>
            <th>남은 미지원</th>
            <th>해소율</th>
          </tr>
        </thead>
        <tbody>
          {p.zones.map((z) => {
            const item = r?.zones.find((zone) => zone.id === z.id)
            return (
              <tr key={z.id}>
                <th scope="row">{z.name}</th>
                <td>{fmt(z.unserved, observedUnit(z))}</td>
                <td>{fmt(o.reach[z.id], '명')}</td>
                <td>{fmt(item?.remaining, '명')}</td>
                <td>{pct(item?.rate)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
export function Options({ lab }: { lab: Lab }) {
  const { p, a, canEdit, go } = lab
  const [edit, setEdit] = useState<Option | null>(null)
  const [pick, setPick] = useState('')
  const [focus, setFocus] = useState(p.decision.optionId)
  const selected = p.options.find((o) => o.id === focus) ?? p.options[0]
  return (
    <div className="stack">
      <PageTitle
        title="대안 비교"
        desc="같은 기간과 기준선에서 각 대안을 단독으로 도입했을 때의 추정치입니다"
        action={
          canEdit && (
            <button className="btn primary" onClick={() => setEdit(newOption(p))}>
              <Plus />
              대안 추가
            </button>
          )
        }
      />
      <Issues a={a} step="options" />
      <section className="card">
        <SectionTitle
          title="시나리오 평가표"
          desc={
            (p.period || '기간 미입력') +
            ' · 미지원 ' +
            fmt(a.baseline.unserved, '명') +
            ' · 예산 ' +
            fmt(p.budget, '만 원')
          }
          action={
            <button className="text-btn" onClick={() => go('project')}>
              기준 보기
              <ChevronRight />
            </button>
          }
        />
        {!p.options.length ? (
          <Blank title="두 가지 이상의 대안을 등록하세요">
            예상 효과를 뒷받침하는 근거와 가정, 한계를 함께 적어 주세요
          </Blank>
        ) : (
          <div role="region" tabIndex={0} aria-label="대안별 평가" className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>대안</th>
                  <th>비용</th>
                  <th>예상 해소</th>
                  <th>잔여 인원</th>
                  <th>최저 해소율</th>
                  <th>검토</th>
                  {canEdit && <th>편집</th>}
                </tr>
              </thead>
              <tbody>
                {p.options.map((o) => {
                  const r = a.options.find((v) => v.id === o.id)
                  const picked = p.decision.optionId === o.id
                  return (
                    <tr key={o.id} className={selected?.id === o.id ? 'active-tr' : ''}>
                      <th scope="row">
                        <button
                          className="text-btn table-button"
                          aria-pressed={selected?.id === o.id}
                          onClick={() => setFocus(o.id)}
                        >
                          {o.name || '이름 미입력'}
                        </button>
                        {picked && (
                          <Tag kind="blue">
                            <Check />
                            선택안
                          </Tag>
                        )}
                      </th>
                      <td className="num">{fmt(o.cost, '만 원')}</td>
                      <td className="num">{fmt(r?.reached, '명')}</td>
                      <td className="num">{fmt(r?.remaining, '명')}</td>
                      <td className="num">{pct(r?.equity)}</td>
                      <td>
                        <ResultTag r={r} />
                      </td>
                      {canEdit && (
                        <td>
                          <button
                            className="icon-btn"
                            aria-label={o.name + ' 편집'}
                            onClick={() => setEdit(o)}
                          >
                            <Pencil />
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="tip">
          <Info />
          최저 해소율은 미지원 인구가 있는 구역 중 예상 해소율이 가장 낮은 값입니다. 0명인 구역은 계산에서
          제외합니다
        </p>
      </section>
      {selected && (
        <section className="card">
          <div className="section-title">
            <h2>대안 상세</h2>
            <select aria-label="상세 대안" value={selected.id} onChange={(e) => setFocus(e.target.value)}>
              {p.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
          <ZonesTable lab={lab} o={selected} />
          <Facts
            items={[
              ['적용 기간', selected.period],
              ['연결 근거', sourceName(p, selected.sourceId)],
              ['추정 가정', selected.assumption],
              ['한계와 부작용', selected.limitation],
            ]}
          />
          {canEdit && (
            <div className="row wrap end">
              <button className="btn" onClick={() => setEdit(selected)}>
                <Pencil />
                대안 편집
              </button>
              <button className="btn primary" onClick={() => setPick(selected.id)}>
                이 대안으로 실험 설계
                <ArrowRight />
              </button>
            </div>
          )}
        </section>
      )}
      {selected && <Tradeoffs lab={lab} focus={selected} />}
      <BudgetLab lab={lab} />
      <Next go={go} to="decision" />
      {edit && <OptionDialog lab={lab} row={edit} close={() => setEdit(null)} />}
      {pick && <DecisionDialog lab={lab} preselect={pick} close={() => setPick('')} />}
    </div>
  )
}
type Actions = {
  rechecks: ReviewItem[]
  confirmed: boolean
  dirty: boolean
  guest: boolean
  busy: boolean
  save: () => void
  confirm: (reviewed: string[]) => void
  handoff: () => void
  access: () => void
}
export function Decision({
  lab,
  actions,
  share,
}: {
  lab: Lab
  actions: Actions
  share?: import('react').ReactNode
}) {
  const { p, a, go, canEdit } = lab
  const { confirmed, dirty, guest, busy, save, confirm, handoff, access } = actions
  const [edit, setEdit] = useState(false)
  const [review, setReview] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [accepted, setAccepted] = useState<string[]>([])
  const { rechecks } = actions
  const needsReview = !confirmed && rechecks.length > 0
  const d = p.decision
  const o = p.options.find((o) => o.id === d.optionId)
  const r = a.options.find((r) => r.id === d.optionId)
  const count = blocks(a).length
  return (
    <div className="stack">
      <PageTitle
        title="실행안"
        desc="선택 이유와 작은 실험을 기록합니다. 확정은 실험 계획에 대한 결정이며 실제 효과는 검증해야 합니다"
        action={
          canEdit && (
            <button className="btn" onClick={() => setEdit(true)}>
              <Pencil />
              실험 설계 편집
            </button>
          )
        }
      />
      <section className={'gate ' + (a.ready && !needsReview ? 'pass' : '')}>
        {a.ready && !needsReview ? <BadgeCheck /> : <AlertTriangle />}
        <div>
          <h2>
            {confirmed
              ? '실행안 확정 완료'
              : a.ready && needsReview
                ? '변경 영향 재검토 · ' + rechecks.length + '건'
                : a.ready
                  ? '실행안 검토 가능'
                  : '확정 보류 · ' + count + '건 확인 필요'}
          </h2>
          <p>
            {confirmed
              ? 'Kdoc 문서 조립에서 Markdown 초안으로 가져올 수 있습니다'
              : guest
                ? '체험 중입니다. 편집자로 연결하면 현재 작업을 저장하고 실행안을 확정할 수 있습니다'
                : !canEdit
                  ? '열람자는 확정된 실행안만 내보낼 수 있습니다'
                  : dirty
                    ? '변경 내용을 먼저 초안으로 저장하세요'
                    : a.ready && needsReview
                      ? '수치는 그대로 보존됩니다. 확정 창에서 변경된 조건이 각 항목에 미친 영향을 다시 확인하세요'
                      : a.ready
                        ? '저장된 근거·가정·한계와 계획을 다시 확인한 뒤 확정하세요'
                        : '아래 항목을 수정한 뒤 초안을 저장하세요'}
          </p>
        </div>
        {confirmed ? (
          <button className="btn primary" disabled={busy} onClick={handoff}>
            <Download />
            Kdoc 초안 받기
          </button>
        ) : guest ? (
          <button className="btn" onClick={access}>
            접근키 연결
          </button>
        ) : (
          canEdit && (
            <div className="row wrap">
              {dirty && (
                <button className="btn" disabled={busy} onClick={save}>
                  초안 저장
                </button>
              )}
              <button
                className="btn primary"
                disabled={busy || dirty || !a.ready}
                onClick={() => {
                  setAgreed(false)
                  setAccepted([])
                  setReview(true)
                }}
              >
                <FileCheck2 />
                실행안 확정
              </button>
            </div>
          )
        )}
      </section>
      <Issues a={a} go={go} />
      {rechecks.length > 0 && (
        <details className="card" open={needsReview}>
          <summary>
            {confirmed ? '확정 시 검토한 항목' : '재검토할 항목'} · {rechecks.length}건
          </summary>
          <ReviewChecklist items={rechecks} p={p} a={a} />
        </details>
      )}
      {share}
      <section className="card">
        <SectionTitle
          title={nameOf(p, d.optionId)}
          desc={fullName(p) + ' · ' + (p.period || '기간 미입력')}
          action={
            <button className="text-btn" onClick={() => go('options')}>
              대안 비교
              <ChevronRight />
            </button>
          }
        />
        <div className="well">
          <strong>선택 근거</strong>
          <p>{d.reason || '선택 이유를 기록해 주세요'}</p>
        </div>
        {o && (
          <>
            <Facts
              items={[
                ['예상 비용', fmt(o.cost, '만 원')],
                ['예산 검토', <ResultTag r={r} />],
                ['예상 해소', fmt(r?.reached, '명')],
                ['남은 미지원', fmt(r?.remaining, '명')],
                ['추정 가정', o.assumption],
                ['한계와 부작용', o.limitation],
              ]}
            />
            <ZonesTable lab={lab} o={o} />
          </>
        )}
      </section>
      <section className="card">
        <SectionTitle title="실험 계획" />
        <Facts
          items={[
            ['실행 주체', d.owner],
            ['방법과 일정', d.pilot],
            ['성공 기준', d.metric],
            ['중단 및 재검토 기준', d.stop],
          ]}
        />
      </section>
      {edit && <DecisionDialog lab={lab} close={() => setEdit(false)} />}
      {review && (
        <Modal title="이 실행안을 확정할까요?" close={() => setReview(false)}>
          <div className="modal-body stack compact">
            <p>
              {nameOf(p, d.optionId)} · {fmt(o?.cost, '만 원')}
            </p>
            <p>
              현재 추정 · 해소 {fmt(r?.reached, '명')} · 잔여 {fmt(r?.remaining, '명')} · 최저 해소율{' '}
              {pct(r?.equity)}
            </p>
            <div className="well">
              <strong>선택 근거</strong>
              <p>{d.reason}</p>
            </div>
            <div className="notice">
              확정본은 새 버전으로 기록됩니다. 수정하면 새 초안으로 다시 검토합니다
            </div>
            {p.mode === 'synthetic' && <strong>합성 자료로 만든 연습용 실행안입니다</strong>}
            {needsReview && (
              <>
                <strong>
                  변경 영향 확인 · {accepted.length} / {rechecks.length}건
                </strong>
                <p>
                  근거와 가정을 다시 대조하고 각 항목을 선택하세요. 수정할 곳이 있으면 취소하고
                  편집하세요.
                </p>
                <ReviewChecklist items={rechecks} p={p} a={a} checked={accepted} onChange={setAccepted} />
              </>
            )}
            <label className="check-item">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              현재 추정치와 선택 근거, 실험 기준을 대조했습니다
            </label>
          </div>
          <div className="modal-footer row">
            <button className="btn" onClick={() => setReview(false)}>
              취소
            </button>
            <button
              className="btn primary"
              disabled={!agreed || rechecks.some((i) => !accepted.includes(i.key))}
              onClick={() => {
                setReview(false)
                confirm(accepted)
              }}
            >
              확정 기록
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
