/*
 * 파일명: Advisory.tsx
 * 경로: web/src/Advisory.tsx
 * 목적: 자료별 로컬 제안의 근거·한계와 검토용 편집 단계를 분리함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, LoaderCircle, Sparkles } from 'lucide-react'
import { explain } from './api.ts'
import type { Client, Idea } from './api.ts'
import { kinds, sourceName } from './model.ts'
import type { Project, Source } from './model.ts'
import { Problem, Tag } from './ui.tsx'

type Props = {
  api: Client
  project: Project
  selected: Source[]
  cause: (idea: Idea) => void
  option: (idea: Idea) => void
}

export function Advisory({ api, project, selected, cause, option }: Props) {
  const [config, setConfig] = useState<{ enabled: boolean; model: string }>()
  const [ideas, setIdeas] = useState<Idea[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    let active = true
    api
      .advisory()
      .then((c) => {
        if (active) setConfig(c)
      })
      .catch((e) => {
        if (active) setError(explain(e))
      })
    return () => {
      active = false
      controller.current?.abort()
    }
  }, [api])

  async function propose() {
    if (controller.current) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setError('')
    setIdeas([])
    try {
      const payload = await api.suggest(
        project,
        selected.map((s) => s.id),
        request.signal,
      )
      if (request.signal.aborted) return
      if (
        payload.model !== config?.model ||
        payload.ideas.length !== selected.length ||
        payload.ideas.some((it, i) => it.sourceId !== selected[i].id)
      ) {
        setError('제안과 선택한 근거가 일치하지 않습니다. 대조할 자료를 다시 고르세요')
        return
      }
      setIdeas(payload.ideas)
    } catch (e) {
      if (!request.signal.aborted)
        setError(
          e instanceof DOMException && e.name === 'TimeoutError'
            ? '로컬 AI가 정해진 시간 안에 응답하지 않았습니다. 자료 한 건으로 다시 시도해 주세요'
            : explain(e),
        )
    } finally {
      if (controller.current === request) {
        controller.current = null
        setBusy(false)
      }
    }
  }

  function stop() {
    controller.current?.abort()
    controller.current = null
    setBusy(false)
    setIdeas([])
  }
  return (
    <div className="advisory stack compact">
      {error && <Problem>{error}</Problem>}
      {config?.enabled === false && (
        <details>
          <summary>로컬 AI 제안 사용 방법</summary>
          <p>
            이 서버에서는 로컬 AI가 꺼져 있습니다. 운영 안내의 로컬 모델 설정을 확인하세요. 자료 카드에서
            직접 가설과 대안을 작성할 수 있습니다.
          </p>
        </details>
      )}
      {config?.enabled && (
        <>
          <div className="row wrap between">
            <div>
              <h3>근거에서 실험 후보 찾기</h3>
              <p className="muted">
                이 기기의 {config.model} 모델에 문제 정의와 선택한 자료의 제목·유형·확인 내용·한계를 한
                건씩 전달합니다. 예산과 효과는 직접 검토하세요.
              </p>
            </div>
            {busy ? (
              <button className="btn" onClick={stop}>
                응답 대기 중지
              </button>
            ) : (
              <button className="btn" onClick={() => void propose()}>
                <Sparkles />
                {ideas.length ? '제안 다시 받기' : '로컬 AI로 제안 받기'}
              </button>
            )}
          </div>
          <div role="status" className={busy ? 'row muted' : 'sr-only'}>
            {busy ? (
              <>
                <LoaderCircle className="spin" />
                제안 작성 중 · 첫 실행은 시간이 걸릴 수 있습니다
              </>
            ) : ideas.length ? (
              '제안을 받았습니다. 검토 후 편집 화면에서 적용하세요'
            ) : (
              ''
            )}
          </div>
        </>
      )}
      {!!ideas.length && (
        <>
          <p className="notice">
            AI가 만든 검토 전 초안입니다. 원문과 비교한 뒤 필요한 문장만 편집해 적용하세요. 비교할 근거나
            문제를 바꾸면 제안은 사라집니다.
          </p>
          <div className={ideas.length === 1 ? 'stack' : 'two'}>
            {ideas.map((it, i) => (
              <article key={it.sourceId} className="well stack compact">
                <div className="row wrap">
                  <Tag kind="check">AI 제안 · 검증 전</Tag>
                  <strong>{sourceName(project, selected[i].id)}</strong>
                </div>
                <p className="muted">
                  {kinds[selected[i].kind]} · {selected[i].date || '기준일 미입력'} ·{' '}
                  {selected[i].locator || '출처 미입력'}
                </p>
                <div>
                  <h4>원인 가설 · {it.group}</h4>
                  <p>{it.hypothesis}</p>
                  <p>확인할 질문 · {it.question}</p>
                </div>
                <button className="text-btn" onClick={() => cause(it)}>
                  가설로 검토
                  <ArrowUpRight />
                </button>
                <div>
                  <h4>대안 · {it.name}</h4>
                  <p>작동 조건 · {it.assumption}</p>
                  <p>한계 · {it.limitation}</p>
                  <p>실험 예시 · {it.pilot}</p>
                </div>
                <button className="text-btn" onClick={() => option(it)}>
                  대안으로 검토
                  <ArrowUpRight />
                </button>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
