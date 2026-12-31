/*
 * 파일명: VersionChanges.tsx
 * 경로: web/src/VersionChanges.tsx
 * 목적: 복원 전에 현재 탭의 저장본과 선택한 과거 버전의 항목별 차이를 나란히 표시함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useMemo, useState } from 'react'
import type { Saved } from './model.ts'
import { changedFields } from './revisions.ts'

const pageSize = 8
export function VersionChanges({ from, to }: { from: Saved; to: Saved }) {
  const changes = useMemo(() => changedFields(from.project, to.project), [from, to])
  const [page, setPage] = useState(0)
  const count = changes.reduce((n, item) => n + item.rows.length, 0)
  const first = page * pageSize
  return (
    <section className="version-changes stack compact">
      <h3>
        저장본 v{from.revision}과 선택한 v{to.revision} 비교
      </h3>
      {!count ? (
        <p>두 버전의 연구 입력이 같습니다. 확정 여부나 검토 상태는 다를 수 있습니다.</p>
      ) : (
        <>
          <p className="muted">
            입력 차이 {count}건 · 추가·삭제는 항목당 한 건으로 셉니다. 이 탭의 저장 전 편집은 비교에
            포함하지 않습니다.
          </p>
          {changes.slice(first, first + pageSize).map((item, i) => (
            <details key={first + i} open={i === 0}>
              <summary>
                {item.title} · {item.rows.length}건
              </summary>
              <div
                className="table-wrap"
                role="region"
                aria-label={item.title + ' 변경 내역'}
                tabIndex={0}
              >
                <table className="small-table">
                  <thead>
                    <tr>
                      <th>항목</th>
                      <th>저장본 v{from.revision}</th>
                      <th>선택 v{to.revision}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.rows.map((row, j) => (
                      <tr key={j}>
                        <th scope="row">{row.label}</th>
                        <td>{row.before}</td>
                        <td>{row.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ))}
          {changes.length > pageSize && (
            <div className="row wrap between">
              <button className="text-btn" disabled={!page} onClick={() => setPage(page - 1)}>
                이전 변경
              </button>
              <span aria-live="polite">
                {page + 1} / {Math.ceil(changes.length / pageSize)}쪽
              </span>
              <button
                className="text-btn"
                disabled={first + pageSize >= changes.length}
                onClick={() => setPage(page + 1)}
              >
                다음 변경
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
