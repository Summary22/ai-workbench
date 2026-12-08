#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TAPE v2 派生字段单元测试（stdlib unittest，无需 pytest）。

用法：
    python3 scripts/test_collect_tape.py

只测纯函数，不访问网络、不写仓库 data/。
"""

import json
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import collect  # noqa: E402

TZ = timezone(timedelta(hours=8))
NOW = datetime(2026, 12, 3, 19, 18, 34, tzinfo=TZ)


def minute(hour, mins):
    return hour * 60 + mins


def at(hour, mins, second=0):
    return datetime(2026, 12, 3, hour, mins, second, tzinfo=TZ).isoformat()


def row(hour, mins, model="model-a", cost=0.1, tokens=100, requests=1):
    return {"at": at(hour, mins), "model": model, "cost": cost,
            "tokens": tokens, "requests": requests}


def build(recent, projects=None, ops_docs=None, log_today_complete=True,
          log_truncated=False):
    oneapi = {
        "recent": recent,
        "logTodayComplete": log_today_complete,
        "logTruncated": log_truncated,
        "summary": {"today": {"cost": 999.0, "requests": 999}},
    }
    collect.attach_tape(oneapi, projects or [], ops_docs, NOW)
    return oneapi["tape"]


class BucketCoverageTest(unittest.TestCase):

    def test_buckets_are_15min_minute_indexes(self):
        tape = build([
            row(11, 32, cost=0.12, tokens=100),
            row(11, 40, cost=0.08, tokens=50),
            row(11, 47, cost=0.10, tokens=30),
            row(12, 5, cost=0.20, tokens=70),
        ])
        self.assertEqual([b["minute"] for b in tape["buckets"]],
                         [minute(11, 30), minute(11, 45), minute(12, 0)])
        self.assertEqual([b["requests"] for b in tape["buckets"]], [2, 1, 1])
        self.assertEqual([b["tokens"] for b in tape["buckets"]], [150, 30, 70])
        self.assertTrue(all(b["minute"] % 15 == 0 for b in tape["buckets"]))

    def test_coverage_cost_equals_bucket_sum_not_today_summary(self):
        tape = build([
            row(11, 32, cost=0.12),
            row(11, 40, cost=0.08),
            row(11, 47, cost=0.10),
            row(12, 5, cost=0.20),
        ])
        bucket_sum = round(sum(b["cost"] for b in tape["buckets"]), 6)
        self.assertAlmostEqual(tape["coverage"]["cost"], bucket_sum, places=9)
        self.assertAlmostEqual(tape["coverage"]["cost"], 0.50, places=9)
        self.assertNotEqual(tape["coverage"]["cost"], 999.0)
        self.assertEqual(tape["coverage"]["requests"], 4)
        self.assertEqual(tape["coverage"]["requests"],
                         sum(b["requests"] for b in tape["buckets"]))

    def test_bucket_cost_keeps_6_decimals(self):
        tape = build([row(9, 0, cost=0.1234567), row(9, 5, cost=0.1000001)])
        self.assertEqual(len(tape["buckets"]), 1)
        self.assertEqual(tape["buckets"][0]["cost"], round(0.1234567 + 0.1000001, 6))
        self.assertAlmostEqual(tape["coverage"]["cost"],
                               tape["buckets"][0]["cost"], places=9)

    def test_span_is_whole_day_minutes(self):
        tape = build([row(11, 32)])
        self.assertEqual(tape["date"], "2026-12-03")
        self.assertEqual(tape["from"], 0)
        self.assertEqual(tape["to"], minute(19, 18))
        self.assertEqual(tape["coverage"]["to"], minute(19, 18))

    def test_previous_day_rows_ignored(self):
        tape = build([{"at": "2026-12-02T23:50:00+08:00", "model": "a",
                       "cost": 1.0, "tokens": 10}])
        self.assertEqual(tape["buckets"], [])
        self.assertEqual(tape["lanes"], [])

    def test_future_rows_ignored(self):
        tape = build([row(11, 30), row(23, 50)])
        self.assertEqual([b["minute"] for b in tape["buckets"]], [minute(11, 30)])
        self.assertEqual(tape["coverage"]["to"], minute(19, 18))


class CompleteFlagTest(unittest.TestCase):

    def test_complete_true_only_when_flags_and_midnight(self):
        tape = build([row(0, 5)], log_today_complete=True, log_truncated=False)
        self.assertTrue(tape["coverage"]["complete"])

    def test_partial_start_is_not_complete(self):
        tape = build([row(11, 30)], log_today_complete=True, log_truncated=False)
        self.assertFalse(tape["coverage"]["complete"])

    def test_flags_false_means_incomplete(self):
        tape = build([row(0, 5)], log_today_complete=False)
        self.assertFalse(tape["coverage"]["complete"])
        tape = build([row(0, 5)], log_today_complete=True, log_truncated=True)
        self.assertFalse(tape["coverage"]["complete"])

    def test_empty_logs_return_empty_tape_not_fake_day(self):
        tape = build([])
        self.assertFalse(tape["coverage"]["complete"])
        self.assertEqual(tape["coverage"]["cost"], 0)
        self.assertEqual(tape["coverage"]["requests"], 0)
        self.assertEqual(tape["coverage"]["from"], minute(19, 18))
        self.assertEqual(tape["buckets"], [])
        self.assertEqual(tape["lanes"], [])
        self.assertEqual(tape["markers"], [])


class LaneTest(unittest.TestCase):

    def test_segments_merge_adjacent_buckets(self):
        tape = build([
            row(11, 32, model="a", cost=0.1),
            row(11, 47, model="a", cost=0.1),
            row(12, 30, model="a", cost=0.1),
            row(11, 35, model="b", cost=0.4),
        ])
        lanes = {lane["model"]: lane for lane in tape["lanes"]}
        self.assertEqual(lanes["a"]["segments"],
                         [[minute(11, 30), minute(12, 0)],
                          [minute(12, 30), minute(12, 45)]])
        self.assertEqual(lanes["b"]["segments"],
                         [[minute(11, 30), minute(11, 45)]])
        self.assertEqual(lanes["a"]["requests"], 3)
        self.assertEqual(lanes["b"]["requests"], 1)
        self.assertNotIn("points", lanes["a"])
        self.assertAlmostEqual(lanes["a"]["cost"], 0.3, places=9)

    def test_lanes_sorted_by_cost(self):
        tape = build([
            row(10, 0, model="cheap", cost=0.1),
            row(10, 0, model="pricey", cost=0.5),
        ])
        self.assertEqual([lane["model"] for lane in tape["lanes"]], ["pricey", "cheap"])

    def test_segment_minutes_start_at_local_midnight(self):
        tape = build([row(0, 0, model="a")])
        self.assertEqual(tape["lanes"][0]["segments"], [[0, 15]])


class MarkerTest(unittest.TestCase):

    def setUp(self):
        self.projects = [
            {"name": "console", "lastCommit": "调整商品改序",
             "lastCommitAt": at(12, 0)},
            {"name": "old", "lastCommit": "更早", "lastCommitAt": at(10, 0)},
            {"name": "future", "lastCommit": "将来", "lastCommitAt": at(20, 0)},
        ]
        self.ops = ({"alerts": [
            {"title": "采集过期", "severity": "warn", "lastSeen": at(15, 0)},
            {"title": "覆盖外", "severity": "warn", "lastSeen": at(9, 0)},
        ]}, {})

    def test_markers_only_inside_coverage(self):
        tape = build([row(11, 30), row(18, 0)], self.projects, self.ops)
        kinds = [(m["kind"], m["label"]) for m in tape["markers"]]
        self.assertIn(("commit", "console: 调整商品改序"), kinds)
        self.assertNotIn("old: 更早", [label for _, label in kinds])
        self.assertNotIn("future: 将来", [label for _, label in kinds])
        self.assertIn(("alert", "采集过期"), kinds)
        self.assertNotIn("覆盖外", [label for _, label in kinds])

    def test_marker_uses_minute_index(self):
        tape = build([row(11, 30), row(18, 0)], self.projects, self.ops)
        commit = [m for m in tape["markers"] if m["kind"] == "commit"][0]
        self.assertEqual(commit["minute"], minute(12, 0))

    def test_commit_is_last_commit_semantics(self):
        # lastCommitAt 不是“今日提交”限定：只要落在覆盖区间内即可
        tape = build([row(0, 5)], [{"name": "p", "lastCommit": "c",
                                    "lastCommitAt": at(0, 10)}])
        commits = [m for m in tape["markers"] if m["kind"] == "commit"]
        self.assertEqual(len(commits), 1)
        self.assertEqual(commits[0]["minute"], minute(0, 10))
        self.assertEqual(commits[0]["tag"], "LAST COMMIT")

    def test_alert_marker_keeps_severity(self):
        tape = build([row(11, 30), row(18, 0)], self.projects, self.ops)
        alerts = [m for m in tape["markers"] if m["kind"] == "alert"]
        self.assertEqual(alerts[0]["severity"], "warn")

    def test_collector_marker_when_incomplete(self):
        tape = build([row(11, 30)])
        collectors = [m for m in tape["markers"] if m["kind"] == "collector"]
        self.assertEqual(len(collectors), 1)
        self.assertEqual(collectors[0]["minute"], minute(11, 30))

    def test_no_collector_marker_when_complete(self):
        tape = build([row(0, 5)])
        self.assertEqual([m for m in tape["markers"] if m["kind"] == "collector"], [])

    def test_markers_sorted_by_minute(self):
        tape = build([row(11, 30), row(18, 0)], self.projects, self.ops)
        minutes = [m["minute"] for m in tape["markers"]]
        self.assertEqual(minutes, sorted(minutes))


class SafetyTest(unittest.TestCase):

    def test_no_lifetime_cost_fields(self):
        tape = build([row(11, 30)])
        blob = json.dumps(tape, ensure_ascii=False)
        for field in ("displayCost", "costUsd", "costWindow", "lifetime"):
            self.assertNotIn(field, blob)

    def test_no_credentials(self):
        tape = build([row(11, 30)])
        blob = json.dumps(tape, ensure_ascii=False).lower()
        for needle in ("sk-", "cookie", "bearer", "token="):
            self.assertNotIn(needle, blob)


if __name__ == "__main__":
    unittest.main(verbosity=2)
