/*
 * 파일명: api.ts
 * 경로: web/src/api.ts
 * 목적: 브라우저 탭의 로컬 접근키와 요청 실패·취소 처리를 분리함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import type { Analysis, Project, Role, Saved, Summary } from './model.ts'
import { HandoffError } from './handoffChecks.ts'

export type HandoffScope = { type: 'handoff'; projectId: string; revision: number; expiresAt: string }
export type ShareLink = { id: string; revision: number; expiresAt: string }
export type Paper = { id: string; title: string; locator: string; provider: string; date: string }
export type Idea = {
  sourceId: string
  group: string
  hypothesis: string
  question: string
  name: string
  assumption: string
  limitation: string
  pilot: string
}

const keyName = 'ksolve.local.session'
export function takeTicket() {
  const params = new URLSearchParams(location.hash.slice(1))
  const ticket = params.get('ticket')
  if (ticket !== null || params.has('key')) history.replaceState(null, '', location.pathname)
  return ticket
}
export function readKey() {
  try {
    const token = sessionStorage.getItem(keyName) ?? ''
    return token.startsWith('tab_') ? token : ''
  } catch {
    return ''
  }
}
export function rememberKey(value: string) {
  try {
    if (value) sessionStorage.setItem(keyName, value)
    else sessionStorage.removeItem(keyName)
  } catch {
    /* 저장소가 꺼진 경우 메모리 세션만 사용함 */
  }
}
export class ApiFailure extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
// 편집을 적용한 뒤 버전 정보를 더해도 요청 한도를 넘지 않도록 미리 확인함
function checkSaveSize(project: Project) {
  const update = JSON.stringify({ project, revision: Number.MAX_SAFE_INTEGER })
  if (new TextEncoder().encode(update).byteLength > 256 * 1024)
    throw new ApiFailure(
      413,
      '저장 요청이 256 KiB를 초과합니다. 근거 전문은 요약하고 출처 위치를 남겨 주세요',
    )
}
export function explain(error: unknown) {
  if (error instanceof ApiFailure || error instanceof HandoffError) return error.message
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return '서버 응답이 늦어졌습니다. 저장 이력을 확인한 뒤 다시 시도해 주세요'
  return '로컬 서버에 연결할 수 없습니다. 서버 실행 상태를 확인한 뒤 다시 시도해 주세요'
}
// JSON 필드 순서가 달라도 입력과 배열 순서가 같은지 확인함
function sameInput(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const left = Object.keys(a)
  return (
    left.length === Object.keys(b).length &&
    left.every(
      (k) =>
        Object.hasOwn(b, k) &&
        sameInput((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  )
}
export function client(token: string) {
  async function call<T>(
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    signal?: AbortSignal,
    createId?: string,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(path === 'advisory' && body !== undefined ? 110000 : 30000)
    const payload =
      body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    if (payload && new TextEncoder().encode(payload).byteLength > 256 * 1024) {
      throw new ApiFailure(
        413,
        '연구 데이터가 256 KiB를 초과합니다. 근거의 전문 대신 요약과 원문 위치를 남겨 주세요',
      )
    }
    const res = await fetch('/api/' + path, {
      method,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(createId ? { 'Idempotency-Key': createId } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload,
    })
    const data = await res.json().catch(() => null)
    if (!res.ok || data === null)
      throw new ApiFailure(
        res.status,
        data?.error?.message || '요청을 처리할 수 없습니다. 입력값과 권한을 확인하세요',
      )
    return data as T
  }
  const path = (id: string) => 'projects/' + encodeURIComponent(id)
  type Pending = {
    id: string
    revision: number
    project: Project
    status: Saved['status']
    origin?: string
  }
  let pending: Pending | null = null
  async function write(expected: Pending, send: () => Promise<Saved>) {
    const retry =
      pending?.id === expected.id &&
      pending.origin === expected.origin &&
      pending.revision === expected.revision &&
      pending.status === expected.status &&
      sameInput(pending.project, expected.project)
    try {
      const result = await send()
      pending = null
      return result
    } catch (e) {
      if (e instanceof ApiFailure && e.status >= 400 && e.status < 500 && !(retry && e.status === 409))
        throw e
      // 쓰기 완료 후 응답만 유실될 수 있어 같은 버전·상태·입력이 모두 일치할 때만 복구함
      pending = expected
      const result = await call<Saved>(path(expected.id)).catch(() => null)
      if (
        result?.id === expected.id &&
        result.revision === expected.revision &&
        result.status === expected.status &&
        sameInput(result.project, expected.project)
      ) {
        pending = null
        return result
      }
      throw e
    }
  }
  return {
    connect: () => call<{ token: string }>('session', undefined, 'POST'),
    readiness: () =>
      call<{ ok: boolean; latestVersions: boolean; syntheticAnalysis: boolean }>('readiness'),
    disconnect: () => call<{ ok: boolean }>('session', undefined, 'DELETE'),
    demo: () => call<Project>('demo'),
    session: () =>
      call<{
        role: Exclude<Role, 'guest'>
        workspace: string
        scope?: HandoffScope | { type: 'global' }
      }>('session'),
    links: (id: string) => call<{ links: ShareLink[] }>(path(id) + '/share-links'),
    issue: (s: Summary, expiresInSeconds: number) =>
      call<ShareLink & { ticket: string }>(path(s.id) + '/share-links', {
        revision: s.revision,
        expiresInSeconds,
      }),
    revoke: (id: string, link: string) =>
      call<{ ok: true }>(path(id) + '/share-links/' + encodeURIComponent(link), undefined, 'DELETE'),
    shared: (scope: HandoffScope) => call<Saved>(path(scope.projectId) + '/handoff/' + scope.revision),
    advisory: () => call<{ enabled: boolean; model: string }>('advisory'),
    suggest: (project: Project, sourceIds: string[], signal: AbortSignal) =>
      call<{ model: string; ideas: Idea[] }>('advisory', { project, sourceIds }, 'POST', signal),
    papers: (text: string) => call<{ papers: Paper[] }>('public-input', { action: 'catalog', text }),
    prepare: (action: 'study' | 'aggregate', project: Project, text: string, details: object) =>
      call<{ project: Project; counts: { sourcesAdded: number; zonesAdded: number; issues: number } }>(
        'public-input',
        { action, project, text, details },
      ),
    list: () => call<{ projects: Summary[] }>('projects'),
    history: (id: string) => call<{ versions: Summary[] }>(path(id) + '/history'),
    get: (id: string, version?: number) => call<Saved>(path(id) + (version ? '/history/' + version : '')),
    save: (project: Project, saved: Summary | null, base: Summary | null = null) => {
      const origin = base ? path(base.id) + '/history/' + base.revision + '/copy' : undefined
      const id =
        saved?.id ??
        (pending?.revision === 1 && pending.origin === origin && sameInput(project, pending.project)
          ? pending.id
          : crypto.randomUUID())
      return write(
        { id, project, revision: saved ? saved.revision + 1 : 1, status: 'draft', origin },
        () =>
          saved
            ? call<Saved>(path(saved.id), { project, revision: saved.revision }, 'PUT')
            : call<Saved>(origin ?? 'projects', { project }, 'POST', undefined, id),
      )
    },
    finalize: (s: Saved, reviewed: string[]) =>
      write({ id: s.id, project: s.project, revision: s.revision + 1, status: 'confirmed' }, () =>
        call<Saved>(path(s.id) + '/finalize', {
          revision: s.revision,
          ...(reviewed.length ? { reviewed } : {}),
        }),
      ),
    handoff: (id: string) => call<Saved>(path(id) + '/handoff'),
    evaluate: (p: Project) => {
      checkSaveSize(p)
      return call<Analysis>('evaluate', p)
    },
    verifyImport: async (original: string) => {
      const result = await call<Analysis>('evaluate', original)
      checkSaveSize(JSON.parse(original))
      return result
    },
  }
}
export type Client = ReturnType<typeof client>

export async function readUtf8(file: File) {
  if (file.size > 256 * 1024) throw new ApiFailure(413, '256 KiB 이하의 파일을 선택하세요')
  let contents: ArrayBuffer
  try {
    contents = await file.arrayBuffer()
  } catch {
    throw new ApiFailure(400, '파일을 읽을 수 없습니다. 파일의 위치와 읽기 권한을 확인하세요')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(contents)
  } catch {
    throw new ApiFailure(400, '파일 인코딩이 올바르지 않습니다. UTF-8로 저장한 뒤 다시 선택하세요')
  }
}
