/*
 * 파일명: inputs.spec.ts
 * 경로: web/e2e/inputs.spec.ts
 * 목적: 구역 일괄 입력·자료 재사용·자료 대조와 세션 장애 시 보존·해제를 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, button, click, field, fill, nav, apply, audit, textDownload } from './fixture.ts'
import type { Project } from '../src/model.ts'

test('편집자만 보관함과 분석기를 점검하고 일시적 오류 뒤 저장 없이 재시도함', async ({
  run,
  page: p,
  context,
}) => {
  await run.open('editor')
  await p.locator('.account').click()
  await p.route('**/api/readiness', (route) => route.abort(), { times: 1 })
  await click(p, '보관함과 분석기 점검')
  await expect(p.getByRole('alert')).toBeVisible()
  await click(p, '보관함과 분석기 점검')
  await expect(p.getByRole('dialog')).toContainText('합성 분석 통과')
  await expect(p.getByRole('alert')).toHaveCount(0)
  await audit(p)
  const viewer = await context.newPage()
  await run.open('viewer', viewer)
  await viewer.locator('.account').click()
  await expect(button(viewer, '보관함과 분석기 점검')).toHaveCount(0)
})

test('CSV 검토 중 원본을 보존하고 새 구역의 미입력 추정은 확정을 차단함', async ({ run, page: p }) => {
  await run.open('editor')
  await click(p, '연구 저장')
  const original: Project = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  const zone = original.zones[0]
  const csvRow = (name: string) =>
    [
      '합성',
      original.region,
      original.dong,
      name,
      100,
      10,
      zone.date,
      zone.boundary,
      '"' + zone.denominator + '"',
      zone.unit,
    ].join(',')
  await nav(p, '지역 진단')
  await click(p, 'CSV 가져오기')
  const header = await textDownload(p, '빈 CSV 양식')
  expect(header).toContain('자료 구분,지역,행정동,구역명')
  async function load(data: string | Buffer) {
    await p.getByLabel('구역 CSV 파일').setInputFiles({
      name: 'zones.csv',
      mimeType: 'text/csv',
      buffer: typeof data === 'string' ? Buffer.from(header + data) : data,
    })
    await click(p, '검증 후 미리보기')
  }
  await field(p, '관측 자료').selectOption(zone.sourceId)
  await load(Buffer.from([0xc0, 0xc1, 0xc2]))
  await expect(p.getByRole('alert')).toContainText('UTF-8')
  await load(csvRow('추가 구역') + '\n' + csvRow(zone.name))
  await expect(p.getByRole('alert')).toContainText('겹칩니다')
  await expect(p.locator('.metrics')).toContainText('325명')
  await load(csvRow('추가 구역').replace(zone.date, '2026-06-01'))
  await expect(p.locator('dialog .checks')).toContainText('기준일')
  await load(csvRow('추가 구역'))
  await expect(p.locator('dialog')).toContainText('기존 4개 · 신규 1개 · 합계 5개')
  const ready = button(p, '1개 구역 적용')
  await expect(ready).toBeEnabled()
  // 비활성 상태를 벗어나는 중에도 글자와 배경 사이의 명도 대비가 유지되어야 함
  const transitions = await ready.evaluate((el) => getComputedStyle(el).transitionProperty.split(/,\s*/))
  expect(
    transitions.filter((key) => ['all', 'color', 'background', 'background-color'].includes(key)),
  ).toEqual([])
  await audit(p)
  await click(p, '1개 구역 적용')
  await expect(p.locator('.metrics')).toContainText('335명')
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await p.reload()
  const saved: Project = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  expect(saved.zones.slice(0, 4)).toEqual(original.zones)
  for (const option of saved.options) expect(option.reach[saved.zones[4].id]).toBeNull()
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  await nav(p, '연구 개요')
  await p.locator('.legend-item').last().click()
  await expect(p.locator('.geo-foot')).toContainText('추가 구역')
  await click(p, '저장 이력')
  await p.locator('.records button').filter({ hasText: 'v1' }).click()
  await click(p, '이 버전을 새 초안으로 복원')
  await click(p, '복원 확인')
  await expect(p.locator('.version')).toHaveText('v3')
  await expect(p.locator('.legend-item')).toHaveCount(4)
  await expect(p.locator('.geo-foot')).toContainText(zone.name)
})

test('같은 자료 구분의 연구끼리만 근거를 복사하며 출처와 한계를 대조해 가설을 작성함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  for (const mode of ['public', 'synthetic']) {
    await click(p, '새 연구')
    await p.getByLabel('자료 구분').selectOption(mode)
    await fill(p, '연구 제목', mode === 'public' ? '공개자료용 빈 연구' : '근거 재사용 실습')
    await click(p, '연구 시작')
    await click(p, '연구에서 가져오기')
    await p.getByRole('searchbox', { name: '연구 검색' }).fill('해솔동')
    await p.locator('.records button').click()
    if (mode === 'public') {
      await expect(p.getByRole('alert')).toContainText('복사할 수 없습니다')
      await click(p, '닫기')
    }
  }
  const checks = p.getByRole('dialog').getByRole('checkbox')
  await checks.nth(1).check()
  await checks.nth(3).check()
  await click(p, '선택한 2건 복사')
  await expect(p.locator('.source')).toHaveCount(2)
  await p.locator('article input[type=checkbox]').nth(0).check()
  await p.locator('article input[type=checkbox]').nth(1).check()
  await expect(p.locator('.compare-sources .amber')).toHaveCount(2)
  await click(p, '가설 세우기')
  const id = await field(p, '연결 근거').inputValue()
  expect(id).not.toBe('')
  await fill(p, '원인 범주', '이동')
  await fill(p, '원인 가설', '보행 거리가 길 수 있음')
  await apply(p)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  const project: Project = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  expect(project.causes[0].sourceId).toBe(id)
  expect(project.sources[0].id).toBe(id)
  expect(project.sources[0].locator).toContain('study_access')
  await click(p, '연구에서 가져오기')
  await p.locator('.records button').filter({ hasText: '해솔동' }).click()
  await expect(checks.nth(1)).toBeDisabled()
})

test('저장되지 않은 작업을 확인하고 오프라인에서도 세션과 자료를 지움', async ({ run, page: p }) => {
  await run.open('editor')
  await nav(p, '문제 정의')
  await click(p, '문제 편집')
  await fill(p, '연구 제목', '작업 중인 연습안')
  await apply(p)
  await p.locator('.account').click()
  await click(p, '연결 해제')
  await click(p, '돌아가기')
  await expect(p.locator('main')).toContainText('작업 중인 연습안')
  await p.locator('.account').click()
  await click(p, '연결 해제')
  await p.route('**/api/demo', (route) => route.abort(), { times: 1 })
  await click(p, '그대로 진행')
  await expect(p.getByRole('alert')).toContainText('연결')
  await expect(p.locator('body')).not.toContainText('작업 중인 연습안')
  expect(await p.evaluate(() => sessionStorage.length)).toBe(0)
  await click(p, '다시 시도')
  await expect(button(p, '접근키 연결')).toBeVisible()
})

test('누락된 관측 기준을 채워도 가구가 인원으로 바뀌지 않고 직접 단위를 정정할 때 수치를 재확인함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '지역 진단')
  await click(p, '해안 생활권 편집')
  await fill(p, '원자료 단위', '가구')
  await fill(p, '구역 분모 정의', '주민 가구 수')
  await fill(p, '구역 경계 기준', '')
  await fill(p, '구역 기준일', '2026-06-02')
  const verify = p.getByRole('checkbox', { name: /변경한 단위와 두 수치/ })
  await click(p, '적용')
  await expect(p.getByRole('dialog')).toBeVisible()
  await verify.check()
  await apply(p)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await click(p, '해안 생활권 편집')
  await click(p, '빈 기준만 채우기')
  await expect(field(p, '원자료 단위')).toHaveValue('가구')
  await expect(field(p, '구역 기준일')).toHaveValue('2026-06-02')
  await expect(field(p, '구역 분모 정의')).toHaveValue('주민 가구 수')
  await expect(field(p, '구역 경계 기준')).not.toHaveValue('')
  await expect(button(p, '빈 기준만 채우기')).toBeDisabled()
  await expect(p.locator('dialog .with-unit small')).toHaveText(['가구', '가구'])
  await apply(p)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v3')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  await expect(p.locator('.rechecks')).toContainText('관측 전체 1,200가구 · 관측 미지원 90가구')
  await nav(p, '지역 진단')
  await click(p, '해안 생활권 편집')
  await fill(p, '원자료 단위', '명')
  await verify.check()
  await fill(p, '전체 대상 인원', '1300')
  await expect(verify).not.toBeChecked()
  await p.setViewportSize({ width: 360, height: 740 })
  await audit(p)
})
