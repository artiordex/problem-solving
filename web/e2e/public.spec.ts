/*
 * 파일명: public.spec.ts
 * 경로: web/e2e/public.spec.ts
 * 목적: 공개자료용 합성 파일을 서지·집계 검토 화면과 로컬 변환기를 거쳐 열고 저장·차단 동작을 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test, expect, field, fill, click, nav, button, textDownload, audit } from './fixture.ts'
import type { Page } from '@playwright/test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import type { Project } from '../src/model.ts'
const root = resolve(import.meta.dirname, '../..')
const fixture = (name: string) => join(root, 'fixtures', 'sources', name + '.example.json')
const file = (data: string) => ({
  name: 'public.json',
  mimeType: 'application/json',
  buffer: Buffer.from(data),
})
async function fresh(p: Page) {
  await click(p, '새 연구')
  await p.getByLabel('자료 구분').selectOption('public')
  const demo: Project = JSON.parse(await readFile(fixture('public_project'), 'utf8'))
  for (const [name, value] of Object.entries({
    '연구 제목': demo.title,
    지역: demo.region,
    행정동: demo.dong,
    분야: demo.field,
    '예산 상한': String(demo.budget),
    '문제 정의': demo.problem,
    '관측 기준일': demo.date,
    '대안 비교 기간': demo.period,
    '행정동 경계 기준': demo.boundary,
    '분모 정의': demo.denominator,
  }))
    await fill(p, name, value)
  await click(p, '연구 시작')
  await click(p, '공개 파일 검토')
}
test('서지 목록에서 한 건 선택 · 불완전한 발행일을 임의로 채우지 않고 초안으로만 저장함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await fresh(p)
  await field(p, '공개 자료 파일').setInputFiles(fixture('kpick_research'))
  await click(p, '서지 목록 확인')
  await field(p, '검토할 문헌').selectOption({ index: 1 })
  await expect(p.getByText('발행일 원문 표기 · 2025')).toBeVisible()
  await fill(p, '검토한 내용', '운영 형태에 따라 이용률이 다를 수 있음')
  await fill(p, '적용 한계', '공공시설의 다른 조건은 검토 필요')
  await audit(p)
  await click(p, '추가 내용 확인')
  await expect(p.getByRole('dialog')).toContainText('발행일 확인 필요')
  await click(p, '입력으로 돌아가기')
  await expect(field(p, '검토한 내용')).toHaveValue('운영 형태에 따라 이용률이 다를 수 있음')
  await click(p, '추가 내용 확인')
  await click(p, '연구에 적용')
  await expect(p.locator('article.source h2')).toContainText('지역별 쉼터 운영 자료의 한계')
  await click(p, '변경 저장')
  await expect(p.locator('.version')).toHaveText('v2')
  await p.reload()
  const data: Project = JSON.parse(await textDownload(p, 'JSON 내보내기'))
  expect(data.sources).toHaveLength(1)
  expect(data.sources[0].date).toBe('')
  expect(data.sources[0].finding).toContain('2025')
  expect(data.sources[0].kind).toBe('study')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
})
test('부분 응답과 개인 식별 표기를 차단하고 전체 자료를 검토해 0과 미입력 구역을 구분함', async ({
  run,
  page: p,
}) => {
  await run.open('editor')
  await fresh(p)
  await field(p, '공개 파일 유형').selectOption('aggregate')
  const json = JSON.parse(await readFile(fixture('data_go_response'), 'utf8'))
  const pick = field(p, '공개 자료 파일')
  json.response.body.totalCount = 4
  await pick.setInputFiles(file(JSON.stringify(json)))
  await fill(p, '집계 자료명', '합성 자료 검토 연습')
  await fill(p, '공개 원문 주소', 'https://example.org/ksolve-synthetic/fixture')
  await fill(p, '검토한 내용', '공공 집계 세 구역의 미지원 인원')
  await fill(p, '적용 한계', '실측 검증 전 연습 자료')
  const complete = p.getByRole('checkbox', { name: /전체 페이지/ })
  await expect(button(p, '추가 내용 확인')).toBeDisabled()
  await complete.check()
  await click(p, '추가 내용 확인')
  await expect(p.getByRole('alert')).toContainText('일부 페이지만')
  json.response.body.totalCount = 3
  json.response.body.extra = 'fixture@example.invalid'
  await pick.setInputFiles(file(JSON.stringify(json)))
  await complete.check()
  await click(p, '추가 내용 확인')
  await expect(p.getByRole('alert')).toContainText('개인 식별')
  delete json.response.body.extra
  json.response.body.items.item[2].unserved_count = null
  await pick.setInputFiles(file(JSON.stringify(json)))
  await complete.check()
  await click(p, '추가 내용 확인')
  await expect(p.getByRole('row', { name: /서쪽 생활권/ })).toContainText('0명')
  await expect(p.getByRole('row', { name: /남쪽 생활권/ })).toContainText('미확인')
  await click(p, '연구에 적용')
  await nav(p, '지역 진단')
  await expect(p.getByRole('row', { name: /동쪽 생활권/ })).toContainText('120명')
  await expect(p.getByRole('row', { name: /남쪽 생활권/ })).toContainText('미확인')
  await nav(p, '실행안')
  await expect(button(p, '실행안 확정')).toBeDisabled()
})
test('로컬 변환 명령의 사본을 실제 화면에서 가져와 재저장하고 원본과 대조함', async ({
  run,
  page: p,
}) => {
  const temp = await mkdtemp(join(tmpdir(), 'ksolve-import-ui-'))
  try {
    const output = join(temp, 'review.json')
    execFileSync(
      process.env.KSOLVE_PYTHON || 'python3',
      [
        '-I',
        join(root, 'scripts/import_public.py'),
        '--project',
        fixture('public_project'),
        '--metadata',
        fixture('import_metadata'),
        '--aggregate',
        fixture('data_go_response'),
        '--research',
        fixture('kpick_research'),
        '--output',
        output,
      ],
      { cwd: root, timeout: 12000, stdio: 'pipe' },
    )
    const imported = JSON.parse(await readFile(output, 'utf8'))
    await run.open('editor')
    await click(p, 'JSON 불러오기')
    await p.locator('dialog input[type=file]').setInputFiles(output)
    await click(p, '검증 후 열기')
    await expect(p.locator('dialog[open]')).toHaveCount(0)
    await click(p, '연구 저장')
    await expect(p.locator('.version')).toHaveText('v1')
    await p.reload()
    expect(JSON.parse(await textDownload(p, 'JSON 내보내기'))).toEqual(imported)
    await nav(p, '실행안')
    await expect(button(p, '실행안 확정')).toBeDisabled()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
