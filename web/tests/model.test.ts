/*
 * 파일명: model.test.ts
 * 경로: web/tests/model.test.ts
 * 목적: 구역 변경과 근거 연결을 보존하고 인계 시 입력과 산출물을 구분하는지 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fmt, newZone, removeOption, sourceUses, syncZones, uid } from '../src/model.ts'
import type { Project, Saved } from '../src/model.ts'
import { parseBackup, renderHandoff } from '../src/handoff.ts'
import { difference, lossSummary } from '../src/difference.ts'

function fixture() {
  const raw = readFileSync('../fixtures/demo.json', 'utf-8')
  const project = parseBackup(raw)
  const response = spawnSync(process.env.KSOLVE_PYTHON || 'python3', ['-I', '../engine/evaluate.py'], {
    encoding: 'utf-8',
    input: raw,
  })
  assert.equal(response.status, 0)
  const saved: Saved = {
    id: 'test',
    status: 'confirmed',
    revision: 2,
    updatedAt: '2026-12-27T00:00:00Z',
    project,
    title: project.title,
    field: project.field,
    dong: project.dong,
    region: project.region,
    analysis: JSON.parse(response.stdout),
  }
  return saved
}

test('구역 추가는 해소값을 비워 두고 원래 0과 기존 인원을 보존함', () => {
  const { project: p } = fixture()
  const [a, b] = p.zones
  p.options[0].reach[a.id] = 0
  const inserted = newZone(p)
  const next = syncZones(p, [b, inserted, a])
  for (const [i, option] of next.options.entries()) {
    assert.equal(option.reach[inserted.id], null)
    assert.equal(option.reach[b.id], p.options[i].reach[b.id])
    assert.deepEqual(Object.keys(option.reach), [b.id, inserted.id, a.id])
  }
  assert.equal(fmt(next.options[0].reach[a.id], '명'), '0명')
  assert.equal(fmt(next.options[0].reach[inserted.id], '명'), '미확인')
  assert.equal(p.zones.length, 4)
})

test('선택한 대안 삭제 시 해당 실험 계획이 다른 대안으로 옮겨지지 않음', () => {
  const { project } = fixture()
  const next = removeOption(project, project.decision.optionId)
  assert.equal(next.decision.optionId, '')
  assert.equal(next.decision.reason, '')
  assert.equal(next.options.length, 2)
  assert.equal(sourceUses(next, project.zones[0].sourceId), 4)
})

test('새 식별자는 긴 연속 숫자를 포함하지 않고 JSON에서 원형을 유지함', () => {
  const ids = Array.from({ length: 1000 }, () => uid())
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) {
    assert.doesNotMatch(id, /\d{5}/)
    assert.match(id, /^[A-Za-z0-9_-]{1,40}$/)
  }
  assert.throws(() => parseBackup('{"schema":2}'))
  assert.throws(() => parseBackup('null'))
})

test('인계 문서의 기준·가정·잔여 구역과 자료 위치를 보존하고 입력의 마크업을 무력화함', () => {
  const saved = fixture()
  const p: Project = saved.project
  p.title = '검토 | 열\n# 새 제목 <script>'
  p.causes[0].text = '값 | 새 열\n![](https://example.invalid/)'
  p.sources[0].locator = 'https://example.invalid/test?a=1&b=2#source_anchor'
  const md = renderHandoff(saved)
  assert.match(md, /4,250명 중 미지원 325명/)
  assert.match(md, /추정 해소 190명 · 남은 미지원 135명 · 구역별 최저 해소율 44.4%/)
  assert.ok(md.includes(p.sources[0].locator))
  assert.doesNotMatch(md, /\n# 새 제목|<script>|!\[\]/)
  for (const o of p.options) {
    assert.ok(md.includes(o.assumption))
    assert.ok(md.includes(o.limitation))
    for (const zone of p.zones) assert.ok(md.includes('| ' + o.name + ' | ' + zone.name + ' |'))
  }
  const tables = md.split('\n\n').filter((section) => section.startsWith('|'))
  assert.equal(tables.length, 5)
  for (const t of tables) assert.equal(new Set(t.split('\n').map((row) => row.split('|').length)).size, 1)
})

test('초안·미검증·선택안 초과예산은 Markdown 생성 단계에서도 차단함', () => {
  const saved = fixture()
  assert.throws(() => renderHandoff({ ...saved, status: 'draft' }))
  assert.throws(() => renderHandoff({ ...saved, analysis: { ...saved.analysis, ready: false } }))
  saved.analysis.options.find((o) => o.id === saved.project.decision.optionId)!.affordable = false
  assert.throws(() => renderHandoff(saved))
})

test('총 해소 인원이 늘어도 손해 보는 구역은 순서·합계와 무관하게 드러남', () => {
  const saved = fixture()
  const { project: p, analysis: a } = saved
  const focus = p.options[2].id
  const other = p.options[1].id
  a.options[1].zones.reverse()
  const change = difference(p, a, focus, other)!
  assert.equal(change.reached, 45)
  assert.equal(change.cost, 500)
  assert.equal(change.equity, 17.1)
  assert.equal(change.losses.length, 1)
  assert.equal(change.losses[0].change, -15)
  const summary = lossSummary(change.losses)
  assert.match(summary, /해안 생활권 -15명/)
  assert.ok(renderHandoff(saved).includes(summary))
  assert.equal(difference(p, a, other, focus)?.equity, -17.1)
  assert.equal(difference(p, a, focus, focus), null)
  p.options[1].period = '다른 기간'
  assert.equal(difference(p, a, focus, other), null)
  assert.throws(() => renderHandoff(saved))
})
