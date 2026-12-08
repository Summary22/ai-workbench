#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""X-RAY-lite 派生字段单元测试（stdlib unittest，无需 pytest）。

用法：
    python3 scripts/test_collect_xray.py
    python3 -m unittest scripts.test_collect_xray  # 可选

只测纯函数，不访问网络、不写仓库 data/。
"""

import os
import sys
import unittest
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import collect  # noqa: E402


def approx(a, b, tol=1e-9):
    return abs(a - b) <= tol


class ModelUnitFieldsTest(unittest.TestCase):

    def models(self):
        return [
            {"model": "a", "quota": 4473, "cost": 24.85, "tokens": 16148472, "requests": 2218},
            {"model": "b", "quota": 3980, "cost": 22.12, "tokens": 9000000, "requests": 1000},
            {"model": "c", "quota": 1547, "cost": 7.68, "tokens": 2000000, "requests": 0},
        ]

    def test_cost_per_request_and_token(self):
        models = self.models()
        collect.attach_model_unit_fields(models)
        self.assertTrue(approx(models[0]["costPerRequest"], 24.85 / 2218, 1e-8))
        self.assertTrue(approx(models[0]["costPerToken"], 24.85 / 16148472, 1e-12))
        self.assertIsNone(models[2]["costPerRequest"])  # requests=0 → null
        self.assertIsNotNone(models[2]["costPerToken"])

    def test_zero_denominators_are_null_not_zero(self):
        models = [{"model": "x", "quota": 0, "cost": 0, "tokens": 0, "requests": 0}]
        collect.attach_model_unit_fields(models)
        self.assertIsNone(models[0]["costPerRequest"])
        self.assertIsNone(models[0]["costPerToken"])
        self.assertEqual(models[0]["share"], 0.0)

    def test_share_normalized_to_tenth_percent(self):
        models = self.models()
        collect.attach_model_unit_fields(models)
        total = sum(m["share"] for m in models)
        self.assertTrue(approx(total, 1.0, 1e-9), total)
        for m in models:
            scaled = m["share"] * collect.SHARE_UNITS
            self.assertTrue(approx(scaled, round(scaled), 1e-9), m)
        self.assertGreaterEqual(models[0]["share"], models[1]["share"])
        self.assertGreaterEqual(models[1]["share"], models[2]["share"])

    def test_share_falls_back_to_requests_when_quota_zero(self):
        models = [
            {"model": "a", "quota": 0, "cost": 0, "tokens": 10, "requests": 3},
            {"model": "b", "quota": 0, "cost": 0, "tokens": 10, "requests": 1},
        ]
        collect.attach_model_unit_fields(models)
        self.assertTrue(approx(models[0]["share"], 0.75, 1e-9), models)
        self.assertTrue(approx(models[1]["share"], 0.25, 1e-9), models)


class SessionCostTest(unittest.TestCase):

    def prices(self):
        return [
            {"model": "a", "quota": 100, "cost": 24.85, "tokens": 16148472, "requests": 10},
        ]

    def test_direct_when_cost_usd_positive(self):
        sessions = [{"id": "11111111-x", "model": "a", "costUsd": 0.42,
                     "inputTokens": 100, "outputTokens": 50}]
        collect.attach_session_costs(sessions, self.prices())
        self.assertEqual(sessions[0]["displayCost"], 0.42)
        self.assertEqual(sessions[0]["costBasis"], "direct")
        self.assertEqual(sessions[0]["costWindow"], "lifetime")

    def test_model_average_uses_input_plus_output_only(self):
        sessions = [{"id": "22222222-x", "model": "a", "costUsd": 0,
                     "inputTokens": 100000, "outputTokens": 50000}]
        collect.attach_session_costs(sessions, self.prices())
        expected = round((100000 + 50000) * (24.85 / 16148472), 6)
        self.assertEqual(sessions[0]["displayCost"], expected)
        self.assertEqual(sessions[0]["costBasis"], "model-average")
        self.assertEqual(sessions[0]["costWindow"], "lifetime")

    def test_unknown_model_is_null_not_zero(self):
        sessions = [{"id": "33333333-x", "model": "zzz", "costUsd": 0,
                     "inputTokens": 10, "outputTokens": 5}]
        collect.attach_session_costs(sessions, self.prices())
        self.assertIsNone(sessions[0]["displayCost"])
        self.assertEqual(sessions[0]["costBasis"], "unknown")
        self.assertEqual(sessions[0]["costWindow"], "lifetime")

    def test_missing_input_or_output_is_unknown(self):
        sessions = [
            {"id": "44444444-x", "model": "a", "costUsd": 0, "outputTokens": 5},
            {"id": "55555555-x", "model": "a", "costUsd": 0, "inputTokens": 0, "outputTokens": 0},
        ]
        collect.attach_session_costs(sessions, self.prices())
        for session in sessions:
            self.assertIsNone(session["displayCost"])
            self.assertEqual(session["costBasis"], "unknown")


class ProjectCostTest(unittest.TestCase):

    def setUp(self):
        self.sessions = [
            {"id": "11111111-a", "cwd": "/p/a", "displayCost": 0.10},
            {"id": "22222222-b", "cwd": "/p/a/sub", "displayCost": 0.20},
            {"id": "33333333-c", "cwd": "/p/b", "displayCost": 0.30},
            {"id": "44444444-d", "cwd": "/p/b/sub", "displayCost": None},
            {"id": "55555555-e", "cwd": "/p/bc/x", "displayCost": 0.40},
            {"id": "66666666-f", "cwd": "", "displayCost": 0.50},
        ]
        self.projects = [
            {"path": "/p/a"},
            {"path": "/p/b"},
            {"path": "/p/bc"},
            {"path": "/p/empty"},
        ]
        collect.attach_project_costs(self.projects, self.sessions)

    def test_session_sum_when_all_members_costed(self):
        project = self.projects[0]
        self.assertEqual(project["sessionCount"], 2)
        self.assertEqual(project["costedSessionCount"], 2)
        self.assertTrue(approx(project["displayCost"], 0.30, 1e-9))
        self.assertEqual(project["costBasis"], "session-sum")
        self.assertEqual(project["costWindow"], "lifetime")
        self.assertEqual(project["topSession"], "22222222")

    def test_no_partial_sum_when_any_member_unknown(self):
        project = self.projects[1]
        self.assertEqual(project["sessionCount"], 2)
        self.assertEqual(project["costedSessionCount"], 1)
        self.assertIsNone(project["displayCost"])
        self.assertEqual(project["costBasis"], "unknown")

    def test_path_boundary_not_prefix(self):
        project = self.projects[2]  # /p/bc 只收 55555555，不被 /p/b 抢走
        self.assertEqual(project["sessionCount"], 1)
        self.assertTrue(approx(project["displayCost"], 0.40, 1e-9))

    def test_empty_project_is_null(self):
        project = self.projects[3]
        self.assertEqual(project["sessionCount"], 0)
        self.assertEqual(project["costedSessionCount"], 0)
        self.assertIsNone(project["displayCost"])
        self.assertEqual(project["costBasis"], "unknown")
        self.assertEqual(project["topSession"], "")

    def test_unmatched_cwd_is_not_assigned(self):
        assigned = sum(p["sessionCount"] for p in self.projects)
        self.assertEqual(assigned, 5)  # 6 条会话里 cwd 为空的 1 条不归属


class XrayTest(unittest.TestCase):

    def test_fields_and_data_source(self):
        result = {"source": "self", "mode": "cookie",
                  "logTruncated": True, "logTodayComplete": False}
        collect.attach_xray_oneapi(result, datetime.now().astimezone())
        xray = result["xray"]
        self.assertEqual(set(xray), {"generatedAt", "dataSource", "mode", "detailAvailable",
                                     "logTruncated", "logTodayComplete"})
        self.assertEqual(xray["dataSource"], "self")
        self.assertEqual(xray["mode"], "cookie")
        self.assertTrue(xray["detailAvailable"])
        self.assertTrue(xray["logTruncated"])
        self.assertFalse(xray["logTodayComplete"])

    def test_demo_has_no_detail(self):
        result = {"source": "demo", "mode": "none"}
        collect.attach_xray_oneapi(result, datetime.now().astimezone())
        self.assertFalse(result["xray"]["detailAvailable"])

    def test_billing_has_no_detail(self):
        result = {"source": "billing", "mode": "billing", "detailAvailable": False}
        collect.attach_xray_oneapi(result, datetime.now().astimezone())
        self.assertFalse(result["xray"]["detailAvailable"])

    def test_no_credentials_in_xray(self):
        result = {"source": "self", "mode": "cookie", "error": ""}
        collect.attach_xray_oneapi(result, datetime.now().astimezone())
        blob = repr(result["xray"]).lower()
        self.assertNotIn("cookie=", blob)
        self.assertNotIn("token=", blob)
        self.assertNotIn("sk-", blob)


if __name__ == "__main__":
    unittest.main(verbosity=2)
