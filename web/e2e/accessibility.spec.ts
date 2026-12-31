/*
 * 파일명: accessibility.spec.ts
 * 경로: web/e2e/accessibility.spec.ts
 * 목적: 모바일·키보드 사용과 각 화면의 자동 접근성 위반 및 수평 넘침을 회귀 검사함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, button, click, nav, audit, field } from './fixture.ts'

test('데스크톱 연구 화면 7개와 자료 편집창은 접근성 자동검사를 통과함', async ({ run, page: p }) => {
  await run.open('editor')
  await audit(p)
  for (const name of ['문제 정의', '근거와 사례', '지역 진단', '원인 가설', '대안 비교', '실행안']) {
    await nav(p, name)
    await expect(p.locator('h1')).toHaveText(name)
    await audit(p)
  }
  await click(p, '실험 설계 편집')
  await audit(p)
  await p.keyboard.press('Escape')
  await expect(button(p, '실험 설계 편집')).toBeFocused()
  await nav(p, '대안 비교')
  const slider = field(p, '가정 예산')
  await slider.focus()
  await p.keyboard.press('Home')
  await expect(slider).toHaveValue('0')
  await expect(p.locator('.slider-lab')).toContainText('0개 가능')
  await click(p, '원래 예산으로')
  await expect(slider).toHaveValue('2100')
})

test('모바일 메뉴, 자료 검색과 키보드 탐색에서 합성 표시와 초점이 유지됨', async ({ run, page: p }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await run.open('guest')
  await audit(p)
  await button(p, '메뉴 열기').focus()
  await p.keyboard.press('Enter')
  await audit(p)
  await p.keyboard.press('Escape')
  await expect(button(p, '메뉴 열기')).toBeFocused()
  for (const name of ['문제 정의', '근거와 사례', '지역 진단', '원인 가설', '대안 비교', '실행안']) {
    await nav(p, name)
    await expect(p.locator('h1')).toHaveText(name)
    await expect(p.getByText('합성 예제', { exact: true })).toBeVisible()
    await audit(p)
  }
  await nav(p, '근거와 사례')
  await field(p, '자료 검색').fill('없는 자료명')
  await expect(p.getByText('조건에 맞는 자료가 없습니다')).toBeVisible()
  await field(p, '자료 검색').fill('')
  await click(p, '근거 추가')
  await audit(p)
  await p.setViewportSize({ width: 320, height: 640 })
  await audit(p)
  await p.keyboard.press('Escape')
  await nav(p, '연구 개요')
  await audit(p)
})
