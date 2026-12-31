/*
 * 파일명: advisory.spec.ts
 * 경로: web/e2e/advisory.spec.ts
 * 목적: 자료 선택을 바꿀 때의 지연 응답, 수동 적용, 비용·효과 미입력, 선택 실행하는 로컬 모델을 확인함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, nav, click, button, field, apply, audit } from './fixture.ts'

const proposed = {
  sourceId: 'study_hours',
  group: '시간대',
  hypothesis: '근무 시간과 개방 시간이 맞지 않을 수 있음',
  question: '교대 근무 시간에 운영하면 이용이 달라지는가?',
  name: '교대 맞춤 시범',
  assumption: '안전 인력을 배치할 수 있음',
  limitation: '이동이 어려운 주민의 접근은 여전히 어려움',
  pilot: '비슷한 기상 조건에서 이용 시간대를 비교함',
}
const model = '가상 로컬 모델'
test('근거별 제안을 읽기만 해서는 연구가 바뀌지 않으며 적용할 때도 수치는 비워 둠', async ({
  run,
  page: p,
}) => {
  let calls = 0
  await p.route('**/api/advisory', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true, model } })
    calls++
    expect(route.request().postDataJSON().sourceIds).toEqual(['study_hours'])
    await route.fulfill({ json: { model, ideas: [proposed] } })
  })
  await run.open('editor')
  await click(p, '연구 저장')
  await expect(p.locator('.version')).toHaveText('v1')
  await nav(p, '근거와 사례')
  await p.getByRole('checkbox', { name: '대조' }).nth(2).check()
  await expect(button(p, '로컬 AI로 제안 받기')).toBeVisible()
  expect(calls).toBe(0)
  await click(p, '로컬 AI로 제안 받기')
  await expect(p.getByText(proposed.hypothesis, { exact: true })).toBeVisible()
  await audit(p)
  await p.setViewportSize({ width: 390, height: 844 })
  await audit(p)
  await p.setViewportSize({ width: 1280, height: 900 })
  await click(p, '대안으로 검토')
  await expect(field(p, '대안 이름')).toHaveValue(proposed.name)
  await expect(field(p, '효과 추정 가정')).toHaveValue(proposed.assumption)
  await expect(field(p, '예상 비용')).toHaveValue('')
  await expect(field(p, '해안 생활권 예상 해소')).toHaveValue('')
  await click(p, '취소')
  await expect(p.locator('.version')).toHaveText('v1')
  await click(p, '가설로 검토')
  await expect(field(p, '원인 가설')).toHaveValue(proposed.hypothesis)
  await expect(field(p, '검증할 질문')).toHaveValue(proposed.question)
  await apply(p)
  await nav(p, '원인 가설')
  await expect(p.getByText(proposed.hypothesis, { exact: true })).toBeVisible()
  expect(calls).toBe(1)
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
})
test('실패·근거 불일치·선택 변경 후에는 이전 제안을 적용할 수 없음', async ({ run, page: p }) => {
  let attempts = 0
  let release = () => {}
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  await p.route('**/api/advisory', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true, model } })
    attempts++
    if (attempts === 1)
      return route.fulfill({ status: 503, json: { error: { message: '합성 모델 준비 실패' } } })
    if (attempts === 2)
      return route.fulfill({ json: { model, ideas: [{ ...proposed, sourceId: 'unselected' }] } })
    await wait
    await route.fulfill({ json: { model, ideas: [proposed] } }).catch(() => {})
  })
  await run.open('editor')
  await nav(p, '근거와 사례')
  const boxes = p.getByRole('checkbox', { name: '대조' })
  await boxes.nth(2).check()
  await click(p, '로컬 AI로 제안 받기')
  await expect(p.getByRole('alert')).toContainText('준비 실패')
  await click(p, '로컬 AI로 제안 받기')
  await expect(p.getByRole('alert')).toContainText('일치하지 않습니다')
  await click(p, '로컬 AI로 제안 받기')
  await expect(button(p, '응답 대기 중지')).toBeVisible()
  await boxes.nth(3).check()
  release()
  await expect(button(p, '로컬 AI로 제안 받기')).toBeVisible()
  await expect(button(p, '가설로 검토')).toHaveCount(0)
})
test('게스트와 열람자에게 로컬 제안 API를 요청하지 않음', async ({ run, page: p }) => {
  let attempts = 0
  p.on('request', (request) => {
    if (request.url().endsWith('/api/advisory')) attempts++
  })
  for (const mode of ['guest', 'viewer'] as const) {
    await run.open(mode)
    await nav(p, '근거와 사례')
    await p.getByRole('checkbox', { name: '대조' }).first().check()
    await expect(p.getByText('근거 대조')).toBeVisible()
    await expect(button(p, '로컬 AI로 제안 받기')).toHaveCount(0)
  }
  expect(attempts).toBe(0)
})

// 기기 모델과 Toolkit 설치를 확인하고 별도 명령으로만 실행함
if (process.env.KSOLVE_TEST_LOCAL_AI === '1')
  test('로컬 모델 실호출 · 합성 문헌과 실패 사례를 각기 다른 초안에 연결함', async ({ run, page: p }) => {
    test.setTimeout(145000)
    await run.open('editor')
    await nav(p, '근거와 사례')
    const boxes = p.getByRole('checkbox', { name: '대조' })
    await boxes.nth(2).check()
    await boxes.nth(3).check()
    const response = p.waitForResponse(
      (r) => r.url().endsWith('/api/advisory') && r.request().method() === 'POST',
      { timeout: 113000 },
    )
    await click(p, '로컬 AI로 제안 받기')
    const result = await response
    const data = await result.json()
    expect(result.status(), data.error?.message).toBe(200)
    expect(data.model).toBe('gpt-oss:20b')
    expect(data.ideas.map((idea: typeof proposed) => idea.sourceId)).toEqual([
      'study_hours',
      'case_failed',
    ])
    await expect(p.getByText('AI 제안 · 검증 전')).toHaveCount(2)
    await click(p, '대안으로 검토')
    await expect(field(p, '예상 비용')).toHaveValue('')
    await expect(field(p, '해안 생활권 예상 해소')).toHaveValue('')
    await expect(field(p, '대안 이름')).toHaveValue(data.ideas[0].name)
    await click(p, '취소')
    await click(p, '가설로 검토')
    await apply(p)
    await nav(p, '원인 가설')
    await expect(p.getByText(data.ideas[0].hypothesis, { exact: true })).toBeVisible()
  })
