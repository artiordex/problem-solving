/*
 * 파일명: ui.tsx
 * 경로: web/src/ui.tsx
 * 목적: 화면 간 공통 폼·대화상자·검증 메시지 및 탐색을 제공함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { AlertCircle, ArrowRight, Check, ChevronRight, CircleAlert, CircleCheck, X } from 'lucide-react'
import { blocks, labels, sourceChoiceLabel } from './model.ts'
import type { Analysis, Count, Page, Project, Step } from './model.ts'
import { explain } from './api.ts'

export type Lab = {
  p: Project
  a: Analysis
  canEdit: boolean
  go: (page: Page) => void
  inspect: (p: Project) => Promise<Analysis>
  apply: (p: Project) => Promise<void>
}
export type Close = () => void
type Child = { children: ReactNode }
export function Modal({
  title,
  children,
  close,
  wide = false,
  locked = false,
  description,
  className = '',
}: Child & {
  title: string
  close: Close
  wide?: boolean
  locked?: boolean
  description?: string
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      aria-labelledby={id}
      ref={ref}
      className={(wide ? 'wide ' : '') + className}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
    >
      <div className="modal-head">
        <div>
          <h2 id={id}>{title}</h2>
          {description && <p className="muted">{description}</p>}
        </div>
        <button type="button" className="icon-btn" disabled={locked} onClick={close} aria-label="닫기">
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function Problem({ children }: Child) {
  return (
    <div role="alert" className="notice error">
      <AlertCircle />
      {children}
    </div>
  )
}
export function Tag({
  kind = '',
  children,
}: Child & { kind?: 'check' | 'hold' | 'blue' | 'light' | 'demo' | 'muted' | '' }) {
  return <span className={'tag ' + kind}>{children}</span>
}
export function Blank({ title, children }: Child & { title: string }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <div>{children}</div>
    </div>
  )
}
export function SectionTitle({
  title,
  desc,
  action,
}: {
  title: string
  desc?: string
  action?: ReactNode
}) {
  return (
    <header className="section-title">
      <div>
        <h2>{title}</h2>
        {desc && <p>{desc}</p>}
      </div>
      {action}
    </header>
  )
}
export function PageTitle({ title, desc, action }: { title: string; desc: string; action?: ReactNode }) {
  return (
    <header className="page-title">
      <div>
        <h1>{title}</h1>
        <p>{desc}</p>
      </div>
      {action}
    </header>
  )
}
export function Next({ to, go, label }: { to: Page; go: Lab['go']; label?: string }) {
  return (
    <div className="next-line">
      <button type="button" className="btn primary" onClick={() => go(to)}>
        {label || labels[to]}
        <ArrowRight />
      </button>
    </div>
  )
}
function Errors({ items }: { items: string[] }) {
  // 모든 도달 인원이 빠지면 최대 5천 건의 진단을 반환할 수 있음
  const [position, setPosition] = useState(0)
  const limit = 10
  const pages = Math.ceil(items.length / limit)
  const page = Math.min(position, pages - 1)
  const start = page * limit
  return (
    <>
      <ul className="error-list">
        {items.slice(start, start + limit).map((v, i) => (
          <li key={i}>{v}</li>
        ))}
      </ul>
      {pages > 1 && (
        <div className="row wrap">
          <button className="text-btn" disabled={!page} onClick={() => setPosition(page - 1)}>
            이전 항목
          </button>
          <small aria-live="polite">
            {start + 1}~{Math.min(start + limit, items.length)} / {items.length}건
          </small>
          <button className="text-btn" disabled={page >= pages - 1} onClick={() => setPosition(page + 1)}>
            다음 항목
          </button>
        </div>
      )}
    </>
  )
}
export function Issues({ a, step, go }: { a: Analysis; step?: Step; go?: Lab['go'] }) {
  const issues = a.issues.filter((i) => !step || i.step === step)
  if (!issues.length) return null
  const grouped = [...new Set(issues.map((i) => i.step))]
  const count = issues.filter((i) => i.blocking).length
  return (
    <details className={'checks ' + (count ? 'warn' : '')} open={!!step && !!count}>
      <summary>
        <CircleAlert />
        {count ? '확정 전 확인할 항목 ' + count + '건' : '검토 메모 ' + issues.length + '건'}
      </summary>
      {grouped.map((s) => (
        <section key={s}>
          {go && (
            <button type="button" className="text-btn" onClick={() => go(s)}>
              {labels[s]} <ChevronRight />
            </button>
          )}
          <Errors
            items={issues
              .filter((i) => i.step === s)
              .map((i) => (i.blocking ? '' : '참고 · ') + i.message)}
          />
        </section>
      ))}
    </details>
  )
}
export function CheckLine({ a, go }: { a: Analysis; go: Lab['go'] }) {
  const pending = blocks(a)
  return (
    <button
      type="button"
      onClick={() => go(pending[0]?.step || 'decision')}
      className={'check-line ' + (a.ready ? 'ready' : '')}
    >
      {a.ready ? <CircleCheck /> : <CircleAlert />}
      {a.ready ? '실행안 검토 가능' : '확정 전 확인 ' + pending.length + '건'}
      <ChevronRight />
    </button>
  )
}
export function Field({
  name,
  children,
  hint,
  full = false,
}: Child & { name: string; hint?: string; full?: boolean }) {
  const id = useId()
  return (
    <label className={'field ' + (full ? 'full' : '')}>
      <span>{name}</span>
      {children}
      {hint && <small id={id}>{hint}</small>}
    </label>
  )
}
export function Text({
  name,
  value,
  set,
  hint,
  full,
  area = false,
  required = false,
  placeholder,
  type = 'text',
  max = 300,
}: {
  name: string
  value: string
  set: (v: string) => void
  hint?: string
  full?: boolean
  area?: boolean
  required?: boolean
  placeholder?: string
  type?: 'date' | 'text' | 'password'
  max?: number
}) {
  const common = {
    'aria-label': name,
    autoComplete: 'off',
    spellCheck: false,
    value,
    required,
    placeholder,
  }
  return (
    <Field name={name + (required ? ' *' : '')} hint={hint} full={full || area}>
      {area ? (
        <textarea {...common} rows={3} maxLength={2400} onChange={(e) => set(e.target.value)} />
      ) : (
        <input {...common} maxLength={max} type={type} onChange={(e) => set(e.target.value)} />
      )}
    </Field>
  )
}
export function NumberField({
  name,
  set,
  value,
  hint,
  full,
  unit = '명',
}: {
  name: string
  set: (v: Count) => void
  value: Count
  hint?: string
  full?: boolean
  unit?: string
}) {
  const [raw, setRaw] = useState(value?.toString() ?? '')
  const unitId = useId()
  return (
    <Field name={name} full={full} hint={hint}>
      <span className="with-unit">
        <input
          aria-label={name}
          type="text"
          aria-describedby={unitId}
          autoComplete="off"
          inputMode="numeric"
          pattern="[0-9]{0,9}"
          title="0부터 999999999 사이 정수로 입력하세요"
          placeholder="미입력"
          value={raw}
          onChange={(e) => {
            const text = e.target.value
            setRaw(text)
            const valid = /^[0-9]{0,9}$/.test(text)
            e.target.setCustomValidity(valid ? '' : '최대 9자리의 음이 아닌 정수를 입력하세요')
            if (valid) set(text === '' ? null : Number(text))
          }}
        />
        <small id={unitId}>{unit}</small>
      </span>
    </Field>
  )
}
export function SourcePick({
  p,
  value,
  set,
  dataOnly = false,
}: {
  p: Project
  value: string
  set: (v: string) => void
  dataOnly?: boolean
}) {
  const sources = p.sources.filter((s) => !dataOnly || s.kind === 'data')
  return (
    <Field
      name={dataOnly ? '관측 자료' : '연결 근거'}
      full
      hint={sources.length ? undefined : '근거와 사례에서 자료를 먼저 등록하세요'}
    >
      <select
        aria-label={dataOnly ? '관측 자료' : '연결 근거'}
        value={value}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">미연결</option>
        {value && !sources.some((s) => s.id === value) && (
          <option value={value}>연결할 수 없는 출처</option>
        )}
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {sourceChoiceLabel(p, s.id, sources)}
          </option>
        ))}
      </select>
    </Field>
  )
}
type Submit = () => Promise<void> | void
export function EditDialog({
  title,
  description,
  children,
  close,
  submit,
  label = '적용',
  wide = true,
  warning,
  remove,
  disableDelete,
}: Child & {
  title: string
  description?: string
  close: Close
  submit: Submit
  label?: string
  wide?: boolean
  warning?: string
  remove?: Submit
  disableDelete?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [changed, setChanged] = useState(false)
  const [discard, setDiscard] = useState(false)
  const end = () => {
    if (changed) {
      setDiscard(true)
      setConfirm(false)
    } else close()
  }
  useEffect(() => {
    if (!changed) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changed])
  async function run(action: Submit) {
    setBusy(true)
    setError('')
    try {
      await action()
      close()
    } catch (e) {
      setError(explain(e))
      setConfirm(false)
    } finally {
      setBusy(false)
    }
  }
  function send(e: FormEvent) {
    e.preventDefault()
    if (!busy && !discard && !confirm) void run(submit)
  }
  return (
    <Modal title={title} description={description} locked={busy} wide={wide} close={end}>
      <form
        onSubmit={send}
        onChange={() => setChanged(true)}
        autoComplete="off"
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest('[data-field-change]')) setChanged(true)
        }}
      >
        <div className="modal-body">
          <fieldset className="form-grid" disabled={busy || discard || confirm}>
            {children}
          </fieldset>
          {disableDelete && <small className="muted">{disableDelete}</small>}
        </div>
        <div className="modal-footer">
          {error && <Problem>{error}</Problem>}
          {confirm || discard ? (
            <div className="confirm-line" role="alert">
              <span>{discard ? '입력한 변경을 버릴까요?' : warning || '이 항목을 삭제할까요?'}</span>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setDiscard(false)
                  setConfirm(false)
                }}
              >
                계속 편집
              </button>
              <button
                type="button"
                className="btn red"
                disabled={busy}
                onClick={() => {
                  if (discard) close()
                  else if (remove) void run(remove)
                }}
              >
                {discard ? '변경 버리기' : '삭제 확인'}
              </button>
            </div>
          ) : (
            <div className="row">
              {remove && (
                <button
                  type="button"
                  className="text-btn danger push"
                  disabled={busy || !!disableDelete}
                  onClick={() => setConfirm(true)}
                >
                  삭제
                </button>
              )}
              <button type="button" className="btn" disabled={busy} onClick={end}>
                취소
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                <Check />
                {busy ? '처리 중' : label}
              </button>
            </div>
          )}
        </div>
      </form>
    </Modal>
  )
}
