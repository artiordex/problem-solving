/*
 * 파일명: boundary.test.ts
 * 경로: web/tests/boundary.test.ts
 * 목적: 경계 파일의 집계 대응·다중 도형·면 겹침·내부 고리와 누락 거절을 검증함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Project } from '../src/model.ts'
import { boundaryTemplate, parseBoundaries, BoundaryError } from '../src/boundaries.ts'
import type { MapInput } from '../src/boundaries.ts'

const project: Project = JSON.parse(
  readFileSync(new URL('../../fixtures/demo.json', import.meta.url), 'utf8'),
)
const demo = readFileSync(new URL('../../fixtures/demo-boundaries.geojson', import.meta.url), 'utf8')
const { mode, region, dong, date, boundary, denominator, zones, sources } = project
const input: MapInput = { mode, region, dong, date, boundary, denominator, zones, sources: [sources[0]] }
const square = (x: number, y: number, n: number) => [
  [x, y],
  [x + n, y],
  [x + n, y + n],
  [x, y + n],
  [x, y],
]
const polygon = (...rings: number[][][]) => ({ type: 'Polygon', coordinates: rings })
const multi = (...areas: number[][][][]) => ({ type: 'MultiPolygon', coordinates: areas })
function parse(...shapes: unknown[]) {
  const params = { ...input, zones: zones.slice(0, shapes.length) }
  const sample = boundaryTemplate(params, sources[0].id)
  const data = { ...sample, features: sample.features.map((f, i) => ({ ...f, geometry: shapes[i] })) }
  return parseBoundaries(JSON.stringify(data), params)
}

test('합성 생활권 네 개와 좌표가 구역 순서에 맞게 연결됨', () => {
  const areas = parseBoundaries(demo, input)
  assert.deepEqual(
    areas.paths.map((row) => row.id),
    zones.map((z) => z.id),
  )
  const sample = JSON.parse(demo)
  sample.features.reverse()
  assert.deepEqual(parseBoundaries(JSON.stringify(sample), input), areas)
  assert(areas.paths.every((p) => /^M[\d. L]+Z$/.test(p.d)))
})
test('지역·동·경계·시점·분모·자료 구분·출처가 다르면 거절함', () => {
  for (const field of [
    'region',
    'dong',
    'boundary',
    'date',
    'denominator',
    'mode',
    'sourceId',
    'locator',
  ]) {
    const value = JSON.parse(demo)
    value.ksolve[field] += '다른 값'
    assert.throws(() => parseBoundaries(JSON.stringify(value), input), BoundaryError)
  }
  assert.throws(() => parseBoundaries(demo.replace('"ksolve":', '"ksolve":{},"ksolve":'), input), /중복/)
})
test('추가 정보, 구역 중복, 누락 및 좌표순서 혼동을 거절함', () => {
  const sample = JSON.parse(demo)
  const damaged = structuredClone(sample)
  damaged.features[1].properties = damaged.features[0].properties
  assert.throws(() => parseBoundaries(JSON.stringify(damaged), input), /중복/)
  sample.features[0].properties.extra = '추가 정보'
  assert.throws(() => parseBoundaries(JSON.stringify(sample), input), /속성/)
  sample.features.shift()
  assert.throws(() => parseBoundaries(JSON.stringify(sample), input), /모든 구역/)
  assert.throws(() => parse(polygon(square(37, 127, 0.2))), /좌표/)
  assert.throws(() => parse({ type: 'Point', coordinates: [127, 37] }), /Polygon/)
  assert.throws(() => parse(polygon(square(127, 37, 0.2).slice(0, -1))), /닫으세요/)
})
test('외곽선을 공유하는 인접 구역 및 다중 도형을 허용함', () => {
  const a = polygon(square(127, 37, 0.2))
  const b = multi([square(127.2, 37, 0.2).reverse()], [square(127.5, 37.1, 0.15)])
  assert.equal(parse(a, b).paths[1].d.split('M').length, 3)
})
test('자기 교차와 면 겹침·완전 포함·같은 도형·같은 방향의 선 겹침을 거절함', () => {
  const outer = square(127, 37, 0.3)
  for (const inset of [
    square(127.1, 37.1, 0.3),
    square(127.1, 37.1, 0.04),
    outer,
    outer.slice().reverse(),
    square(127.1, 37, 0.3),
  ]) {
    assert.throws(() => parse(polygon(outer), polygon(inset)), /겹쳐/)
  }
  assert.throws(() => parse(polygon([outer[0], outer[2], outer[1], outer[3], outer[0]])), /교차/)
  assert.throws(() => parse(multi([outer], [square(127.05, 37.05, 0.15)])), /겹쳐/)
})
test('내부 구멍 안의 작은 구역은 허용하고 내부 고리 간 교차는 거절함', () => {
  const outside = square(127, 37, 0.5),
    inside = square(127.1, 37.1, 0.3)
  const island = square(127.15, 37.15, 0.2)
  assert.equal(parse(polygon(outside, inside), polygon(island)).paths.length, 2)
  assert.equal(parse(polygon(outside, inside), polygon(inside)).paths.length, 2)
  assert.throws(() => parse(polygon(inside, outside)), /내부 고리/)
  assert.throws(() => parse(polygon(outside, inside, island)), /내부 고리/)
  assert.throws(() => parse(polygon(outside, inside, square(127.14, 37.15, 0.29))), /교차/)
})
test('채우지 않은 양식과 크기 한도를 초과한 입력은 지도로 바꾸지 않음', () => {
  const template = boundaryTemplate(input, input.sources[0].id)
  assert.throws(() => parseBoundaries(JSON.stringify(template), input), /빈 도형/)
  assert.throws(() => parseBoundaries(' '.repeat(768 * 1024 + 1), input), /KiB/)
  assert.throws(() => parse(polygon(square(127, 37, 1.1))), /1도/)
})
