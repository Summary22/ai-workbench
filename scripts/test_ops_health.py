#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ops_health.py 的最小回归测试（无第三方依赖，可直接运行）。

  python3 scripts/test_ops_health.py
"""
from __future__ import annotations

import os
import sys
import unittest
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ops_health import evaluate_ops  # noqa: E402

NOW = datetime.fromisoformat("2026-12-02T12:00:00+08:00")


def base_data(now=NOW):
    series = []
    for i in range(1, 8):
        series.append({
            "date": (now - timedelta(days=i)).strftime("%Y-%m-%d"),
            "cost": 1.0,
            "tokens": 1000,
            "requests": 10,
        })
    return {
        "generatedAt": now.isoformat(timespec="seconds"),
        "oneapi": {
            "source": "self",
            "mode": "cookie",
            "error": "",
            "needsConnect": False,
            "detailAvailable": True,
            "quotaInfo": {
                "monthlyLimit": 6000.0,
                "monthlyUsed": 100.0,
                "monthlyRemaining": 5900.0,
            },
            "summary": {"today": {"cost": 1.0, "tokens": 1000, "requests": 10}},
            "series": series,
        },
        "agents": [],
        "sessions": [],
        "projects": [],
        "knowledge": {"count": 0},
    }


class OpsHealthTest(unittest.TestCase):
    def test_quota_warn_and_critical(self):
        data = base_data()
        data["oneapi"]["quotaInfo"].update({"monthlyUsed": 5100.0, "monthlyRemaining": 900.0})
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertIn("quota_low", [a["id"] for a in alerts["alerts"]])

        data["oneapi"]["quotaInfo"].update({"monthlyUsed": 5900.0, "monthlyRemaining": 100.0})
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertIn("quota_critical", [a["id"] for a in alerts["alerts"]])

    def test_quota_recovery(self):
        data = base_data()
        data["oneapi"]["quotaInfo"].update({"monthlyUsed": 100.0, "monthlyRemaining": 5900.0})
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertNotIn("quota_low", [a["id"] for a in alerts["alerts"]])
        self.assertNotIn("quota_critical", [a["id"] for a in alerts["alerts"]])

    def test_daily_burn(self):
        data = base_data()
        data["oneapi"]["summary"]["today"]["cost"] = 10.0
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertIn("daily_burn", [a["id"] for a in alerts["alerts"]])

        # 日志/series 截断时跳过，避免补零天拉低日均导致误报
        data["oneapi"]["logTruncated"] = True
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertNotIn("daily_burn", [a["id"] for a in alerts["alerts"]])

    def test_stale_and_threshold_override(self):
        data = base_data(NOW - timedelta(minutes=20))
        alerts, health = evaluate_ops(data, now=NOW)
        self.assertIn("collector_stale", [a["id"] for a in alerts["alerts"]])
        self.assertEqual(health["collector"]["status"], "stale")

        data = base_data(NOW - timedelta(minutes=20))
        alerts, health = evaluate_ops(
            data, config={"alerts": {"staleMinutes": 60}}, now=NOW
        )
        self.assertNotIn("collector_stale", [a["id"] for a in alerts["alerts"]])
        self.assertEqual(health["collector"]["status"], "ok")

    def test_agent_stale(self):
        data = base_data()
        data["agents"] = [{
            "name": "agent-x",
            "status": "busy",
            "updatedAt": (NOW - timedelta(hours=7)).isoformat(timespec="seconds"),
        }]
        alerts, _ = evaluate_ops(data, now=NOW)
        self.assertIn("agent_stale", [a["id"] for a in alerts["alerts"]])

    def test_oneapi_needs_connect(self):
        # 首次未配置（无 quotaInfo）只 warn
        data = base_data()
        data["oneapi"]["needsConnect"] = True
        data["oneapi"]["quotaInfo"] = {}
        alerts, _ = evaluate_ops(data, now=NOW)
        item = next(a for a in alerts["alerts"] if a["id"] == "oneapi_disconnected")
        self.assertEqual(item["severity"], "warn")

        # 曾连接成功（有 quotaInfo）后断开才 critical
        data["oneapi"]["quotaInfo"] = {"monthlyLimit": 6000, "monthlyUsed": 100, "monthlyRemaining": 5900}
        alerts, _ = evaluate_ops(data, now=NOW)
        item = next(a for a in alerts["alerts"] if a["id"] == "oneapi_disconnected")
        self.assertEqual(item["severity"], "critical")

    def test_demo_detail_unavailable(self):
        data = base_data()
        data["oneapi"]["source"] = "demo"
        data["oneapi"].pop("detailAvailable", None)
        _, health = evaluate_ops(data, now=NOW)
        self.assertFalse(health["oneapi"]["detailAvailable"])

    def test_dedupe_keeps_first_seen_and_count(self):
        data = base_data()
        data["oneapi"]["quotaInfo"].update({"monthlyUsed": 5100.0, "monthlyRemaining": 900.0})
        first, _ = evaluate_ops(data, now=NOW)
        second, _ = evaluate_ops(data, now=NOW + timedelta(minutes=5), previous=first)
        first_alert = next(a for a in first["alerts"] if a["id"] == "quota_low")
        second_alert = next(a for a in second["alerts"] if a["id"] == "quota_low")
        self.assertTrue(first_alert["isNew"])
        self.assertFalse(second_alert["isNew"])
        self.assertEqual(second_alert["firstSeen"], first_alert["firstSeen"])
        self.assertEqual(second_alert["count"], 2)

    def test_unknown_generated_at(self):
        data = base_data()
        data.pop("generatedAt")
        alerts, health = evaluate_ops(data, now=NOW)
        self.assertIn("collector_unknown", [a["id"] for a in alerts["alerts"]])
        self.assertEqual(health["collector"]["status"], "unknown")

    def test_no_critical_on_normal_data(self):
        alerts, _ = evaluate_ops(base_data(), now=NOW)
        self.assertEqual(alerts["counts"]["critical"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
