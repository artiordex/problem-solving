/*
 * 파일명: Sensitivity.tsx
 * 경로: web/src/Sensitivity.tsx
 * 목적: 비교안의 추정치를 고정하고 선택한 대안의 해소 달성률과 비용 증가가 미칠 영향을 보여줌
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { delta } from './difference.ts'
import { sensitivity, thresholdText } from './sensitivity.ts'
import { fmt, pct } from './model.ts'
import type { Option } from './model.ts'
import type { Lab } from './ui.tsx'
import { Tag } from './ui.tsx'

export function Sensitivity({ lab: { p, a }, focus, other }: { lab: Lab; focus: Option; other: Option }) {
  const [realized, setRealized] = useState(100)
  const [increase, setIncrease] = useState(0)
  const scenario = sensitivity(p, a, focus.id, other.id, realized, increase)
  if (!scenario) return null
  const { headroom, threshold } = scenario
  return (
    <div className="sensitivity stack compact">
      <div className="row wrap between">
        <h3>비용이 늘고 기대한 효과가 줄어든다면?</h3>
        <button
          className="text-btn"
          disabled={realized === 100 && increase === 0}
          onClick={() => {
            setRealized(100)
            setIncrease(0)
          }}
        >
          <RotateCcw />
          가정 초기화
        </button>
      </div>
      <p className="muted">
        <strong>{focus.name}</strong>의 가정만 바꿉니다. 비교 기준인 {other.name}의 추정치는 유지합니다.
      </p>
      <div className="two">
        <label className="stress-control">
          <span>
            예상 해소 달성률 <strong>{realized}%</strong>
          </span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label="예상 해소 달성률"
            aria-valuetext={realized + '%'}
            value={realized}
            onChange={(e) => setRealized(Number(e.target.value))}
          />
        </label>
        <label className="stress-control">
          <span>
            예상 비용 증가율 <strong>{increase}%</strong>
          </span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label="예상 비용 증가율"
            aria-valuetext={increase + '%'}
            value={increase}
            onChange={(e) => setIncrease(Number(e.target.value))}
          />
        </label>
      </div>
      <div className="well" role="status">
        <div className="row wrap">
          <Tag kind={headroom >= 0 ? 'check' : 'hold'}>
            {headroom >= 0 ? '예산 여유 ' : '예산 초과 '}
            {fmt(Math.abs(headroom), '만 원')}
          </Tag>
          <strong>
            모의 비용 {fmt(scenario.cost, '만 원')} · 해소 {fmt(scenario.reached, '명')} · 잔여{' '}
            {fmt(scenario.remaining, '명')}
          </strong>
        </div>
        <p>
          비교안 대비 {delta(scenario.difference, '명')} · 구역별 최저 해소율 {pct(scenario.equity)}
        </p>
        <p>{thresholdText(threshold)}</p>
        {scenario.comparableBudget === false && (
          <p className="amber">비교안 자체가 예산을 초과합니다. 해소 인원만 비교하세요.</p>
        )}
      </div>
      <p className="muted">
        모든 구역에 같은 달성률을 적용해 인원은 구역별로 내림, 비용은 만 원 단위로 올림합니다. 달성률은 1%
        단위로 살핍니다. 이 설정은 저장된 추정치와 선택에 반영되지 않습니다.
      </p>
    </div>
  )
}
