/*
 * 파일명: sharing.spec.ts
 * 경로: web/e2e/sharing.spec.ts
 * 목적: 한 버전에 한정된 열람과 주소 제거·철회·후속 저장·접근성·만료 표시를 브라우저에서 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import {
  test,
  expect,
  click,
  button,
  field,
  nav,
  finalise,
  textDownload,
  audit,
  apply,
  fill,
} from './fixture.ts'
import type { Page } from '@playwright/test'

async function issue(p: Page) {
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '실행안')
  await finalise(p)
  await click(p, '열람 링크 만들기')
  const link = field(p, '새 열람 링크')
  await expect(link).toBeVisible()
  const href = await link.inputValue()
  expect(/^http:\/\/127\.0\.0\.1:\d+\/view#ticket=share_[a-f0-9]{64}$/.test(href)).toBe(true)
  return href
}

test('확정본 열람 링크로 한 버전만 확인하고 철회하면 기존 탭의 내보내기도 막힘', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  const url = await issue(p)
  await audit(p)
  await click(p, '주소 숨기기')
  await expect(field(p, '새 열람 링크')).toHaveCount(0)
  const other = await context.newPage()
  const requests: string[] = []
  other.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname)
  })
  await other.goto(url)
  await expect(other.locator('.shared-view h1')).toHaveText('폭염 속 쉼터 접근 격차')
  expect(await other.evaluate(() => location.hash.length)).toBe(0)
  expect(
    await other.evaluate(() => Object.values(sessionStorage).every((t) => t.startsWith('tab_'))),
  ).toBe(true)
  for (const name of ['연구 보관함', '변경 저장', '실행안 확정', '열람 링크 만들기', 'JSON 받기'])
    await expect(button(other, name)).toHaveCount(0)
  await audit(other)
  await other.setViewportSize({ width: 360, height: 740 })
  await audit(other)
  await other.reload()
  await expect(other.locator('.shared-view h1')).toBeVisible()
  const text = await textDownload(other, 'Kdoc 초안 받기')
  expect(text).toContain('저장 버전 2')
  expect(text).toContain('합성 예제')
  expect(
    requests.every(
      (path) => path === '/api/session' || /^\/api\/projects\/[^/]+\/handoff\/2$/.test(path),
    ),
  ).toBe(true)
  await click(p, '링크 철회')
  await expect(p.getByText('활성 링크 · 0개')).toBeVisible()
  await click(other, 'Kdoc 초안 받기')
  await expect(other.getByRole('alert')).toContainText('철회')
  await expect(other.locator('.shared-view')).toHaveCount(0)
  const third = await context.newPage()
  await third.goto(url)
  await expect(third.getByRole('alert')).toBeVisible()
  expect(await third.evaluate(() => location.hash.length)).toBe(0)
  await click(third, '체험 모드 열기')
  await expect(button(third, '접근키 연결')).toBeVisible()
})

test('편집자가 새 버전을 저장하면 기존 링크를 재사용하거나 새로고침할 수 없음', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  const url = await issue(p)
  const other = await context.newPage()
  await other.goto(url)
  await expect(other.locator('.shared-view')).toBeVisible()
  await nav(p, '문제 정의')
  await click(p, '문제 편집')
  await fill(p, '연구 제목', '다음 실험 계획')
  await apply(p)
  await click(p, '변경 저장')
  await click(p, '새 초안으로 저장')
  await expect(p.locator('.version')).toHaveText('v3')
  await other.reload()
  await expect(other.getByRole('alert')).toBeVisible()
  await expect(other.locator('body')).not.toContainText('다음 실험 계획')
  await other.goto(url)
  await expect(other.getByRole('alert')).toBeVisible()
  await nav(p, '실행안')
  await expect(button(p, '열람 링크 만들기')).toHaveCount(0)
})

test('열람 시간 종료 시 현재 탭의 본문을 숨김 · 브라우저 시계만 이동', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  const url = await issue(p)
  const other = await context.newPage()
  await other.clock.install()
  await other.goto(url)
  await expect(other.locator('.shared-view')).toBeVisible()
  await other.clock.fastForward(3601000)
  await expect(other.getByRole('alert')).toContainText('기한')
  await expect(other.locator('.shared-view')).toHaveCount(0)
  await click(other, '열람 종료')
  await expect(button(other, '접근키 연결')).toBeVisible()
})

test('같은 주소로 새 연결을 열어도 취소하면 저장 전 작업이 유지되고 연결 코드는 주소에 남지 않음', async ({
  run,
  page: p,
}) => {
  await run.open('guest')
  await nav(p, '문제 정의')
  await click(p, '문제 편집')
  await fill(p, '연구 제목', '탭에서 작성하던 연구')
  await apply(p)
  const grant = await fetch(run.url + '/api/launch', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await run.viewerKey()) },
  })
  const { ticket } = await grant.json()
  const dialog = p.waitForEvent('dialog').then(async (d) => {
    expect(d.type()).toBe('confirm')
    await d.dismiss()
  })
  await p.evaluate((t) => {
    location.hash = 'ticket=' + t
  }, ticket)
  await dialog
  expect(await p.evaluate(() => location.hash.length)).toBe(0)
  await expect(p.getByText('탭에서 작성하던 연구', { exact: true }).first()).toBeVisible()
  await expect(button(p, '문제 편집')).toBeVisible()
})

test('미저장 변경이 있어도 기존 확정 링크를 철회하고 영향 항목을 검토한 뒤에만 재확정함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await issue(p)
  await nav(p, '근거와 사례')
  await p.getByRole('button', { name: /보행 접근성 .* 편집/ }).click()
  await fill(p, '확인한 내용', '보행 관련 근거를 제외한 합성 문헌')
  await apply(p)
  await nav(p, '실행안')
  await expect(button(p, '열람 링크 만들기')).toBeDisabled()
  await click(p, '링크 철회')
  await expect(p.getByText('활성 링크 · 0개')).toBeVisible()
  await click(p, '변경 저장')
  await click(p, '새 초안으로 저장')
  await expect(p.locator('.version')).toHaveText('v3')
  await expect(p.getByText('변경 영향 재검토 · 3건')).toBeVisible()
  await p.reload()
  await nav(p, '실행안')
  await expect(p.getByText('변경 영향 재검토 · 3건')).toBeVisible()
  await click(p, '실행안 확정')
  await audit(p)
  await p.getByRole('checkbox', { name: /추정치와 선택 근거/ }).check()
  await expect(button(p, '확정 기록')).toBeDisabled()
  const rechecks = p.getByRole('checkbox', { name: /재검토 완료/ })
  await expect(rechecks).toHaveCount(3)
  for (let i = 0; i < 3; i++) {
    await expect(button(p, '확정 기록')).toBeDisabled()
    await rechecks.nth(i).check()
  }
  await click(p, '확정 기록')
  await expect(p.locator('.version')).toHaveText('v4')
  await expect(p.getByText('확정 시 검토한 항목 · 3건')).toBeVisible()
  await expect(button(p, 'Kdoc 초안 받기')).toBeVisible()
})

test('구역별 추정 변경 시 재검토에서 새 수치와 이전 가정을 함께 읽어야 확정할 수 있음', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '대안 비교')
  await field(p, '상세 대안').selectOption('shade_pods')
  await click(p, '대안 편집')
  await fill(p, '해안 생활권 예상 해소', '0')
  await fill(p, '산록 생활권 예상 해소', '0')
  await apply(p)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await nav(p, '실행안')
  await click(p, '실행안 확정')
  const affected = p.locator('dialog .check-item').filter({ hasText: '대안 · 쉼터 2곳 신설' })
  await expect(affected).toContainText('추정 집계 · 해소 100명')
  await expect(affected).toContainText(/해안 생활권 .*관측 미지원 90명 .*대안 추정 해소 0명/)
  await expect(affected).toContainText(/산록 생활권 .*관측 미지원 100명 .*대안 추정 해소 0명/)
  await expect(affected).toContainText('해안 40명, 산록 50명')
  await p.getByRole('checkbox', { name: /추정치와 선택 근거/ }).check()
  await p.getByRole('checkbox', { name: /선택 근거와 실험 기준 재검토 완료/ }).check()
  await expect(button(p, '확정 기록')).toBeDisabled()
  await p.setViewportSize({ width: 360, height: 740 })
  await audit(p)
})

test('제목과 날짜가 같은 문헌도 선택·공유·인계에서 같은 번호와 다른 원문으로 구별함', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  await nav(p, '근거와 사례')
  for (const pattern of [/보행 접근성 .* 편집/, /운영시간과 이용 시간대 .* 편집/]) {
    await p.getByRole('button', { name: pattern }).click()
    await fill(p, '자료명', '합성 쉼터 보고서')
    await fill(p, '발행일', '2025-11-12')
    await apply(p)
  }
  await nav(p, '대안 비교')
  await click(p, '대안 편집')
  const options = field(p, '연결 근거').locator('option')
  await expect(options.filter({ hasText: '[2] 합성 쉼터 보고서' })).toContainText('study_access')
  await expect(options.filter({ hasText: '[3] 합성 쉼터 보고서' })).toContainText('study_hours')
  await p.keyboard.press('Escape')
  const url = await issue(p)
  const reader = await context.newPage()
  await reader.goto(url)
  await expect(reader.locator('.shared-view')).toBeVisible()
  for (const [number, id] of [
    [2, 'study_access'],
    [3, 'study_hours'],
  ] as const) {
    const name = '[' + number + '] 합성 쉼터 보고서'
    const details = reader
      .locator('.shared-view details')
      .filter({ has: reader.locator('summary').filter({ hasText: name }) })
    await details.locator('summary').click()
    await expect(details).toContainText(id)
    await expect(reader.locator('.shared-view')).toContainText('근거 · ' + name)
  }
  const md = await textDownload(reader, 'Kdoc 초안 받기')
  expect(md).toContain('자료 2. 합성 쉼터 보고서')
  expect(md).toContain('자료 3. 합성 쉼터 보고서')
  expect(md).toContain('study_access')
  expect(md).toContain('study_hours')
})
