/*
 * 파일명: history.spec.ts
 * 경로: web/e2e/history.spec.ts
 * 목적: 누적된 연구 이력의 검색과 페이지 이동 및 읽기 전용 버전 비교를 실제 저장소에서 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, click, expect, field, audit, button } from './fixture.ts'
import type { Saved } from '../src/model.ts'
test('27개 버전을 탐색해 제목 변경과 입력 차이를 확인하고 열람자에게 복원 동작을 제공하지 않음', async ({
  run,
  page: p,
}) => {
  const root = run.url + '/api/projects'
  const demo = await (await fetch(run.url + '/api/demo')).json()
  const headers = {
    Authorization: 'Bearer ' + (await run.editorKey()),
    'Content-Type': 'application/json',
  }
  const create = await fetch(root, { method: 'POST', headers, body: JSON.stringify({ project: demo }) })
  const first: Saved = await create.json()
  expect(first.revision).toBe(1)
  for (let revision = 1; revision < 27; revision++) {
    const project = { ...demo, title: '검토 기록 ' + (revision + 1) }
    const result = await fetch(root + '/' + first.id, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ revision, project }),
    })
    expect(result.status).toBe(200)
    expect((await result.json()).revision).toBe(revision + 1)
  }
  await run.open('viewer')
  await click(p, '저장 이력')
  await expect(p.locator('.records button')).toHaveCount(25)
  await click(p, '다음 기록')
  await expect(p.locator('.records button')).toHaveCount(2)
  await field(p, '저장 이력 검색').fill('v1')
  await expect(p.locator('.records button')).toHaveCount(1)
  await p.locator('.records button').click()
  const changes = p.locator('.version-changes')
  await expect(changes).toContainText('저장본 v27과 선택한 v1 비교')
  await expect(changes).toContainText('검토 기록 27')
  await expect(changes).toContainText(demo.title)
  await expect(button(p, '이 버전을 새 초안으로 복원')).toHaveCount(0)
  await audit(p)
})
