#!/usr/bin/env python3
# 파일명: open.py
# 경로: scripts/open.py
# 목적: 자료 폴더가 일치하는 로컬 서버의 동작을 점검하거나 일회용 연결 코드로 브라우저를 엶
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import argparse
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import sys
import webbrowser


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('role', choices=('editor', 'viewer', 'check'))
    args = parser.parse_args()
    root = Path(os.environ.get('KSOLVE_DATA_DIR', '.ksolve'))
    role = 'editor' if args.role == 'check' else args.role
    key = root / (role + '.key')
    try:
        port = int(os.environ.get('KSOLVE_PORT', '8765'))
        if not 0 < port < 65536 or key.is_symlink() or not key.is_file():
            raise ValueError
        if os.name == 'posix' and key.stat().st_mode & 0o077:
            raise ValueError
        token = key.read_text(encoding='ascii').strip().lower()
        if not re.fullmatch('[0-9a-f]{64}', token):
            raise ValueError
        identifier = root / 'workspace.id'
        if identifier.is_symlink() or not identifier.is_file():
            raise ValueError
        workspace = identifier.read_text(encoding='ascii').strip().lower()
        if not re.fullmatch('[0-9a-f]{64}', workspace) or workspace == token:
            raise ValueError
        connection = HTTPConnection('127.0.0.1', port, timeout=20 if args.role == 'check' else 3)
        try:
            connection.request('GET', '/api/health')
            response = connection.getresponse()
            health = json.loads(response.read(4096))
            if (response.status != 200 or health.get('ok') is not True
                    or health.get('workspace') != workspace or response.will_close):
                raise ValueError
            if args.role == 'check':
                connection.request('GET', '/api/readiness', headers={'Authorization': 'Bearer ' + token})
                response = connection.getresponse()
                result = json.loads(response.read(4096))
                if response.status != 200 or not all(
                    result.get(field) is True for field in ('ok', 'latestVersions', 'syntheticAnalysis')
                ):
                    print('보관함 최신 기록 또는 합성 분석 점검 실패', file=sys.stderr)
                    return 1
                print('보관함 최신 기록 일치 · 합성 분석 통과')
                return 0
            connection.request('POST', '/api/launch', headers={'Authorization': 'Bearer ' + token})
            response = connection.getresponse()
            ticket = json.loads(response.read(4096)).get('ticket')
            if (response.status != 200 or not isinstance(ticket, str)
                    or not re.fullmatch('launch_[0-9a-f]{64}', ticket)):
                raise ValueError
        finally:
            connection.close()
    except (OSError, ValueError, HTTPException, AttributeError, OverflowError):
        print('Ksolve 실행 상태, 자료 폴더와 접근키 권한을 확인하세요', file=sys.stderr)
        return 1
    base = f'http://127.0.0.1:{port}/'
    if not webbrowser.open_new_tab(base + '#ticket=' + ticket):
        print(f'브라우저에서 {base} 를 열고 접근키 연결에 {key} 의 내용을 직접 입력하세요', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
