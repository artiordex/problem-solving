/*
 * 파일명: SharedView.tsx
 * 경로: web/src/SharedView.tsx
 * 목적: 공유 탭에서 지정된 한 버전의 진단·가설·대안·실험을 읽고 만료 및 철회를 재확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useMemo, useState } from 'react'
import { Download, LogOut } from 'lucide-react'
import type { Client, HandoffScope } from './api.ts'
import { ApiFailure, client, explain, rememberKey } from './api.ts'
import { download, renderHandoff } from './handoff.ts'
import { checkHandoff } from './handoffChecks.ts'
import { fmt, fullName, kinds, localTime, pct, sourceName } from './model.ts'
import type { Saved } from './model.ts'
import { Facts } from './Research.tsx'
import { Problem, SectionTitle, Tag } from './ui.tsx'
import logo from '../../assets/brand/ksolve.svg'

export async function readShared(api: Client, scope: HandoffScope) {
  if (
    !scope.projectId ||
    !Number.isSafeInteger(scope.revision) ||
    scope.revision < 1 ||
    !(Date.parse(scope.expiresAt) > Date.now())
  )
    throw new ApiFailure(401, '열람 기한이 지났습니다')
  const record = await api.shared(scope)
  if (record.id !== scope.projectId || record.revision !== scope.revision)
    throw new ApiFailure(409, '요청한 버전과 일치하지 않아 열람을 중지했습니다')
  checkHandoff(record)
  return record
}
type Props = { token: string; scope: HandoffScope; record: Saved; leave: () => void }
export function SharedView({ token, scope, record, leave }: Props) {
  const api = useMemo(() => client(token), [token])
  const [blocked, setBlocked] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { project: p, analysis: a } = record
  const d = p.decision
  const selected = p.options.find((o) => o.id === d.optionId)!
  const result = a.options.find((r) => r.id === d.optionId)!
  function withdraw() {
    rememberKey('')
    void api.disconnect().catch(() => {})
    leave()
  }
  function expired() {
    rememberKey('')
    setBlocked('기한이 지났거나 링크가 철회되었습니다. 담당자에게 새 열람 링크를 요청하세요')
  }
  useEffect(() => {
    let active = true
    let checking = false
    const deadline = Date.parse(scope.expiresAt)
    async function refresh() {
      if (document.hidden || !active || checking) return
      if (Date.now() >= deadline) {
        expired()
        return
      }
      checking = true
      try {
        const next = (await api.session()).scope
        if (!active) return
        if (
          next?.type !== 'handoff' ||
          next.projectId !== scope.projectId ||
          next.revision !== scope.revision ||
          next.expiresAt !== scope.expiresAt ||
          Date.now() >= deadline
        )
          expired()
        else setBlocked('')
      } catch (e) {
        if (!active) return
        if (e instanceof ApiFailure && [401, 403, 404, 409].includes(e.status)) expired()
        else setBlocked('로컬 서버에서 권한을 확인할 수 없어 화면을 숨겼습니다. 연결되면 다시 확인합니다')
      } finally {
        checking = false
      }
    }
    const conceal = () => {
      if (active) setBlocked('열람 권한을 다시 확인하고 있습니다')
    }
    const onVisibility = () => {
      if (document.hidden) conceal()
      else void refresh()
    }
    const interval = window.setInterval(refresh, 15000)
    const timer = window.setTimeout(expired, Math.max(0, deadline - Date.now()))
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('pagehide', conceal)
    return () => {
      active = false
      window.clearInterval(interval)
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('pagehide', conceal)
    }
  }, [api, scope])
  async function exportFile() {
    setError('')
    setBusy(true)
    try {
      const latest = await readShared(api, scope)
      if (Date.now() >= Date.parse(scope.expiresAt)) {
        expired()
        return
      }
      download(renderHandoff(latest), 'md', 'Kdoc-v' + latest.revision)
    } catch (e) {
      if (e instanceof ApiFailure && [401, 403, 404, 409].includes(e.status)) expired()
      else setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  if (blocked)
    return (
      <main className="initial">
        <img src={logo} width={52} height={52} alt="Ksolve" />
        <h1>확정본 열람 중지</h1>
        <p role="alert">{blocked}</p>
        <button className="btn" onClick={withdraw}>
          열람 종료
        </button>
      </main>
    )
  return (
    <main className="shared-view stack">
      <header className="row wrap">
        <img src={logo} alt="Ksolve" width={40} height={40} />
        <div className="push">
          <strong>확정본 열람 · v{scope.revision}</strong>
          <p className="muted">{localTime(scope.expiresAt)}까지 · 한국 시간</p>
        </div>
        <button className="btn" onClick={withdraw}>
          <LogOut />
          열람 종료
        </button>
      </header>
      <section className="card stack compact">
        <div className="row wrap">
          <Tag kind={p.mode === 'synthetic' ? 'demo' : 'blue'}>
            {p.mode === 'synthetic' ? '합성 예제' : '공개자료 연구'}
          </Tag>
          <span className="muted">
            {fullName(p)} · {p.field}
          </span>
        </div>
        <h1>{p.title}</h1>
        <p>{p.problem}</p>
        <div className="gate pass">
          <div>
            <h2>선택안 · {selected.name}</h2>
            <p>
              예상 해소 {fmt(result.reached, '명')} · 남은 미지원 {fmt(result.remaining, '명')} · 비용{' '}
              {fmt(selected.cost, '만 원')}
            </p>
          </div>
          <button disabled={busy} className="btn primary" onClick={exportFile}>
            <Download />
            Kdoc 초안 받기
          </button>
        </div>
        {error && <Problem>{error}</Problem>}
        <p className="notice">
          확정된 실험 계획입니다. 예상 해소 인원과 비용은 입력 가정에 따른 추정치입니다.
        </p>
        <Facts
          items={[
            ['선택 근거', d.reason],
            ['추정 가정', selected.assumption],
            ['한계와 부작용', selected.limitation],
            ['실행 주체', d.owner],
            ['방법과 일정', d.pilot],
            ['성공 기준', d.metric],
            ['중단 기준', d.stop],
          ]}
        />
      </section>
      <section className="card">
        <SectionTitle
          title="지역 진단과 예상 잔여 인원"
          desc={[p.date, p.boundary, p.denominator].join(' · ')}
        />
        <p>
          대상 {fmt(a.baseline.total, '명')} 중 미지원 {fmt(a.baseline.unserved, '명')} · 미지원율{' '}
          {pct(a.baseline.rate)}
        </p>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="공유 구역별 관측값과 추정치">
          <table>
            <thead>
              <tr>
                <th>구역</th>
                <th>대상</th>
                <th>미지원</th>
                <th>예상 잔여</th>
                <th>관측 근거</th>
              </tr>
            </thead>
            <tbody>
              {p.zones.map((z) => (
                <tr key={z.id}>
                  <th scope="row">{z.name}</th>
                  <td>{fmt(z.total, '명')}</td>
                  <td>{fmt(z.unserved, '명')}</td>
                  <td>{fmt(result.zones.find((row) => row.id === z.id)?.remaining, '명')}</td>
                  <td>{sourceName(p, z.sourceId)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card stack compact">
        <h2>원인 가설과 검증 질문</h2>
        {p.causes.map((c) => (
          <div key={c.id} className="well">
            <strong>
              {c.group} · {c.text}
            </strong>
            {c.question && <p>{c.question}</p>}
            {c.sourceId && <p className="muted">근거 · {sourceName(p, c.sourceId)}</p>}
          </div>
        ))}
      </section>
      <section className="card stack compact">
        <SectionTitle
          title="대안별 추정과 한계"
          desc={p.period + ' · 예산 상한 ' + fmt(p.budget, '만 원')}
        />
        {p.options.map((o) => {
          const r = a.options.find((row) => row.id === o.id)!
          return (
            <details key={o.id}>
              <summary>
                {o.name} · {fmt(o.cost, '만 원')} · {r.affordable ? '예산 내' : '예산 초과'}
              </summary>
              <Facts
                items={[
                  ['예상 해소', fmt(r.reached, '명')],
                  ['남은 미지원', fmt(r.remaining, '명')],
                  ['최저 해소율', pct(r.equity)],
                  ['가정', o.assumption],
                  ['한계', o.limitation],
                  ['근거', sourceName(p, o.sourceId)],
                ]}
              />
            </details>
          )
        })}
      </section>
      <section className="card stack compact">
        <h2>근거와 출처</h2>
        {p.sources.map((s) => (
          <details key={s.id}>
            <summary>
              {sourceName(p, s.id)} · {kinds[s.kind]} · {s.date || '기준일 미입력'}
            </summary>
            <p>{s.finding}</p>
            <p>한계 · {s.caveat}</p>
            <p className="muted">출처 · {s.locator}</p>
          </details>
        ))}
      </section>
    </main>
  )
}
