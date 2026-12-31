/*
 * 파일명: retry.spec.ts
 * 경로: web/e2e/retry.spec.ts
 * 목적: 생성·변경·확정 응답이 사라진 뒤 재조회와 같은 생성 요청 재전송의 중복 방지를 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, click, expect, field, apply, nav, finalise, button } from './fixture.ts'

test('저장과 확정 후 응답만 끊겨도 서버와 대조해 v1~v3을 한 번씩 기록함', async ({ run, page: p }) => {
  await run.open('editor')
  let lost = 0
  await p.route('**/api/projects**', async (route) => {
    if (!['POST', 'PUT'].includes(route.request().method())) return route.continue()
    const reply = await route.fetch()
    expect(reply.ok()).toBe(true)
    lost++
    await route.abort('failed')
  })
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '문제 정의')
  await click(p, '문제 편집')
  await field(p, '연구 제목').fill('합성 연구 응답 복구')
  await apply(p)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await nav(p, '실행안')
  await finalise(p)
  await expect(p.locator('.version')).toHaveText('v3')
  expect(lost).toBe(3)
  await click(p, '저장 이력')
  await expect(p.locator('.records button')).toHaveCount(3)
})

test('생성 직후 조회도 불가능한 상황에서 같은 입력을 다시 저장해도 연구가 중복되지 않음', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  const ids: string[] = []
  let offline = true
  await p.route('**/api/projects**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      ids.push(request.headers()['idempotency-key'])
      const result = await route.fetch()
      if (offline) {
        expect(result.status()).toBe(201)
        return route.abort('failed')
      }
      expect(result.status()).toBe(200)
      return route.fulfill({ response: result })
    }
    return offline ? route.abort('failed') : route.continue()
  })
  await click(p, '연구 저장')
  await expect(p.getByRole('alert')).toBeVisible()
  await expect(button(p, '연구 저장')).toBeEnabled()
  offline = false
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  expect(ids[0]).toBeTruthy()
  expect(ids[1]).toBe(ids[0])
  await click(p, '연구 보관함')
  await expect(p.locator('.records button')).toHaveCount(1)
})
