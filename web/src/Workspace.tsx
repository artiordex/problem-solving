/*
 * 파일명: Workspace.tsx
 * 경로: web/src/Workspace.tsx
 * 목적: 접근키 연결·기록 선택·버전 복원·자료 재사용·JSON 가져오기 절차를 제공함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  History,
  KeyRound,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { ApiFailure, explain, readUtf8 } from './api.ts'
import type { Client } from './api.ts'
import { fullName, kinds, localTime, uid } from './model.ts'
import type { Role, Saved, Source, Summary } from './model.ts'
import { Blank, Modal, Problem, Tag, Text } from './ui.tsx'
import type { Close, Lab } from './ui.tsx'
import { VersionChanges } from './VersionChanges.tsx'

export const roleLabels: Record<Role, string> = { guest: '체험 모드', viewer: '열람자', editor: '편집자' }
type ToClose = { close: Close }
export function Access({
  api,
  role,
  close,
  login,
  leave,
}: { api: Client; role: Role; login: (k: string) => Promise<void>; leave: Close } & ToClose) {
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState(false)
  async function check() {
    setBusy(true)
    setError('')
    setChecked(false)
    try {
      const response = await api.readiness()
      if (response.ok && response.latestVersions && response.syntheticAnalysis) setChecked(true)
      else setError('보관함과 분석기 상태를 확인할 수 없습니다')
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  async function submit() {
    setBusy(true)
    try {
      await login(key.trim())
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="작업 공간 연결" close={close} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        autoComplete="off"
      >
        <div className="modal-body stack compact">
          <div className="notice">
            <ShieldCheck />
            현재 {roleLabels[role]} · 이 탭에는 최대 12시간 유효한 세션만 보관합니다
          </div>
          {role === 'guest' && (
            <p>
              체험 중에는 입력한 내용을 서버에 저장하지 않습니다. 편집자로 연결하면 현재 작업을 이어갈 수
              있습니다
            </p>
          )}
          {role === 'editor' && (
            <div className="well">
              <button type="button" className="btn" disabled={busy} onClick={() => void check()}>
                <Database />
                보관함과 분석기 점검
              </button>
              <p role="status">
                {checked
                  ? '최신 기록 일치 · 합성 분석 통과'
                  : '저장하지 않고 최신 기록과 합성 예제의 계산 결과를 확인합니다'}
              </p>
            </div>
          )}
          <Text
            name="로컬 접근키"
            type="password"
            value={key}
            set={setKey}
            required
            placeholder="편집키 또는 열람키"
          />
          <div className="well">
            <strong>접근키는 어디서 찾나요?</strong>
            <p>
              서버가 실행 중인 컴퓨터의 자료 폴더에서 편집자는 <code>editor.key</code>, 열람자는{' '}
              <code>viewer.key</code>를 확인하세요
            </p>
            <p>
              기본 폴더는 <code>.ksolve</code>, 미리보기는 <code>.ksolve-preview</code>입니다. 접근키를
              외부로 전송하지 마세요
            </p>
          </div>
          {error && <Problem>{error}</Problem>}
        </div>
        <div className="modal-footer row wrap">
          {role !== 'guest' && (
            <button type="button" className="text-btn danger push" onClick={leave} disabled={busy}>
              연결 해제
            </button>
          )}
          <button className="btn primary" disabled={busy || !key.trim()}>
            <KeyRound />
            연결하기
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function Records({
  api,
  close,
  select,
  demo,
  current,
  history,
  restore,
  sourceMode = false,
}: ToClose & {
  api: Client
  select: (v: Saved) => void
  demo?: Close
  current: Saved | null
  history?: boolean
  restore?: (s: Saved) => void
  sourceMode?: boolean
}) {
  const [rows, setRows] = useState<Summary[]>([])
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const pageSize = 25
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Saved | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const data =
          history && current ? (await api.history(current.id)).versions : (await api.list()).projects
        if (!cancelled) setRows(data)
      } catch (e) {
        if (!cancelled) setError(explain(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [api, history, current, retry])
  async function open(row: Summary) {
    setWorking(true)
    try {
      const result = await api.get(row.id, history ? row.revision : undefined)
      if (history) setPreview(result)
      else select(result)
    } catch (e) {
      setError(explain(e))
    } finally {
      setWorking(false)
    }
  }
  const filtered = rows.filter(
    (r) =>
      (!sourceMode || r.id !== current?.id) &&
      (history && /^v?\d+$/i.test(query.trim())
        ? r.revision === Number(query.trim().replace(/^v/i, ''))
        : [r.region, r.dong, r.field, r.title, history ? (r.status === 'draft' ? '초안' : '확정') : '']
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase().trim())),
  )
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1))
  return (
    <Modal
      title={history ? '저장 이력' : sourceMode ? '근거를 가져올 연구' : '연구 보관함'}
      close={close}
      locked={working}
      wide
    >
      <div className="modal-body stack compact">
        {history && (
          <p className="muted">
            선택한 버전을 열어 확인할 수 있습니다. 복원 시 현재 기록을 보존하고 새 초안 버전을 만듭니다
          </p>
        )}
        {preview ? (
          <div className="stack compact">
            <button className="text-btn start" onClick={() => setPreview(null)}>
              <ChevronLeft />
              이력 목록
            </button>
            <div className="well">
              <h3>
                {preview.title} · v{preview.revision}
              </h3>
              <p>
                {fullName(preview.project)} · {localTime(preview.updatedAt)} ·{' '}
                {preview.status === 'confirmed' ? '확정' : '초안'}
              </p>
              <p>{preview.project.problem}</p>
              <p>
                자료 {preview.project.sources.length}건 · 구역 {preview.project.zones.length}개 · 대안{' '}
                {preview.project.options.length}개
              </p>
              <p>{preview.project.decision.reason}</p>
            </div>
            {current && current.revision !== preview.revision && (
              <VersionChanges from={current} to={preview} />
            )}
            <details>
              <summary>원본 JSON 보기</summary>
              <pre>{JSON.stringify(preview.project, null, 2)}</pre>
            </details>
            {restore && preview.revision !== current?.revision && (
              <button type="button" className="btn primary start" onClick={() => restore(preview)}>
                <History />이 버전을 새 초안으로 복원
              </button>
            )}
          </div>
        ) : (
          <>
            {(!history || rows.length > pageSize) && (
              <label className="search">
                <Search />
                <input
                  type="search"
                  placeholder={history ? '버전 번호, 제목, 초안 또는 확정' : '제목, 지역, 분야로 찾기'}
                  aria-label={history ? '저장 이력 검색' : '연구 검색'}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setPage(0)
                  }}
                />
              </label>
            )}
            {!loading && !error && filtered.length > pageSize && (
              <div className="row wrap between">
                <button
                  className="text-btn"
                  disabled={working || !visiblePage}
                  onClick={() => setPage(visiblePage - 1)}
                >
                  이전 기록
                </button>
                <span aria-live="polite">
                  {visiblePage * pageSize + 1}~{Math.min((visiblePage + 1) * pageSize, filtered.length)} /{' '}
                  {filtered.length}건
                </span>
                <button
                  className="text-btn"
                  disabled={working || (visiblePage + 1) * pageSize >= filtered.length}
                  onClick={() => setPage(visiblePage + 1)}
                >
                  다음 기록
                </button>
              </div>
            )}
            {loading ? (
              <p role="status">저장 기록 확인 중</p>
            ) : error ? (
              <>
                <Problem>{error}</Problem>
                <button
                  className="btn start"
                  onClick={() => {
                    setLoading(true)
                    setError('')
                    setRetry((r) => r + 1)
                  }}
                >
                  다시 시도
                </button>
              </>
            ) : !filtered.length ? (
              <Blank title={query ? '일치하는 연구가 없습니다' : '저장된 연구가 없습니다'}>
                다른 조건을 선택하거나 새 연구를 저장해 주세요
              </Blank>
            ) : (
              <div className="records">
                {filtered.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize).map((r) => (
                  <button key={r.id + '-' + r.revision} disabled={working} onClick={() => void open(r)}>
                    <div>
                      <strong>{r.title}</strong>
                      <small>
                        {fullName(r)} · {r.field || '분야 미입력'} · {localTime(r.updatedAt)} · v
                        {r.revision}
                      </small>
                    </div>
                    {r.id === current?.id && r.revision === current?.revision && (
                      <Tag kind="blue">현재</Tag>
                    )}
                    {r.status === 'confirmed' ? <Tag kind="check">확정</Tag> : <Tag>초안</Tag>}
                    <ChevronRight />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {demo && (
        <div className="modal-footer row wrap">
          <button type="button" className="text-btn" onClick={demo}>
            처음 합성 예제 열기
            <ArrowRight />
          </button>
        </div>
      )}
    </Modal>
  )
}
export function CopySources({
  api,
  close,
  current,
  lab,
}: { api: Client; current: Saved | null; lab: Lab } & ToClose) {
  const [from, setFrom] = useState<Saved | null>(null)
  const [rows, setRows] = useState<Source[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!from) return <Records api={api} close={close} current={current} sourceMode select={setFrom} />
  const permitted = from.project.mode === lab.p.mode
  async function apply() {
    setBusy(true)
    try {
      await lab.apply({
        ...lab.p,
        sources: [...lab.p.sources, ...rows.map((r) => ({ ...r, id: uid() }))],
      })
      close()
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="근거 선택" locked={busy} close={close}>
      <div className="modal-body stack compact">
        <button
          className="text-btn start"
          disabled={busy}
          onClick={() => {
            setRows([])
            setFrom(null)
            setError('')
          }}
        >
          <ChevronLeft />
          연구 다시 선택
        </button>
        <h3>
          {from.title} · v{from.revision}
        </h3>
        {!permitted ? (
          <Problem>합성 자료와 공개자료 연구 사이에는 근거를 복사할 수 없습니다</Problem>
        ) : !from.project.sources.length ? (
          <p>등록된 자료가 없습니다</p>
        ) : (
          from.project.sources.map((s) => {
            const used = lab.p.sources.some(
              (r) =>
                r.locator === s.locator &&
                r.date === s.date &&
                r.name === s.name &&
                r.finding === s.finding &&
                r.caveat === s.caveat &&
                r.kind === s.kind,
            )
            return (
              <label key={s.id} className="check-item">
                <input
                  type="checkbox"
                  disabled={used || busy}
                  checked={used || rows.includes(s)}
                  onChange={(e) => setRows(e.target.checked ? [...rows, s] : rows.filter((i) => i !== s))}
                />
                <span>
                  {s.name} {used && '· 이미 등록됨'}
                  <small>
                    {s.date} · {kinds[s.kind]} · {s.locator}
                  </small>
                </span>
              </label>
            )
          })
        )}
        {error && <Problem>{error}</Problem>}
      </div>
      <div className="modal-footer row">
        <button
          className="btn primary"
          disabled={busy || !permitted || !rows.length}
          onClick={() => void apply()}
        >
          <Check />
          선택한 {rows.length}건 복사
        </button>
      </div>
    </Modal>
  )
}
export function Import({ close, load }: ToClose & { load: (original: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [file, setFile] = useState<File | null>(null)
  async function send(f: File) {
    setBusy(true)
    setError('')
    try {
      const text = await readUtf8(f)
      await load(text)
    } catch (e) {
      setError(
        e instanceof ApiFailure
          ? e.message
          : e instanceof SyntaxError || (e instanceof Error && e.message.startsWith('Ksolve'))
            ? '올바른 Ksolve 연구 JSON v1 파일을 선택하세요'
            : explain(e),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="연구 JSON 불러오기" locked={busy} close={close}>
      <div className="modal-body stack">
        <p className="notice">
          <Database />
          원본을 그대로 두고 별도 초안으로 엽니다. 서버에서 근거를 다시 검증하며 기존 확정 상태는 가져오지
          않습니다
        </p>
        <label className="field">
          공개·합성 자료만 포함한 연구 파일 (최대 256 KiB)
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={(e) => {
              setError('')
              setFile(e.target.files?.[0] ?? null)
            }}
          />
        </label>
        {error && <Problem>{error}</Problem>}
      </div>
      <div className="modal-footer row">
        <button
          className="btn primary"
          type="button"
          disabled={busy || !file}
          onClick={() => {
            if (file) void send(file)
          }}
        >
          <Upload />
          검증 후 열기
        </button>
      </div>
    </Modal>
  )
}
