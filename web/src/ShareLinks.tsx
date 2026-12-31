/*
 * 파일명: ShareLinks.tsx
 * 경로: web/src/ShareLinks.tsx
 * 목적: 확정된 연구 한 버전의 열람 링크를 발급하고 활성 링크의 철회를 지원함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useState } from 'react'
import { Copy, Link2, RefreshCw } from 'lucide-react'
import { ApiFailure, explain } from './api.ts'
import type { Client, ShareLink } from './api.ts'
import type { Saved } from './model.ts'
import { localTime } from './model.ts'
import { Problem, SectionTitle, Tag } from './ui.tsx'

export function ShareLinks({ api, saved, canIssue }: { api: Client; saved: Saved; canIssue: boolean }) {
  const [links, setLinks] = useState<ShareLink[]>([])
  const [ttl, setTtl] = useState(3600)
  const [fresh, setFresh] = useState<(ShareLink & { url: string }) | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => {
    let current = true
    api
      .links(saved.id)
      .then((r) => {
        if (current) setLinks(r.links)
      })
      .catch((e) => {
        if (current) setError(explain(e))
      })
      .finally(() => {
        if (current) setBusy(false)
      })
    const cleanup = setInterval(() => {
      const now = Date.now()
      setLinks((list) => list.filter((link) => Date.parse(link.expiresAt) > now))
      setFresh((item) => (item && Date.parse(item.expiresAt) > now ? item : null))
    }, 10000)
    return () => {
      current = false
      clearInterval(cleanup)
    }
  }, [api, saved.id])
  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setMessage('')
    setError('')
    try {
      await work()
    } catch (e) {
      setError(
        e instanceof ApiFailure && e.status === 409
          ? '이 버전은 더 이상 최신 확정본이 아닙니다. 보관함에서 최신 연구를 여세요'
          : explain(e),
      )
    } finally {
      setBusy(false)
    }
  }
  const refresh = () =>
    run(async () => {
      const next = (await api.links(saved.id)).links
      setLinks(next)
      setFresh((item) => (item && next.some((l) => l.id === item.id) ? item : null))
      setMessage('활성 링크를 다시 확인했습니다')
    })
  const issue = () =>
    run(async () => {
      if (!canIssue) return
      const { ticket, ...link } = await api.issue(saved, ttl)
      if (link.revision !== saved.revision || !/^share_[a-f0-9]{64}$/.test(ticket))
        throw new ApiFailure(502, '새 링크를 확인하지 못했습니다. 활성 목록을 새로 고치세요')
      setLinks((list) => [link, ...list])
      setFresh({ ...link, url: location.origin + '/view#ticket=' + ticket })
      setMessage('열람 링크를 발급했습니다. 지금 주소를 복사하세요')
    })
  const revoke = (id: string) =>
    run(async () => {
      await api.revoke(saved.id, id)
      setLinks((list) => list.filter((l) => l.id !== id))
      setFresh((item) => (item?.id === id ? null : item))
      setMessage('링크와 연결된 탭의 열람 권한을 철회했습니다')
    })
  async function copy() {
    if (!fresh) return
    try {
      await navigator.clipboard.writeText(fresh.url)
      setMessage('열람 링크를 복사했습니다')
    } catch {
      setMessage('클립보드에 접근할 수 없습니다. 주소를 선택해 직접 복사하세요')
    }
  }
  return (
    <section className="card stack compact share-links" aria-label="확정본 링크 관리">
      <SectionTitle
        title="확정본 열람 링크"
        desc="같은 기기에서 링크를 가진 사람이 이 확정본의 모든 근거와 실행안을 열람하고 Kdoc 초안을 받을 수 있습니다. 다른 연구와 변경 이력은 보이지 않습니다."
      />
      <div className="row wrap">
        <select aria-label="열람 허용 시간" value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
          <option value={60}>1분</option>
          <option value={900}>15분</option>
          <option value={3600}>1시간</option>
          <option value={28800}>8시간</option>
          <option value={86400}>24시간</option>
        </select>
        <button className="btn" disabled={!canIssue || busy} onClick={issue}>
          <Link2 />
          열람 링크 만들기
        </button>
        <button className="text-btn" disabled={busy} onClick={refresh}>
          <RefreshCw />
          목록 갱신
        </button>
      </div>
      {!canIssue && (
        <p className="notice">
          현재 편집 중입니다. 마지막 저장 확정본 v{saved.revision}의 링크를 철회할 수 있습니다. 새 링크는
          저장 후 다시 확정해야 만들 수 있습니다.
        </p>
      )}
      <div role="status" className={message ? 'muted' : 'sr-only'}>
        {message}
      </div>
      {error && <Problem>{error}</Problem>}
      {fresh && (
        <div className="well stack compact">
          <label className="field">
            새 열람 링크
            <input
              readOnly
              autoComplete="off"
              spellCheck={false}
              value={fresh.url}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <div className="row wrap">
            <button className="btn" onClick={copy}>
              <Copy />
              주소 복사
            </button>
            <button
              className="text-btn"
              onClick={() => {
                setFresh(null)
                setMessage('주소를 숨겼습니다. 링크는 만료되거나 철회될 때까지 유효합니다')
              }}
            >
              주소 숨기기
            </button>
          </div>
          <p className="muted">주소는 발급 직후에만 표시됩니다. 필요한 사람에게만 전달하세요.</p>
        </div>
      )}
      <h3>활성 링크 · {links.length}개</h3>
      <ul className="active-links">
        {links.map((l) => (
          <li key={l.id} className="row wrap">
            <Tag kind="blue">v{l.revision}</Tag>
            <span className="push">
              …{l.id.slice(-6)} · {localTime(l.expiresAt)} 만료
            </span>
            <button disabled={busy} className="text-btn danger" onClick={() => revoke(l.id)}>
              링크 철회
            </button>
          </li>
        ))}
      </ul>
      <p className="muted">
        다음 버전 저장·서버 재시작 시 열람이 종료됩니다. 열람 탭은 15초마다 권한을 확인합니다. 철회해도
        이미 받은 파일은 회수되지 않습니다.
      </p>
    </section>
  )
}
