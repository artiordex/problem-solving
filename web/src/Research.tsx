/*
 * 파일명: Research.tsx
 * 경로: web/src/Research.tsx
 * 목적: 문제 정의부터 자료 대조·구역 집계·검증 가능한 원인 트리까지 연결함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowRight,
  BookOpenText,
  Database,
  Files,
  GitBranch,
  LibraryBig,
  Lightbulb,
  Pencil,
  Plus,
  Search,
  Split,
  Tags,
  Upload,
} from 'lucide-react'
import {
  fmt,
  observedUnit,
  fullName,
  kinds,
  newCause,
  newOption,
  newSource,
  newZone,
  sourceName,
  sourcePosition,
  sourceUses,
} from './model.ts'
import type { Cause, Option, Source, Zone } from './model.ts'
import { Blank, Issues, Next, PageTitle, SectionTitle, Tag } from './ui.tsx'
import type { Lab } from './ui.tsx'
import { CauseDialog, OptionDialog, ProjectDialog, SourceDialog, ZoneDialog } from './Editors.tsx'
import { Metrics } from './Overview.tsx'
import { ZoneImport } from './ZoneImport.tsx'
import { Advisory } from './Advisory.tsx'
import { BoundaryMap } from './BoundaryMap.tsx'
import { PublicInput } from './PublicInput.tsx'
import type { Client } from './api.ts'

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || '미입력'}</dd>
        </div>
      ))}
    </dl>
  )
}

export function ProjectPage({ lab }: { lab: Lab }) {
  const { p, a, go, canEdit } = lab
  const [edit, setEdit] = useState(false)
  return (
    <div className="stack">
      <PageTitle
        title="문제 정의"
        desc="어떤 사람의 어떤 어려움을 이번 연구에서 줄일지 정합니다"
        action={
          canEdit && (
            <button className="btn primary" onClick={() => setEdit(true)}>
              <Pencil />
              문제 편집
            </button>
          )
        }
      />
      <Issues a={a} step="project" />
      <section className="card case-summary">
        <div className="row wrap">
          <Tag kind="blue">{fullName(p)}</Tag>
          <Tag>{p.field || '분야 미입력'}</Tag>
          <Tag kind={p.mode === 'synthetic' ? 'demo' : 'check'}>
            {p.mode === 'synthetic' ? '합성 자료' : '공개자료 연구'}
          </Tag>
        </div>
        <h2>{p.title}</h2>
        <p>{p.problem || '문제 정의를 입력해 주세요'}</p>
      </section>
      <section className="card">
        <SectionTitle
          title="비교 기준"
          desc="모든 구역과 대안에 적용할 기준입니다. 차이가 있으면 해당 비교가 보류됩니다"
        />
        <Facts
          items={[
            ['관측 기준일', p.date],
            ['행정동 경계 기준', p.boundary],
            ['분모 정의', p.denominator],
            ['공통 단위', '명'],
            ['대안 비교 기간', p.period],
            ['예산 상한', fmt(p.budget, '만 원')],
          ]}
        />
      </section>
      <Next go={go} to="evidence" />
      {edit && <ProjectDialog p={p} submit={lab.apply} close={() => setEdit(false)} />}
    </div>
  )
}
export function Evidence({ lab, copy, api }: { lab: Lab; copy?: () => void; api?: Client }) {
  const { p, a, go, canEdit } = lab
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [edit, setEdit] = useState<Source | null>(null)
  const [cause, setCause] = useState<Cause | null>(null)
  const [option, setOption] = useState<Option | null>(null)
  const [duo, setDuo] = useState<string[]>([])
  const [importing, setImporting] = useState(false)
  const chosen = p.sources.filter((s) => duo.includes(s.id))
  const rows = p.sources.filter(
    (s) =>
      (!kind || s.kind === kind) &&
      [s.name, s.finding, s.locator, s.caveat]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <div className="stack">
      <PageTitle
        title="근거와 사례"
        desc="효과를 관측한 자료와 시도한 방법을 구분하고, 다른 지역에 적용할 수 있는지 살펴봅니다"
        action={
          canEdit && (
            <div className="row wrap">
              {api && p.mode === 'public' && (
                <button className="btn" onClick={() => setImporting(true)}>
                  <Upload />
                  공개 파일 검토
                </button>
              )}
              {copy && (
                <button className="btn" onClick={copy}>
                  <LibraryBig />
                  연구에서 가져오기
                </button>
              )}
              <button className="btn primary" onClick={() => setEdit(newSource())}>
                <Plus />
                근거 추가
              </button>
            </div>
          )
        }
      />
      <Issues a={a} step="evidence" />
      <div className="searchbar">
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="자료 검색"
            placeholder="자료명, 출처, 내용 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select aria-label="자료 유형 필터" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">전체 유형</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <span className="muted">{rows.length}건</span>
      </div>
      {chosen.length > 0 && (
        <section className="card compare-sources">
          <SectionTitle
            title="근거 대조"
            desc={
              chosen.length === 1
                ? '한 건을 더 선택해 확인 내용과 한계를 나란히 비교하세요'
                : '대상과 시행 조건이 다르면 효과를 그대로 적용할 수 없습니다'
            }
            action={
              <button className="text-btn" onClick={() => setDuo([])}>
                선택 해제
              </button>
            }
          />
          <div className="two">
            {chosen.map((s) => (
              <div key={s.id}>
                <h3>{sourceName(p, s.id)}</h3>
                <p className="muted">
                  {kinds[s.kind]} · {s.date || '기준일 미입력'} · {s.locator || '출처 미입력'}
                </p>
                <p>{s.finding || '확인 내용 미입력'}</p>
                <p className="amber">한계 · {s.caveat || '확인 필요'}</p>
              </div>
            ))}
          </div>
          {api && canEdit && (
            <Advisory
              key={JSON.stringify([p.mode, p.problem, chosen])}
              api={api}
              project={p}
              selected={chosen}
              cause={(i) =>
                setCause({
                  ...newCause(),
                  sourceId: i.sourceId,
                  group: i.group,
                  text: i.hypothesis,
                  question: i.question,
                })
              }
              option={(i) =>
                setOption({
                  ...newOption(p),
                  sourceId: i.sourceId,
                  name: i.name,
                  assumption: i.assumption,
                  limitation: i.limitation,
                })
              }
            />
          )}
        </section>
      )}
      <div className="two">
        {rows.map((s) => (
          <article className="card source" key={s.id}>
            <div className="row wrap between">
              <Tag kind={s.kind === 'data' ? 'blue' : s.kind === 'case' ? 'demo' : 'check'}>
                {s.kind === 'study' ? <BookOpenText /> : s.kind === 'data' ? <Database /> : <Files />}
                {kinds[s.kind]}
              </Tag>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={duo.includes(s.id)}
                  disabled={chosen.length >= 2 && !duo.includes(s.id)}
                  aria-label={`${sourceName(p, s.id)} 대조`}
                  onChange={(e) =>
                    setDuo(
                      e.target.checked
                        ? [...chosen.map((c) => c.id), s.id]
                        : duo.filter((id) => id !== s.id),
                    )
                  }
                />
                대조
              </label>
            </div>
            <h2>{sourceName(p, s.id)}</h2>
            <p className="muted">
              {s.date || '기준일 미입력'} · {s.locator || '출처 미입력'}
            </p>
            <p>{s.finding || '확인 내용 미입력'}</p>
            <div className="well">
              <strong>해석 한계</strong>
              <p>{s.caveat || '확인 필요'}</p>
            </div>
            <div className="row wrap actions">
              <span className="push muted">참조 {sourceUses(p, s.id)}건</span>
              {canEdit && (
                <>
                  <button
                    className="text-btn"
                    onClick={() => setCause({ ...newCause(), sourceId: s.id })}
                  >
                    가설 세우기
                  </button>
                  <button
                    className="text-btn"
                    onClick={() => setOption({ ...newOption(p), sourceId: s.id })}
                  >
                    대안 만들기
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`${s.name || '자료'} · 자료 ${sourcePosition(p, s.id)} 편집`}
                    onClick={() => setEdit(s)}
                  >
                    <Pencil />
                  </button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      {!rows.length && (
        <Blank title={p.sources.length ? '조건에 맞는 자료가 없습니다' : '등록된 근거가 없습니다'}>
          공개 관측 자료와 실행 사례에서 확인한 사실, 적용 한계를 기록하세요
        </Blank>
      )}
      <Next go={go} to="diagnosis" />
      {edit && <SourceDialog lab={lab} row={edit} close={() => setEdit(null)} />}
      {importing && api && <PublicInput api={api} lab={lab} close={() => setImporting(false)} />}
      {cause && <CauseDialog lab={lab} row={cause} close={() => setCause(null)} />}
      {option && <OptionDialog lab={lab} row={option} close={() => setOption(null)} />}
    </div>
  )
}
export function Diagnosis({ lab }: { lab: Lab }) {
  const { p, a, go, canEdit } = lab
  const [edit, setEdit] = useState<Zone | null>(null)
  const [importing, setImporting] = useState(false)
  return (
    <div className="stack">
      <PageTitle
        title="지역 진단"
        desc="같은 행정동에서 서로 겹치지 않는 구역의 미지원 인원을 합산합니다"
        action={
          canEdit && (
            <div className="row wrap">
              <button className="btn" onClick={() => setImporting(true)}>
                <Upload />
                CSV 가져오기
              </button>
              <button className="btn primary" onClick={() => setEdit(newZone(p))}>
                <Plus />
                구역 추가
              </button>
            </div>
          )
        }
      />
      <Metrics lab={lab} />
      <section className="card">
        <SectionTitle
          title={fullName(p)}
          desc={[p.date, p.boundary, p.denominator].map((v) => v || '미입력').join(' · ')}
          action={
            <button className="text-btn" onClick={() => go('project')}>
              비교 기준
              <ArrowRight />
            </button>
          }
        />
        <Issues a={a} step="diagnosis" />
        {p.zones.length ? (
          <div tabIndex={0} role="region" aria-label="구역별 관측값" className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>구역</th>
                  <th>대상</th>
                  <th>미지원</th>
                  <th>관측 근거</th>
                  <th>기준일</th>
                  <th>경계 · 분모</th>
                  {canEdit && <th>편집</th>}
                </tr>
              </thead>
              <tbody>
                {p.zones.map((z) => (
                  <tr key={z.id}>
                    <th scope="row">{z.name || '미입력'}</th>
                    <td className="num">{fmt(z.total, observedUnit(z))}</td>
                    <td className="num">{fmt(z.unserved, observedUnit(z))}</td>
                    <td>{sourceName(p, z.sourceId)}</td>
                    <td>{z.date || '미입력'}</td>
                    <td>
                      {z.boundary || '미입력'}
                      <br />
                      {z.denominator || '미입력'}
                    </td>
                    {canEdit && (
                      <td>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setEdit(z)}
                          aria-label={z.name + ' 편집'}
                        >
                          <Pencil />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Blank title="구역을 등록하세요">
            행정동 전체를 진단하려면 전체를 하나의 구역으로 등록할 수도 있습니다
          </Blank>
        )}
        <p className="tip">
          <Tags />
          원자료에 없는 값은 비워 두세요. 미지원율은 전체 대상 중 미지원 인원의 비율입니다
        </p>
      </section>
      <BoundaryMap lab={lab} />
      <Next go={go} to="causes" />
      {edit && <ZoneDialog lab={lab} row={edit} close={() => setEdit(null)} />}
      {importing && <ZoneImport lab={lab} close={() => setImporting(false)} />}
    </div>
  )
}
export function Causes({ lab }: { lab: Lab }) {
  const { p, a, go, canEdit } = lab
  const [edit, setEdit] = useState<Cause | null>(null)
  const [idea, setIdea] = useState<Option | null>(null)
  const groups = [...new Set(p.causes.map((c) => c.group))]
  return (
    <div className="stack">
      <PageTitle
        title="원인 가설"
        desc="하나의 원인을 한 갈래에 배치하고 빠진 관점이 있는지 확인하세요. 인과관계는 검증 전까지 가설입니다"
        action={
          canEdit && (
            <button className="btn primary" onClick={() => setEdit(newCause())}>
              <Plus />
              가설 추가
            </button>
          )
        }
      />
      <Issues a={a} step="causes" />
      <div className="problem-root">
        <Split />
        <div>
          <strong>{p.title}</strong>
          <p>{p.problem || '문제 정의 미입력'}</p>
        </div>
      </div>
      {groups.length ? (
        <div className="tree">
          {groups.map((group) => (
            <section key={group} className="branch">
              <h2>
                <GitBranch />
                {group || '미분류'}
              </h2>
              <div className="stack compact">
                {p.causes
                  .filter((c) => c.group === group)
                  .map((c) => (
                    <div className="card cause" key={c.id}>
                      <div className="row between">
                        <span className="muted">가설</span>
                        {canEdit && (
                          <button
                            className="icon-btn"
                            aria-label={(c.group || '가설') + ' 편집'}
                            onClick={() => setEdit(c)}
                          >
                            <Pencil />
                          </button>
                        )}
                      </div>
                      <h3>{c.text || '내용 미입력'}</h3>
                      <p>근거 · {sourceName(p, c.sourceId)}</p>
                      <div className="well">
                        <strong>검증할 질문</strong>
                        <p>{c.question || '질문 미입력'}</p>
                      </div>
                      {canEdit && (
                        <button
                          className="text-btn"
                          onClick={() => setIdea({ ...newOption(p), sourceId: c.sourceId })}
                        >
                          <Lightbulb />이 근거로 대안 만들기
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <Blank title="아직 원인 가설이 없습니다">
          장소, 시간, 정보 등 서로 다른 범주로 나누어 보세요
        </Blank>
      )}
      <Next go={go} to="options" />
      {edit && <CauseDialog lab={lab} row={edit} close={() => setEdit(null)} />}
      {idea && <OptionDialog lab={lab} row={idea} close={() => setIdea(null)} />}
    </div>
  )
}
