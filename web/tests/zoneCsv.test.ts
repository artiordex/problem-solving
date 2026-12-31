/*
 * 파일명: zoneCsv.test.ts
 * 경로: web/tests/zoneCsv.test.ts
 * 목적: 관측 CSV의 지역·모드·단위·범위와 가져오기 실패 시 원본 보존을 검사함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseZoneCsv, csvTemplate } from '../src/zoneCsv.ts'
import type { Project } from '../src/model.ts'

const p: Project = JSON.parse(readFileSync('../fixtures/demo.json', 'utf8'))
const sourceId = p.zones[0].sourceId
const row = '합성,해온시 다온구,해솔동,"추가 ""가"", 동",21,0,2026-07-01,경계판,"주민, 명",명'

test('한글 헤더·쉼표·따옴표·BOM·줄바꿈과 0명·빈값을 구분함', () => {
  const result = parseZoneCsv(
    p,
    csvTemplate + row + '\r\n' + row.replace('추가', '신규').replace(',0,', ',,') + '\n',
    sourceId,
  )
  assert.equal(result.zones.length, 6)
  assert.equal(result.zones[4].name, '추가 "가", 동')
  assert.equal(result.zones[4].denominator, '주민, 명')
  assert.equal(result.zones[4].unserved, 0)
  assert.equal(result.zones[5].unserved, null)
  assert.equal(result.zones[5].sourceId, sourceId)
  for (const option of result.options) {
    assert.equal(option.reach[result.zones[5].id], null)
    assert.equal(option.reach.coast, p.options.find((o) => o.id === option.id)?.reach.coast)
  }
})

test('형식과 자료 구분·행정동·구역명이 잘못된 경우에는 일부 행도 병합하지 않음', () => {
  const snapshot = JSON.stringify(p)
  const load = (text: string) => parseZoneCsv(p, text, sourceId)
  for (const invalid of [
    row.replace('해솔동', '다른동'),
    row.replace('해온시 다온구', '해온시 가온구'),
    row.replace('합성', '공개'),
    row.replace(',21,', ',-1,'),
    row.replace(',21,', ',2.1,'),
    row.replace(',21,', ',1e3,'),
    row.replace(',0,', ',22,'),
    row.replace(',0,', ',=0,'),
    row.replace('2026-07-01', '20260701'),
    '합성,해온시 다온구,해솔동,"추가',
    row.replace('동",', '동"X,'),
    row.replace('해솔동', '해"솔동'),
    row.replace('"추가 ""가"", 동"', '해안   생활권'),
    row + '\n' + row,
  ])
    assert.throws(() => load(csvTemplate + invalid))
  assert.throws(() => parseZoneCsv(p, csvTemplate + row, p.sources[1].id))
  assert.throws(() => load(csvTemplate))
  assert.throws(() => load(csvTemplate.replace('단위', '다른 열') + row))
  assert.equal(JSON.stringify(p), snapshot)
})

test('100개 구역까지 한 번에 추가하며 초과하면 전체 입력을 중단함', () => {
  const rows = Array.from({ length: 97 }, (_, i) => row.replace('추가', '추가' + i))
  assert.equal(parseZoneCsv(p, csvTemplate + rows.slice(0, 96).join('\n'), sourceId).zones.length, 100)
  assert.throws(() => parseZoneCsv(p, csvTemplate + rows.join('\n'), sourceId), /100개/)
})
