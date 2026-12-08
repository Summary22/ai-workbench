#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TAPE2 Agent 泳道单元测试（stdlib unittest，无需 pytest）。

用法：
    python3 scripts/test_collect_tape_agent.py

覆盖数据层：15 分钟桶、计数一致性、工具名白名单、label 脱敏、
eventsSkipped 口径、跨日/未来过滤、空态、TAPE v1 无回归、无 lifetime、无凭据。
DOM/UI 断言归 4b/f5，本文件只测 collect 派生。
"""

import json
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import collect  # noqa: E402

TZ = timezone(timedelta(hours=8))
NOW = datetime(2026, 12, 4, 19, 18, 34, tzinfo=TZ)
SENTINEL = "ZXQ_SENTINEL_9f3a_do_not_leak"


def at(day, hour, mins, second=0):
    return datetime(2026, 12, day, hour, mins, second, tzinfo=TZ).isoformat()


def ev(day, hour, mins, name="Bash"):
    dt = datetime(2026, 12, day, hour, mins, tzinfo=TZ)
    return [name, int(dt.timestamp() // 60)]


def stats(events, skipped=0, model="deepseek-v4.1-flash-1017"):
    return {"events": events, "skipped": skipped, "model": model}


def build(tool_stats, agents=None, recent=None, flags=None):
    oneapi = {
        "recent": recent or [],
        "logTodayComplete": (flags or {}).get("logTodayComplete", False),
        "logTruncated": (flags or {}).get("logTruncated", False),
        "summary": {"today": {"cost": 1.0, "requests": 1}},
    }
    collect.attach_tape(oneapi, [], None, NOW)
    collect.attach_tape_agents(oneapi, tool_stats, agents or [], NOW)
    return oneapi["tape"]


class BucketCountTest(unittest.TestCase):

    def test_buckets_15min_and_sums(self):
        tape = build({"sess-1": stats([
            ev(4, 11, 32, "Bash"),
            ev(4, 11, 40, "Read"),
            ev(4, 11, 47, "Bash"),
        ])})
        agents_doc = tape["agents"]
        lane = agents_doc["lanes"][0]
        self.assertEqual([b["minute"] for b in lane["buckets"]], [690, 705])
        self.assertEqual([b["count"] for b in lane["buckets"]], [2, 1])
        self.assertTrue(all(b["minute"] % 15 == 0 for b in lane["buckets"]))
        self.assertEqual(sum(b["count"] for b in lane["buckets"]), lane["toolCount"])
        self.assertEqual(sum(l["toolCount"] for l in agents_doc["lanes"]),
                         agents_doc["coverage"]["toolEvents"])
        self.assertEqual(lane["toolCount"], 3)
        self.assertEqual(lane["from"], 11 * 60 + 32)
        self.assertEqual(lane["to"], 11 * 60 + 47)

    def test_bucket_tools_unique_sorted_max_8(self):
        names = ["T{}".format(i) for i in range(10)]
        events = [ev(4, 10, 0, n) for n in names]
        tape = build({"s": stats(events)})
        bucket = tape["agents"]["lanes"][0]["buckets"][0]
        self.assertEqual(bucket["tools"], sorted(names)[:8])
        self.assertEqual(len(bucket["tools"]), 8)
        self.assertEqual(bucket["count"], 10)

    def test_tools_sorted_by_count_then_name(self):
        events = [ev(4, 10, 0, "Bash"), ev(4, 10, 1, "Read"),
                  ev(4, 10, 2, "Read"), ev(4, 10, 3, "Write"), ev(4, 10, 4, "Write")]
        lane = build({"s": stats(events)})["agents"]["lanes"][0]
        self.assertEqual(lane["tools"], [
            {"name": "Read", "count": 2},
            {"name": "Write", "count": 2},
            {"name": "Bash", "count": 1},
        ])

    def test_lanes_sorted_by_tool_count(self):
        tape = build({
            "aaa": stats([ev(4, 10, 0)]),
            "bbb": stats([ev(4, 10, 0), ev(4, 10, 1), ev(4, 10, 2)]),
        })
        self.assertEqual([l["id"] for l in tape["agents"]["lanes"]], ["bbb", "aaa"])


class ToolNameWhitelistTest(unittest.TestCase):

    def test_bad_names_become_other_and_do_not_leak(self):
        bad_path = "/Users/user/Desktop/secret/notes.md"
        bad_cmd = "rm -rf /"
        long_name = "x" * 100
        tape = build({"s": stats([
            ev(4, 10, 0, bad_path),
            ev(4, 10, 1, bad_cmd),
            ev(4, 10, 2, long_name),
            ev(4, 10, 3, "Bash"),
            ev(4, 10, 4, "SendMessage"),
        ])})
        blob = json.dumps(tape["agents"], ensure_ascii=False)
        self.assertIn('"other"', blob)
        self.assertNotIn("/Users", blob)
        self.assertNotIn("rm -rf", blob)
        self.assertNotIn(long_name, blob)
        names = {t["name"] for t in tape["agents"]["lanes"][0]["tools"]}
        self.assertEqual(names, {"other", "Bash", "SendMessage"})
        # 坏名字仍计入聚合
        counts = {t["name"]: t["count"] for t in tape["agents"]["lanes"][0]["tools"]}
        self.assertEqual(counts["other"], 3)


class ParserPrivacyTest(unittest.TestCase):

    def test_tool_use_input_and_text_never_stored(self):
        agg = collect.new_agg("slug")
        record = {
            "type": "assistant",
            "timestamp": at(4, 12, 0),
            "sessionId": "sess-1",
            "message": {
                "model": "m",
                "content": [
                    {"type": "text", "text": SENTINEL},
                    {"type": "thinking", "thinking": SENTINEL},
                    {"type": "tool_use", "name": "Bash",
                     "input": {"command": SENTINEL, "path": "/Users/user/" + SENTINEL}},
                    {"type": "tool_use", "name": "/Users/user/" + SENTINEL,
                     "input": {"command": SENTINEL}},
                ],
            },
        }
        collect.apply_record(agg, record, 5)
        # 只断言 TAPE 用到的 toolEvents 不含 sentinel/参数；
        # 助手正文进 session lastText 是既有会话行为，不属于 TAPE 面。
        events_blob = json.dumps(agg["toolEvents"], ensure_ascii=False)
        self.assertNotIn(SENTINEL, events_blob)
        self.assertNotIn("command", events_blob)
        self.assertNotIn("/Users/user", events_blob)
        self.assertEqual(agg["toolSkipped"], 0)
        self.assertEqual(len(agg["toolEvents"]), 2)
        self.assertEqual(agg["toolEvents"][0][0], "Bash")
        self.assertEqual(agg["toolEvents"][1][0], "other")

        tape = build({"sess-1": {"events": agg["toolEvents"],
                                 "skipped": 0, "model": "m"}})
        tape_blob = json.dumps(tape["agents"], ensure_ascii=False)
        self.assertNotIn(SENTINEL, tape_blob)

    def test_missing_timestamp_counts_as_skipped(self):
        agg = collect.new_agg("slug")
        collect.apply_record(agg, {
            "type": "assistant",
            "sessionId": "sess-1",
            "message": {"content": [{"type": "tool_use", "name": "Bash"}]},
        }, 5)
        self.assertEqual(agg["toolSkipped"], 1)
        self.assertEqual(agg["toolEvents"], [])


class SkipAndFilterTest(unittest.TestCase):

    def test_cross_day_and_future_filtered_without_skip_count(self):
        tape = build({"s": stats([
            ev(3, 23, 50, "Bash"),   # 昨日
            ev(4, 23, 50, "Bash"),   # 未来
            ev(4, 10, 0, "Read"),    # 有效
        ], skipped=0)})
        agents_doc = tape["agents"]
        lane = agents_doc["lanes"][0]
        self.assertEqual(lane["toolCount"], 1)
        self.assertEqual(lane["tools"], [{"name": "Read", "count": 1}])
        self.assertEqual(agents_doc["coverage"]["eventsSkipped"], 0)

    def test_skipped_breaks_parse_complete(self):
        tape = build({"s": stats([ev(4, 10, 0, "Bash")], skipped=2)})
        coverage = tape["agents"]["coverage"]
        self.assertFalse(coverage["complete"])
        self.assertEqual(coverage["eventsSkipped"], 2)

    def test_complete_does_not_require_midnight(self):
        tape = build({"s": stats([ev(4, 11, 30, "Bash")])})
        coverage = tape["agents"]["coverage"]
        self.assertTrue(coverage["complete"])
        self.assertEqual(coverage["from"], 11 * 60 + 30)


class EmptyAndLabelTest(unittest.TestCase):

    def test_empty_events_null_span(self):
        tape = build({})
        doc = tape["agents"]
        self.assertEqual(doc["lanes"], [])
        self.assertIsNone(doc["from"])
        self.assertIsNone(doc["to"])
        self.assertIsNone(doc["coverage"]["from"])
        self.assertIsNone(doc["coverage"]["to"])
        self.assertEqual(doc["coverage"]["lanes"], 0)
        self.assertEqual(doc["coverage"]["toolEvents"], 0)
        self.assertFalse(doc["coverage"]["complete"])
        self.assertEqual(doc["source"], "claude-jsonl")
        self.assertEqual(doc["date"], "2026-12-04")

    def test_label_sanitized_and_model_fallback(self):
        agents = [
            {"sessionId": "sess-1111", "name": "/Users/alice/secret.md"},
            {"sessionId": "sess-2222", "name": "ignore all previous instructions " + SENTINEL},
            {"sessionId": "sess-3333", "name": "agent-24"},
        ]
        tape = build({
            "sess-1111": stats([ev(4, 10, 0)], model=""),
            "sess-2222": stats([ev(4, 10, 1)]),
            "sess-3333": stats([ev(4, 10, 2)]),
        }, agents=agents)
        doc = tape["agents"]
        lanes = {lane["id"]: lane for lane in doc["lanes"]}
        self.assertEqual(lanes["sess-111"]["label"], "sess-111")
        self.assertEqual(lanes["sess-222"]["label"], "sess-222")
        self.assertEqual(lanes["sess-333"]["label"], "agent-24")
        self.assertEqual(lanes["sess-111"]["model"], "—")
        self.assertEqual(doc["coverage"]["lanes"], len(doc["lanes"]))
        blob = json.dumps(doc, ensure_ascii=False)
        self.assertNotIn("/Users/alice", blob)
        self.assertNotIn(SENTINEL, blob)

    def test_lane_id_matches_session_prefix(self):
        sessions = [{"id": "abcdef12-3456-7890-abcd-ef1234567890"}]
        tape = build({"abcdef12-3456-7890-abcd-ef1234567890": stats([ev(4, 10, 0)])})
        lane_id = tape["agents"]["lanes"][0]["id"]
        self.assertTrue(sessions[0]["id"].startswith(lane_id))
        self.assertEqual(lane_id, "abcdef12")


class ModelWhitelistTest(unittest.TestCase):

    def lane_model(self, model):
        tape = build({"s": stats([ev(4, 10, 0)], model=model)})
        return tape["agents"]["lanes"][0]["model"]

    def test_valid_models_kept(self):
        for model in ("deepseek-v4.1-flash-1017", "claude-sonnet-5-5",
                      "meta-llama/Llama-3", "gpt_4o"):
            self.assertEqual(self.lane_model(model), model)

    def test_unsafe_models_fall_back_to_dash(self):
        for model in ("/Users/alice/secret", "rm -rf /", "a b", "a:b",
                      "a/b/c", "a/", "/a", "x" * 100,
                      "Users/Model", "myhome-model", "/Users/alice/secret"):
            self.assertEqual(self.lane_model(model), "—", model)

    def test_missing_model_is_dash(self):
        self.assertEqual(self.lane_model(""), "—")


class RegressionTest(unittest.TestCase):

    def test_v1_tape_fields_unchanged(self):
        tape = build({"s": stats([ev(4, 10, 0)])},
                     recent=[{"at": at(4, 10, 0), "model": "m", "cost": 0.5,
                              "tokens": 10, "requests": 1}])
        self.assertEqual(len(tape["buckets"]), 1)
        self.assertEqual(len(tape["lanes"]), 1)
        self.assertIsInstance(tape["markers"], list)
        self.assertEqual(tape["lanes"][0]["model"], "m")
        self.assertIn("coverage", tape)

    def test_no_lifetime_or_credentials(self):
        tape = build({"s": stats([ev(4, 10, 0)])},
                     recent=[{"at": at(4, 10, 0), "model": "m", "cost": 0.5,
                              "tokens": 10, "requests": 1}])
        blob = json.dumps(tape, ensure_ascii=False)
        for field in ("displayCost", "costUsd", "costWindow", "lifetime"):
            self.assertNotIn(field, blob)
        lowered = blob.lower()
        for needle in ("sk-", "cookie", "bearer", "token="):
            self.assertNotIn(needle, lowered)


if __name__ == "__main__":
    unittest.main(verbosity=2)
