# 파일명: performance.py
# 경로: tests/performance.py
# 목적: 격리한 로컬 합성 자료에서 읽기·분석·과부하 후 복구 시간과 결과를 측정함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import json
from concurrent.futures import ThreadPoolExecutor
from math import ceil
from threading import Barrier
from time import perf_counter

from acceptance import ServerCase


def large_draft(demo, *, missing):
    """100개 구역과 대안 50개에 대한 상한 부근 입력을 생성함"""
    zones = [
        {**demo['zones'][0], 'id': 'area' + str(i), 'name': '가' * 25 + f'생활권 {i}'}
        for i in range(100)
    ]
    options = [
        {**demo['options'][0], 'id': 'trial' + str(i), 'name': '나' * 25 + f'대안 {i}',
         'reach': {z['id']: None if missing else 1 for z in zones}}
        for i in range(50)
    ]
    return {**demo, 'zones': zones, 'options': options,
            'decision': {**demo['decision'], 'optionId': options[0]['id']}}


def measure(name, operation, concurrency, batches):
    gate = Barrier(concurrency, timeout=15)

    def sample(_index):
        gate.wait()
        start = perf_counter()
        ok = operation()
        return ok, 1000 * (perf_counter() - start)

    with ThreadPoolExecutor(max_workers=concurrency) as workers:
        results = list(workers.map(sample, range(concurrency * batches)))

    success = sorted(time for ok, time in results if ok)
    if not success:
        raise AssertionError('성공한 요청이 없음')

    def percentile(p):
        return round(success[ceil(p * len(success)) - 1], 2)

    print(json.dumps(dict(name=name, workers=concurrency, requests=len(results),
                          successful=len(success), rejected_503=len(results)-len(success),
                          p50_ms=percentile(0.5), p95_ms=percentile(0.95),
                          max_ms=percentile(1)), ensure_ascii=False), flush=True)


def main():
    case = ServerCase()
    try:
        case.setUp()
        path, draft = case.create(case.demo)
        expected = draft['analysis']

        def read():
            case.assertEqual(case.api('GET', path, role='viewer'), draft)
            return True

        def evaluate(allow_busy=False):
            response = case.api('POST', '/api/evaluate', case.demo, status=(200, 503) if allow_busy else 200)
            if 'error' in response:
                case.assertIn('분석 요청이 많아', response['error']['message'])
                return False
            case.assertEqual(response, expected)
            return True

        for _ in range(3):
            read()
            evaluate()
        measure('저장본 조회', read, 4, 30)
        measure('해솔동 분석', evaluate, 2, 30)
        measure('분석 요청 집중', evaluate, 6, 3)
        measure('대기 한도 초과', lambda: evaluate(True), 10, 3)
        evaluate()
        read()

        for missing in (False, True):
            body = json.dumps(large_draft(case.demo, missing=missing), ensure_ascii=False,
                              separators=(',', ':')).encode()

            def evaluate_matrix():
                result = case.evaluate(body, ready=not missing)
                if missing:
                    case.assertEqual(sum(i['code'] == 'reach_missing' for i in result['issues']), 5000)
                else:
                    case.assertEqual(result['options'][-1]['reached'], 100)
                return True

            print(f'100 × 50 입력 {len(body)} bytes')
            measure('5천 건 결측' if missing else '5천 건 비교', evaluate_matrix, 1, 10)
        evaluate()
        read()
        print('과부하 이후 재분석과 원본 동일성 확인 완료')
    finally:
        case.doCleanups()


if __name__ == '__main__':
    main()
