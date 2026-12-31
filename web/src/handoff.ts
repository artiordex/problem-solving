/*
 * 파일명: handoff.ts
 * 경로: web/src/handoff.ts
 * 목적: 확정된 실행안을 Kdoc용 UTF-8 Markdown으로 만들고 JSON 복원 입력을 구분함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { fmt, fullName, kinds, nameOf, pct, sourceName } from './model.ts'
import type { Project, Saved } from './model.ts'
import { delta, difference, lossSummary } from './difference.ts'
import { sensitivity, thresholdText } from './sensitivity.ts'
import { checkAssembly, checkHandoff, limits, prepareNames, HandoffError } from './handoffChecks.ts'

// 사용자 입력을 한 셀로 한정함. JSON 백업은 원문을 그대로 보존함
function plain(value: string) {
  const escape: Record<string, string> = {
    '|': '｜',
    '<': '＜',
    '>': '＞',
    '[': '［',
    ']': '］',
    '*': '＊',
    _: '＿',
    '#': '＃',
    '\\': '＼',
    '\u0060': '｀',
    '~': '～',
    '!': '！',
  }
  return (
    value
      .replace(/[\r\n\u2028\u2029]+/g, ' ')
      .replace(/[|<>[\]*_#\\\u0060~!]/g, (s) => escape[s])
      .trim() || '미입력'
  )
}
// 경로의 #, _, 쿼리 문자열을 유지하며 Markdown이 원문을 해석하지 않도록 함
function locator(raw: string) {
  const clean = raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim()
  const fence = String.fromCharCode(96).repeat(
    1 + Math.max(0, ...(clean.match(/\u0060+/g) ?? []).map((s) => s.length)),
  )
  return fence + ' ' + clean + ' ' + fence
}
function table(columns: string[], rows: string[][]) {
  const line = (row: string[]) => '| ' + row.join(' | ') + ' |'
  const blocks: string[] = []
  for (let start = 0; start < rows.length; start += limits.rows - 1) {
    blocks.push(
      [
        line(columns),
        line(columns.map(() => '---')),
        ...rows.slice(start, start + limits.rows - 1).map((row) => line(row.map(plain))),
      ].join('\n'),
    )
  }
  return blocks.join('\n\n')
}

export function renderHandoff(saved: Saved) {
  checkHandoff(saved)
  const { project: p, aliases } = prepareNames(saved.project, plain)
  const a = saved.analysis
  const d = p.decision
  const selected = a.options.find((r) => r.id === d.optionId)
  if (
    saved.status !== 'confirmed' ||
    !a.ready ||
    a.issues.some((i) => i.blocking) ||
    !selected?.verified ||
    !selected.affordable
  )
    throw new HandoffError('근거 검토와 실행안 확정이 필요합니다')
  const source = (id: string) => sourceName(p, id)
  const sections = [
    '# 사업수행계획서',
    '## 사업 목표와 범위',
    plain(p.title) + ' · ' + plain(fullName(p)) + ' · ' + plain(p.field),
    (p.mode === 'synthetic'
      ? '합성 예제 · 실제 지역이나 실측 결과에 해당하지 않음'
      : '공개자료 기반 · 입력 출처의 진위는 별도 확인 필요') +
      ' · 저장 버전 ' +
      saved.revision +
      ' · ' +
      saved.updatedAt,
    plain(p.problem),
    '기간 ' + plain(p.period) + ' · 예산 상한 ' + fmt(p.budget, '만 원'),
    ...(aliases.length ? ['### 대안과 구역 이름', aliases.join('\n')] : []),
    '### 지역 진단',
    '기준일 ' + plain(p.date) + ' · 경계 ' + plain(p.boundary) + ' · 분모 ' + plain(p.denominator),
    '대상 ' +
      fmt(a.baseline.total, '명') +
      ' 중 미지원 ' +
      fmt(a.baseline.unserved, '명') +
      ' · 미지원율 ' +
      pct(a.baseline.rate),
    table(
      ['구역', '대상(명)', '미지원(명)', '근거'],
      p.zones.map((z) => [z.name, fmt(z.total), fmt(z.unserved), source(z.sourceId)]),
    ),
    '### 원인 가설과 검증 질문',
    table(
      ['범주', '가설', '근거', '확인할 질문'],
      p.causes.map((c) => [
        c.group,
        c.text,
        c.sourceId ? source(c.sourceId) : '미연결',
        c.question || '없음',
      ]),
    ),
    '### 대안별 시나리오',
    '효과는 입력한 가정에 따른 추정치임 · 형평성은 미지원 인구가 있는 구역 중 가장 낮은 해소율임',
    table(
      ['대안', '비용(만 원)', '예산 내', '예상 해소(명)', '남은 미지원(명)', '최저 해소율'],
      p.options.map((o) => {
        const r = a.options.find((v) => v.id === o.id)
        return [
          o.name,
          fmt(o.cost),
          r?.affordable ? '예' : '아니요',
          fmt(r?.reached),
          fmt(r?.remaining),
          pct(r?.equity),
        ]
      }),
    ),
    table(
      ['대안', '수혜 구역 검토', '예상 해소(명)', '남은 미지원(명)'],
      p.options.flatMap((o) =>
        p.zones.map((z) => {
          const r = a.options.find((v) => v.id === o.id)?.zones.find((v) => v.id === z.id)
          return [o.name, z.name, fmt(r?.reached), fmt(r?.remaining)]
        }),
      ),
    ),
    '### 선택 근거',
    '채택안 · ' + plain(nameOf(p, d.optionId)),
    '추정 해소 ' +
      fmt(selected.reached, '명') +
      ' · 남은 미지원 ' +
      fmt(selected.remaining, '명') +
      ' · 구역별 최저 해소율 ' +
      pct(selected.equity),
    plain(d.reason),
    '### 다른 대안 대비 채택안의 차이',
    '동일한 기준선에서 채택안의 추정치와 각 대안의 추정치를 비교함 · 감소 구역은 인원 차이가 큰 순서로 최대 세 곳을 표시함',
    '예산 여유 ' +
      fmt(p.budget! - p.options.find((o) => o.id === d.optionId)!.cost!, '만 원') +
      ' · 최소 달성률은 비교안을 고정하고 채택안의 모든 구역에 동일 비율을 적용한 민감도 계산임 · 구역별 해소 인원은 내림하고 1% 단위로 계산함',
    ...p.options
      .filter((o) => o.id !== d.optionId)
      .map((o) => {
        const comparison = difference(p, a, d.optionId, o.id)
        const scenario = sensitivity(p, a, d.optionId, o.id, 100, 0)
        if (!comparison || !scenario) throw new HandoffError('비교할 수 없는 대안이 있습니다')
        return (
          '- ' +
          plain(o.name) +
          ' 대비 · 예상 해소 ' +
          delta(comparison.reached, '명') +
          ' · 비용 ' +
          delta(comparison.cost, '만 원') +
          ' · 최저 해소율 ' +
          delta(comparison.equity, '%p') +
          ' · ' +
          plain(lossSummary(comparison.losses)) +
          (scenario.comparableBudget ? '' : ' · 비교안 예산 초과, 최소 달성률은 인원만 비교') +
          ' · ' +
          thresholdText(scenario.threshold)
        )
      }),
    '## 수행 조직과 역할',
    '실행 주체 · ' + plain(d.owner),
    '## 단계별 일정',
    plain(p.period) + ' · ' + plain(d.pilot),
    '## 품질 및 위험 관리',
    '성공 기준 · ' + plain(d.metric),
    '중단 및 재검토 기준 · ' + plain(d.stop),
    '### 대안별 근거와 가정 및 한계',
    table(
      ['대안', '근거', '가정', '한계'],
      p.options.map((o) => [o.name, source(o.sourceId), o.assumption, o.limitation]),
    ),
    '### 출처 목록',
    ...p.sources.flatMap((s, index) => [
      '### 자료 ' + (index + 1) + '. ' + plain(s.name) + ' · ' + kinds[s.kind],
      '- 기준일 ' +
        plain(s.date) +
        ' · ' +
        locator(s.locator) +
        '\n- 확인 내용 · ' +
        plain(s.finding) +
        '\n- 해석 한계 · ' +
        plain(s.caveat),
    ]),
  ]
  return checkAssembly(sections.join('\n\n') + '\n')
}
export function parseBackup(text: string): Project {
  const input: unknown = JSON.parse(text)
  if (typeof input !== 'object' || input === null || !('schema' in input) || input.schema !== 1)
    throw new Error('Ksolve 연구 JSON v1만 불러올 수 있습니다')
  // 적용 전 서버의 전체 validation 및 개인정보 필터를 통과해야 함
  return input as Project
}
export function download(content: string, type: 'md' | 'json' | 'csv' | 'geojson', suffix: string) {
  const url = URL.createObjectURL(
    new Blob([content], {
      type:
        (type === 'md'
          ? 'text/markdown'
          : type === 'csv'
            ? 'text/csv'
            : type === 'geojson'
              ? 'application/geo+json'
              : 'application/json') + ';charset=utf-8',
    }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'Ksolve-' + suffix + '.' + type
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
