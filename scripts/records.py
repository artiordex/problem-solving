#!/usr/bin/env python3
# 파일명: records.py
# 경로: scripts/records.py
# 목적: 실행 중인 SQLite 연구 기록을 일관되게 백업하고 새 폴더에만 복원함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time


NAME = 'ksolve.sqlite3'
ROOT = Path(__file__).resolve().parents[1]


# -I로 실행할 때도 같은 Ksolve 버전의 입력 계약을 사용함
sys.path.insert(0, str(ROOT / 'engine'))
from evaluate import validate_project


def check_analysis(project: dict, analysis: dict, status: str) -> None:
    """저장 당시의 수치와 판정은 유지하고 Rust의 v1 읽기 계약을 모두 대조함"""
    def require(ok):
        if not ok:
            raise ValueError('저장 분석의 형식이나 구역·대안 연결이 올바르지 않습니다')

    def shape(obj, keys):
        require(isinstance(obj, dict) and obj.keys() == set(keys.split()))

    def count(value):
        return value is None or type(value) is int and 0 <= value <= 2**64 - 1

    def rate(value):
        return value is None or type(value) in (int, float) and 0 <= value <= 100

    shape(analysis, 'ready issues baseline options')
    require(type(analysis['ready']) is bool and isinstance(analysis['issues'], list))
    for issue in analysis['issues']:
        shape(issue, 'step path code message blocking')
        require(type(issue['blocking']) is bool)
        require(all(isinstance(issue[key], str) for key in ('step', 'path', 'code', 'message')))
    require(analysis['ready'] != any(i['blocking'] for i in analysis['issues']))
    require(status == 'draft' or status == 'confirmed' and analysis['ready'])
    base = analysis['baseline']
    shape(base, 'total unserved rate')
    require(count(base['total']) and count(base['unserved']) and rate(base['rate']))
    require(isinstance(analysis['options'], list))
    for result, option in zip(analysis['options'], project['options'], strict=True):
        shape(result, 'id verified affordable reached remaining equity zones')
        require(result['id'] == option['id'] and type(result['verified']) is bool)
        require(result['affordable'] is None or type(result['affordable']) is bool)
        require(count(result['reached']) and count(result['remaining']) and rate(result['equity']))
        require(isinstance(result['zones'], list))
        for row, zone in zip(result['zones'], project['zones'], strict=True):
            shape(row, 'id reached remaining rate')
            require(row['id'] == zone['id'])
            require(count(row['reached']) and count(row['remaining']) and rate(row['rate']))


def record_json(raw):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError('저장본에 중복된 JSON 필드가 있습니다')
        return result

    if not isinstance(raw, str):
        raise ValueError('저장본이 문자열이 아닙니다')
    return json.loads(raw, object_pairs_hook=unique)


def check_review(items, project, revision):
    """이전 v1 저장소의 빈 검토 목록을 허용하고 새 이력의 대상과 시작 버전을 대조함"""
    allowed = {group + '/' + row['id'] for group in ('zones', 'causes', 'options') for row in project[group]}
    if project['decision']['optionId']:
        allowed.add('decision')
    if not isinstance(items, list) or len(items) > len(allowed):
        raise ValueError('재검토 목록 형식이 올바르지 않습니다')
    for item in items:
        if (not isinstance(item, dict) or set(item) != {'key', 'since', 'reason'}
                or not isinstance(item['key'], str) or item['key'] not in allowed
                or type(item['since']) is not int or not 1 <= item['since'] <= revision
                or item['reason'] not in ('source', 'context', 'baseline', 'estimate', 'comparison')):
            raise ValueError('변경된 근거와 재검토 대상이 일치하지 않습니다')
        allowed.remove(item['key'])


def check(conn: sqlite3.Connection) -> tuple[int, int]:
    """입력 DB에서 애플리케이션 이력의 연속성·요약·근거 검사 상태를 확인함"""
    conn.execute('PRAGMA trusted_schema=OFF')
    if conn.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise ValueError('SQLite 무결성 확인 실패')
    if conn.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('기록 간 참조가 올바르지 않습니다')
    if {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )} != {'projects', 'versions'}:
        raise ValueError('Ksolve v1 연구 저장소가 아닙니다')
    triggers = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
    if triggers != {'projects_no_delete', 'versions_no_delete', 'versions_no_update'}:
        raise ValueError('이력 보호 설정을 확인할 수 없습니다')
    invalid = conn.execute("""
      SELECT 1 FROM projects p LEFT JOIN versions v
       ON v.project_id=p.id AND v.revision=p.current_revision
       WHERE v.revision IS NULL OR v.status!=p.status OR v.updated_at!=p.updated_at
       OR v.title!=p.title OR v.region!=p.region OR v.dong!=p.dong OR v.field!=p.field
       OR p.current_revision!=(SELECT count(*) FROM versions WHERE project_id=p.id)
       OR p.current_revision!=(SELECT max(revision) FROM versions WHERE project_id=p.id) LIMIT 1
    """).fetchone()
    if invalid:
        raise ValueError('저장 버전이나 최신 요약이 일치하지 않습니다')
    versions = 0
    review = 'review_json' if any(row[1] == 'review_json' for row in conn.execute('PRAGMA table_info(versions)')) else "'[]'"
    for revision, status, project_text, analysis_text, reviews_text, *summary in conn.execute(
        f"SELECT revision,status,project_json,analysis_json,{review},title,region,dong,field FROM versions"
    ):
        project = validate_project(record_json(project_text))
        if (any(len(project[k]) > 200 for k in ('title','region','dong','field'))
                or [project[k] for k in ('title','region','dong','field')] != summary):
            raise ValueError('연구 요약이 입력 원본과 일치하지 않습니다')
        check_analysis(project, record_json(analysis_text), status)
        check_review(record_json(reviews_text), project, revision)
        versions += 1
    return conn.execute('SELECT count(*) FROM projects').fetchone()[0], versions


def sync_directory(directory: Path) -> None:
    """로컬 파일시스템에서 완성한 사본의 이름까지 동기화한 뒤 성공을 알림"""
    if os.name != 'posix':
        return
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError as exc:
        raise ValueError('사본은 생성됐으나 저장 매체의 동기화를 확인하지 못했습니다. 사본을 검사하세요') from exc


def snapshot(source: Path, target: Path, *, restore: bool = False) -> tuple[int, int]:
    """공유 중인 원본은 읽기 전용으로 열고, 검증을 마친 새 파일만 노출함"""
    if source.is_symlink() or not source.is_file():
        raise ValueError('원본 DB 파일을 확인하세요')
    if target.exists() or target.is_symlink():
        raise ValueError('대상이 이미 존재합니다. 다른 경로를 선택하세요')
    if target.resolve().is_relative_to((ROOT / 'web').resolve()):
        raise ValueError('웹 공개 폴더에는 자료를 저장할 수 없습니다')
    if not target.parent.is_dir():
        raise ValueError('상위 폴더를 먼저 준비하세요')
    started = time.monotonic()

    def progress(_status, _remaining, _total):
        if time.monotonic() - started > 120:
            raise TimeoutError('백업 중 대기 시간이 초과되었습니다')

    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.ksolve-') as tmp:
        incoming = Path(tmp) / NAME
        incoming.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as original, \
                closing(sqlite3.connect(incoming)) as destination:
            original.execute('PRAGMA trusted_schema=OFF')
            original.backup(destination, pages=256, progress=progress, sleep=0.05)
            destination.execute('PRAGMA trusted_schema=OFF')
            destination.execute('PRAGMA journal_mode=DELETE')
            count = check(destination)
        with incoming.open('rb') as handle:
            os.fsync(handle.fileno())
        parent = target.parent
        created = None
        if restore:
            target.mkdir(mode=0o700, exist_ok=False)
            created = target.lstat()
            target = target / NAME
        # 같은 파일시스템에서 link로 동시 생성 시에도 기존 이름을 덮어쓰지 않음
        try:
            os.link(incoming, target)
        except OSError:
            # 실패한 복원에서 직접 만든 빈 경로만 정리해 같은 이름으로 재시도할 수 있게 함
            if created is not None:
                try:
                    if os.path.samestat(created, target.parent.lstat()):
                        target.parent.rmdir()
                except OSError:
                    pass
            raise
        sync_directory(target.parent)
        if restore:
            sync_directory(parent)
        return count


def main():
    parser = argparse.ArgumentParser(description='Ksolve 로컬 백업 및 복원')
    parser.add_argument('action', choices=('backup', 'restore'))
    parser.add_argument('source', type=Path, help='백업할 데이터 폴더 또는 복원할 백업 파일')
    parser.add_argument('target', type=Path, help='새 백업 파일 또는 새 데이터 폴더')
    args = parser.parse_args()
    restoring = args.action == 'restore'
    source = args.source if restoring else args.source / NAME
    try:
        projects, versions = snapshot(source, args.target, restore=restoring)
    except (sqlite3.Error, OSError, ValueError, RecursionError) as exc:
        print('작업 중단 · ' + (str(exc) if type(exc) is ValueError else '원본의 형식·무결성과 경로 권한을 확인하세요'), file=sys.stderr)
        return 1
    print(('복원' if restoring else '백업') + f' 완료 · 연구 {projects}건 · 이력 {versions}건 · 접근키 제외')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
