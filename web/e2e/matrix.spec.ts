/*
 * 파일명: matrix.spec.ts
 * 경로: web/e2e/matrix.spec.ts
 * 목적: 100개 구역과 50개 대안에서 변경 영향과 결측을 휴대폰 폭 화면에서도 검토할 수 있는지 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, button, click, nav, audit } from './fixture.ts'
import type { Project, Saved } from '../src/model.ts'

function matrix(demo: Project, missing: boolean) {
  const zones = Array.from({ length: 100 }, (_, i) => ({
    ...demo.zones[0],
    id: 'area_' + i,
    name: '합성 외곽 생활권 ' + (i + 1),
  }))
  const options = Array.from({ length: 50 }, (_, i) => ({
    ...demo.options[0],
    id: 'trial_' + i,
    name: '합성 실험안 ' + (i + 1),
    reach: Object.fromEntries(zones.map((z) => [z.id, missing ? null : 1])),
  }))
  return { ...demo, zones, options, decision: { ...demo.decision, optionId: options[0].id } }
}

test('100구역 × 50대안의 근거 변경을 작은 화면에서 항목별로 검토함', async ({ run, page: p }) => {
  const url = run.url + '/api/projects'
  const demo: Project = await (await fetch(run.url + '/api/demo')).json()
  const project = matrix(demo, false)
  const headers = {
    Authorization: 'Bearer ' + (await run.editorKey()),
    'Content-Type': 'application/json',
  }
  const created = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ project }) })
  expect(created.status).toBe(201)
  const first: Saved = await created.json()
  expect(first.analysis.ready).toBe(true)
  project.sources[0].finding = '합성 집계 해석 수정'
  const update = await fetch(url + '/' + first.id, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ project, revision: 1 }),
  })
  expect(update.status).toBe(200)
  const updated: Saved = await update.json()
  expect(updated.review).toHaveLength(151)
  await p.setViewportSize({ width: 360, height: 740 })
  await run.open('editor')
  await nav(p, '실행안')
  await expect(p.getByText('변경 영향 재검토 · 151건')).toBeVisible()
  const before = await p.evaluate(() => performance.now())
  await click(p, '실행안 확정')
  const modal = p.getByRole('dialog')
  await expect(modal).toBeVisible()
  const metrics = await modal.evaluate(
    (view, start) => ({
      ms: Math.round(performance.now() - start),
      elements: view.querySelectorAll('*').length,
      height: view.querySelector('.modal-body')?.scrollHeight,
    }),
    before,
  )
  console.log('대량 변경 확인창', metrics)
  expect(metrics.elements).toBeLessThan(600)
  const reviews = modal.getByRole('checkbox', { name: /재검토 완료/ })
  await expect(reviews).toHaveCount(5)
  const range = modal.getByLabel('합성 실험안 1 구역 범위')
  await range.selectOption('95')
  await expect(modal).toContainText('합성 외곽 생활권 100')
  await reviews.first().check()
  await modal.getByLabel('재검토 범위', { exact: true }).selectOption('150')
  await expect(reviews).toHaveCount(1)
  await reviews.first().check()
  await modal.getByRole('button', { name: '첫 미확인 항목으로' }).click()
  await expect(reviews).toHaveCount(5)
  await expect(reviews.nth(1)).toBeFocused()
  await expect(reviews.first()).toBeChecked()
  await expect(modal).toContainText('변경 영향 확인 · 2 / 151건')
  await audit(p)
  await expect(button(p, '확정 기록')).toBeDisabled()
})

test('미입력 추정 5천 개를 잘라내지 않고 열 건씩 열어 보고 확정이 차단됨', async ({ run, page: p }) => {
  const demo: Project = await (await fetch(run.url + '/api/demo')).json()
  const project = matrix(demo, true)
  const headers = {
    Authorization: 'Bearer ' + (await run.editorKey()),
    'Content-Type': 'application/json',
  }
  const res = await fetch(run.url + '/api/projects', {
    method: 'POST',
    headers,
    body: JSON.stringify({ project }),
  })
  expect(res.status).toBe(201)
  const saved: Saved = await res.json()
  expect(saved.analysis.issues.filter((i) => i.code === 'reach_missing')).toHaveLength(5000)
  await run.open('editor')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  const next = button(p, '다음 항목').first()
  if (!(await next.isVisible()))
    await p.locator('summary').filter({ hasText: '확정 전 확인할 항목' }).first().click()
  await expect(next).toBeEnabled()
  await next.click()
  await expect(p.getByText(/11~20 \/ 5[\d,]+건/)).toBeVisible()
  await audit(p)
})
