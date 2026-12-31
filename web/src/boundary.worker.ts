/*
 * 파일명: boundary.worker.ts
 * 경로: web/src/boundary.worker.ts
 * 목적: 별도 브라우저 작업 스레드에서 한 번의 경계 검사를 실행해 도형 문자열만 화면에 전달함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

import { parseBoundaries, BoundaryError, maxBoundarySize } from './boundaries.ts'
import type { MapInput } from './boundaries.ts'

self.onmessage = async (event: MessageEvent<{ input: MapInput; file: File | string }>) => {
  try {
    const { input, file } = event.data
    if (typeof file !== 'string' && file.size > maxBoundarySize)
      throw new BoundaryError('경계 파일은 768 KiB 이하여야 합니다')
    const text =
      typeof file === 'string'
        ? file
        : new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    self.postMessage({ map: parseBoundaries(text, input) })
  } catch (e) {
    self.postMessage({
      error:
        e instanceof BoundaryError
          ? e.message
          : '파일을 읽지 못했습니다. UTF-8 인코딩과 좌표 형식을 확인하세요',
    })
  }
}
