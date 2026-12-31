# 파일명: lifetime.py
# 경로: tests/lifetime.py
# 목적: 실제 시계로 한정 열람권의 만료·동시 탭·재사용 종료 및 별도 확정본의 열람 연속성을 검증함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import argparse
import json
import sys
import time
from datetime import UTC, datetime

from acceptance import ServerCase

SESSION = "/api/session"


class Lifetime(ServerCase):
    def issue(self, path, ttl, tag):
        link = self.api(
            "POST",
            path + "/share-links",
            {"revision": 2, "expiresInSeconds": ttl},
            role="editor",
            status=201,
        )
        self.keys[tag] = link["ticket"]
        self.keys[tag + "-tab"] = self.api("POST", SESSION, role=tag)["token"]
        return time.monotonic()

    def confirmed(self, title):
        path, _ = self.create({**self.demo, "title": title})
        result = self.api("POST", path + "/finalize", {"revision": 1}, role="editor")
        self.assertEqual(result["status"], "confirmed")
        return path, result

    def runTest(self):
        start = time.monotonic()
        other, independent = self.confirmed("합성 별도 확정본")
        self.issue(other, 43200, "long")
        path, confirmed = self.confirmed("합성 단기 확정본")
        expired = 0
        late = 0
        for cycle in range(1, self.cycles + 1):
            issued = self.issue(path, 60, "short")
            self.assertEqual(self.api("GET", path + "/handoff/2", role="short-tab"), confirmed)
            self.api("GET", other + "/handoff/2", role="short-tab", status=403)
            self.api("GET", path + "/history", role="short-tab", status=403)
            self.api("GET", "/api/advisory", role="short-tab", status=403)
            time.sleep(max(0, issued + 35 - time.monotonic()))
            if time.monotonic() - issued < 55:
                # 만료 직전 새 탭을 열어도 남은 시간만 공유해야 함
                self.keys["late"] = self.api("POST", SESSION, role="short")["token"]
                self.assertEqual(self.api("GET", path + "/handoff/2", role="late"), confirmed)
                late += 1
            else:
                self.keys.pop("late", None)
            time.sleep(max(0, issued + 61 - time.monotonic()))
            self.api("POST", SESSION, role="short", status=401)
            self.api("GET", path + "/handoff/2", role="short-tab", status=401)
            if "late" in self.keys:
                self.api("GET", SESSION, role="late", status=401)
            self.assertEqual(self.api("GET", path + "/share-links", role="editor")["links"], [])
            self.assertEqual(self.api("GET", other + "/handoff/2", role="long-tab"), independent)
            expired += 1
            if cycle == 1 or cycle % 10 == 0 or cycle == self.cycles:
                print(
                    json.dumps(
                        dict(
                            utc=datetime.now(UTC).isoformat(timespec="seconds"),
                            status="passed" if cycle == self.cycles else "running",
                            elapsed_seconds=round(time.monotonic() - start, 2),
                            cycles=cycle,
                            expired=expired,
                            late_tabs=late,
                            independent_reads=cycle,
                        )
                    ),
                    flush=True,
                )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cycles", type=int, default=1)
    n = parser.parse_args().cycles
    if not 1 <= n <= 500:
        parser.error("반복 횟수는 1~500회입니다")
    case = Lifetime()
    case.cycles = n
    result = case.run()
    for _, message in result.failures + result.errors:
        print(message, file=sys.stderr)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
