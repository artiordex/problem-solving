/*
 * 파일명: Tradeoffs.tsx
 * 경로: web/src/Tradeoffs.tsx
 * 목적: 대안 교체에 따른 지역 간 차이와 원자료의 해석 한계를 나란히 표시함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { fmt } from './model.ts'
import type { Option } from './model.ts'
import { delta, difference, lossSummary } from './difference.ts'
import { SectionTitle, Tag } from './ui.tsx'
import { Sensitivity } from './Sensitivity.tsx'
import type { Lab } from './ui.tsx'

export function Tradeoffs({ lab, focus }: { lab: Lab; focus: Option }) {
  const { p, a } = lab
  const [id, choose] = useState('')
  const eligible = p.options.filter(
    (o) => o.id !== focus.id && a.options.some((r) => r.id === o.id && r.verified),
  )
  const other = eligible.find((o) => o.id === id) ?? eligible[0]
  if (!other) return null
  const d = difference(p, a, focus.id, other.id)
  if (!d) return null

  return (
    <section className="card stack compact tradeoffs">
      <SectionTitle
        title="대안을 바꾸면 어느 구역이 달라질까요?"
        desc="상세 대안의 추정치에서 비교 기준 대안의 추정치를 뺀 값입니다"
      />
      <div className="row wrap between">
        <strong>{focus.name}</strong>
        <label className="row wrap">
          <ArrowLeftRight />
          비교 기준
          <select aria-label="비교 기준 대안" value={other.id} onChange={(e) => choose(e.target.value)}>
            {eligible.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="well" aria-live="polite">
        <strong>
          예상 해소 {delta(d.reached, '명')} · 비용 {delta(d.cost, '만 원')} · 최저 해소율{' '}
          {delta(d.equity, '%p')}
        </strong>
        <p className={d.losses.length ? 'amber' : ''}>{lossSummary(d.losses)}</p>
      </div>
      <details>
        <summary>구역별 차이와 근거 확인</summary>
        <div className="stack compact">
          <div
            className="table-wrap"
            tabIndex={0}
            aria-label="두 대안의 예상 해소 인원 차이"
            role="region"
          >
            <table className="small-table">
              <thead>
                <tr>
                  <th>구역</th>
                  <th>{focus.name}</th>
                  <th>{other.name}</th>
                  <th>차이</th>
                </tr>
              </thead>
              <tbody>
                {d.zones.map((z) => (
                  <tr key={z.id}>
                    <th scope="row">{z.name}</th>
                    <td>{fmt(z.first, '명')}</td>
                    <td>{fmt(z.second, '명')}</td>
                    <td>{delta(z.change, '명')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="two">
            {[focus, other].map((o) => {
              const s = p.sources.find((v) => v.id === o.sourceId)
              const r = a.options.find((v) => v.id === o.id)
              return (
                <div className="well" key={o.id}>
                  <div className="row wrap">
                    <strong>{o.name}</strong>
                    {r?.affordable === false && <Tag kind="hold">예산 초과</Tag>}
                  </div>
                  <p>
                    근거 · {s?.name} ({s?.date})
                  </p>
                  <p>{s?.finding}</p>
                  <p>자료의 한계 · {s?.caveat}</p>
                  <p>추정 가정 · {o.assumption}</p>
                  <p>실행 한계 · {o.limitation}</p>
                </div>
              )
            })}
          </div>
        </div>
      </details>
      <Sensitivity key={JSON.stringify([focus, other])} lab={lab} focus={focus} other={other} />
    </section>
  )
}
