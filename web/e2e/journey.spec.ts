/*
 * 파일명: journey.spec.ts
 * 경로: web/e2e/journey.spec.ts
 * 목적: 빈 연구 작성과 합성 자료의 판정 보류·복원·실행안 인계를 브라우저에서 추적함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import {
  test,
  expect,
  button,
  click,
  field,
  fill,
  apply,
  nav,
  finalise,
  textDownload,
} from './fixture.ts'

test('빈 연구를 만들고 관측값부터 실험까지 작성해 Kdoc 인계와 재열기를 검증함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await click(p, '새 연구')
  await p.getByLabel('자료 구분').selectOption('synthetic')
  for (const [name, value] of Object.entries({
    '연구 제목': '야간 열람실 운영',
    지역: '가상구',
    행정동: '별빛동',
    분야: '교육',
    '예산 상한': '100',
    '문제 정의': '주민이 저녁 시간에 이용 가능한 열람실이 부족한가?',
    '관측 기준일': '2026-08-01',
    '대안 비교 기간': '2026년 8월',
    '행정동 경계 기준': '경계 1',
    '분모 정의': '별빛동 거주 주민',
  }))
    await fill(p, name, value)
  await click(p, '연구 시작')
  await expect(p.locator('h1')).toHaveText('근거와 사례')
  await click(p, '근거 추가')
  await fill(p, '자료명', '별빛동 수요 조사')
  await fill(p, '관측 기준일', '2026-08-01')
  await fill(p, '출처와 원문 위치', '공개 연습자료 3쪽 #ab_12')
  await fill(p, '확인한 내용', '100명 중 20명이 이용하지 못함')
  await fill(p, '자료의 한계', '주중에만 조사함')
  await apply(p)
  await nav(p, '지역 진단')
  await click(p, '구역 추가')
  await fill(p, '구역명', '전 구역')
  await fill(p, '전체 대상 인원', '100')
  await fill(p, '미지원 인원', '20')
  await field(p, '관측 자료').selectOption({ index: 1 })
  await apply(p)
  await expect(p.locator('.metrics')).toContainText('20%')
  await nav(p, '원인 가설')
  await click(p, '가설 추가')
  await fill(p, '원인 범주', '운영 시간')
  await fill(p, '원인 가설', '퇴근 시각에 이미 만석일 수 있음')
  await fill(p, '검증할 질문', '요일별 만석 시각은 언제인가요?')
  await apply(p)
  await nav(p, '대안 비교')
  for (const [name, cost, reach] of [
    ['일일 연장', '80', '15'],
    ['격일 연장', '50', '10'],
  ]) {
    await click(p, '대안 추가')
    await fill(p, '대안 이름', name)
    await fill(p, '예상 비용', cost)
    await fill(p, '전 구역 예상 해소', reach)
    await field(p, '연결 근거').selectOption({ index: 1 })
    await fill(p, '효과 추정 가정', '추가 인력 확보')
    await fill(p, '한계와 부작용', '휴일은 제외')
    await apply(p)
  }
  await expect(p.getByRole('row', { name: /일일 연장/ })).toContainText('75%')
  await click(p, '이 대안으로 실험 설계')
  await fill(p, '선택 근거', '예산 내에서 수혜자가 많음')
  await fill(p, '실행 주체', '가상구 교육과')
  await fill(p, '실험 방법과 일정', '8월 2주간 연장')
  await fill(p, '성공 기준', '추가 12명 이상 이용')
  await fill(p, '중단 및 재검토 기준', '한도 초과 시 중단')
  await apply(p)
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  await click(p, '변경 저장')
  await finalise(p)
  const md = await textDownload(p, 'Kdoc 초안 받기')
  for (const phrase of [
    '# 사업수행계획서',
    '별빛동',
    '합성 예제',
    '격일 연장',
    '20명',
    '15명',
    '5명',
    '75%',
    '공개 연습자료 3쪽 #ab_12',
    '휴일은 제외',
    '요일별 만석',
    '추가 12명',
  ])
    expect(md).toContain(phrase)
  await p.reload()
  await expect(p.locator('h1')).toHaveText('야간 열람실 운영')
  await expect(button(p, 'Kdoc 초안')).toBeEnabled()
})

test('근거를 지우면 확정이 막히고 저장 이력에서 복원 가능함', async ({ run, page: p }) => {
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '실행안')
  await finalise(p)
  await nav(p, '대안 비교')
  await click(p, '대안 편집')
  await fill(p, '효과 추정 가정', '')
  await apply(p)
  await expect(button(p, 'Kdoc 초안')).toHaveCount(0)
  await click(p, '변경 저장')
  await click(p, '새 초안으로 저장')
  await expect(p.locator('.version')).toHaveText('v3')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
  await click(p, '저장 이력')
  await p.locator('.records button').filter({ hasText: 'v2' }).click()
  await click(p, '이 버전을 새 초안으로 복원')
  await click(p, '복원 확인')
  await expect(p.locator('.version')).toHaveText('v4')
  await expect(button(p, 'Kdoc 초안')).toHaveCount(0)
  await nav(p, '실행안')
  await click(p, '실행안 확정')
  await p.getByRole('checkbox', { name: /추정치와 선택 근거/ }).check()
  await expect(button(p, '확정 기록')).toBeDisabled()
  await p.getByRole('checkbox', { name: /대안 · .* 재검토 완료/ }).check()
  await p.getByRole('checkbox', { name: /선택 근거와 실험 기준 재검토 완료/ }).check()
  await click(p, '확정 기록')
  await expect(p.locator('.version')).toHaveText('v5')
})

test('대안 교체로 해소 인원이 줄어드는 구역과 가정이 실행안에 반영됨', async ({ run, page: p }) => {
  await run.open('editor')
  await nav(p, '대안 비교')
  await field(p, '비교 기준 대안').selectOption('mobile_shade')
  const changes = p.locator('.tradeoffs')
  await expect(changes).toContainText('예상 해소 +45명')
  await expect(changes).toContainText('해안 생활권 -15명')
  await changes.locator('summary').click()
  await expect(changes.getByRole('row', { name: /해안 생활권/ })).toContainText('40명55명-15명')
  await expect(changes).toContainText('실패 사례는 배치 효과를 입증하지 않음')
  await click(p, '연구 저장')
  await nav(p, '실행안')
  await finalise(p)
  const md = await textDownload(p, 'Kdoc 초안 받기')
  expect(md).toContain('해안 생활권 -15명')
  expect(md).toContain('최저 해소율 +17.1%p')
})

test('예상치가 모자라거나 비용이 초과되는 지점을 비교하고 원래 결정은 유지함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  const before = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  await nav(p, '대안 비교')
  await field(p, '비교 기준 대안').selectOption('mobile_shade')
  const panel = p.locator('.sensitivity')
  await expect(panel).toContainText('최소 달성률 78%')
  await expect(panel).toContainText('예산 여유 100만 원')
  await field(p, '예상 해소 달성률').focus()
  await p.keyboard.press('End')
  for (let i = 0; i < 23; i++) await p.keyboard.press('ArrowLeft')
  await expect(panel).toContainText('해소 144명')
  await expect(panel).toContainText('비교안 대비 -1명')
  await field(p, '예상 비용 증가율').focus()
  await p.keyboard.press('Home')
  for (let i = 0; i < 6; i++) await p.keyboard.press('ArrowRight')
  await expect(panel).toContainText('예산 초과 20만 원')
  await click(p, '가정 초기화')
  await expect(panel).toContainText('해소 190명')
  expect(JSON.parse(await textDownload(p, 'JSON 내보내기'))).toEqual(before)
  await click(p, '연구 저장')
  await nav(p, '실행안')
  await finalise(p)
  const md = await textDownload(p, 'Kdoc 초안 받기')
  expect(md).toContain('최소 달성률 78%')
  expect(md).toContain('예산 여유 100만 원')
})
