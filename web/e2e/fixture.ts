/*
 * 파일명: fixture.ts
 * 경로: web/e2e/fixture.ts
 * 목적: 실제 Rust·Python과 격리 DB를 시작하고 로컬 외 요청을 차단함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test as base, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

type Mode = 'editor' | 'viewer' | 'guest'
type Run = {
  url: string
  open: (mode: Mode, other?: Page) => Promise<void>
  editorKey: () => Promise<string>
  viewerKey: () => Promise<string>
  checkpoint: () => void
  restore: () => Promise<void>
}

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('포트 확인 실패')
  server.close()
  await once(server, 'close')
  return address.port
}

export const test = base.extend<{ run: Run }>({
  run: async ({ page, context }, use) => {
    const root = resolve(import.meta.dirname, '../..')
    const bin = process.env.KSOLVE_BIN || join(root, 'server/target/debug/ksolve')
    const dir = await mkdtemp(join(tmpdir(), 'ksolve-browser-'))
    const port = await freePort()
    const url = 'http://127.0.0.1:' + port
    const errors: string[] = []
    const python = process.env.KSOLVE_PYTHON || 'python3'
    let data = dir
    let stop = async () => {}
    async function launch() {
      const processServer = spawn(bin, [], {
        cwd: root,
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          KSOLVE_DATA_DIR: data,
          KSOLVE_PORT: String(port),
          KSOLVE_PYTHON: python,
          KSOLVE_WEB_CHANNEL: process.env.KSOLVE_WEB_CHANNEL || 'default',
          ...(process.env.KSOLVE_TEST_LOCAL_AI === '1'
            ? { KSOLVE_LOCAL_AI: '1', KSOLVE_TOOLKIT_PYTHON: process.env.KSOLVE_TOOLKIT_PYTHON }
            : {}),
        },
      })
      let failed = false
      processServer.on('error', () => {
        failed = true
      })
      const exited = once(processServer, 'exit').catch(() => {})
      stop = async () => {
        if (!failed && processServer.exitCode === null && processServer.signalCode === null) {
          processServer.kill('SIGTERM')
          await exited
        }
      }
      await expect
        .poll(async () => {
          if (failed || processServer.exitCode !== null) return '서버 실행 실패'
          return (await fetch(url + '/api/health').catch(() => null))?.status
        })
        .toBe(200)
    }
    const snapshot = join(dir, 'snapshot.sqlite3')
    function records(...args: string[]) {
      execFileSync(python, ['-I', join(root, 'scripts/records.py'), ...args], {
        cwd: root,
        stdio: 'pipe',
        timeout: 10000,
      })
    }
    function checkpoint() {
      records('backup', data, snapshot)
    }
    async function restore() {
      await stop()
      data = join(dir, 'restored')
      records('restore', snapshot, data)
      await launch()
    }
    try {
      await launch()
      await context.route('**/*', (route) => {
        const req = new URL(route.request().url())
        if (req.origin === url || req.protocol === 'blob:' || req.protocol === 'data:')
          return route.continue()
        errors.push('외부 요청 감지')
        return route.abort()
      })
      const read = async (m: Mode) => (await readFile(join(data, m + '.key'), 'utf8')).trim()
      async function open(mode: Mode, other = page) {
        other.on('pageerror', (err) => errors.push(err.message))
        let fragment = ''
        if (mode !== 'guest') {
          const grant = await fetch(url + '/api/launch', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + (await read(mode)) },
          })
          if (!grant.ok) throw new Error('연결 코드 발급 실패')
          const { ticket } = await grant.json()
          fragment = '#ticket=' + ticket
        }
        await other.goto(url + '/' + fragment)
        await expect(other.locator('.workspace h1')).toBeVisible()
        expect(await other.evaluate(() => location.hash.length)).toBe(0)
        if (mode !== 'guest')
          expect(
            await other.evaluate(() => Object.values(sessionStorage).every((t) => t.startsWith('tab_'))),
          ).toBe(true)
      }
      await use({
        url,
        open,
        editorKey: () => read('editor'),
        viewerKey: () => read('viewer'),
        checkpoint,
        restore,
      })
      expect(errors).toEqual([])
    } finally {
      await stop()
      await rm(dir, { recursive: true, force: true })
    }
  },
})
export const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first()
export const click = (p: Page, name: string) => button(p, name).click()
export const field = (p: Page, name: string) => p.getByLabel(name, { exact: true })
export const fill = (p: Page, name: string, value: string) => field(p, name).fill(value)
export async function nav(p: Page, name: string) {
  if (await button(p, '메뉴 열기').isVisible()) await click(p, '메뉴 열기')
  await p
    .getByRole('navigation', { name: '연구 과정' })
    .getByRole('button', { name, exact: true })
    .click()
}
export async function apply(p: Page) {
  await click(p, '적용')
  await expect(p.locator('dialog[open]')).toHaveCount(0)
}
export async function finalise(p: Page) {
  await click(p, '실행안 확정')
  await expect(button(p, '확정 기록')).toBeDisabled()
  await p.getByRole('checkbox', { name: /추정치와 선택 근거/ }).check()
  await click(p, '확정 기록')
  await expect(button(p, 'Kdoc 초안 받기')).toBeVisible()
}
export async function textDownload(page: Page, name: string) {
  const pending = page.waitForEvent('download')
  await click(page, name)
  const dl = await pending
  return readFile(await dl.path(), 'utf8')
}
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
export async function audit(p: Page) {
  if (!(await p.evaluate(() => 'axe' in window))) await p.evaluate(await readFile(axePath, 'utf8'))
  const violations = await p.evaluate(async () => {
    const result = await (window as unknown as { axe: typeof import('axe-core') }).axe.run()
    return result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])
  })
  expect(violations).toEqual([])
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}
export { expect }
