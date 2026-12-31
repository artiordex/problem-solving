/*
 * 파일명: kdoc.test.ts
 * 경로: web/tests/kdoc.test.ts
 * 목적: 합성 실행안의 근거·수혜 구역과 Kdoc 공개 문서 조립 규격을 독립 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { renderHandoff } from '../src/handoff.ts'
import type { Project, Saved } from '../src/model.ts'

// Kdoc README의 Markdown 초안 가져오기와 공개 계약의 execution-plan, reportLimits 기준임
// 실제 Kdoc 앱을 호출하지 않으며 사용자 선택 영역의 별도 글자 수 제한은 적용하지 않음
const limits = { rows: 2000, columns: 64, cells: 40_000, totalText: 1_000_000, bytes: 4 * 1024 * 1024 }
const sections = ['사업 목표와 범위', '수행 조직과 역할', '단계별 일정', '품질 및 위험 관리']
const demo = (): Project =>
  JSON.parse(readFileSync(new URL('../../fixtures/demo.json', import.meta.url), 'utf8'))

// 분석 엔진·화면의 계산 함수를 사용하지 않고 인계 직전의 합성 응답을 구성함
function confirmed(p = demo()): Saved {
  const total = p.zones.reduce((n, z) => n + z.total!, 0)
  const unserved = p.zones.reduce((n, z) => n + z.unserved!, 0)
  const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null)
  const options = p.options.map((o) => {
    const zones = p.zones.map((z) => {
      const reached = o.reach[z.id]!
      return { id: z.id, reached, remaining: z.unserved! - reached, rate: pct(reached, z.unserved!) }
    })
    const reached = zones.reduce((n, z) => n + z.reached, 0)
    const rates = zones.map((z) => z.rate).filter((r) => r != null)
    return {
      id: o.id,
      verified: true,
      affordable: o.cost! <= p.budget!,
      reached,
      remaining: unserved - reached,
      equity: Math.min(...rates),
      zones,
    }
  })
  return {
    id: 'synthetic-handoff',
    revision: 7,
    status: 'confirmed',
    updatedAt: '2026-12-27T00:00:00Z',
    title: p.title,
    field: p.field,
    region: p.region,
    dong: p.dong,
    project: p,
    analysis: {
      ready: true,
      issues: [],
      baseline: { total, unserved, rate: pct(unserved, total) },
      options,
    },
  }
}

// 파이프 표의 구분선은 데이터 행에서 제외하고 머리행은 표 행 수에 포함함
function tables(md: string) {
  return md
    .split(/\n{2,}/)
    .filter((block) => block.startsWith('|'))
    .map((block) => {
      const [header, rule, ...rows] = block.split('\n').map((line) => {
        assert.ok(line.startsWith('|') && line.endsWith('|'), '표 행의 시작과 끝을 확인해야 함')
        return line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => cell.trim())
      })
      assert.ok(header.length > 0 && header.length <= limits.columns)
      assert.equal(rule.length, header.length)
      assert.ok(
        rule.every((cell) => /^:?-{3,}:?$/.test(cell)),
        '표 구분선이 올바르지 않음',
      )
      assert.ok(rows.length > 0 && rows.every((r) => r.length === header.length), '표 너비가 달라짐')
      return { header, rows }
    })
}

function detailRows(md: string) {
  const details = tables(md).filter(({ header }) => header.includes('수혜 구역 검토'))
  assert.ok(details.length, '대안별 수혜·잔여 표가 없음')
  return details.flatMap((t) => t.rows)
}

test('사업수행계획서의 네 절에 실행 주체·기간·실험·중단 기준과 자료 구분을 인계함', () => {
  const saved = confirmed()
  const original = structuredClone(saved)
  const md = renderHandoff(saved)
  assert.equal(renderHandoff(saved), md)
  assert.deepEqual(saved, original)
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(md)), md)
  assert.deepEqual(md.match(/^# .+$/gm), ['# 사업수행계획서'])
  assert.deepEqual(
    md.match(/^## .+$/gm),
    sections.map((title) => '## ' + title),
  )
  const [, scope, owner, schedule, quality] = md.split(/^## .+\n/gm)
  const p = saved.project
  for (const text of [p.title, p.region, p.dong, p.field, p.problem, p.boundary, p.date, p.denominator])
    assert.ok(scope.includes(text), '기준 정보 누락 · ' + text)
  assert.match(scope, /합성.*실제/)
  assert.match(scope, /2,100만 원/)
  assert.ok(scope.includes(p.decision.reason))
  assert.ok(owner.includes(p.decision.owner))
  assert.ok(schedule.includes('8주') && schedule.includes(p.decision.pilot))
  assert.ok(quality.includes(p.decision.metric) && quality.includes(p.decision.stop))
  assert.ok(md.includes(saved.updatedAt) && md.includes('버전 7'))
})

test('문서 조립에서 지원하는 제목 1~3단계만 사용함', () => {
  const headings = renderHandoff(confirmed()).match(/^#+ /gm) ?? []
  assert.ok(
    headings.every((h) => h.length <= 4),
    '4단계 이상의 제목은 조립 부품으로 표현할 수 없음',
  )
})

test('해솔동 관측과 원인 가설, 시나리오 가정, 구역별 수혜 및 잔여를 분리해 보존함', () => {
  const saved = confirmed()
  const p = saved.project
  const md = renderHandoff(saved)
  const all = tables(md)
  const rowsFor = (label: string) => all.filter((t) => t.header.includes(label)).flatMap((t) => t.rows)
  assert.match(md, /4,250명 중 미지원 325명 · 미지원율 7\.6%/)
  assert.equal(rowsFor('대상(명)').length, 4)
  assert.deepEqual(rowsFor('예산 내'), [
    ['기존 쉼터 저녁 연장', '800', '예', '125', '200', '36.4%'],
    ['이동형 쉼터와 현장 안내', '1,500', '예', '145', '180', '27.3%'],
    ['쉼터 2곳 신설과 안내 개선', '2,000', '예', '190', '135', '44.4%'],
  ])
  for (const c of p.causes) {
    const row = rowsFor('가설').find((r) => r[1] === c.text)
    assert.ok(row && row[0] === c.group && row[3] === c.question)
    assert.ok(row[2].includes(p.sources.find((s) => s.id === c.sourceId)!.name))
  }
  const rows = detailRows(md)
  assert.equal(rows.length, 12)
  for (const o of p.options) {
    const source = p.sources.find((s) => s.id === o.sourceId)!
    const basis = rowsFor('가정').find((r) => r[0] === o.name)!
    assert.ok(basis[1].includes(source.name))
    assert.deepEqual(basis.slice(2), [o.assumption, o.limitation])
    for (const z of p.zones) {
      const matching = rows.filter((r) => r[0] === o.name && r[1] === z.name)
      const reached = o.reach[z.id]!
      assert.deepEqual(
        matching.map((r) => r.slice(2)),
        [[String(reached), String(z.unserved! - reached)]],
      )
    }
  }
  assert.match(md, /이동형 쉼터와 현장 안내 대비.*\+45명.*\+500만 원.*\+17\.1%p.*해안 생활권 -15명/)
})

test('원문 위치의 경로·질의·조각과 연속 백틱을 보존하고 특수문자가 새 행과 열을 만들지 않음', () => {
  const p = demo()
  const shape = (md: string) => tables(md).map(({ header, rows }) => [header.length, rows.length])
  const usual = shape(renderHandoff(confirmed(p)))
  const location = 'https://example.invalid/조사_1?a=1&b=2#heat_case'
  p.sources[0].locator = location
  p.sources[1].locator = '공개 기록 \x60\x60안내|지도\x60\x60 12쪽'
  p.causes[0].text = '가설 앞 | 값\r\n## 임의 절\n| 뒷부분 |'
  p.options[0].assumption = '가정 앞 | 항목\u2028| 항목\u2029끝'
  p.options[1].limitation = '한계 앞 <b>관측</b> | ![그림](https://example.invalid/) 끝'
  const md = renderHandoff(confirmed(p))
  assert.deepEqual(shape(md), usual)
  assert.doesNotMatch(md, /^## 임의 절|<b>|!\[그림\]/m)
  for (const s of p.sources) {
    assert.ok(md.includes(s.locator), '원문 위치가 변형됨')
    assert.ok(md.includes(s.finding) && md.includes(s.caveat))
  }
  assert.match(md, /가설 앞.*뒷부분/)
  assert.match(md, /가정 앞.*끝/)
  assert.match(md, /한계 앞.*끝/)
})

test('미지원자가 0명인 구역은 제외하거나 결측으로 바꾸지 않고 실제 0명을 기재함', () => {
  const p = demo()
  p.zones[0].unserved = 0
  for (const o of p.options) o.reach.coast = 0
  const saved = confirmed(p)
  assert.equal(saved.analysis.options[0].zones[0].rate, null)
  const rows = detailRows(renderHandoff(saved)).filter((r) => r[1] === '해안 생활권')
  assert.equal(rows.length, 3)
  for (const row of rows) assert.deepEqual(row.slice(2), ['0', '0'])
})

test('미채택 대안의 예산 경고와 출처 대신 검증 질문을 남긴 가설은 인계를 막지 않음', () => {
  const p = demo()
  p.causes[0].sourceId = ''
  p.options[0].cost = 2101
  const saved = confirmed(p)
  saved.analysis.issues.push({
    step: 'options',
    path: 'options[0].cost',
    code: 'over_budget_option',
    message: '비교 대안의 비용이 예산을 초과함',
    blocking: false,
  })
  const md = renderHandoff(saved)
  assert.ok(md.includes(p.causes[0].question))
  const costs = tables(md).find((t) => t.header.includes('예산 내'))!.rows
  assert.deepEqual(costs[0].slice(0, 3), [p.options[0].name, '2,101', '아니요'])
  assert.equal(md.match(/비교안 예산 초과, 최소 달성률은 인원만 비교/g)?.length, 1)
  assert.ok(md.includes('채택안 · ' + p.options[2].name))
})

test('표 구분자와 전각 기호가 닮은 이름도 서로 다른 대안과 구역으로 추적할 수 있음', () => {
  const p = demo()
  p.options[0].name = '기존_1'
  p.options[2].name = '기존＿1'
  p.zones[0].name = '동쪽|해안'
  p.zones[1].name = '동쪽｜해안'
  let md: string
  try {
    md = renderHandoff(confirmed(p))
  } catch (error) {
    assert.ok(error instanceof Error && /이름|명칭|중복|구분/.test(error.message))
    return
  }
  const rows = detailRows(md)
  assert.equal(new Set(rows.map((row) => row[0])).size, 3, '세 대안의 표시명이 구별되어야 함')
  assert.equal(new Set(rows.map((row) => row[1])).size, 4, '네 구역의 표시명이 구별되어야 함')
})

// 실제 API의 재검증과 별도로 확정 상태와 내용이 모순되는 응답을 렌더러에 전달함
const invalid: [string, (s: Saved) => void][] = [
  ['채택한 대안이 목록에 없음', (s) => (s.project.decision.optionId = 'missing')],
  [
    '확정 차단 사유가 남음',
    (s) =>
      s.analysis.issues.push({
        step: 'decision',
        path: 'decision.reason',
        code: 'missing',
        message: '근거 누락',
        blocking: true,
      }),
  ],
  ['관측 인원 결측', (s) => (s.project.zones[0].unserved = null)],
  ['선택 구역의 잔여 인원 결측', (s) => (s.analysis.options[2].zones[0].remaining = null)],
  ['출처 위치 누락', (s) => (s.project.sources[0].locator = ' ')],
  ['채택안의 가정 누락', (s) => (s.project.options[2].assumption = '')],
  ['채택안의 한계 누락', (s) => (s.project.options[2].limitation = '')],
  ['예산 내 판정과 실제 상한 불일치', (s) => (s.project.budget = 1999)],
]
for (const [reason, change] of invalid) {
  test('확정 표시만으로 인계하지 않음 · ' + reason, () => {
    const saved = confirmed()
    change(saved)
    assert.throws(() => renderHandoff(saved), /[가-힣]/)
  })
}

// 100구역 × 20대안에 머리행이 붙으면 단일 표의 조립 한도인 2,000행을 넘음
function largeProject(length: number) {
  const p = demo()
  const suffix = '가'.repeat(length)
  p.denominator = '가상 구역의 중복 없는 주민 수'
  p.sources[0].finding = '100개 생활권별 대상 100명 중 미지원 20명'
  p.zones = Array.from({ length: 100 }, (_, i) => ({
    ...p.zones[0],
    id: 'z' + i,
    name: '구역' + i + suffix,
    total: 100,
    unserved: 20,
    denominator: p.denominator,
  }))
  p.options = Array.from({ length: 20 }, (_, i) => ({
    ...p.options[0],
    id: 'o' + i,
    name: '대안' + i + suffix,
    cost: 100 + i,
    assumption: '구역별로 ' + (i + 1) + '명이 지원받는다고 가정함',
    reach: Object.fromEntries(p.zones.map((z) => [z.id, i + 1])),
  }))
  p.decision.optionId = 'o19'
  p.decision.reason = '미지원 인구 전체를 대상으로 실험함'
  assert.ok(Buffer.byteLength(JSON.stringify({ project: p, revision: 7 })) < 256 * 1024)
  return confirmed(p)
}

test('머리행 포함 표당 최대 2,000행을 지키며 대안과 구역의 모든 쌍을 한 번씩 인계함', () => {
  const saved = largeProject(0)
  const md = renderHandoff(saved)
  const blocks = tables(md)
  const cells = blocks.reduce((n, t) => n + (t.rows.length + 1) * t.header.length, 0)
  assert.ok(cells <= limits.cells)
  const rows = detailRows(md)
  assert.equal(rows.length, 2000)
  assert.equal(new Set(rows.map(([o, z]) => o + '/' + z)).size, 2000)
  for (const t of blocks)
    assert.ok(t.rows.length + 1 <= limits.rows, '머리행 포함 ' + (t.rows.length + 1) + '행')
})

test('반복되는 긴 이름으로 Kdoc 전체 텍스트 한도를 초과할 경우 안내 없이 인계하지 않음', () => {
  const saved = largeProject(255)
  let md: string
  try {
    md = renderHandoff(saved)
  } catch (error) {
    assert.ok(error instanceof Error && /한도|초과|길이|크기|용량/.test(error.message))
    return
  }
  assert.ok(Buffer.byteLength(md) <= limits.bytes)
  const rows = detailRows(md)
  assert.equal(rows.length, 2000)
  // 부품 전체 길이는 상세표의 셀 텍스트 합보다 작을 수 없음
  const text = rows.flat().reduce((n, v) => n + v.length, 0)
  assert.ok(text <= limits.totalText, '상세표 셀 텍스트만 ' + text + '자')
})
