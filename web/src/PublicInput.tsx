/*
 * 파일명: PublicInput.tsx
 * 경로: web/src/PublicInput.tsx
 * 목적: 공개 서지와 집계 파일을 검토하여 출처·기준일·카운트와 연결한 뒤에만 연구에 반영함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import { explain, readUtf8 } from './api.ts'
import type { Client, Paper } from './api.ts'
import { fmt, fullName } from './model.ts'
import { Modal, Problem, Text, Tag } from './ui.tsx'
import type { Lab } from './ui.tsx'

type Details = { date: string; finding: string; caveat: string }
const columns = [
  ['region', '지역 필드', 'region_name'],
  ['dong', '행정동 필드', 'administrative_dong'],
  ['zone', '구역명 필드', 'area_label'],
  ['total', '대상 인원 필드', 'resident_count'],
  ['unserved', '미지원 인원 필드', 'unserved_count'],
  ['date', '기준일 필드', 'reference_date'],
  ['unit', '단위 필드', 'person_unit'],
] as const
type Mode = 'study' | 'aggregate'
type Prepared = Awaited<ReturnType<Client['prepare']>>
type Props = { api: Client; lab: Lab; close: () => void }

export function PublicInput({ api, lab: { p, apply }, close }: Props) {
  const [mode, setMode] = useState<Mode>('study')
  const [text, setText] = useState('')
  const [papers, setPapers] = useState<Paper[]>([])
  const [selected, setSelected] = useState('')
  const [notes, setNotes] = useState<Record<string, Details>>({})
  const [fields, setFields] = useState<Record<string, string>>(() =>
    Object.fromEntries(columns.map(([key, , value]) => [key, value])),
  )
  const [recordsPath, setRecordsPath] = useState('response.body.items.item')
  const [totalPath, setTotalPath] = useState('')
  const [name, setName] = useState('')
  const [locator, setLocator] = useState('')
  const [complete, setComplete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Prepared>()
  const [discard, setDiscard] = useState(false)
  const article = papers.find((s) => s.id === selected)
  const study = mode === 'study'
  const key = study ? selected : 'aggregate'
  const meta = notes[key] ?? {
    finding: '',
    caveat: '',
    date: article?.date.length === 10 ? article.date : '',
  }
  const detail = (field: keyof Details) => ({
    value: meta[field],
    set: (value: string) => setNotes({ ...notes, [key]: { ...meta, [field]: value } }),
  })
  const scope = {
    region: p.region,
    dong: p.dong,
    date: p.date,
    boundary: p.boundary,
    denominator: p.denominator,
    unit: '명',
  }
  const canImport =
    !!text &&
    !!meta.finding.trim() &&
    !!meta.caveat.trim() &&
    (study
      ? !!article
      : complete && !!name.trim() && !!locator.trim() && Object.values(fields).every((v) => v.trim()))
  function reset() {
    setError('')
    setText('')
    setComplete(false)
    setPapers([])
    setSelected('')
    setPreview(undefined)
  }
  const end = () =>
    Object.values(notes).some((n) => n.finding || n.caveat) || name || locator
      ? setDiscard(true)
      : close()
  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  function catalog() {
    void run(async () => {
      const result = await api.papers(text)
      setPapers(result.papers)
      setSelected(result.papers[0].id)
    })
  }
  function check() {
    if (!canImport) return
    void run(async () => {
      const details = study
        ? { id: selected, ...meta }
        : {
            scope,
            fields,
            recordsPath,
            totalCountPath: totalPath,
            complete,
            source: { name, locator, ...meta, date: p.date },
          }
      setPreview(await api.prepare(mode, p, text, details))
    })
  }
  return (
    <Modal wide title="공개 파일 검토" locked={busy} close={end}>
      <div className="modal-body stack compact">
        {preview ? (
          <div className="stack compact">
            <h3>
              추가할 자료 · 근거 {preview.counts.sourcesAdded}건 / 구역 {preview.counts.zonesAdded}곳
            </h3>
            {preview.project.sources.slice(p.sources.length).map((s) => (
              <div key={s.id} className="well">
                <strong>{s.name}</strong>
                <p className="muted">
                  {s.date || '발행일 확인 필요'} · {s.locator}
                </p>
                <p>{s.finding}</p>
                <p>한계 · {s.caveat}</p>
              </div>
            ))}
            {preview.counts.zonesAdded > 0 && (
              <>
                <div className="table-wrap" role="region" tabIndex={0} aria-label="새 구역 집계 확인">
                  <table>
                    <thead>
                      <tr>
                        <th>구역</th>
                        <th>대상</th>
                        <th>미지원</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.project.zones.slice(p.zones.length).map((z) => (
                        <tr key={z.id}>
                          <th scope="row">{z.name}</th>
                          <td>{fmt(z.total, '명')}</td>
                          <td>{fmt(z.unserved, '명')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted">
                  새 구역의 대안별 예상 해소 인원은 미입력으로 둡니다. 기존 구역은 바뀌지 않습니다.
                </p>
              </>
            )}
            <p className="notice">
              적용 후 연구 전체 확인 항목 {preview.counts.issues}건 · 현재 탭에 반영한 뒤 직접 저장하세요
            </p>
          </div>
        ) : (
          <>
            <p>
              UTF-8 공개 JSON만 선택하세요. 개인 정보·접근키·비공개 내용은 파일에서 먼저 제거하세요. 이
              기기에서만 검사하고 원본 파일은 저장하지 않습니다.
            </p>
            <fieldset disabled={busy || discard} className="form-grid">
              <label className="field">
                파일 유형
                <select
                  aria-label="공개 파일 유형"
                  value={mode}
                  onChange={(e) => {
                    reset()
                    setMode(e.target.value as Mode)
                  }}
                >
                  <option value="study">공개 연구 문헌 · Kpick</option>
                  <option value="aggregate">공공데이터 집계 · JSON</option>
                </select>
              </label>
              <label className="field">
                공개 자료 파일
                <input
                  key={mode}
                  aria-label="공개 자료 파일"
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    reset()
                    if (file) void run(async () => setText(await readUtf8(file)))
                  }}
                />
              </label>
              {study ? (
                <>
                  {!papers.length ? (
                    <p className="muted full">
                      공개 서지 레코드 배열이나 records 배열을 불러옵니다. 문헌 한 건을 골라 직접 확인한
                      내용과 적용 한계를 기록하세요.
                    </p>
                  ) : (
                    <>
                      <label className="field full">
                        검토할 문헌
                        <select
                          aria-label="검토할 문헌"
                          value={selected}
                          onChange={(e) => setSelected(e.target.value)}
                        >
                          {papers.map((item, i) => (
                            <option key={item.id} value={item.id}>
                              {i + 1}. {item.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      {article && (
                        <div className="well full">
                          <Tag kind="blue">{article.provider}</Tag>
                          <p>{article.title}</p>
                          <p className="muted">{article.locator}</p>
                          <p>발행일 원문 표기 · {article.date || '정보 없음'}</p>
                        </div>
                      )}
                      {article?.date.length !== 10 && (
                        <Text
                          type="date"
                          name="추가 확인한 발행일"
                          {...detail('date')}
                          full
                          hint="모르면 비워 두세요. 전체 발행일이 확인되기 전에는 확정이 보류됩니다."
                        />
                      )}
                    </>
                  )}
                </>
              ) : (
                <>
                  <p className="well full">
                    {fullName(p)} · {p.date || '기준일 미입력'} · {p.boundary || '경계 미입력'} ·{' '}
                    {p.denominator || '분모 미입력'} · 단위 명
                  </p>
                  <Text
                    name="집계 행 경로"
                    value={recordsPath}
                    set={setRecordsPath}
                    hint="예시 경로입니다. 최상위 배열은 비워 두세요."
                  />
                  <Text
                    name="전체 건수 경로"
                    value={totalPath}
                    set={setTotalPath}
                    hint="비워 두면 totalCount를 찾습니다."
                  />
                  <details className="full">
                    <summary>행별 필드 이름 확인과 변경</summary>
                    <p className="muted">
                      예시 이름을 실제 응답에 맞추세요. 중첩 필드는 점으로 구분합니다.
                    </p>
                    <div className="form-grid">
                      {columns.map(([k, title]) => (
                        <Text
                          key={k}
                          required
                          name={title}
                          value={fields[k]}
                          set={(v) => setFields({ ...fields, [k]: v })}
                        />
                      ))}
                    </div>
                  </details>
                  <Text required name="집계 자료명" value={name} set={setName} />
                  <Text required name="공개 원문 주소" value={locator} set={setLocator} max={2000} />
                </>
              )}
              {(!study || article) && (
                <>
                  <Text required name="검토한 내용" {...detail('finding')} area />
                  <Text required name="적용 한계" {...detail('caveat')} area />
                </>
              )}
              {!study && (
                <label className="check-item full">
                  <input
                    type="checkbox"
                    checked={complete}
                    onChange={(e) => setComplete(e.target.checked)}
                  />
                  전체 페이지를 포함하며 모든 행이 표시된 기준일·경계·분모와 일치함을 대조했습니다
                </label>
              )}
            </fieldset>
            <p className="muted">
              연구와 파일을 포함해 한 요청에 256 KiB까지 검토합니다. 더 큰 원본은 운영 안내의 로컬 변환
              명령을 이용하세요.
            </p>
          </>
        )}
        {busy && <p role="status">자료를 확인하고 있습니다</p>}
      </div>
      <div className="modal-footer">
        {error && <Problem>{error}</Problem>}
        {discard ? (
          <div className="confirm-line" role="alert">
            입력 중인 검토 내용을 닫을까요?
            <button className="btn" onClick={() => setDiscard(false)}>
              계속 작성
            </button>
            <button className="btn red" onClick={close}>
              검토 내용 버리기
            </button>
          </div>
        ) : (
          <div className="row wrap">
            <button
              className="btn"
              disabled={busy}
              onClick={
                preview
                  ? () => {
                      setPreview(undefined)
                      setError('')
                    }
                  : end
              }
            >
              {preview ? '입력으로 돌아가기' : '취소'}
            </button>
            {preview ? (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await apply(preview.project)
                    close()
                  })
                }
              >
                연구에 적용
              </button>
            ) : study && !papers.length ? (
              <button className="btn primary" disabled={busy || !text} onClick={catalog}>
                서지 목록 확인
              </button>
            ) : (
              <button className="btn primary" disabled={busy || !canImport} onClick={check}>
                추가 내용 확인
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
