/*
 * 파일명: ZoneImport.tsx
 * 경로: web/src/ZoneImport.tsx
 * 목적: 새 구역의 CSV 입력을 서버에서 검증한 뒤 비교 보류 사유와 반영 범위를 미리 보여 줌
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useState } from 'react'
import { Download, FileCheck2, Plus } from 'lucide-react'
import type { Analysis, Project } from './model.ts'
import { fmt, observedUnit } from './model.ts'
import { CsvError, csvHeader, csvTemplate, parseZoneCsv } from './zoneCsv.ts'
import { download } from './handoff.ts'
import { explain, readUtf8 } from './api.ts'
import { Issues, Modal, Problem, SourcePick } from './ui.tsx'
import type { Close, Lab } from './ui.tsx'

type Preview = { project: Project; analysis: Analysis }

export function ZoneImport({ lab, close }: { lab: Lab; close: Close }) {
  const { p } = lab
  const [file, setFile] = useState<File | null>(null)
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const added = preview?.project.zones.slice(p.zones.length) || []
  const reset = () => {
    setPreview(null)
    setError('')
  }
  async function run() {
    if (busy || !file) return
    setBusy(true)
    setError('')
    try {
      if (preview) {
        await lab.apply(preview.project)
        close()
      } else {
        const project = parseZoneCsv(p, await readUtf8(file), source)
        const analysis = await lab.inspect(project)
        setPreview({ project, analysis })
      }
    } catch (e) {
      setError(e instanceof CsvError ? e.message : explain(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="구역 CSV 가져오기" wide close={close} locked={busy}>
      <div className="modal-body stack compact">
        <p className="notice">
          겹치지 않는 구역의 공개·합성 집계만 사용하세요. 기존 구역은 유지되며 새 구역의 대안별 해소
          인원은 빈칸으로 추가됩니다
        </p>
        <div className="well">
          <div className="row between wrap">
            <strong>
              자료 구분 · {p.mode === 'synthetic' ? '합성' : '공개'} / 지역 · {p.region || '미입력'}{' '}
              {p.dong || '미입력'}
            </strong>
            <button
              type="button"
              className="text-btn"
              onClick={() => download(csvTemplate, 'csv', 'zones')}
            >
              <Download />빈 CSV 양식
            </button>
          </div>
          <p>{csvHeader}</p>
          <p>
            한 줄에 한 구역씩 원자료의 기준일(YYYY-MM-DD)과 단위를 입력하세요. 인원은 쉼표 없는 정수,
            결측은 빈칸입니다
          </p>
        </div>
        {p.region.trim() && p.dong.trim() && p.sources.some((s) => s.kind === 'data') ? (
          <fieldset disabled={busy} className="form-grid">
            <SourcePick
              p={p}
              dataOnly
              value={source}
              set={(value) => {
                reset()
                setSource(value)
              }}
            />
            <label className="field full">
              구역 CSV 파일 (UTF-8 · 최대 256 KiB)
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => {
                  reset()
                  setFile(e.target.files?.[0] ?? null)
                }}
              />
            </label>
          </fieldset>
        ) : (
          <p>먼저 문제 정의에 지역과 행정동을 입력하고 근거와 사례에서 관측 자료를 등록하세요</p>
        )}
        {preview && (
          <>
            <h3 aria-live="polite">
              기존 {p.zones.length}개 · 신규 {added.length}개 · 합계 {preview.project.zones.length}개
            </h3>
            <div role="region" aria-label="추가할 구역" tabIndex={0} className="table-wrap">
              <table className="small-table">
                <thead>
                  <tr>
                    <th>구역</th>
                    <th>대상</th>
                    <th>미지원</th>
                    <th>기준일</th>
                    <th>경계 · 분모</th>
                  </tr>
                </thead>
                <tbody>
                  {added.map((z) => (
                    <tr key={z.id}>
                      <th scope="row">{z.name}</th>
                      <td>{fmt(z.total, observedUnit(z))}</td>
                      <td>{fmt(z.unserved, observedUnit(z))}</td>
                      <td>{z.date || '미입력'}</td>
                      <td>
                        {z.boundary || '미입력'}
                        <br />
                        {z.denominator || '미입력'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Issues a={preview.analysis} step="diagnosis" />
            <Issues a={preview.analysis} step="evidence" />
          </>
        )}
      </div>
      <div className="modal-footer">
        {error && <Problem>{error}</Problem>}
        <div className="row wrap">
          <button className="btn" disabled={busy} onClick={close}>
            취소
          </button>
          <button className="btn primary" disabled={busy || !file || !source} onClick={() => void run()}>
            {busy ? (
              '검증 중'
            ) : preview ? (
              <>
                <Plus />
                {added.length}개 구역 적용
              </>
            ) : (
              <>
                <FileCheck2 />
                검증 후 미리보기
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  )
}
