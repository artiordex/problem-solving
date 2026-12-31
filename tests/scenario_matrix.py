# 파일명: scenario_matrix.py
# 경로: tests/scenario_matrix.py
# 목적: 재현 가능한 가상 지역 연구를 서버에서 확정하고 집계·민감도·인계를 별도 정수 계산과 대조함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import argparse
import json
from copy import deepcopy
from random import Random
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance import ROOT, ServerCase


def percentage(numerator, denominator):
    if denominator == 0:
        return None
    whole, rest = divmod(numerator * 1000, denominator)
    return (whole + (rest * 2 >= denominator)) / 10


def build(demo, index, rng):
    """상한과 0·반올림 경계를 포함하고 입력 순서와 채택 위치를 매번 바꿈"""
    project = deepcopy(demo)
    project["title"] = "합성 행정동 비교 " + str(index + 1)
    maximum = 999_999_999
    project["budget"] = (0, 1, 2_100, maximum)[index % 4]
    project["zones"] = []
    zone_count = (1, 2, 4, 17, 100)[index % 5]
    for number in range(zone_count):
        total = rng.choice([1, 16, 2_000, maximum, rng.randrange(1, maximum)])
        gap = rng.choice([0, 1, total, rng.randint(0, total)])
        if number == 0:
            total, gap = [(16, 1), (2_000, 1), (1, 1), (maximum, maximum)][index % 4]
        elif number == 1:
            total, gap = 0, 0
        project["zones"].append(
            {
                **demo["zones"][0],
                "id": f"area{number}",
                "name": f"합성 생활권 {number}",
                "total": total,
                "unserved": gap,
            }
        )
    project["options"] = []
    option_count = (2, 3, 5, 50)[index % 4]
    for number in range(option_count):
        reach = {}
        for zone in project["zones"]:
            gap = zone["unserved"]
            reach[zone["id"]] = rng.choice([0, gap, rng.randint(0, gap)])
        project["options"].append(
            {
                **demo["options"][number % 3],
                "id": f"trial{number}",
                "name": f"가상 실험안 {number}",
                "reach": reach,
                "cost": project["budget"] if not number else rng.choice([0, 1, 2_100, maximum]),
                "assumption": "구역별 추정과 비용은 계산 교차 확인을 위한 합성 수치임",
            }
        )
    project["decision"]["optionId"] = "trial0"
    rng.shuffle(project["zones"])
    rng.shuffle(project["options"])
    rng.shuffle(project["sources"])
    return project


def reference(project, realized, increase):
    zones = project["zones"]
    options = {option["id"]: option for option in project["options"]}
    focus = options["trial0"]
    target = sum(options["trial1"]["reach"].values())

    def outcome(rate):
        return sum(value * rate // 100 for value in focus["reach"].values())

    needed = next((k for k in range(101) if outcome(k) >= target), None)
    supported = outcome(realized)
    gap = sum(z["unserved"] for z in zones)
    minimum = min(
        percentage(focus["reach"][z["id"]] * realized // 100, z["unserved"])
        for z in zones
        if z["unserved"]
    )
    cost = (focus["cost"] * (100 + increase) + 99) // 100
    return {
        "cost": cost,
        "headroom": project["budget"] - cost,
        "reached": supported,
        "remaining": gap - supported,
        "equity": minimum,
        "difference": supported - target,
        "threshold": needed,
        "comparableBudget": options["trial1"]["cost"] <= project["budget"],
    }


class ScenarioMatrix(ServerCase):
    def crosscheck(self, record):
        project = record["project"]
        analysis = record["analysis"]
        total = sum(z["total"] for z in project["zones"])
        gap = sum(z["unserved"] for z in project["zones"])
        self.assertEqual(
            analysis["baseline"], dict(total=total, unserved=gap, rate=percentage(gap, total))
        )
        expected = {x["id"]: x for x in project["options"]}
        self.assertEqual(len(expected), len(analysis["options"]))
        for row in analysis["options"]:
            inputs = expected[row["id"]]
            count = sum(inputs["reach"].values())
            self.assertTrue(row["verified"])
            self.assertEqual(row["affordable"], inputs["cost"] <= project["budget"])
            self.assertEqual(row["reached"], count)
            self.assertEqual(row["remaining"], gap - count)
            floor = min(
                percentage(inputs["reach"][z["id"]], z["unserved"])
                for z in project["zones"]
                if z["unserved"]
            )
            self.assertEqual(row["equity"], floor)

    def runTest(self):
        rng = Random(20261227)
        cells = 0
        with subprocess.Popen(
            ["node", "--experimental-strip-types", ROOT / "tests/scenario_matrix.mts"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            cwd=ROOT,
            encoding="utf-8",
        ) as renderer:
            try:
                for index in range(self.cases):
                    project = build(self.demo, index, rng)
                    path, draft = self.create(project)
                    self.assertTrue(draft["analysis"]["ready"], f"입력 {index + 1}의 확정 가능 여부")
                    confirmed = self.api("POST", path + "/finalize", {"revision": 1}, role="editor")
                    self.assertEqual(self.api("GET", path + "/handoff", role="viewer"), confirmed)
                    self.crosscheck(confirmed)
                    cells += len(project["zones"]) * len(project["options"])
                    realized = rng.choice([0, 1, 77, 78, 99, 100, rng.randint(1, 99)])
                    increase = rng.choice([0, 1, 5, 6, 100, rng.randint(1, 99)])
                    payload = {
                        "record": confirmed,
                        "realized": realized,
                        "increase": increase,
                        "expected": reference(project, realized, increase),
                    }
                    renderer.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                    renderer.stdin.flush()
                    # 확정본의 새 초안은 단 하나의 근거·기준·미입력 오류로도 확정과 인계를 막아야 함
                    if index % 4 == 0:
                        project["zones"][0]["unit"] = "가구"
                    elif index % 4 == 1:
                        project["sources"][0]["locator"] = ""
                    elif index % 4 == 2:
                        project["options"][0]["reach"][project["zones"][0]["id"]] = None
                    else:
                        project["zones"][0]["denominator"] += " 다른 모집단"
                    held = self.api("PUT", path, {"revision": 2, "project": project}, role="editor")
                    self.assertFalse(held["analysis"]["ready"])
                    ack = [flag["key"] for flag in held.get("review", [])]
                    self.api(
                        "POST",
                        path + "/finalize",
                        {"revision": 3, "reviewed": ack},
                        role="editor",
                        status=422,
                    )
                    self.api("GET", path + "/handoff", role="viewer", status=409)
                    self.assertEqual(self.api("GET", path + "/history/2", role="viewer"), confirmed)
                renderer.stdin.close()
                self.assertEqual(renderer.wait(timeout=30), 0)
                self.assertEqual(renderer.stdout.read().strip(), str(self.cases))
            finally:
                if renderer.poll() is None:
                    renderer.terminate()
        print(
            json.dumps(
                {
                    "studies": self.cases,
                    "zone_option_pairs": cells,
                    "held_changes": self.cases,
                    "seed": 20261227,
                    "status": "passed",
                }
            )
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cases", type=int, default=20)
    args = parser.parse_args()
    if not 1 <= args.cases <= 200:
        parser.error("1~200건을 선택하세요")
    check = ScenarioMatrix()
    check.cases = args.cases
    outcome = check.run()
    for _, message in outcome.errors + outcome.failures:
        print(message, file=sys.stderr)
    raise SystemExit(0 if outcome.wasSuccessful() else 1)
