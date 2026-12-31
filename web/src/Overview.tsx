/*
 * 파일명: Overview.tsx
 * 경로: web/src/Overview.tsx
 * 목적: 행정동 미지원 분포와 예산 안의 대안별 시나리오를 탐색함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import {
  ArrowUpRight,
  ArrowRight,
  BookOpen,
  CalendarDays,
  ChevronRight,
  Compass,
  FlaskConical,
  MapPin,
  Network,
  Scale,
  UsersRound,
  UserRoundSearch,
  Wallet,
  CircleCheck,
} from 'lucide-react'
import { blocks, fmt, fullName, labels, pct, steps } from './model.ts'
import type { Zone } from './model.ts'
import { Blank, CheckLine, SectionTitle, Tag } from './ui.tsx'
import type { Lab } from './ui.tsx'

export function Metrics({ lab: { p, a } }: { lab: Lab }) {
  const b = a.baseline
  return (
    <section aria-label="진단 요약" className="metrics">
      {[
        { icon: <UsersRound />, label: '전체 대상', value: b.total, unit: '명' },
        { icon: <UserRoundSearch />, label: '미지원 인원', value: b.unserved, unit: '명' },
        { icon: <Scale />, label: '미지원율', value: b.rate, unit: '%' },
        { icon: <Wallet />, label: '예산 상한', value: p.budget, unit: '만 원' },
      ].map(({ icon, label, value, unit }) => (
        <div key={label} className="metric">
          <div className="metric-label">
            {icon}
            {label}
          </div>
          {value == null ? (
            <strong className="unknown">미확인</strong>
          ) : (
            <strong>
              {fmt(value)}
              <small>{unit}</small>
            </strong>
          )}
        </div>
      ))}
    </section>
  )
}
const paths = [
  'M 47,36 132,12 180,33 192,75 152,118 153,143 75,137 53,116 20,89 Z',
  'M 180,33 232,18 273,54 319,47 373,110 340,143 266,129 251,149 204,122 152,118 192,75 Z',
  'M 75,137 153,143 152,118 204,122 199,191 151,240 108,213 61,220 22,169 Z',
  'M 204,122 251,149 266,129 340,143 358,184 314,220 277,214 253,248 193,226 151,240 199,191 Z',
]
const centers = [
  [109, 76],
  [268, 85],
  [121, 176],
  [266, 185],
]
function zoneRate(z: Zone) {
  return z.unserved == null || !z.total ? null : Math.round((1000 * z.unserved) / z.total) / 10
}
function Scheme({
  zones,
  active,
  activate,
}: {
  zones: Zone[]
  active: number
  activate: (i: number) => void
}) {
  const order = zones.map((z, i) => ({ rate: zoneRate(z) ?? -1, i })).sort((a, b) => a.rate - b.rate)
  const colors = ['#b0c5f0', '#7e9ce6', '#536ed3', '#3248aa']
  return (
    <svg className="town" viewBox="0 0 393 261" aria-hidden="true">
      <defs>
        <pattern
          width="38"
          height="27"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(-18)"
          id="streets"
        >
          <path
            d="M0 0H38V27H0ZM13 0V27M13 10H38"
            stroke="white"
            fill="none"
            strokeOpacity=".21"
            strokeWidth="1.1"
          />
        </pattern>
        <clipPath id="district">
          {paths.map((d) => (
            <path key={d} d={d} />
          ))}
        </clipPath>
      </defs>
      {paths.map((d, i) => {
        const rate = zoneRate(zones[i])
        const idx = order.findIndex((x) => x.rate === rate)
        return (
          <path
            key={d}
            d={d}
            fill={rate === null ? '#adb7c5' : colors[idx]}
            stroke="white"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )
      })}
      <g clipPath="url(#district)">
        <rect x="0" y="0" width="400" height="265" fill="url(#streets)" />
        <path
          d="M0 61Q61 102 122 95T270 129T400 125 M62 260Q180 184 216 58L313 2 M90 0L140 140L310 266"
          stroke="#fff"
          strokeWidth="2.5"
          opacity=".42"
          fill="none"
        />
        <path
          d="M-10 222C50 175 17 133 119 127S206 148 257 122S339 116 399 67"
          stroke="white"
          strokeWidth="11"
          opacity=".84"
          fill="none"
        />
        <path
          d="M-10 222C50 175 17 133 119 127S206 148 257 122S339 116 399 67"
          stroke="#8ed7ec"
          strokeWidth="7"
          fill="none"
        />
      </g>
      {paths.map((d, i) => (
        <g key={d} className="map-hit" onClick={() => activate(i)}>
          <path
            d={d}
            fill="transparent"
            strokeLinejoin="round"
            stroke={active === i ? '#1c3069' : 'transparent'}
            strokeWidth="3"
          />
          <g transform={'translate(' + centers[i].join(' ') + ')'}>
            <rect
              x="-29"
              y="-12"
              width="58"
              height="24"
              rx="6"
              fill={active === i ? '#ffdc76' : 'white'}
            />
            <text y="4.5" fontWeight="800" fontSize="13" textAnchor="middle" fill="#17264a">
              {pct(zoneRate(zones[i]))}
            </text>
          </g>
        </g>
      ))}
    </svg>
  )
}

export function AreaFigure({ lab: { p, a, go } }: { lab: Lab }) {
  const [active, setActive] = useState(0)
  const sample = p.mode === 'synthetic' && p.zones.length === 4
  const valid = a.baseline.unserved != null
  const z = p.zones[active]
  return (
    <section className="card geo">
      <SectionTitle
        title="구역별 미지원율"
        action={
          <button className="text-btn" onClick={() => go('diagnosis')}>
            지역 진단
            <ChevronRight />
          </button>
        }
      />
      {!valid ? (
        <Blank title="비교를 보류했습니다">구역의 관측 기준과 근거를 확인하세요</Blank>
      ) : (
        <>
          <div className={'areas ' + (sample ? 'sample' : '')}>
            {sample && (
              <div className="diagram">
                <Scheme zones={p.zones} active={active} activate={setActive} />
                <span>합성 모식도 · 실제 위치와 무관</span>
              </div>
            )}
            <div className="legend">
              {p.zones.map((item, i) => (
                <button
                  type="button"
                  key={item.id}
                  className={'legend-item ' + (active === i ? 'chosen' : '')}
                  aria-pressed={active === i}
                  onClick={() => setActive(i)}
                >
                  <span>
                    <span>{item.name}</span>
                    <b>{pct(zoneRate(item))}</b>
                  </span>
                  <progress max={100} value={zoneRate(item) ?? 0} aria-label={item.name + ' 미지원율'} />
                </button>
              ))}
            </div>
          </div>
          {z && (
            <div className="geo-foot" aria-live="polite">
              <MapPin />
              <strong>{z.name}</strong>
              <span>
                대상 {fmt(z.total, '명')} 중 {fmt(z.unserved, '명')} 미지원
              </span>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function Scenario({ lab: { p, a, go } }: { lab: Lab }) {
  const [pick, setPick] = useState(p.decision.optionId || p.options[0]?.id)
  const r = a.options.find((o) => o.id === pick)
  const o = p.options.find((o) => o.id === pick)
  return (
    <section className="card forecast">
      <SectionTitle
        title="대안별 예상 해소"
        action={
          <button className="text-btn" onClick={() => go('options')}>
            비교하기
            <ChevronRight />
          </button>
        }
      />
      <span className="muted">현재 미지원 {fmt(a.baseline.unserved, '명')} 기준 · 시나리오 추정</span>
      {p.options.length === 0 ? (
        <Blank title="대안을 추가하세요">같은 기간에 시행할 방안을 두 가지 이상 비교해 보세요</Blank>
      ) : (
        <div className="forecast-items">
          {p.options.map((item, i) => {
            const v = a.options.find((opt) => opt.id === item.id)
            return (
              <button
                className={'scenario ' + (pick === item.id ? 'chosen' : '')}
                key={item.id}
                onClick={() => setPick(item.id)}
                aria-pressed={pick === item.id}
              >
                <span className="scenario-line">
                  <span className="counter">{String(i + 1).padStart(2, '0')}</span>
                  <strong>{item.name || '이름 미입력'}</strong>
                  {item.id === p.decision.optionId && <Tag kind="blue">선택안</Tag>}
                  <b>{fmt(v?.reached, '명')}</b>
                </span>
                {v?.reached != null && (
                  <progress
                    value={v.reached}
                    max={a.baseline.unserved || 1}
                    aria-label={item.name + ' 예상 해소 인원'}
                  />
                )}
              </button>
            )
          })}
        </div>
      )}
      {r && o && (
        <div aria-live="polite" className="forecast-foot">
          <div>
            <span>{r.affordable === false ? '예산 초과' : '비용'}</span>
            <b>{fmt(o.cost, '만 원')}</b>
          </div>
          <div>
            <span>남은 미지원</span>
            <b>{fmt(r.remaining, '명')}</b>
          </div>
          <div>
            <span>최저 해소율</span>
            <b>{pct(r.equity)}</b>
          </div>
        </div>
      )}
    </section>
  )
}

export function Overview({ lab }: { lab: Lab }) {
  const { p, a, go } = lab
  const pending = blocks(a)
  const next = steps.find((s) => pending.some((v) => v.step === s))
  return (
    <div className="stack home">
      <div className="hero">
        <div>
          <div className="meta">
            <span>
              <MapPin />
              {fullName(p)}
            </span>
            <span>
              <CalendarDays />
              {p.date || '관측일 미입력'} 기준
            </span>
            {p.mode === 'synthetic' && (
              <Tag kind="demo">
                <FlaskConical />
                합성 예제
              </Tag>
            )}
          </div>
          <h1>{p.title}</h1>
          <p>{p.problem || '먼저 대상과 문제를 구체적으로 정의해 보세요'}</p>
        </div>
        <button className="btn" onClick={() => go('project')}>
          문제 정의
          <ArrowUpRight />
        </button>
      </div>
      <Metrics lab={lab} />
      <div className="overview-columns">
        <AreaFigure lab={lab} />
        <Scenario lab={lab} />
      </div>
      <section className="card journey">
        <SectionTitle title="실행안 준비" action={<CheckLine a={a} go={go} />} />
        <div className="pipeline">
          {[
            { page: 'evidence' as const, icon: <BookOpen />, text: fmt(p.sources.length, '건') },
            { page: 'causes' as const, icon: <Network />, text: fmt(p.causes.length, '개') },
            { page: 'options' as const, icon: <Scale />, text: fmt(p.options.length, '개') },
          ].map(({ page, icon, text }) => (
            <button className="tile" key={page} onClick={() => go(page)}>
              {icon}
              <span>{labels[page]}</span>
              <b>{text}</b>
              {!pending.some((i) => i.step === page) && <CircleCheck className="valid" />}
            </button>
          ))}
          <button className="btn primary" onClick={() => go(next || 'decision')}>
            {next ? labels[next] + ' 검토' : '실행안 열기'} <ArrowRight />
          </button>
        </div>
        {next && (
          <p className="tip">
            <Compass />
            {pending.find((i) => i.step === next)?.message}
          </p>
        )}
      </section>
    </div>
  )
}
