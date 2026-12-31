#!/usr/bin/env bash
# 파일명: run.sh
# 경로: run.sh
# 목적: 로컬 캐시로 빌드하고 동일 출처에서 화면과 서버를 시작함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

set -euo pipefail
umask 077
cd "$(dirname "$0")"
export KSOLVE_WEB_CHANNEL=default
dist=web/dist
if [[ "${1:-}" == preview ]]; then
  shift
  export KSOLVE_WEB_CHANNEL=preview
  export KSOLVE_PORT="${KSOLVE_PREVIEW_PORT:-8766}"
  export KSOLVE_DATA_DIR="${KSOLVE_PREVIEW_DIR:-.ksolve-preview}"
  dist=web/dist-preview
fi
export KSOLVE_PORT="${KSOLVE_PORT:-8765}"
export KSOLVE_PYTHON="${KSOLVE_PYTHON:-python3}"
export KSOLVE_DATA_DIR="${KSOLVE_DATA_DIR:-.ksolve}"
export CARGO_TARGET_DIR="$PWD/server/target"
binary="$CARGO_TARGET_DIR/release/ksolve"
command_name="${1:-start}"
if [[ "$command_name" == verify ]]; then
  export KSOLVE_WEB_CHANNEL=verify
  export KSOLVE_DATA_DIR=.ksolve-verify
fi
case "$command_name" in
  check)
    exec "$KSOLVE_PYTHON" -I scripts/open.py check
    ;;
  open)
    # 별도 요청에만 OS의 기본 브라우저로 접속함. 키를 터미널이나 쿼리 문자열에 출력하지 않음
    exec "$KSOLVE_PYTHON" -I scripts/open.py "${2:-editor}"
    ;;
  start|build|serve|verify|bench) ;;
  *)
    printf '%s\n' '사용법  ./run.sh [preview] [start|build|serve|verify|bench|check|open editor|open viewer]' >&2
    exit 2
    ;;
esac

"$KSOLVE_PYTHON" -I -c 'import sqlite3, sys
if sys.version_info < (3, 12):
    sys.exit("Python 3.12 이상이 필요합니다")'

if [[ "$command_name" != serve && "$command_name" != bench ]]; then
  if [[ ! -x web/node_modules/.bin/vite || ! -x web/node_modules/.bin/tsc || web/package-lock.json -nt web/node_modules/.package-lock.json ]]; then
    npm --prefix web ci --offline --no-audit --no-fund --ignore-scripts
  fi
  "$KSOLVE_PYTHON" -I scripts/build_web.py "$KSOLVE_WEB_CHANNEL"
  cargo build --offline --locked --release --manifest-path server/Cargo.toml -j "${CARGO_BUILD_JOBS:-4}"
fi
if [[ "$command_name" == build ]]; then
  exit 0
fi

if [[ "$command_name" == verify ]]; then
  export KSOLVE_BIN="$binary"
  python="$KSOLVE_PYTHON"
  cargo fmt --check --manifest-path server/Cargo.toml
  cargo clippy --offline --locked --manifest-path server/Cargo.toml --all-targets -- -D warnings
  KSOLVE_WEB_CHANNEL=default cargo test --offline --locked --manifest-path server/Cargo.toml
  "$python" -m unittest discover -s engine/tests -v
  "$python" tests/acceptance.py -v
  "$python" tests/recovery.py -v
  "$python" -m unittest discover -s tests -p 'test_*.py' -v
  npm --prefix web test
  "$python" -I tests/scenario_matrix.py --cases 20
  npm --prefix web run e2e
  exit 0
fi

if [[ ! -x "$binary" || ( "$command_name" != bench && ! -s "$dist/index.html" ) ]]; then
  printf '%s\n' '첫 실행은 ./run.sh 로 빌드해 주세요' >&2
  exit 1
fi
if [[ "$command_name" == bench ]]; then
  export KSOLVE_BIN="$binary"
  exec "$KSOLVE_PYTHON" tests/performance.py
fi
printf 'Ksolve · http://127.0.0.1:%s/\n' "$KSOLVE_PORT"
if [[ "$KSOLVE_WEB_CHANNEL" == preview ]]; then
  printf '%s\n' '다른 터미널에서 ./run.sh preview open editor 또는 ./run.sh preview open viewer 로 연결하세요'
else
  printf '%s\n' '다른 터미널에서 ./run.sh open editor 또는 ./run.sh open viewer 로 연결하세요'
fi
exec "$binary"
