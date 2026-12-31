/*
 * 파일명: Editors.tsx
 * 경로: web/src/Editors.tsx
 * 목적: 공개 근거와 관측 구역·가설·대안·실험을 검증 후 한 번에 편집함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import { Copy, Info } from 'lucide-react'
import {
  emptyDecision,
  fmt,
  kinds,
  observedUnit,
  removeOption,
  replaceRow,
  sourceDetails,
  sourceUses,
  syncZones,
  without,
} from './model.ts'
import type { Project, Zone, Source, Cause, Option } from './model.ts'
import { EditDialog, Field, NumberField, SourcePick, Text } from './ui.tsx'
import type { Close, Lab } from './ui.tsx'

function useRow<T extends object>(row: T) {
  const [x, set] = useState(row)
  const bind = <K extends keyof T>(k: K) => ({
    value: x[k],
    set: (v: T[K]) => set((current) => ({ ...current, [k]: v })),
  })
  return { x, set, bind }
}
type Edit<T> = { lab: Lab; row: T; close: Close }
function Privacy() {
  return (
    <div className="form-note full">
      <Info />
      공개된 기관 자료 또는 합성 자료만 입력하세요. 개인 정보와 비공개 문서는 입력할 수 없습니다
    </div>
  )
}
export function ProjectDialog({
  p,
  submit,
  close,
  creating = false,
}: {
  p: Project
  submit: (p: Project) => Promise<void>
  close: Close
  creating?: boolean
}) {
  const { x, bind } = useRow(p)
  return (
    <EditDialog
      title={creating ? '새 연구 시작' : '문제 정의 편집'}
      close={close}
      submit={() => submit(x)}
      label={creating ? '연구 시작' : '적용'}
    >
      <Privacy />
      {creating && (
        <Field name="자료 구분" full hint="연구를 시작한 후에는 변경할 수 없습니다">
          <select value={x.mode} onChange={(e) => bind('mode').set(e.target.value as Project['mode'])}>
            <option value="public">공개자료 연구</option>
            <option value="synthetic">합성 자료 연습</option>
          </select>
        </Field>
      )}
      <Text
        name="연구 제목"
        {...bind('title')}
        full
        placeholder="예) 주말 무더위쉼터 접근 격차"
        required
        max={100}
      />
      <Text name="지역" max={200} {...bind('region')} placeholder="시·군·구" />
      <Text name="행정동" max={200} {...bind('dong')} placeholder="동 단위" />
      <Text name="분야" max={200} {...bind('field')} placeholder="예) 생활 안전" />
      <NumberField name="예산 상한" {...bind('budget')} unit="만 원" />
      <Text
        name="문제 정의"
        {...bind('problem')}
        area
        placeholder="누가, 어느 상황에서, 어떤 어려움을 겪고 있나요?"
      />
      <h3 className="full section-label">공통 비교 기준</h3>
      <Text name="관측 기준일" {...bind('date')} type="date" />
      <Text name="대안 비교 기간" {...bind('period')} placeholder="예) 2026년 6~8월" />
      <Text name="행정동 경계 기준" {...bind('boundary')} placeholder="예) 2026년 1월 행정동 경계" />
      <Text name="분모 정의" {...bind('denominator')} placeholder="예) 구역에 거주하는 65세 이상 인구" />
      {!creating && (
        <p className="full muted">
          기준을 바꿔도 기존 구역과 대안의 원자료는 유지합니다. 서로 다르면 비교를 보류합니다
        </p>
      )}
    </EditDialog>
  )
}
export function SourceDialog({ lab: { p, apply }, row, close }: Edit<Source>) {
  const { x, bind } = useRow(row)
  const existing = p.sources.some((v) => v.id === x.id)
  const used = sourceUses(p, x.id)
  return (
    <EditDialog
      title={existing ? '근거 편집' : '근거 추가'}
      description={existing ? sourceDetails(p, x.id) : undefined}
      close={close}
      submit={() => apply({ ...p, sources: replaceRow(p.sources, x) })}
      remove={existing ? () => apply({ ...p, sources: without(p.sources, x.id) }) : undefined}
      disableDelete={
        used ? '현재 ' + used + '건이 참조 중입니다. 연결을 해제한 뒤 삭제할 수 있습니다' : undefined
      }
    >
      <Privacy />
      <Field name="자료 유형">
        <select value={x.kind} onChange={(e) => bind('kind').set(e.target.value as Source['kind'])}>
          {Object.entries(kinds).map(([v, label]) => (
            <option value={v} key={v}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Text name={x.kind === 'data' ? '관측 기준일' : '발행일'} type="date" {...bind('date')} />
      <Text name="자료명" full {...bind('name')} required />
      <Text
        name="출처와 원문 위치"
        full
        {...bind('locator')}
        placeholder="기관과 문서 쪽수 또는 공개 URL"
        max={1200}
      />
      <Text
        name="확인한 내용"
        {...bind('finding')}
        area
        placeholder={
          x.kind === 'case'
            ? '누가 어떤 개입을 했고 결과는 어땠나요?'
            : '직접 관찰하거나 연구에서 확인한 내용'
        }
      />
      <Text
        name="자료의 한계"
        {...bind('caveat')}
        area
        placeholder="다른 지역에 적용할 때의 차이, 표본 편향, 실패 조건"
      />
    </EditDialog>
  )
}
export function ZoneDialog({ lab: { p, apply }, row, close }: Edit<Zone>) {
  const { x, set, bind } = useRow(row)
  const existing = p.zones.some((z) => z.id === x.id)
  const missing = (['date', 'boundary', 'denominator'] as const).filter(
    (field) => !x[field].trim() && p[field].trim(),
  )
  const changedUnit = existing && row.unit !== x.unit && (x.total !== null || x.unserved !== null)
  return (
    <EditDialog
      title={existing ? '구역 편집' : '구역 추가'}
      close={close}
      description="서로 겹치지 않는 구역만 등록하세요. 결측은 비워 두고 실제 0명만 0으로 입력하세요"
      submit={() => apply(syncZones(p, replaceRow(p.zones, x)))}
      warning="이 구역과 모든 대안의 해당 해소 인원을 함께 삭제할까요?"
      remove={existing ? () => apply(syncZones(p, without(p.zones, x.id))) : undefined}
    >
      <Text name="구역명" {...bind('name')} full required />
      <NumberField name="전체 대상 인원" {...bind('total')} unit={observedUnit(x)} />
      <NumberField name="미지원 인원" {...bind('unserved')} unit={observedUnit(x)} />
      <SourcePick p={p} dataOnly {...bind('sourceId')} />
      <div className="row full wrap between">
        <h3>원자료 기준</h3>
        <button
          type="button"
          data-field-change
          className="text-btn"
          disabled={!missing.length}
          onClick={() => set({ ...x, ...Object.fromEntries(missing.map((field) => [field, p[field]])) })}
        >
          <Copy />빈 기준만 채우기
        </button>
      </div>
      <small className="muted full">
        공통 기준으로 비어 있는 날짜·경계·분모만 채웁니다. 원자료 단위와 숫자는 그대로 유지합니다
      </small>
      <Text name="구역 기준일" {...bind('date')} type="date" />
      <Text name="원자료 단위" {...bind('unit')} hint="인원 단위인 명만 비교 가능" />
      {x.unit !== '명' && (
        <p className="full notice">
          현재 단위로는 비교를 보류합니다. 가구 수를 인원으로 바꾸려면 원자료에서 명 단위 집계를 다시
          확인하세요
        </p>
      )}
      {changedUnit && (
        <label
          className="check-item full"
          key={JSON.stringify([x.unit, x.total, x.unserved, x.sourceId])}
        >
          <input type="checkbox" required />
          <span>
            원자료에서 변경한 단위와 두 수치를 다시 확인했습니다
            <small>
              기존 단위 {observedUnit(row)} · 현재 대상 {fmt(x.total, observedUnit(x))} · 미지원{' '}
              {fmt(x.unserved, observedUnit(x))}
            </small>
          </span>
        </label>
      )}
      <Text name="구역 경계 기준" {...bind('boundary')} />
      <Text name="구역 분모 정의" {...bind('denominator')} />
    </EditDialog>
  )
}
export function CauseDialog({ lab: { p, apply }, row, close }: Edit<Cause>) {
  const { x, bind } = useRow(row)
  const existing = p.causes.some((c) => c.id === x.id)
  return (
    <EditDialog
      title={existing ? '가설 편집' : '가설 추가'}
      close={close}
      submit={() => apply({ ...p, causes: replaceRow(p.causes, x) })}
      remove={existing ? () => apply({ ...p, causes: without(p.causes, x.id) }) : undefined}
    >
      <Text name="원인 범주" {...bind('group')} full placeholder="예) 이동 접근성, 정보 접근성" />
      <Text
        name="원인 가설"
        {...bind('text')}
        area
        required
        placeholder="확인 가능한 하나의 원인으로 나눠 적어 보세요"
      />
      <SourcePick p={p} {...bind('sourceId')} />
      <Text
        name="검증할 질문"
        {...bind('question')}
        area
        placeholder="이 가설이 틀렸음을 알려 줄 관측은 무엇인가요?"
      />
      <p className="muted full">각 가설에 확인 가능한 근거 또는 검증할 질문을 남겨야 합니다</p>
    </EditDialog>
  )
}
export function OptionDialog({ lab: { p, apply }, row, close }: Edit<Option>) {
  const { x, bind, set } = useRow(row)
  const existing = p.options.some((o) => o.id === x.id)
  return (
    <EditDialog
      title={existing ? '대안 편집' : '대안 추가'}
      close={close}
      submit={() => apply({ ...p, options: replaceRow(p.options, x) })}
      warning={
        p.decision.optionId === x.id ? '선택한 대안과 해당 실행 계획을 함께 삭제할까요?' : undefined
      }
      remove={existing ? () => apply(removeOption(p, x.id)) : undefined}
    >
      <Text name="대안 이름" {...bind('name')} full required />
      <NumberField name="예상 비용" {...bind('cost')} unit="만 원" />
      <Text name="대안 적용 기간" {...bind('period')} hint={'공통 기간 · ' + (p.period || '미입력')} />
      <h3 className="section-label full">구역별 예상 해소 인원</h3>
      {p.zones.length === 0 && (
        <p className="muted full">지역 진단에서 구역을 추가하면 추정 인원을 입력할 수 있습니다</p>
      )}
      {p.zones.map((z) => (
        <NumberField
          key={z.id}
          name={(z.name || '구역') + ' 예상 해소'}
          value={x.reach[z.id] ?? null}
          set={(v) => set((current) => ({ ...current, reach: { ...current.reach, [z.id]: v } }))}
          hint={'기준 미지원 ' + fmt(z.unserved, observedUnit(z))}
        />
      ))}
      <SourcePick p={p} {...bind('sourceId')} />
      <Text
        name="효과 추정 가정"
        {...bind('assumption')}
        area
        placeholder="어떤 조건에서 예상 인원이 도움을 받나요?"
      />
      <Text
        name="한계와 부작용"
        {...bind('limitation')}
        area
        placeholder="적용되지 않는 조건과 여전히 소외되는 대상"
      />
    </EditDialog>
  )
}
export function DecisionDialog({
  lab: { p, apply, a },
  close,
  preselect,
}: {
  lab: Lab
  close: Close
  preselect?: string
}) {
  const { x, set, bind } = useRow(
    preselect && p.decision.optionId !== preselect
      ? { ...emptyDecision(), optionId: preselect }
      : p.decision,
  )
  return (
    <EditDialog title="선택 근거와 실험 설계" close={close} submit={() => apply({ ...p, decision: x })}>
      <Field name="채택할 대안" full hint="선택을 변경하면 이전 대안의 실험 계획을 새로 입력합니다">
        <select
          value={x.optionId}
          onChange={(e) => set({ ...emptyDecision(), optionId: e.target.value })}
        >
          <option value="">대안 미선택</option>
          {p.options.map((o) => {
            const r = a.options.find((r) => r.id === o.id)
            return (
              <option key={o.id} value={o.id}>
                {o.name} · {fmt(o.cost, '만 원')}
                {r?.affordable === false ? ' · 예산 초과' : !r?.verified ? ' · 미확인' : ''}
              </option>
            )
          })}
        </select>
      </Field>
      <Text
        name="선택 근거"
        area
        {...bind('reason')}
        placeholder="다른 대안과 비교해 무엇을 우선했고 어떤 사각지대가 남나요?"
      />
      <Text name="실행 주체" {...bind('owner')} full placeholder="개인 이름 대신 기관 또는 담당 부서" />
      <Text
        name="실험 방법과 일정"
        area
        {...bind('pilot')}
        placeholder="어디서 어떤 범위로 시도하고 전후를 어떻게 비교할까요?"
      />
      <Text name="성공 기준" area {...bind('metric')} placeholder="측정 지표와 목표, 확인할 시점" />
      <Text
        name="중단 및 재검토 기준"
        area
        {...bind('stop')}
        placeholder="어떤 결과가 나오면 대안을 바꾸거나 실험을 중단하나요?"
      />
    </EditDialog>
  )
}
