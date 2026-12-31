# 파일명: build_web.py
# 경로: scripts/build_web.py
# 목적: 기동 중인 화면과 검증 화면을 분리하고 빌드 성공 후 정적 진입 파일을 마지막에 교체함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILDS = {"default": "dist", "preview": "dist-preview", "verify": "dist-verify"}
ASSET = re.compile(r"assets/[a-zA-Z0-9_.-]+\.(?:js|css|svg|woff2)")


def check_folder(root: Path, channel: str, data: Path) -> Path:
    web = root / "web"
    if not web.is_dir() or web.is_symlink():
        raise ValueError("web 폴더의 위치를 확인하세요")
    data = data.resolve()
    if web.is_relative_to(data) or data.is_relative_to(web):
        raise ValueError("자료 폴더는 web 폴더와 겹칠 수 없습니다")
    target = web / BUILDS[channel]
    if target.is_symlink():
        raise ValueError("정적 파일 폴더에 심볼릭 링크를 사용할 수 없습니다")
    if target.exists() and not target.is_dir():
        raise ValueError("빌드 경로를 확인하세요")
    for item in target.rglob("*"):
        relative = item.relative_to(target).as_posix()
        if item.is_symlink() or not (
            (relative == "assets" and item.is_dir())
            or (
                item.is_file()
                and (relative in ("index.html", "NOTICES.txt") or ASSET.fullmatch(relative))
            )
        ):
            raise ValueError("빌드 경로에 정적 파일 외 자료가 있어 그대로 유지합니다")
    return target


def publish(stage: Path, target: Path):
    # 예전 문서를 보고 있는 탭에서도 해시가 붙은 이전 파일을 계속 읽을 수 있게 함
    index = stage / "index.html"
    if not index.is_file() or index.is_symlink() or not (stage / "NOTICES.txt").is_file():
        raise ValueError("정적 시작 파일 또는 고지 파일이 없습니다")
    assets = []
    for item in stage.rglob("*"):
        relative = item.relative_to(stage).as_posix()
        if item.is_symlink():
            raise ValueError("정적 빌드에 심볼릭 링크가 있습니다")
        if item.is_dir() and relative == "assets":
            continue
        if item == index:
            continue
        if not item.is_file() or (relative != "NOTICES.txt" and not ASSET.fullmatch(relative)):
            raise ValueError("허용되지 않은 정적 빌드 형식입니다")
        assets.append((item, target / relative))
    if not any(item.suffix == ".js" for item, _ in assets):
        raise ValueError("실행 파일이 없습니다")
    (target / "assets").mkdir(mode=0o700, parents=True, exist_ok=True)
    for item, destination in assets:
        if destination.exists() and destination.name != "NOTICES.txt":
            if item.read_bytes() != destination.read_bytes():
                raise ValueError("기존 파일과 이름이 같은 다른 빌드가 있습니다")
            continue
        os.replace(item, destination)
    os.replace(index, target / "index.html")


def main():
    channel = sys.argv[1]
    data = ROOT / os.environ.get("KSOLVE_DATA_DIR", ".ksolve")
    target = check_folder(ROOT, channel, data)
    with tempfile.TemporaryDirectory(dir=ROOT / "web", prefix=".stage-") as temp:
        subprocess.run(
            ["npm", "--prefix", "web", "run", "build", "--", "--outDir", temp],
            check=True,
            cwd=ROOT,
        )
        publish(Path(temp), check_folder(ROOT, channel, data))
    print("화면 빌드 완료 ·", target.relative_to(ROOT))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"화면 빌드 중단 · {exc}") from None
