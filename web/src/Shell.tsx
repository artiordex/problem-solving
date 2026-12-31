/*
 * 파일명: Shell.tsx
 * 경로: web/src/Shell.tsx
 * 목적: 연구 단계와 역할별로 가능한 작업을 데스크톱과 모바일에서 동일하게 제공함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useLayoutEffect, useRef } from 'react'
import {
  Archive,
  ArrowRight,
  BookMarked,
  Boxes,
  ChevronDown,
  CircleHelp,
  CircleUserRound,
  Compass,
  Download,
  FileCheck2,
  FileJson,
  FilePlus2,
  FlaskConical,
  GitFork,
  History,
  KeyRound,
  LayoutDashboard,
  MapPinned,
  Menu,
  Save,
  Scale,
  Upload,
  X,
} from 'lucide-react'
import logo from '../../assets/brand/ksolve.svg'
import { blocks, labels, steps } from './model.ts'
import type { Page, Role, Saved } from './model.ts'
import type { Close, Lab } from './ui.tsx'
import { Modal, Tag } from './ui.tsx'
import { roleLabels } from './Workspace.tsx'
const icons = {
  home: LayoutDashboard,
  project: Compass,
  evidence: BookMarked,
  diagnosis: MapPinned,
  causes: GitFork,
  options: Scale,
  decision: FileCheck2,
}
export type Panel =
  | 'access'
  | 'records'
  | 'history'
  | 'copy'
  | 'create'
  | 'import'
  | 'help'
  | 'conflict'
  | 'recover'
  | 'duplicate'
  | 'discard'
  | 'save'
type MenuProps = {
  lab: Lab
  page: Page
  role: Role
  current: Saved | null
  show: (panel: Panel) => void
  demo: Close
  download: Close
}
export function Navigation({ lab: { a, p, go }, page, role, current, show, demo, download }: MenuProps) {
  const pending = blocks(a)
  const progress = steps.filter((s) => !pending.some((i) => i.step === s)).length
  const navEntry = (id: Page) => {
    const Icon = icons[id]
    const open = pending.some((i) => i.step === id)
    return (
      <button
        key={id}
        type="button"
        aria-current={page === id ? 'page' : undefined}
        aria-description={open ? '확인 필요' : undefined}
        onClick={() => go(id)}
      >
        <Icon />
        {labels[id]}
        {open && <span className="nav-dot" aria-hidden="true" />}
      </button>
    )
  }
  return (
    <div className="navigation">
      <button className="brand" onClick={() => go('home')}>
        <img src={logo} alt="" />
        Ksolve
      </button>
      <nav aria-label="작업 공간">
        <button className="project-switch" onClick={() => show(role === 'guest' ? 'access' : 'records')}>
          <Boxes />
          <span>{p.title}</span>
          <ChevronDown />
        </button>
        {role !== 'viewer' && (
          <button className="new-research" onClick={() => show('create')}>
            <FilePlus2 />새 연구
          </button>
        )}
      </nav>
      <nav aria-label="연구 과정">
        <div className="nav-heading">
          <span>연구 과정</span>
          <span>
            {progress} / {steps.length}
          </span>
        </div>
        {navEntry('home')}
        {steps.map(navEntry)}
      </nav>
      <nav aria-label="자료 관리">
        <div className="nav-heading">자료 관리</div>
        {role !== 'guest' && (
          <button onClick={() => show('records')}>
            <Archive />
            연구 보관함
          </button>
        )}
        {current && (
          <button onClick={() => show('history')}>
            <History />
            저장 이력
          </button>
        )}
        {role !== 'viewer' && (
          <button onClick={() => show('import')}>
            <Upload />
            JSON 불러오기
          </button>
        )}
        <button onClick={download}>
          <FileJson />
          JSON 내보내기
        </button>
        <button onClick={demo}>
          <FlaskConical />
          합성 예제 열기
        </button>
      </nav>
      <div className="nav-bottom">
        <button onClick={() => show('help')}>
          <CircleHelp />
          이용 안내
        </button>
        <button className="account" onClick={() => show('access')}>
          <CircleUserRound />
          <span>
            <strong>{roleLabels[role]}</strong>
            <small>{role === 'guest' ? '접근키 연결' : '로컬 작업 공간'}</small>
          </span>
          <KeyRound />
        </button>
      </div>
    </div>
  )
}
export function MobileNav({ close, ...props }: MenuProps & { close: Close }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="mobile-nav"
      aria-label="전체 메뉴"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <button className="icon-btn menu-close" aria-label="메뉴 닫기" onClick={close}>
        <X />
      </button>
      <Navigation {...props} />
    </dialog>
  )
}
export function Top({
  page,
  role,
  current,
  pending,
  changed,
  menu,
  show,
  save,
  handoff,
  canDownload,
  synthetic,
}: {
  page: Page
  role: Role
  current: Saved | null
  pending: boolean
  changed: boolean
  menu: Close
  show: (p: Panel) => void
  save: Close
  handoff: Close
  canDownload: boolean
  synthetic: boolean
}) {
  return (
    <header className="topbar">
      <button className="icon-btn mobile-trigger" aria-label="메뉴 열기" onClick={menu}>
        <Menu />
      </button>
      <div className="breadcrumb">
        <span>연구실</span>
        <span>/</span>
        <strong>{labels[page]}</strong>
      </div>
      {synthetic && page !== 'home' && <Tag kind="demo">합성 예제</Tag>}
      <div className="top-actions">
        {role === 'guest' ? (
          <>
            <span className="status-text">{changed ? '저장되지 않은 변경' : '체험 모드 · 저장 전'}</span>
            <button className="btn" onClick={() => show('access')}>
              <KeyRound />
              접근키 연결
            </button>
          </>
        ) : (
          <>
            {current && (
              <button className="icon-btn" aria-label="현재 버전 이력" onClick={() => show('history')}>
                <History />
              </button>
            )}
            <span className="version">{current ? 'v' + current.revision : ''}</span>
            {role === 'viewer' && <Tag kind="muted">열람 전용</Tag>}
            <span className="status-text">
              {changed ? '저장 전' : !current ? '예제' : current.status === 'draft' ? '초안' : '확정'}
            </span>
            {canDownload ? (
              <button className="btn primary" disabled={pending} onClick={handoff}>
                <Download />
                Kdoc 초안
              </button>
            ) : (
              role === 'editor' && (
                <button
                  className="btn primary"
                  onClick={save}
                  disabled={pending || (!!current && !changed)}
                >
                  <Save />
                  {!current ? '연구 저장' : changed ? '변경 저장' : '저장됨'}
                </button>
              )
            )}
          </>
        )}
      </div>
    </header>
  )
}
export function Help({ close }: { close: Close }) {
  return (
    <Modal title="Ksolve 이용 안내" close={close}>
      <div className="modal-body stack compact">
        <p>
          한 행정동에서 지원을 받지 못하는 사람이 얼마나 되는지 확인하고, 같은 기간과 예산으로 여러
          해결책을 비교합니다
        </p>
        <ol className="guide">
          <li>
            <strong>문제와 근거</strong>
            <p>실제 공개자료와 합성 예제를 분리하세요. 관측 자료에는 기준일과 출처 위치를 적습니다</p>
          </li>
          <li>
            <strong>지역 진단과 원인 가설</strong>
            <p>
              구역 간 중복을 제외하고 같은 분모 정의·행정 경계를 사용하세요. 가설에는 근거 또는 질문을
              붙입니다
            </p>
          </li>
          <li>
            <strong>대안 비교</strong>
            <p>예산은 만 원, 인원은 명 단위입니다. 효과 추정에는 근거와 가정, 한계가 필요합니다</p>
          </li>
          <li>
            <strong>저장과 인계</strong>
            <p>
              적용 후 상단에서 직접 저장하세요. 편집자가 실행안을 확정하면 Kdoc의 문서 조립에서 사용할
              Markdown을 받을 수 있습니다
            </p>
          </li>
        </ol>
        <p className="notice">
          체험 모드에서는 입력이 자동 저장되지 않습니다. 연구 JSON은 현재 입력만 보관하며 접근키와 이력은
          포함하지 않습니다
        </p>
        <p className="muted">
          외부 서비스로 자료를 보내지 않습니다. 설정된 기기에서는 편집자가 자료를 대조하고 직접 요청할
          때만 로컬 AI에 문제 정의와 선택한 근거의 제목·유형·내용·한계를 전달합니다. 제안은 편집해서
          적용할 수 있으며 출처와 추정 가정은 연구자가 확인해야 합니다
        </p>
        <button className="btn primary start" onClick={close}>
          연구로 돌아가기
          <ArrowRight />
        </button>
      </div>
    </Modal>
  )
}
