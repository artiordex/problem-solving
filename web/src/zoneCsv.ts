/*
 * 파일명: zoneCsv.ts
 * 경로: web/src/zoneCsv.ts
 * 목적: 관측 자료 CSV의 헤더·구역·결측·범위를 검사하고 기존 구역에 신규 행만 추가함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { syncZones, uid } from './model.ts'
import type { Project, Zone } from './model.ts'

const columns = [
  '자료 구분',
  '지역',
  '행정동',
  '구역명',
  '대상 인원',
  '미지원 인원',
  '기준일',
  '경계 기준',
  '분모 정의',
  '단위',
]
export const csvHeader = columns.join(',')
export const csvTemplate = '\ufeff' + csvHeader + '\r\n'

export class CsvError extends Error {}

// 집계 자료는 한 줄에 한 구역임. 쌍따옴표 내부의 쉼표와 이스케이프한 쌍따옴표만 허용함
function fields(line: string, no: number) {
  const cells: string[] = []
  let value = ''
  let quoted = false
  let closed = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c !== '"') value += c
      else if (line[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',') {
      cells.push(value.trim())
      value = ''
      closed = false
    } else if (!closed && c === '"' && !value) quoted = true
    else if (closed || c === '"') throw new CsvError(no + '행의 따옴표 위치를 확인하세요')
    else value += c
  }
  if (quoted) throw new CsvError(no + '행의 닫는 따옴표가 없습니다. 한 줄에 한 구역씩 입력하세요')
  cells.push(value.trim())
  if (cells.length !== columns.length)
    throw new CsvError(no + '행을 양식에 맞게 작성하세요. 쉼표가 든 값은 쌍따옴표로 묶으세요')
  return cells
}

function count(value: string, field: string, no: number) {
  if (value === '') return null
  if (!/^[0-9]{1,9}$/.test(value))
    throw new CsvError(no + '행의 ' + field + '은 0부터 999999999 사이 정수 또는 빈칸이어야 합니다')
  return Number(value)
}

export function parseZoneCsv(p: Project, text: string, sourceId: string) {
  if (!p.region.trim() || !p.dong.trim())
    throw new CsvError('문제 정의에서 지역과 행정동을 먼저 입력하세요')
  if (!p.sources.some((s) => s.kind === 'data' && s.id === sourceId))
    throw new CsvError('관측 자료를 먼저 연결하세요')
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/)
  if (fields(lines[0], 1).some((value, i) => value !== columns[i]))
    throw new CsvError('양식의 열 이름과 순서를 확인하세요')
  const names = new Set(p.zones.map((z) => key(z.name)))
  const zones: Zone[] = []
  function key(name: string) {
    return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
  }
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue
    const no = i + 1
    if (zones.length + p.zones.length >= 100)
      throw new CsvError('기존 구역과 합쳐 최대 100개까지 등록할 수 있습니다')
    const [mode, region, dong, name, totalStr, unservedStr, date, boundary, denominator, unit] = fields(
      lines[i],
      no,
    )
    if (mode !== (p.mode === 'synthetic' ? '합성' : '공개'))
      throw new CsvError(no + '행의 자료 구분이 현재 연구와 다릅니다')
    if (key(region) !== key(p.region)) throw new CsvError(no + '행의 지역이 현재 연구와 다릅니다')
    if (key(dong) !== key(p.dong)) throw new CsvError(no + '행의 행정동이 현재 연구와 다릅니다')
    if (!name || names.has(key(name)))
      throw new CsvError(no + '행의 구역명이 비어 있거나 다른 구역과 겹칩니다')
    if ([name, boundary, denominator, unit].some((v) => v.length > 300))
      throw new CsvError(no + '행의 입력 항목은 300자까지 가능합니다')
    const total = count(totalStr, '대상 인원', no)
    const unserved = count(unservedStr, '미지원 인원', no)
    if (total != null && unserved != null && unserved > total)
      throw new CsvError(no + '행의 미지원 인원이 대상 인원보다 많습니다')
    if (date && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date))
      throw new CsvError(no + '행의 기준일은 YYYY-MM-DD 형식이어야 합니다')
    names.add(key(name))
    zones.push({ id: uid(), name, total, unserved, date, boundary, denominator, unit, sourceId })
  }
  if (!zones.length) throw new CsvError('열 이름 아래에 한 구역 이상 입력하세요')
  return syncZones(p, [...p.zones, ...zones])
}
