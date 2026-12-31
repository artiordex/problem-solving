# 파일명: endurance.py
# 경로: tests/endurance.py
# 목적: 격리한 합성 저장소에서 장시간 조회·저장·충돌·확정·백업과 복원 시 버전 보존을 확인함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import argparse
import json
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import Counter
from contextlib import closing
from datetime import UTC, datetime
from math import ceil
from pathlib import Path

from acceptance import ROOT, ServerCase


def percentile(samples, rank):
    return round(sorted(samples)[ceil(len(samples) * rank) - 1], 2) if samples else None


def resident_kib(process):
    status = Path("/proc") / str(process.pid) / "status"
    if not status.exists():
        return None
    return next(
        int(row.split()[1]) for row in status.read_text().splitlines() if row.startswith("VmRSS:")
    )


class Endurance(ServerCase):
    def runTest(self):
        # 역직렬화·결과 대조와 재시도까지 한 시험에서 추적함
        self.calls = Counter()
        self.read_ms = []
        self.write_ms = []
        self.rss = []
        self.cycles = 0
        self.begin = time.monotonic()
        path, current = self.create(self.demo)
        first = current
        self.calls["creates"] += 1
        self.sample(path, current)
        do_backup = self.begin + self.backup_every
        while self.cycles == 0 or time.monotonic() < self.begin + self.seconds:
            self.cycles += 1
            old_revision = current["revision"]
            payload = {**self.demo, "title": "해솔동 합성 연속 검증 " + str(self.cycles)}
            started = time.monotonic()
            current = self.api(
                "PUT", path, {"project": payload, "revision": old_revision}, role="editor"
            )
            self.write_ms.append(1000 * (time.monotonic() - started))
            self.calls["writes"] += 1
            self.assertEqual(current["revision"], old_revision + 1)
            self.assertEqual(current["analysis"], first["analysis"])
            self.assertEqual(current["project"], payload)
            self.assertEqual(current["status"], "draft")
            self.api(
                "PUT", path, {"project": self.demo, "revision": old_revision}, role="editor", status=409
            )
            self.calls["conflicts"] += 1
            self.api(
                "POST", path + "/finalize", {"revision": current["revision"]}, role="viewer", status=403
            )
            self.calls["denied"] += 1
            if self.cycles % 5 == 0 or self.cycles == 1:
                current = self.confirm(path, current)
            self.sample(path, current)
            if time.monotonic() >= do_backup:
                self.checkpoint()
                self.report("running", current)
                do_backup = time.monotonic() + self.backup_every
            delay = self.begin + min(self.seconds, self.cycles * self.interval) - time.monotonic()
            if delay > 0:
                time.sleep(delay)

        if current["status"] != "confirmed":
            current = self.confirm(path, current)
        self.sample(path, current)
        before_restart = self.keys.copy()
        with tempfile.TemporaryDirectory(prefix="ksolve-soak-") as tmp:
            snapshot = Path(tmp) / "snapshot.sqlite3"
            self.records("backup", self.data, snapshot)
            self.calls["backups"] += 1
            self.stop()
            self.data = Path(tmp) / "restored"
            self.records("restore", snapshot, self.data)
            try:
                self.start()
                for role in before_restart:
                    self.api("GET", path, role=role, status=401)
                    self.keys[role] = (self.data / (role + ".key")).read_text().strip()
                self.assertEqual(self.api("GET", path + "/handoff", role="viewer"), current)
                self.assertEqual(self.api("GET", path + "/history/1", role="viewer"), first)
                with closing(
                    sqlite3.connect((self.data / "ksolve.sqlite3").as_uri() + "?mode=ro", uri=True)
                ) as con:
                    self.assertEqual(
                        con.execute("select count(*) from versions").fetchone()[0], current["revision"]
                    )
                    self.assertEqual(con.execute("pragma integrity_check").fetchone()[0], "ok")
                self.calls["restores"] += 1
            finally:
                self.stop()
        self.report("passed", current)

    def confirm(self, path, previous):
        result = self.api("POST", path + "/finalize", {"revision": previous["revision"]}, role="editor")
        self.assertEqual(result["revision"], previous["revision"] + 1)
        self.assertEqual(result["status"], "confirmed")
        self.assertEqual(result["project"], previous["project"])
        self.assertEqual(self.api("GET", path + "/handoff", role="viewer"), result)
        self.calls["handoffs"] += 1
        return result

    def sample(self, path, current):
        started = time.monotonic()
        result = self.api("GET", path, role="viewer")
        self.read_ms.append(1000 * (time.monotonic() - started))
        self.assertEqual(result, current)
        self.calls["reads"] += 1
        rss = resident_kib(self.server)
        if rss is not None:
            self.rss.append(rss)

    def checkpoint(self):
        with tempfile.TemporaryDirectory(prefix="ksolve-online-") as tmp:
            self.records("backup", self.data, Path(tmp) / "snapshot.sqlite3")
            self.calls["backups"] += 1

    @staticmethod
    def records(command, source, dest):
        subprocess.run(
            [sys.executable, "-I", ROOT / "scripts/records.py", command, source, dest],
            timeout=150,
            capture_output=True,
            check=True,
        )

    def report(self, status, current):
        print(
            json.dumps(
                dict(
                    status=status,
                    utc=datetime.now(UTC).isoformat(timespec="seconds"),
                    elapsed_seconds=round(time.monotonic() - self.begin, 2),
                    cycles=self.cycles,
                    version=current["revision"],
                    counts=self.calls,
                    read_p95_ms=percentile(self.read_ms, 0.95),
                    write_p95_ms=percentile(self.write_ms, 0.95),
                    rss_first_kib=self.rss[0] if self.rss else None,
                    rss_last_kib=self.rss[-1] if self.rss else None,
                    rss_peak_kib=max(self.rss, default=None),
                )
            ),
            flush=True,
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--interval", type=int, default=5)
    parser.add_argument("--backup-every", type=int, default=30)
    args = parser.parse_args()
    if not 1 <= args.seconds <= 43200 or min(args.interval, args.backup_every) < 1:
        parser.error("시험은 1초~12시간, 반복 간격은 최소 1초로 설정하세요")
    case = Endurance()
    case.seconds = args.seconds
    case.interval = args.interval
    case.backup_every = args.backup_every
    result = case.run()
    for _, message in result.failures + result.errors:
        print(message, file=sys.stderr)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
