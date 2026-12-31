/*
 * 파일명: BoundaryMap.tsx
 * 경로: web/src/BoundaryMap.tsx
 * 목적: 경계가 확인된 구역별 미지원 현황과 대안별 예상 잔여 인원을 동일한 색 기준으로 비교함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useRef, useState } from 'react'
import { Download, Map as MapIcon, X } from 'lucide-react'
import { boundaryTemplate } from './boundaries.ts'
import type { MapInput, MapResult } from './boundaries.ts'
import { download } from './handoff.ts'
import { fmt, sourceName } from './model.ts'
import { Problem, SectionTitle, Tag } from './ui.tsx'
import type { Lab } from './ui.tsx'
import demo from '../../fixtures/demo-boundaries.geojson?raw'

function criteria({ p, a }: Lab): MapInput {
  return {
    mode: p.mode,
    region: p.region,
    dong: p.dong,
    date: p.date,
    boundary: p.boundary,
    denominator: p.denominator,
    zones: p.zones.map(({ id, name }) => ({ id, name })),
    sources: p.sources
      .filter(
        (s, i) =>
          s.kind === 'data' &&
          s.date === p.date &&
          !a.issues.some((i2) => i2.blocking && i2.path.startsWith('sources[' + i + '].')),
      )
      .map(({ id, locator }) => ({ id, locator })),
  }
}

export function BoundaryMap({ lab }: { lab: Lab }) {
  const input = criteria(lab)
  const valid =
    lab.a.baseline.unserved !== null &&
    input.sources.length > 0 &&
    input.zones.length > 0 &&
    [input.region, input.date, input.boundary, input.denominator, input.dong].every((text) => text.trim())
  if (!valid) return null
  // 행정동·경계·기준일·연결 자료 중 하나라도 바뀌면 예전 도형과 결과를 다시 결합하지 않음
  return <Panel key={JSON.stringify(input)} lab={lab} input={input} />
}

function Panel({ lab: { p, a }, input }: { lab: Lab; input: MapInput }) {
  const [map, setMap] = useState<MapResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [source, setSource] = useState(input.sources[0].id)
  const [zone, setZone] = useState(p.zones[0].id)
  const [option, setOption] = useState('')
  const worker = useRef<Worker | null>(null)
  const timer = useRef<number>(0)
  function clean() {
    worker.current?.terminate()
    worker.current = null
    clearTimeout(timer.current)
  }
  useEffect(() => () => clean(), [])
  function load(file: string | File) {
    clean()
    setMap(undefined)
    setOption('')
    setError('')
    setBusy(true)
    const failed = (message: string) => {
      clean()
      setError(message)
      setBusy(false)
    }
    try {
      const current = new Worker(new URL('./boundary.worker.ts', import.meta.url), { type: 'module' })
      worker.current = current
      current.onmessage = ({ data }: { data: { error?: string; map?: MapResult } }) => {
        if (worker.current !== current) return
        if (data.error || !data.map) return failed(data.error || '경계를 확인하지 못했습니다')
        clean()
        setBusy(false)
        setMap(data.map)
        setZone(data.map.paths[0].id)
      }
      current.onerror = () => {
        if (worker.current === current) failed('브라우저에서 경계 검사를 실행하지 못했습니다')
      }
      timer.current = window.setTimeout(
        () => failed('경계 검사가 지연되어 중단했습니다. 좌표를 줄여 다시 시도하세요'),
        8000,
      )
      current.postMessage({ input, file })
    } catch {
      failed('경계 파일을 열 수 없습니다. 다시 선택해 주세요')
    }
  }
  const samples =
    p.mode === 'synthetic' &&
    p.dong === '해솔동' &&
    p.zones.length === 4 &&
    input.sources.some((s) => s.id === 'data_baseline')
  const ceiling = Math.max(1, ...p.zones.map((z) => z.unserved ?? 0))
  const selected = a.options.find((r) => r.id === option && r.verified)
  const rows = p.zones.map((z) => {
    const forecast = selected?.zones.find((v) => v.id === z.id)
    return {
      id: z.id,
      name: z.name,
      observed: z.unserved,
      count: selected ? forecast?.remaining : z.unserved,
      reached: forecast?.reached,
    }
  })
  const description = selected ? '예상 잔여' : '관측 미지원'
  const focused = rows.find((row) => row.id === zone)!
  const palette = ['#edf1f8', '#c9dcff', '#98bafa', '#567fd7', '#2c4ba9']
  const color = (count: number | null | undefined) =>
    count == null ? '#cdcdcd' : palette[Math.ceil((count / ceiling) * 4)]
  return (
    <section className="card stack compact boundary-map" aria-label="경계 파일 지도">
      <SectionTitle
        title="구역별 사각지대 지도"
        desc="경계 파일은 이 화면에서만 사용합니다. 서버에 전송하거나 연구에 저장하지 않으며 페이지를 떠나면 사라집니다."
      />
      <div className="row wrap">
        <label className="field">
          구역 경계 불러오기
          <input
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) load(file)
            }}
          />
        </label>
        {samples && (
          <button type="button" className="btn" disabled={busy} onClick={() => load(demo)}>
            <MapIcon />
            합성 경계 예시 보기
          </button>
        )}
      </div>
      <details>
        <summary>경계 파일 준비 방법과 양식</summary>
        <p>
          출처가 명시된 공개 구역 경계만 사용하세요. 아래에서 같은 기준일의 관측 자료를 선택하고 양식의 각
          geometry에 Polygon 또는 MultiPolygon을 채우세요. 구역 ID·이름·연구 기준은 그대로 두세요.
        </p>
        <p className="muted">
          UTF-8 GeoJSON · WGS84 경도, 위도 순서 · 국내 좌표 · 가로와 세로 각각 1도 이내 · 최대 6,000점,
          768 KiB
        </p>
        <div className="row wrap">
          <label className="field">
            경계 출처
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {input.sources.map((s) => (
                <option value={s.id} key={s.id}>
                  {sourceName(p, s.id)}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn"
            onClick={() =>
              download(JSON.stringify(boundaryTemplate(input, source), null, 2), 'geojson', 'boundary')
            }
          >
            <Download />
            경계 양식 받기
          </button>
        </div>
      </details>
      {error && <Problem>{error}</Problem>}
      {busy && <p role="status">경계와 연구 기준을 대조하고 있습니다</p>}
      {map && (
        <>
          <div className="row wrap between">
            <Tag kind={p.mode === 'synthetic' ? 'demo' : 'blue'}>
              {p.mode === 'synthetic'
                ? '합성 경계 · 실제 위치와 무관'
                : '사용자 제공 경계 · 출처 확인 필요'}
            </Tag>
            <button className="text-btn" onClick={() => setMap(undefined)}>
              <X />
              경계 닫기
            </button>
          </div>
          <label className="field">
            지도 비교 기준
            <select value={selected?.id ?? ''} onChange={(e) => setOption(e.target.value)}>
              <option value="">현재 미지원 인원 · 관측값</option>
              {p.options.map((o) => {
                const r = a.options.find((r) => r.id === o.id)
                return (
                  <option key={o.id} value={o.id} disabled={!r?.verified}>
                    {o.name}
                    {!r?.verified ? ' · 추정 미확인' : r.affordable === false ? ' · 예산 초과' : ''}
                  </option>
                )
              })}
            </select>
          </label>
          <div className="boundary-view">
            <figure>
              <svg
                viewBox="0 0 600 400"
                role="img"
                aria-label={
                  description + ' 인원 분포. 구역별 상세 수치는 구역 선택 버튼에서 확인할 수 있습니다.'
                }
              >
                {map.paths.map((path, i) => (
                  <path
                    key={path.id}
                    d={path.d}
                    fillRule="evenodd"
                    fill={color(rows[i].count)}
                    stroke="#415372"
                    strokeWidth="1.5"
                    onClick={() => setZone(path.id)}
                  >
                    <title>{rows[i].name + ' · ' + fmt(rows[i].count, '명')}</title>
                  </path>
                ))}
                <path
                  d={map.paths.find((item) => item.id === zone)?.d}
                  className="boundary-active"
                  strokeWidth="6"
                  stroke="#152956"
                  fill="none"
                />
                {map.paths.map(({ id, anchor }, i) => {
                  const value = fmt(rows[i].count, '명')
                  const width = 22 + value.length * 15
                  if (!anchor || anchor.room < Math.hypot(width / 2, 20)) return null
                  return (
                    <g
                      key={id}
                      className="boundary-label"
                      transform={'translate(' + anchor.x + ' ' + anchor.y + ')'}
                    >
                      <rect
                        x={-width / 2}
                        y={-20}
                        width={width}
                        height={40}
                        rx={11}
                        fill={id === zone ? '#ffe186' : 'white'}
                      />
                      <text y={8} textAnchor="middle" fill="#18253e" fontSize={23} fontWeight={720}>
                        {value}
                      </text>
                    </g>
                  )
                })}
              </svg>
              <figcaption className="row wrap">
                <span>0명</span>
                <svg viewBox="0 0 100 12" width={100} height={12} aria-hidden="true">
                  {palette.map((s, i) => (
                    <rect key={s} x={i * 20} y={0} width={20} height={12} fill={s} />
                  ))}
                </svg>
                <span>{fmt(ceiling, '명')}</span>
              </figcaption>
            </figure>
            <div className="boundary-zones">
              <h3>
                {description} · {fmt(selected ? selected.remaining : a.baseline.unserved, '명')}
              </h3>
              {rows.map((row) => (
                <button
                  className="legend-item"
                  key={row.id}
                  aria-pressed={row.id === zone}
                  onClick={() => setZone(row.id)}
                >
                  <span>
                    <span>{row.name}</span>
                    <b>{fmt(row.count, '명')}</b>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="well" role="status">
            <strong>
              {focused.name} · 관측 미지원 {fmt(focused.observed, '명')}
            </strong>
            {selected && (
              <p>
                예상 해소 {fmt(focused.reached, '명')} · 예상 잔여 {fmt(focused.count, '명')}
              </p>
            )}
          </div>
          <p className="muted">
            경계 출처 · {sourceName(p, map.sourceId)} · {p.date} · {fmt(map.vertices, '점')}
          </p>
          <p className="muted">
            진한 색일수록 인원이 많습니다. 비교하는 동안 색 범위는 관측값 기준으로 유지됩니다. 위가
            북쪽이며 표시용 근사 도형으로 면적이나 이동 거리를 판단할 수 없습니다.
          </p>
        </>
      )}
    </section>
  )
}
