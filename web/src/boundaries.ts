/*
 * 파일명: boundaries.ts
 * 경로: web/src/boundaries.ts
 * 목적: 로컬 GeoJSON의 연구 기준과 구역을 일대일 대조하고 좌표·폐합·자기 교차·면 겹침을 검사함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import type { Project } from './model.ts'

export const maxBoundarySize = 768 * 1024
const MAX_VERTICES = 6000
const PRECISION = 10000000
const OVERLAP = '구역의 면이 겹쳐 표시를 보류했습니다. 중복된 영역과 내부 경계를 확인하세요'
const INVALID = '경계 좌표를 확인하세요. 경도·위도 순서의 국내 WGS84 좌표 쌍이 필요합니다'
type XY = [number, number]
type Ring = XY[]
type Area = { zone: string; rings: Ring[]; box: number[] }
type Line = { p: XY; q: XY; ring: Ring; index: number; area: Area; cuts: XY[] }
type Anchor = { x: number; y: number; room: number }
export type MapResult = {
  sourceId: string
  paths: { id: string; d: string; anchor?: Anchor }[]
  vertices: number
}
export type MapInput = Pick<Project, 'mode' | 'region' | 'dong' | 'date' | 'boundary' | 'denominator'> & {
  sources: { id: string; locator: string }[]
  zones: { id: string; name: string }[]
}
export class BoundaryError extends Error {}

function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BoundaryError(message)
}
function fields(raw: unknown, keys: string[]): Record<string, unknown> {
  const msg = '파일 속성이 양식과 다릅니다. Ksolve 경계 양식의 항목만 사용하세요'
  requireValid(raw && typeof raw === 'object' && !Array.isArray(raw), msg)
  requireValid(Object.keys(raw).length === keys.length && keys.every((k) => Object.hasOwn(raw, k)), msg)
  return raw as Record<string, unknown>
}

function json(text: string) {
  requireValid(
    new TextEncoder().encode(text).length <= maxBoundarySize,
    '경계 파일은 768 KiB 이하여야 합니다',
  )
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new BoundaryError('유효한 UTF-8 GeoJSON 파일을 선택하세요')
  }
  // 구조가 유효한 문서에서 이름을 복원해 이스케이프 표기가 다른 중복 키까지 확인함
  const stack: Set<string>[] = []
  const tokens = /"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g
  for (const [token] of text.matchAll(tokens)) {
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      const top = stack.at(-1)
      requireValid(top && !top.has(key), '중복된 JSON 필드가 있습니다')
      top.add(key)
    }
    requireValid(stack.length <= 16, '경계 파일의 중첩이 너무 깊습니다')
  }
  return value
}

function coordinate(raw: unknown): XY {
  requireValid(
    Array.isArray(raw) &&
      raw.length === 2 &&
      raw.every((v) => typeof v === 'number' && Number.isFinite(v)),
    INVALID,
  )
  const [lon, lat] = raw
  requireValid(lon >= 124 && lon <= 132.5 && lat >= 32 && lat <= 40, INVALID)
  // 소수 일곱째 자리 격자에 맞춰 화면용 검사를 수행함. 집계와 면적 산정에는 사용하지 않음
  return [Math.round(lon * PRECISION), Math.round(lat * PRECISION)]
}
const equal = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1]
const cross = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const spans = (a: number, b: number, x: number) => Math.min(a, b) <= x && x <= Math.max(a, b)
const on = (a: XY, b: XY, c: XY) =>
  spans(a[0], b[0], c[0]) && spans(a[1], b[1], c[1]) && cross(a, b, c) === 0
const flip = (a: number, b: number) => (a < 0 && b > 0) || (b < 0 && a > 0)
const axisOverlap = (a: number, b: number, c: number, d: number) =>
  Math.min(Math.max(a, b), Math.max(c, d)) - Math.max(Math.min(a, b), Math.min(c, d))
function bounds(points: Ring) {
  const x = points.map((pt) => pt[0]),
    y = points.map((pt) => pt[1])
  const box = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]
  requireValid(
    box[2] - box[0] <= PRECISION && box[3] - box[1] <= PRECISION,
    '경계의 가로·세로 범위는 각각 1도 이내여야 합니다',
  )
  return box
}
function ring(raw: unknown, inside: boolean) {
  requireValid(
    Array.isArray(raw) && raw.length >= 4 && raw.length <= MAX_VERTICES,
    '고리는 닫힌 좌표 네 점 이상이어야 합니다',
  )
  const points = raw.map(coordinate)
  requireValid(equal(points[0], points.at(-1)!), '첫 좌표와 마지막 좌표를 같게 닫으세요')
  requireValid(
    new Set(points.slice(1).map((pt) => pt.join(','))).size === points.length - 1,
    '같은 고리에서 좌표가 중복됩니다',
  )
  bounds(points)
  let signed = 0n
  for (let i = 1; i < points.length; i++) signed += BigInt(cross(points[0], points[i - 1], points[i]))
  requireValid(signed !== 0n, '면적이 없거나 경계가 스스로 교차합니다')
  // 외곽은 반시계, 내부 구멍은 시계 방향으로 맞춰 경계선의 왼쪽이 항상 구역 내부가 되게 함
  if (signed < 0n !== inside) points.reverse()
  return points
}

// -1은 경계, 0은 외부, 1은 내부임
function contains(path: Ring, point: XY) {
  let inside = false
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i]
    if (on(a, b, point)) return -1
    if (a[1] > point[1] !== b[1] > point[1] && cross(a, b, point) > 0 === b[1] > a[1]) inside = !inside
  }
  return inside ? 1 : 0
}
function inArea(area: Area, point: XY) {
  const [x, y] = point,
    [minX, minY, maxX, maxY] = area.box
  if (x < minX || x > maxX || y < minY || y > maxY || contains(area.rings[0], point) !== 1) return false
  return !area.rings.slice(1).some((hole) => contains(hole, point) !== 0)
}

function intersection(left: Line, right: Line) {
  const { p: a, q: b } = left,
    { p: c, q: d } = right
  const spanX = axisOverlap(a[0], b[0], c[0], d[0])
  const spanY = axisOverlap(a[1], b[1], c[1], d[1])
  if (spanX < 0 || spanY < 0) return
  const ac = cross(a, b, c),
    ad = cross(a, b, d),
    ca = cross(c, d, a),
    cb = cross(c, d, b)
  const crossing = flip(ac, ad) && flip(ca, cb)
  const shared = ac === 0 && ad === 0 && (spanX > 0 || spanY > 0)
  if (!crossing && !shared && !on(a, b, c) && !on(a, b, d) && !on(c, d, a) && !on(c, d, b)) return
  if (left.area === right.area) {
    const gap = Math.abs(left.index - right.index)
    const adjacent = left.ring === right.ring && (gap === 1 || gap === left.ring.length - 2)
    requireValid(adjacent && !crossing && !shared, '같은 다각형 안에서 경계가 닿거나 교차합니다')
    return
  }
  requireValid(!crossing, OVERLAP)
  if (shared) {
    const dot = (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])
    requireValid(dot < 0, OVERLAP)
  }
  // 경계에서 만나는 접점으로 구간을 분할해 한쪽 끝만 맞닿은 겹침도 확인함
  for (const pt of [a, b]) if (on(c, d, pt) && !equal(c, pt) && !equal(d, pt)) right.cuts.push(pt)
  for (const pt of [c, d]) if (on(a, b, pt) && !equal(a, pt) && !equal(b, pt)) left.cuts.push(pt)
}

function topology(areas: Area[]) {
  const lines: Line[] = []
  for (const area of areas) {
    for (const r of area.rings) {
      for (let i = 1; i < r.length; i++)
        lines.push({ p: r[i - 1], q: r[i], index: i, area, ring: r, cuts: [r[i - 1], r[i]] })
    }
  }
  const minX = (line: Line) => Math.min(line.p[0], line.q[0])
  lines.sort((a, b) => minX(a) - minX(b))
  let touches = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      end = Math.max(line.p[0], line.q[0])
    for (let j = i + 1; j < lines.length && minX(lines[j]) <= end; j++) {
      requireValid(++touches < 3000000, '경계가 너무 복잡합니다. 표시용 좌표 수를 줄여 주세요')
      intersection(line, lines[j])
    }
  }
  for (const area of areas) {
    const [exterior, ...holes] = area.rings
    for (const hole of holes) {
      requireValid(
        contains(exterior, hole[0]) === 1 && !holes.some((h) => h !== hole && contains(h, hole[0]) !== 0),
        '내부 고리는 외곽 안에 있어야 하며 서로 겹칠 수 없습니다',
      )
    }
  }
  for (const line of lines) {
    const points = line.cuts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i]
      if (equal(a, b)) continue
      const middle: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      requireValid(!areas.some((area) => area !== line.area && inArea(area, middle)), OVERLAP)
    }
  }
}

export function boundaryTemplate(input: MapInput, sourceId: string) {
  const { sources, zones, ...criteria } = input
  return {
    type: 'FeatureCollection',
    ksolve: { ...criteria, sourceId, locator: sources.find((s) => s.id === sourceId)?.locator ?? '' },
    features: zones.map((z) => ({
      type: 'Feature',
      properties: { zoneId: z.id, name: z.name },
      geometry: null,
    })),
  }
}

// 오목하거나 내부에 섬이 있는 경계도 도형 안의 여유 공간에만 숫자를 표시함
function labelPoint(polygons: Ring[][]): Anchor | undefined {
  let best: Anchor | undefined
  for (const rings of polygons) {
    const ys = rings[0].map((point) => point[1])
    const top = Math.min(...ys),
      bottom = Math.max(...ys)
    for (const fraction of [0.5, 0.35, 0.65, 0.23, 0.77]) {
      const y = top + (bottom - top) * fraction
      const intersections: number[] = []
      for (const path of rings) {
        for (let i = 1; i < path.length; i++) {
          const [ax, ay] = path[i - 1],
            [bx, by] = path[i]
          if (ay > y !== by > y) intersections.push(ax + ((y - ay) / (by - ay)) * (bx - ax))
        }
      }
      intersections.sort((a, b) => a - b)
      let width = 0,
        x = 0
      for (let i = 1; i < intersections.length; i += 2) {
        const w = intersections[i] - intersections[i - 1]
        if (w > width) {
          width = w
          x = (intersections[i] + intersections[i - 1]) / 2
        }
      }
      if (width < 50) continue
      let room = width / 2
      for (const path of rings) {
        for (let i = 1; i < path.length; i++) {
          const [ax, ay] = path[i - 1],
            [bx, by] = path[i]
          const dx = bx - ax,
            dy = by - ay
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
          room = Math.min(room, Math.hypot(x - ax - t * dx, y - ay - t * dy))
        }
      }
      if (room >= (best?.room ?? 24)) best = { x, y, room }
    }
  }
  return best
}

export function parseBoundaries(text: string, input: MapInput): MapResult {
  const root = fields(json(text), ['type', 'ksolve', 'features'])
  const { features } = root
  requireValid(
    root.type === 'FeatureCollection' && Array.isArray(features),
    'GeoJSON FeatureCollection을 선택하세요',
  )
  const { sources, zones, ...criteria } = input
  const meta = fields(root.ksolve, [...Object.keys(criteria), 'sourceId', 'locator'])
  requireValid(
    Object.entries(criteria).every(([key, value]) => value.trim() && meta[key] === value),
    '자료 구분·지역·행정동·기준일·경계·분모가 현재 연구와 일치하지 않습니다',
  )
  const source = sources.find((s) => s.id === meta.sourceId && s.locator === meta.locator)
  requireValid(source, '같은 기준일의 관측 자료와 경계 출처를 확인하세요')
  requireValid(
    zones.length > 0 && features.length === zones.length,
    '현재 연구의 모든 구역을 한 번씩 포함하세요',
  )
  const areas: Area[] = []
  const seen = new Set<string>()
  let vertices = 0
  for (const item of features) {
    const f = fields(item, ['type', 'properties', 'geometry'])
    const props = fields(f.properties, ['name', 'zoneId'])
    const zone = zones.find((z) => z.id === props.zoneId && z.name === props.name)
    requireValid(
      f.type === 'Feature' && zone && !seen.has(zone.id),
      '구역 ID와 이름이 일치해야 하며 중복은 허용되지 않습니다',
    )
    seen.add(zone.id)
    requireValid(f.geometry, '빈 도형이 있습니다. 양식에 구역 경계를 채워 주세요')
    const geo = fields(f.geometry, ['type', 'coordinates'])
    requireValid(
      geo.type === 'Polygon' || geo.type === 'MultiPolygon',
      'Polygon과 MultiPolygon 경계만 사용할 수 있습니다',
    )
    const polys = geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates
    requireValid(Array.isArray(polys) && polys.length > 0, '비어 있는 구역 경계가 있습니다')
    for (const shape of polys) {
      requireValid(Array.isArray(shape) && shape.length > 0, '외곽 고리가 필요합니다')
      const rings = shape.map((raw, i) => {
        const r = ring(raw, i > 0)
        vertices += r.length
        requireValid(
          vertices <= MAX_VERTICES,
          '전체 좌표는 닫는 점을 포함해 6,000점까지 표시할 수 있습니다',
        )
        return r
      })
      areas.push({ zone: zone.id, rings, box: bounds(rings.flat()) })
    }
  }
  const [west, south, east, north] = bounds(areas.flatMap((a) => a.rings.flat()))
  topology(areas)
  // 한 행정동 내 상대 위치를 근사한 정거원통도법임. 면적·이동거리 산정에는 사용하지 않음
  const cos = Math.cos((((north + south) / (2 * PRECISION)) * Math.PI) / 180)
  const factor = Math.min(566 / ((east - west) * cos), 366 / (north - south))
  const xy = ([lon, lat]: XY): XY => [
    300 + (lon - (east + west) / 2) * factor * cos,
    200 + ((north + south) / 2 - lat) * factor,
  ]
  const paths = zones.map((z) => {
    const polygons = areas
      .filter((area) => area.zone === z.id)
      .map((area) => area.rings.map((r) => r.map(xy)))
    const d = polygons
      .flatMap((rings) =>
        rings.map(
          (r) =>
            'M' +
            r
              .slice(0, -1)
              .map((point) => point.map((x) => x.toFixed(4)).join(' '))
              .join('L') +
            'Z',
        ),
      )
      .join('')
    return { id: z.id, d, anchor: labelPoint(polygons) }
  })
  return { sourceId: source.id, vertices, paths }
}
