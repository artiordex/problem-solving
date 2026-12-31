/*
 * 파일명: resilience.spec.ts
 * 경로: web/e2e/resilience.spec.ts
 * 목적: 체험·열람 분리와 충돌·잘못된 파일·분석 장애 시 입력 보존을 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, button, click, field, fill, apply, nav, textDownload } from './fixture.ts'
import type { Page } from '@playwright/test'

async function title(p: Page, value: string) {
  await nav(p, '문제 정의')
  await click(p, '문제 편집')
  await fill(p, '연구 제목', value)
  await apply(p)
}

test('두 탭 충돌에서 최신 기록과 작업 중이던 버전을 모두 보존함', async ({ run, page: p, context }) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  const other = await context.newPage()
  await run.open('editor', other)
  await title(p, '우선 저장된 연구')
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await title(other, '보관할 변경')
  await click(other, '변경 저장')
  await expect(other.getByRole('dialog')).toContainText('이 탭에서 연 v1')
  const copied = other.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/history/1/copy'),
  )
  await click(other, '내 변경을 별도 연구로 저장')
  expect((await copied).status()).toBe(201)
  await expect(other.locator('.version')).toHaveText('v1')
  await click(other, '연구 보관함')
  await expect(other.locator('.records button')).toHaveCount(2)
  await other.locator('.records button').filter({ hasText: '우선 저장된 연구' }).click()
  await expect(other.locator('h1')).toHaveText('우선 저장된 연구')
  await expect(other.locator('.version')).toHaveText('v2')
})

test('체험 변경을 편집자 연결 후 저장하고 열람자 접근에서 편집을 제한함', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('guest')
  await title(p, '가상 연구 내용')
  await click(p, '접근키 연결')
  await fill(p, '로컬 접근키', '0'.repeat(64))
  await click(p, '연결하기')
  await expect(p.getByRole('alert')).toBeVisible()
  await fill(p, '로컬 접근키', await run.editorKey())
  await click(p, '연결하기')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  const viewer = await context.newPage()
  await run.open('viewer', viewer)
  await expect(viewer.locator('h1')).toHaveText('가상 연구 내용')
  await expect(button(viewer, '새 연구')).toHaveCount(0)
  await nav(viewer, '문제 정의')
  await expect(button(viewer, '문제 편집')).toHaveCount(0)
  await nav(viewer, '대안 비교')
  await expect(button(viewer, '대안 편집')).toHaveCount(0)
  await nav(viewer, '실행안')
  await expect(button(viewer, '실행안 확정')).toHaveCount(0)
  await viewer.locator('.account').click()
  await click(viewer, '연결 해제')
  await expect(viewer.locator('h1')).toHaveText('폭염 속 쉼터 접근 격차')
  await expect(button(viewer, '접근키 연결')).toBeVisible()
})

test('중복 키·비공개 식별자·한도 초과 입력을 막고 올바른 JSON은 별도 초안으로 엶', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  const raw = await textDownload(p, 'JSON 내보내기')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await click(p, 'JSON 불러오기')
  async function attempt(text: string) {
    await p
      .locator('input[type=file]')
      .setInputFiles({ name: 'input.json', mimeType: 'application/json', buffer: Buffer.from(text) })
    await click(p, '검증 후 열기')
  }
  for (const wrong of [
    '{"schema":1,' + raw.slice(1),
    '{',
    raw.replace('폭염 속 쉼터 접근 격차', 'fixture@example.invalid'),
    raw.padEnd(262145),
  ]) {
    await attempt(wrong)
    await expect(p.getByRole('alert')).toBeVisible()
    await expect(p.locator('.version')).toHaveText('v1')
  }
  await attempt(raw.replace('폭염 속 쉼터 접근 격차', '복원 연습'))
  await expect(p.locator('h1')).toHaveText('복원 연습')
  await expect(button(p, '연구 저장')).toBeEnabled()
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await click(p, '연구 보관함')
  await expect(p.locator('.records button')).toHaveCount(2)
})

test('분석 응답 장애에서 폼 유지 후 재시도하며 0명과 결측을 분리함', async ({ run, page: p }) => {
  await run.open('editor')
  await nav(p, '지역 진단')
  await click(p, '해안 생활권 편집')
  await fill(p, '미지원 인원', '-4')
  await click(p, '적용')
  await expect(field(p, '미지원 인원')).toHaveValue('-4')
  await fill(p, '미지원 인원', '0')
  await p.route('**/api/evaluate', (route) => route.abort(), { times: 1 })
  await click(p, '적용')
  await expect(p.getByRole('alert')).toContainText('연결')
  await expect(field(p, '미지원 인원')).toHaveValue('0')
  await apply(p)
  await expect(p.locator('.metrics')).toContainText('235명')
  await click(p, '해안 생활권 편집')
  await fill(p, '미지원 인원', '')
  await apply(p)
  await expect(p.locator('.metrics')).toContainText('미확인')
  await expect(p.locator('.checks')).toBeVisible()
  await click(p, '연구 저장')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
})

test('최근 기록만 일시적으로 읽을 수 없을 때 예제를 표시하고 보관함에서 복귀함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await title(p, '보관된 원본')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await p.route(
    '**/api/projects/*',
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: '저장소 응답 지연' } },
      }),
    { times: 1 },
  )
  await p.reload()
  await expect(p.getByRole('alert')).toContainText('합성 예제')
  await expect(p.locator('h1')).toHaveText('폭염 속 쉼터 접근 격차')
  await click(p, '연구 보관함')
  await p.locator('.records button').filter({ hasText: '보관된 원본' }).click()
  await expect(p.locator('h1')).toHaveText('보관된 원본')
  await expect(p.locator('.version')).toHaveText('v1')
})

test('분석값이 5천 개 빠진 최대 크기 초안도 열고 저장할 수 있음', async ({ run, page: p }) => {
  await run.open('editor')
  const data: import('../src/model.ts').Project = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  data.zones = Array.from({ length: 100 }, (_, i) => ({
    ...data.zones[0],
    id: 'area' + i,
    name: '가'.repeat(25) + '생활권 ' + i,
  }))
  data.options = Array.from({ length: 50 }, (_, i) => ({
    ...data.options[0],
    id: 'trial' + i,
    name: '나'.repeat(25) + '대안 ' + i,
    reach: Object.fromEntries(data.zones.map((z) => [z.id, null])),
  }))
  data.decision.optionId = data.options[0].id
  await click(p, 'JSON 불러오기')
  await p.locator('input[type=file]').setInputFiles({
    name: 'many.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  })
  await click(p, '검증 후 열기')
  await expect(p.locator('dialog[open]')).toHaveCount(0)
  await nav(p, '대안 비교')
  await expect(p.locator('.checks')).toContainText('5000건')
  await expect(p.locator('.error-list li')).toHaveCount(10)
  await click(p, '다음 항목')
  await expect(p.locator('.checks')).toContainText('11~20')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
})

test('같은 포트·연구 ID·버전 번호의 복원본에 재연결해도 원래 탭의 입력과 확정 권한을 분리함', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  run.checkpoint()
  await title(p, '원본에 저장한 가설')
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await run.restore()
  const current = await context.newPage()
  await run.open('editor', current)
  await title(current, '복원 후 수정된 가설')
  await click(current, '변경 저장')
  await expect(current.locator('.version')).toHaveText('v2')
  await p.locator('.account').click()
  await fill(p, '로컬 접근키', await run.editorKey())
  await click(p, '연결하기')
  await expect(p.getByRole('alert')).toContainText('다른 작업 공간')
  await expect(p.locator('h1')).toHaveText('원본에 저장한 가설')
  await expect(p.locator('.version')).toBeEmpty()
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await click(p, '연구 보관함')
  await expect(p.locator('.records button')).toHaveCount(2)
  await p.locator('.records button').filter({ hasText: '복원 후 수정된 가설' }).click()
  await expect(p.locator('h1')).toHaveText('복원 후 수정된 가설')
  await expect(p.locator('.version')).toHaveText('v2')
})

test('권한 전환을 취소하면 발급받은 세션을 반납하고 원래 작업을 유지함', async ({ run, page: p }) => {
  await run.open('editor')
  await title(p, '유지할 입력')
  await p.locator('.account').click()
  await fill(p, '로컬 접근키', await run.viewerKey())
  await click(p, '연결하기')
  await expect(p.getByRole('dialog')).toContainText('저장하지 않은 변경')
  const released = p.waitForResponse(
    (r) => r.request().method() === 'DELETE' && r.url().endsWith('/api/session'),
  )
  await click(p, '돌아가기')
  expect((await released).status()).toBe(200)
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await expect(p.locator('main')).toContainText('유지할 입력')
})
