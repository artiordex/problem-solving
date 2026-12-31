/*
 * 파일명: boundary.spec.ts
 * 경로: web/e2e/boundary.spec.ts
 * 목적: 행정동 경계 파일의 탭 내 표시·대안별 잔여 수치·오류 후 복구와 키보드 접근성을 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { readFileSync } from 'node:fs'
import { test, expect, audit, field, nav, click, textDownload } from './fixture.ts'
const demo = readFileSync(new URL('../../fixtures/demo-boundaries.geojson', import.meta.url), 'utf8')
const payload = (text: string) => ({
  name: 'zones.geojson',
  mimeType: 'application/geo+json',
  buffer: Buffer.from(text),
})

test('현재 관측값과 대안별 잔여 인원을 같은 구역에서 탐색하고 도형은 브라우저 밖으로 전송하지 않음', async ({
  run,
  page: p,
}) => {
  await run.open('guest')
  await nav(p, '지역 진단')
  const map = p.getByRole('region', { name: '경계 파일 지도' })
  await expect(map).toBeVisible()
  let apiCalls = 0
  p.on('request', (r) => {
    if (r.url().includes('/api/')) apiCalls++
  })
  await click(p, '합성 경계 예시 보기')
  await expect(map.getByRole('img')).toBeVisible()
  await expect(map.getByText('관측 미지원 · 325명')).toBeVisible()
  await expect(map.locator('.well')).toContainText('해안 생활권 · 관측 미지원 90명')
  await p.getByRole('combobox', { name: '지도 비교 기준' }).selectOption('shade_pods')
  await expect(map.getByText('예상 잔여 · 135명')).toBeVisible()
  await expect(map.locator('.well')).toContainText('예상 해소 40명 · 예상 잔여 50명')
  await p.getByRole('combobox', { name: '지도 비교 기준' }).selectOption('mobile_shade')
  await expect(map.locator('.well')).toContainText('예상 해소 55명 · 예상 잔여 35명')
  await map.getByRole('button', { name: /구릉 생활권/ }).focus()
  await p.keyboard.press('Enter')
  await expect(map.locator('.well')).toContainText('구릉 생활권 · 관측 미지원 80명')
  await audit(p)
  await p.setViewportSize({ width: 360, height: 760 })
  await audit(p)
  expect(apiCalls).toBe(0)
  await nav(p, '연구 개요')
  await nav(p, '지역 진단')
  await expect(map.locator('.boundary-view')).toHaveCount(0)
})

test('양식은 빈 좌표로 제공하고 오인된 기준일·중복 도형을 차단한 뒤 같은 파일 입력에서 재시도함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await nav(p, '지역 진단')
  await p.getByText('경계 파일 준비 방법과 양식').click()
  const template = JSON.parse(await textDownload(p, '경계 양식 받기'))
  expect(template.features.map((it: { geometry: unknown }) => it.geometry)).toEqual([
    null,
    null,
    null,
    null,
  ])
  const file = field(p, '구역 경계 불러오기')
  const map = p.locator('.boundary-map')
  await file.setInputFiles(payload(JSON.stringify(template)))
  await expect(map.getByRole('alert')).toContainText('빈 도형')
  const bad = JSON.parse(demo)
  bad.ksolve.date = '2026-08-01'
  await file.setInputFiles(payload(JSON.stringify(bad)))
  await expect(map.getByRole('alert')).toContainText('기준일')
  bad.ksolve.date = template.ksolve.date
  bad.features[0].geometry = bad.features[2].geometry
  await file.setInputFiles(payload(JSON.stringify(bad)))
  await expect(map.getByRole('alert')).toContainText('겹쳐')
  await file.setInputFiles(payload(demo))
  await expect(map.getByRole('img')).toBeVisible()
  await expect(map.getByRole('alert')).toHaveCount(0)
  await click(p, '경계 닫기')
  await expect(map.getByRole('img')).toHaveCount(0)
})
