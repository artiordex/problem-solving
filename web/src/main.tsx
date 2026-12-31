/*
 * 파일명: main.tsx
 * 경로: web/src/main.tsx
 * 목적: 세션 키를 주소에서 제거하고 실패 시 명시적인 재시도를 허용함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { createRoot } from 'react-dom/client'
import { LoaderCircle } from 'lucide-react'
import { App, start } from './App.tsx'
import { readShared, SharedView } from './SharedView.tsx'
import { ApiFailure, client, explain, readKey, rememberKey, takeTicket } from './api.ts'
import logo from '../../assets/brand/ksolve.svg'
import 'pretendard/dist/web/variable/pretendardvariable.css'
import './style.css'

const root = createRoot(document.getElementById('root')!)
let generation = 0
async function mount(token: string, ticket: string | null = null) {
  const turn = ++generation
  root.render(
    <div className="initial" role="status">
      <LoaderCircle className="spin" />
      연구실을 열고 있습니다
    </div>,
  )
  try {
    if (ticket !== null) {
      rememberKey('')
      token = ''
      if (!/^(?:launch|share)_[a-f0-9]{64}$/.test(ticket))
        throw new ApiFailure(401, '연결 코드가 올바르지 않습니다')
      token = (await client(ticket).connect()).token
      if (turn !== generation) {
        void client(token)
          .disconnect()
          .catch(() => {})
        return
      }
      ticket = null
    }
    const api = client(token)
    const info = token ? await api.session() : undefined
    if (turn !== generation) return
    const leave = () => {
      history.replaceState(null, '', '/')
      void mount('')
    }
    if (info?.scope?.type === 'handoff') {
      const scope = info.scope
      const record = await readShared(api, scope)
      if (turn !== generation) return
      rememberKey(token)
      root.render(<SharedView token={token} scope={scope} record={record} leave={leave} />)
      return
    }
    if (location.pathname === '/view') throw new ApiFailure(401, '유효한 확정본 열람 링크를 사용하세요')
    const session = await start(token, info)
    if (turn !== generation) return
    rememberKey(token)
    root.render(<App session={session} leave={leave} />)
  } catch (e) {
    if (turn !== generation) return
    if (e instanceof ApiFailure && e.status === 401) rememberKey('')
    root.render(
      <main className="initial">
        <img src={logo} alt="Ksolve" width={52} height={52} />
        <h1>작업 공간을 열 수 없습니다</h1>
        <p role="alert">{explain(e)}</p>
        <div className="row wrap">
          {!(e instanceof ApiFailure && e.status === 401) && (
            <button className="btn primary" onClick={() => void mount(token, ticket)}>
              다시 시도
            </button>
          )}
          {(!!token || ticket !== null || location.pathname === '/view') && (
            <button
              className="btn"
              onClick={() => {
                rememberKey('')
                history.replaceState(null, '', '/')
                void mount('')
              }}
            >
              체험 모드 열기
            </button>
          )}
        </div>
      </main>,
    )
  }
}
window.addEventListener('hashchange', () => {
  const ticket = takeTicket()
  if (ticket === null) return
  // 같은 주소의 다른 연결 링크로 이동할 때도 저장 전 편집본의 이탈 경고를 적용함
  if (
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })) &&
    !window.confirm('다른 연결로 바꾸면 이 탭의 저장 전 입력이 사라집니다. 계속할까요?')
  )
    return
  void mount('', ticket)
})
void mount(readKey(), takeTicket())
