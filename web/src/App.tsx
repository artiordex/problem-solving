/*
 * 파일명: App.tsx
 * 경로: web/src/App.tsx
 * 목적: 브라우저 편집본과 저장 버전을 구분해 충돌·복원·인계를 처리함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleCheck, LoaderCircle, X } from 'lucide-react'
import { ApiFailure, client, explain, rememberKey } from './api.ts'
import { emptyProject, labels } from './model.ts'
import type { Analysis, Page, Project, Role, Saved } from './model.ts'
import { download, parseBackup, renderHandoff } from './handoff.ts'
import { Decision, Options } from './Comparison.tsx'
import { ShareLinks } from './ShareLinks.tsx'
import { ProjectDialog } from './Editors.tsx'
import { Causes, Diagnosis, Evidence, ProjectPage } from './Research.tsx'
import { Overview } from './Overview.tsx'
import { Access, CopySources, Import, Records } from './Workspace.tsx'
import { Help, MobileNav, Navigation, Top } from './Shell.tsx'
import type { Panel } from './Shell.tsx'
import { Modal, Problem } from './ui.tsx'
import type { Lab } from './ui.tsx'

export type Draft = { p: Project; a: Analysis; saved: Saved | null; changed: boolean }
export type Session = {
  token: string
  role: Role
  workspace: string | null
  draft: Draft
  notice?: string
}
export function savedDraft(record: Saved): Draft {
  return { p: record.project, a: record.analysis, saved: record, changed: false }
}
async function preview(token = ''): Promise<Draft> {
  const api = client(token)
  const p = await api.demo()
  return { p, a: await api.evaluate(p), saved: null, changed: false }
}
export async function start(
  token: string,
  checked?: Awaited<ReturnType<ReturnType<typeof client>['session']>>,
): Promise<Session> {
  if (!token) return { token: '', role: 'guest', workspace: null, draft: await preview() }
  const api = client(token)
  const { role, workspace, scope } = checked ?? (await api.session())
  if (scope?.type === 'handoff')
    throw new ApiFailure(403, '이 링크에서는 지정한 확정본만 열람할 수 있습니다')
  const { projects } = await api.list()
  if (!projects.length) return { role, workspace, token, draft: await preview(token) }
  try {
    return { role, workspace, token, draft: savedDraft(await api.get(projects[0].id)) }
  } catch (e) {
    if (!(e instanceof ApiFailure) || e.status !== 503) throw e
    return {
      role,
      workspace,
      token,
      draft: await preview(token),
      notice:
        '최근 연구를 열지 못해 합성 예제를 표시합니다. 연구 보관함에서 다른 기록을 여세요. ' + e.message,
    }
  }
}
export function App({ session, leave }: { session: Session; leave: () => void }) {
  const [role, setRole] = useState<Role>(session.role)
  const [token, setToken] = useState(session.token)
  const [workspace, setWorkspace] = useState(session.workspace)
  const [draft, setDraft] = useState(session.draft)
  const [generation, setGeneration] = useState(0)
  const [page, setPage] = useState<Page>('home')
  const [panel, setPanel] = useState<Panel | null>(null)
  const [mobile, setMobile] = useState(false)
  const [error, setError] = useState(session.notice || '')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [target, setTarget] = useState<Saved | null>(null)
  const continuation = useRef<{ accept: () => void; cancel?: () => void } | null>(null)
  const main = useRef<HTMLElement>(null)
  const api = useMemo(() => client(token), [token])
  const { p, a, saved, changed } = draft
  const confirmed = !changed && saved?.status === 'confirmed' && a.ready
  const dirty = !saved || changed
  const canEdit = role !== 'viewer'
  const closing = () => setPanel(null)
  const notify = (message: string) => {
    setError('')
    setToast(message)
  }
  function focusPage() {
    requestAnimationFrame(() => {
      main.current?.focus({ preventScroll: true })
      window.scrollTo({ top: 0 })
    })
  }
  function go(to: Page) {
    setPage(to)
    setMobile(false)
    focusPage()
  }
  function guard(action: () => void, cancel?: () => void) {
    if (!changed) {
      action()
      return
    }
    continuation.current = { accept: action, cancel }
    setPanel('discard')
  }
  function cancelSwitch() {
    continuation.current?.cancel?.()
    continuation.current = null
    closing()
  }
  function show(open: Panel) {
    setMobile(false)
    if (open === 'create' || open === 'import') guard(() => setPanel(open))
    else setPanel(open)
  }
  function replace(value: Draft, section: Page = 'home') {
    setGeneration((g) => g + 1)
    setDraft(value)
    setError('')
    setPanel(null)
    go(section)
  }
  function install(session: Session) {
    if (token && token !== session.token) void api.disconnect().catch(() => {})
    rememberKey(session.token)
    setRole(session.role)
    setToken(session.token)
    setWorkspace(session.workspace)
    replace(session.draft)
    if (session.notice) setError(session.notice)
  }
  async function operation(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setPanel(null)
    try {
      await action()
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 409 && saved) setPanel('conflict')
      else setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  function demo() {
    setMobile(false)
    guard(
      () =>
        void operation(async () => {
          replace(await preview())
          notify('합성 예제를 열었습니다')
        }),
    )
  }
  async function apply(next: Project) {
    // 결과가 현재 입력과 일치할 때만 교체함. 미검증 변경은 확정본에 섞지 않음
    const analysis = await api.evaluate(next)
    setDraft({ p: next, a: analysis, saved, changed: true })
    notify(
      role === 'guest'
        ? '적용했습니다. JSON으로 보관하거나 편집자로 연결하세요'
        : '적용했습니다. 변경 내용을 저장하세요',
    )
  }
  async function create(next: Project) {
    if (role === 'editor') {
      replace(savedDraft(await api.save(next, null)), 'evidence')
      notify('새 연구를 초안으로 저장했습니다')
    } else {
      replace({ p: next, a: await api.evaluate(next), changed: true, saved: null }, 'evidence')
      notify('체험 모드에서 새 연구를 시작했습니다')
    }
  }
  function persist(copy = false, restore?: Saved) {
    void operation(async () => {
      const result = await api.save(restore?.project ?? p, copy ? null : saved, copy ? saved : null)
      if (restore) replace(savedDraft(result))
      else setDraft(savedDraft(result))
      notify(
        (restore
          ? '과거 기록을 새 초안으로 복원했습니다'
          : copy
            ? '별도 연구로 저장했습니다'
            : '초안을 저장했습니다') +
          ' · v' +
          result.revision,
      )
    })
  }
  function save() {
    if (saved?.status === 'confirmed') setPanel('save')
    else persist()
  }
  function confirm(reviewed: string[]) {
    if (role !== 'editor' || !saved || dirty || !a.ready) return
    void operation(async () => {
      const result = await api.finalize(saved, reviewed)
      setDraft(savedDraft(result))
      notify('실행안을 확정했습니다 · v' + result.revision)
    })
  }
  function handoff() {
    if (!confirmed || !saved) return
    void operation(async () => {
      const record = await api.handoff(saved.id)
      if (
        record.revision !== saved.revision ||
        record.id !== saved.id ||
        record.status !== 'confirmed' ||
        !record.analysis.ready
      ) {
        setPanel('conflict')
        return
      }
      download(renderHandoff(record), 'md', 'Kdoc-v' + record.revision)
      notify('Kdoc용 Markdown 초안을 만들었습니다')
    })
  }
  async function login(key: string) {
    if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new ApiFailure(401, '64자리 로컬 접근키를 확인하세요')
    const { token: nextKey } = await client(key.toLowerCase()).connect()
    const next = client(nextKey)
    const release = () => void next.disconnect().catch(() => {})
    try {
      const { role: newRole, workspace: nextWorkspace } = await next.session()
      if ((role === 'guest' || role === 'editor') && newRole === 'editor') {
        // 복원본에는 원본과 ID·버전이 같은 서로 다른 내용이 존재할 수 있음
        if (role === 'editor' && (!workspace || workspace !== nextWorkspace) && (saved || changed)) {
          install({
            token: nextKey,
            role: newRole,
            workspace: nextWorkspace,
            draft: { p, a, saved: null, changed: true },
            notice:
              '다른 작업 공간에 연결했습니다. 이전 탭의 입력은 저장 전 별도 초안으로 분리했습니다. 현재 저장소의 연구를 보려면 연구 보관함을 여세요',
          })
          return
        }
        if (token) void api.disconnect().catch(() => {})
        rememberKey(nextKey)
        setToken(nextKey)
        setRole(newRole)
        setWorkspace(nextWorkspace)
        closing()
        notify('편집자로 연결했습니다. 현재 작업을 저장하거나 보관함을 열어 보세요')
      } else {
        const nextSession = await start(nextKey)
        guard(() => install(nextSession), release)
      }
    } catch (e) {
      release()
      throw e
    }
  }
  function disconnect() {
    guard(() => {
      rememberKey('')
      void api.disconnect().catch(() => {})
      // 재연결을 기다리지 않고 화면과 탭의 편집 권한을 함께 해제함
      leave()
    })
  }
  function json() {
    setMobile(false)
    download(JSON.stringify(p), 'json', 'project-v1')
    notify('현재 연구 입력을 JSON으로 보관했습니다')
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
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3500)
    return () => window.clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    document.title = labels[page] + ' · Ksolve'
  }, [page])
  const lab: Lab = { p, a, go, canEdit, apply, inspect: api.evaluate }
  const menu = { lab, page, role, current: saved, show, demo, download: json }
  return (
    <>
      <div className="workspace" inert={busy} aria-busy={busy}>
        <a href="#main" className="skip">
          본문으로 이동
        </a>
        <aside className="sidebar">
          <Navigation {...menu} />
        </aside>
        <div className="stage">
          <Top
            page={page}
            role={role}
            current={saved}
            pending={busy}
            menu={() => setMobile(true)}
            show={show}
            changed={changed}
            save={save}
            handoff={handoff}
            synthetic={p.mode === 'synthetic'}
            canDownload={confirmed}
          />
          <main tabIndex={-1} ref={main} id="main">
            {error && (
              <Problem>
                <span className="push">{error}</span>
                <button className="text-btn" onClick={() => show('access')}>
                  연결 설정
                </button>
                <button className="icon-btn" aria-label="오류 닫기" onClick={() => setError('')}>
                  <X />
                </button>
              </Problem>
            )}
            {page === 'home' && <Overview key={generation} lab={lab} />}
            {page === 'project' && <ProjectPage lab={lab} />}
            {page === 'evidence' && (
              <Evidence
                key={generation}
                lab={lab}
                api={role === 'editor' ? api : undefined}
                copy={role === 'editor' ? () => show('copy') : undefined}
              />
            )}
            {page === 'diagnosis' && <Diagnosis lab={lab} />}
            {page === 'causes' && <Causes lab={lab} />}
            {page === 'options' && <Options lab={lab} />}
            {page === 'decision' && (
              <Decision
                key={generation + '-' + saved?.revision}
                lab={lab}
                share={
                  role === 'editor' && saved?.status === 'confirmed' ? (
                    <ShareLinks
                      key={saved.id + '-' + saved.revision}
                      api={api}
                      saved={saved}
                      canIssue={confirmed}
                    />
                  ) : undefined
                }
                actions={{
                  rechecks: changed ? [] : (saved?.review ?? []),
                  confirmed,
                  dirty,
                  guest: role === 'guest',
                  busy,
                  save,
                  confirm,
                  handoff,
                  access: () => show('access'),
                }}
              />
            )}
          </main>
        </div>
      </div>
      {busy && (
        <div className="busy" role="status">
          <LoaderCircle className="spin" />
          처리 중
        </div>
      )}
      <div role="status" aria-live="polite" className={toast ? 'toast' : 'sr-only'}>
        {toast && (
          <>
            <CircleCheck />
            {toast}
          </>
        )}
      </div>
      {mobile && <MobileNav {...menu} close={() => setMobile(false)} />}
      {panel === 'access' && (
        <Access api={api} role={role} login={login} close={closing} leave={disconnect} />
      )}
      {panel === 'help' && <Help close={closing} />}
      {panel === 'records' && (
        <Records
          api={api}
          current={saved}
          close={closing}
          demo={demo}
          select={(r) => guard(() => replace(savedDraft(r)))}
        />
      )}
      {panel === 'history' && saved && (
        <Records
          api={api}
          current={saved}
          close={closing}
          history
          select={() => {}}
          restore={
            role === 'editor'
              ? (r) => {
                  setTarget(r)
                  show('recover')
                }
              : undefined
          }
        />
      )}
      {panel === 'copy' && <CopySources lab={lab} api={api} current={saved} close={closing} />}
      {panel === 'create' && (
        <ProjectDialog p={emptyProject()} close={closing} submit={create} creating />
      )}
      {panel === 'import' && (
        <Import
          close={closing}
          load={async (original) => {
            // JSON.parse로 중복 키가 사라지기 전에 서버가 원문을 검사함
            const next = await api.verifyImport(original)
            const project = parseBackup(original)
            replace({ p: project, a: next, saved: null, changed: true })
            notify('검증한 입력을 별도 초안으로 열었습니다')
          }}
        />
      )}
      {panel === 'conflict' && saved && (
        <Modal close={closing} title="저장된 버전이 달라졌습니다">
          <div className="modal-body">
            다른 탭의 변경이 있거나 현재 버전에서 이 작업을 진행할 수 없습니다. 최신본을 열면 이 탭의 변경
            내용이 사라집니다
            {role === 'editor' && (
              <p>
                별도 저장하면 이 탭에서 연 v{saved.revision}의 미확인 항목과 변경에 따른 재검토 항목을 새
                연구에 유지합니다
              </p>
            )}
          </div>
          <div className="modal-footer row wrap">
            <button className="btn" onClick={closing}>
              계속 보기
            </button>
            <button
              className="btn"
              onClick={() => void operation(async () => replace(savedDraft(await api.get(saved.id))))}
            >
              최신본 열기
            </button>
            {role === 'editor' && (
              <button className="btn primary" onClick={() => persist(true)}>
                내 변경을 별도 연구로 저장
              </button>
            )}
          </div>
        </Modal>
      )}
      {panel === 'recover' && target && (
        <Modal close={closing} title={'v' + target.revision + '을 복원할까요?'}>
          <div className="modal-body">
            저장 이력은 그대로 유지되며 새 초안이 생성됩니다.{' '}
            {changed && '현재 저장하지 않은 변경은 사라집니다'}
          </div>
          <div className="modal-footer row">
            <button className="btn" onClick={closing}>
              취소
            </button>
            <button className="btn primary" onClick={() => persist(false, target)}>
              복원 확인
            </button>
          </div>
        </Modal>
      )}
      {panel === 'save' && (
        <Modal close={closing} title="수정본을 새 초안으로 저장할까요?">
          <div className="modal-body">
            기존 확정본은 이력에 보관됩니다. 변경 후에는 다시 확정해야 Kdoc 초안을 받을 수 있습니다
          </div>
          <div className="modal-footer row">
            <button className="btn" onClick={closing}>
              취소
            </button>
            <button className="btn primary" onClick={() => persist()}>
              새 초안으로 저장
            </button>
          </div>
        </Modal>
      )}
      {panel === 'discard' && (
        <Modal title="저장하지 않은 변경이 있습니다" close={cancelSwitch}>
          <div className="modal-body">
            계속하면 현재 탭에서 저장하지 않은 변경을 잃을 수 있습니다. JSON으로 보관하거나 편집자로
            저장한 뒤 진행하세요
          </div>
          <div className="modal-footer row wrap">
            <button className="btn" onClick={cancelSwitch}>
              돌아가기
            </button>
            <button className="btn" onClick={json}>
              JSON 보관
            </button>
            <button
              className="btn red"
              onClick={() => {
                closing()
                continuation.current?.accept()
                continuation.current = null
              }}
            >
              그대로 진행
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
