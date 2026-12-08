#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 工作台 · 告警与采集健康评估器（独立模块，不改 collect.py）

输入：workbench-data.js（window.WB_DATA = {...};）
输出：alerts.json + health.json（纯 JSON，原子写）

设计约束：
- 不读、不打印任何凭据；只读数据文件与可选的 config.json 告警阈值。
- 任何规则失败只影响本模块输出，不影响主采集。
- 可被 collect.py `from ops_health import evaluate_ops` 调用，也可独立 CLI 运行。

用法：
  python3 scripts/ops_health.py \
    --data "data/workbench-data.js" \
    --out-dir "data"
"""
from __future__ import annotations

import argparse
import calendar
import json
import os
import sys
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

APP_SUPPORT = os.path.expanduser("~/Library/Application Support/AI 工作台")
DEFAULT_DATA = os.path.join(APP_SUPPORT, "data", "workbench-data.js")
DEFAULT_CONFIG = os.path.join(APP_SUPPORT, "config.json")
DEFAULT_OUT_DIR = os.path.join(APP_SUPPORT, "data")

DEFAULT_THRESHOLDS: Dict[str, Any] = {
    "enabled": True,
    "quotaWarnPct": 0.20,
    "quotaCriticalPct": 0.05,
    "dailyBurnMultiplier": 2.0,
    "dailyBurnMinCost": 1.0,
    # 默认由 refresh_interval_minutes 推导：stale = 2 × refresh；缺省 5 分钟 → 10 分钟
    "staleMinutes": 10,
    "agentStaleHours": 6,
    "projectionWarn": False,
}

SEVERITY_ORDER = {"critical": 0, "warn": 1, "info": 2}


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------

def now_local() -> datetime:
    return datetime.now().astimezone()


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def parse_dt(value: Any) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.astimezone()
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.astimezone()
    except Exception:
        return None


def num(value: Any, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def money(value: float) -> str:
    return "¥{:,.2f}".format(value)


def pct(value: float) -> str:
    return "{:.0f}%".format(value * 100)


def load_payload(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        text = fh.read()
    start = text.find("{")
    if start < 0:
        raise ValueError("workbench-data 中没有 JSON 对象")
    payload, _ = json.JSONDecoder().raw_decode(text[start:])
    if not isinstance(payload, dict):
        raise ValueError("workbench-data 顶层不是对象")
    return payload


def load_config(path: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            config = json.load(fh)
        return config if isinstance(config, dict) else {}
    except Exception:
        return {}


def read_previous_alerts(path: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def write_json_atomic(path: str, value: Any) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(value, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, path)


def thresholds_from_config(config: Dict[str, Any]) -> Dict[str, Any]:
    raw = config.get("alerts") if isinstance(config.get("alerts"), dict) else {}
    # 采集间隔：stale 缺省 = 2 × refresh；refresh 缺省 5 分钟 → stale 10 分钟。
    refresh_raw = config.get("refresh_interval_minutes")
    if refresh_raw is None:
        refresh_raw = config.get("refreshInterval", 5)
    refresh_minutes = max(1, int(num(refresh_raw, 5)))
    derived_stale = max(1, refresh_minutes * 2)

    result = dict(DEFAULT_THRESHOLDS)
    result["staleMinutes"] = derived_stale
    for key in DEFAULT_THRESHOLDS:
        if key in raw:
            result[key] = raw[key]
    # 数值兜底与边界
    result["quotaWarnPct"] = min(1.0, max(0.0, num(result["quotaWarnPct"], 0.20)))
    result["quotaCriticalPct"] = min(
        result["quotaWarnPct"], max(0.0, num(result["quotaCriticalPct"], 0.05))
    )
    result["dailyBurnMultiplier"] = max(1.0, num(result["dailyBurnMultiplier"], 2.0))
    result["dailyBurnMinCost"] = max(0.0, num(result["dailyBurnMinCost"], 1.0))
    # 显式 alerts.staleMinutes 优先；否则用 2×refresh 推导值
    result["staleMinutes"] = max(1, int(num(result["staleMinutes"], derived_stale)))
    result["agentStaleHours"] = max(1, int(num(result["agentStaleHours"], 6)))
    result["enabled"] = bool(result.get("enabled", True))
    result["projectionWarn"] = bool(result.get("projectionWarn", False))
    return result


# ---------------------------------------------------------------------------
# 规则
# ---------------------------------------------------------------------------

def _alert(
    alert_id: str,
    severity: str,
    title: str,
    detail: str,
    fingerprint: str,
    action_type: str = "none",
    action_target: str = "",
    metric: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    return {
        "id": alert_id,
        "severity": severity,
        "title": title,
        "detail": detail,
        "fingerprint": fingerprint,
        "action": {"type": action_type, "target": action_target},
        "metric": metric or {},
    }


def rule_quota(data: Dict[str, Any], threshold: Dict[str, Any]) -> List[Dict[str, Any]]:
    oneapi = data.get("oneapi") or {}
    quota = oneapi.get("quotaInfo") or {}
    limit = num(quota.get("monthlyLimit"))
    remaining = num(quota.get("monthlyRemaining"))
    if limit <= 0:
        return []
    ratio = max(0.0, min(1.0, remaining / limit))
    month = (parse_dt(data.get("generatedAt")) or now_local()).strftime("%Y-%m")
    metric = {"value": round(remaining, 2), "limit": round(limit, 2), "ratio": round(ratio, 4), "unit": "CNY"}
    if ratio < threshold["quotaCriticalPct"]:
        return [_alert(
            "quota_critical", "critical", "月度额度即将耗尽",
            "剩余 {} / {}（{}），按当前节奏很快会断。".format(money(remaining), money(limit), pct(ratio)),
            "quota_critical:" + month, "open_settings", "oneapi", metric,
        )]
    if ratio < threshold["quotaWarnPct"]:
        return [_alert(
            "quota_low", "warn", "月度额度低于警戒线",
            "剩余 {} / {}（{}），低于 {} 警戒线。".format(
                money(remaining), money(limit), pct(ratio), pct(threshold["quotaWarnPct"])
            ),
            "quota_low:" + month, "open_settings", "oneapi", metric,
        )]
    return []


def rule_daily_burn(data: Dict[str, Any], threshold: Dict[str, Any]) -> List[Dict[str, Any]]:
    oneapi = data.get("oneapi") or {}
    # 日志/series 被截断时，日均会被补零天低估，直接跳过避免误报。
    if oneapi.get("logTruncated") or oneapi.get("logTodayComplete") is False:
        return []
    summary = oneapi.get("summary") or {}
    today = summary.get("today") or {}
    today_cost = num(today.get("cost"))
    if today_cost < threshold["dailyBurnMinCost"]:
        return []

    series = oneapi.get("series") or []
    today_date = (parse_dt(data.get("generatedAt")) or now_local()).strftime("%Y-%m-%d")
    previous: List[float] = []
    for row in series:
        if not isinstance(row, dict) or row.get("date") == today_date:
            continue
        previous.append(num(row.get("cost")))
    previous = previous[-7:]
    if len(previous) < 3:
        return []
    avg = sum(previous) / len(previous)
    if avg <= 0:
        return []
    ratio = today_cost / avg
    if ratio < threshold["dailyBurnMultiplier"]:
        return []
    return [_alert(
        "daily_burn", "warn", "今日消耗异常偏高",
        "今日 {}，近 {} 日均 {}，约 {:.1f}×。".format(
            money(today_cost), len(previous), money(avg), ratio
        ),
        "daily_burn:" + today_date, "open_full", "usage",
        {"value": round(today_cost, 2), "avg": round(avg, 2), "ratio": round(ratio, 2), "unit": "CNY"},
    )]


def rule_stale(data: Dict[str, Any], threshold: Dict[str, Any], now: datetime) -> List[Dict[str, Any]]:
    generated = parse_dt(data.get("generatedAt"))
    if not generated:
        return [_alert(
            "collector_unknown", "warn", "采集时间未知",
            "workbench-data 缺少可解析的 generatedAt。",
            "collector_unknown", "refresh", "collector",
        )]
    age = max(0.0, (now - generated).total_seconds())
    if age <= threshold["staleMinutes"] * 60:
        return []
    return [_alert(
        "collector_stale", "critical", "采集已过期",
        "数据已 {} 分钟未更新（阈值 {} 分钟）。".format(
            int(age // 60), threshold["staleMinutes"]
        ),
        "collector_stale", "refresh", "collector",
        {"value": int(age), "threshold": threshold["staleMinutes"] * 60, "unit": "sec"},
    )]


def rule_agent_stale(data: Dict[str, Any], threshold: Dict[str, Any], now: datetime) -> List[Dict[str, Any]]:
    agents = data.get("agents") or []
    stale: List[Tuple[str, float]] = []
    for agent in agents:
        if not isinstance(agent, dict):
            continue
        status = str(agent.get("status") or "").lower()
        if status in ("idle", "offline", "done", "stopped", ""):
            continue
        updated = parse_dt(agent.get("updatedAt") or agent.get("lastAt"))
        if not updated:
            continue
        hours = (now - updated).total_seconds() / 3600.0
        if hours >= threshold["agentStaleHours"]:
            stale.append((str(agent.get("name") or "unknown"), hours))
    if not stale:
        return []
    stale.sort(key=lambda item: item[1], reverse=True)
    names = "、".join("{}（{:.0f}h）".format(name, hours) for name, hours in stale[:5])
    if len(stale) > 5:
        names += " 等 {} 个".format(len(stale))
    return [_alert(
        "agent_stale", "warn", "有活跃 Agent 长时间无更新",
        "{} 个活跃 Agent 超过 {} 小时无更新：{}。".format(
            len(stale), threshold["agentStaleHours"], names
        ),
        "agent_stale", "open_agents", "",
        {"value": len(stale), "threshold": threshold["agentStaleHours"], "unit": "hour"},
    )]


def rule_oneapi(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    oneapi = data.get("oneapi") or {}
    source = str(oneapi.get("source") or "")
    error = str(oneapi.get("error") or "")
    # 首次未配置/从未成功连接时只 warn，避免新用户一打开就红色 critical；
    # 已有 quotaInfo 说明曾连接成功，此时断开才升级 critical。
    has_quota = num((oneapi.get("quotaInfo") or {}).get("monthlyLimit")) > 0
    severity = "critical" if has_quota else "warn"
    if oneapi.get("needsConnect"):
        return [_alert(
            "oneapi_disconnected", severity, "OneAPI 未连接",
            "需要重新登录 OneAPI 才能获取额度与用量。",
            "oneapi_disconnected", "open_settings", "oneapi",
        )]
    if source in ("demo", "unavailable"):
        return [_alert(
            "oneapi_unavailable", severity, "OneAPI 数据不可用",
            "当前数据源为 {}，展示的是兜底数据。{}".format(source or "unknown", error[:120]),
            "oneapi_unavailable", "open_settings", "oneapi",
        )]
    if error:
        return [_alert(
            "oneapi_error", "warn", "OneAPI 采集有错误",
            error[:180], "oneapi_error", "open_settings", "oneapi",
        )]
    return []


def rule_projection(data: Dict[str, Any], now: datetime) -> List[Dict[str, Any]]:
    oneapi = data.get("oneapi") or {}
    quota = oneapi.get("quotaInfo") or {}
    limit = num(quota.get("monthlyLimit"))
    used = num(quota.get("monthlyUsed"))
    if limit <= 0 or used <= 0 or now.day < 3:
        return []
    days = calendar.monthrange(now.year, now.month)[1]
    projected = used / now.day * days
    if projected <= limit:
        return []
    return [_alert(
        "budget_projection", "info", "按当前节奏本月会超额",
        "已用 {}，按日均推算月底约 {}，超过上限 {}。".format(
            money(used), money(projected), money(limit)
        ),
        "budget_projection:" + now.strftime("%Y-%m"), "open_full", "usage",
        {"value": round(projected, 2), "limit": round(limit, 2), "unit": "CNY"},
    )]


# ---------------------------------------------------------------------------
# 汇总
# ---------------------------------------------------------------------------

def evaluate_ops(
    data: Dict[str, Any],
    config: Optional[Dict[str, Any]] = None,
    now: Optional[datetime] = None,
    previous: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    now = now or now_local()
    config = config or {}
    previous = previous or {}
    threshold = thresholds_from_config(config)
    now_iso = iso(now)

    alerts: List[Dict[str, Any]] = []
    if threshold["enabled"]:
        rules = [
            ("quota", lambda: rule_quota(data, threshold)),
            ("daily_burn", lambda: rule_daily_burn(data, threshold)),
            ("stale", lambda: rule_stale(data, threshold, now)),
            ("agent_stale", lambda: rule_agent_stale(data, threshold, now)),
            ("oneapi", lambda: rule_oneapi(data)),
        ]
        if threshold.get("projectionWarn"):
            rules.append(("projection", lambda: rule_projection(data, now)))
        for name, fn in rules:
            try:
                alerts.extend(fn())
            except Exception as exc:  # 单条规则失败不影响其他规则
                sys.stderr.write("[ops] rule {} failed: {}\n".format(name, exc))

    # 去重 + firstSeen/count/isNew
    prev_items = previous.get("alerts") if isinstance(previous.get("alerts"), list) else []
    prev_map = {
        str(item.get("id")): item
        for item in prev_items
        if isinstance(item, dict) and item.get("id")
    }
    for item in alerts:
        old = prev_map.get(item["id"])
        if old and old.get("fingerprint") == item.get("fingerprint"):
            item["firstSeen"] = old.get("firstSeen") or now_iso
            item["count"] = int(num(old.get("count"), 1)) + 1
            item["isNew"] = False
        else:
            item["firstSeen"] = now_iso
            item["count"] = 1
            item["isNew"] = True
        item["lastSeen"] = now_iso

    alerts.sort(key=lambda item: (SEVERITY_ORDER.get(item.get("severity"), 9), item.get("id", "")))
    counts = {"total": len(alerts), "critical": 0, "warn": 0, "info": 0}
    for item in alerts:
        key = item.get("severity")
        if key in counts:
            counts[key] += 1

    generated = parse_dt(data.get("generatedAt"))
    age = max(0, int((now - generated).total_seconds())) if generated else None
    stale = age is None or age > threshold["staleMinutes"] * 60
    if generated is None:
        collector_status = "unknown"
        collector_reason = "generatedAt missing or unparseable"
    elif stale:
        collector_status = "stale"
        collector_reason = "data age {}s exceeds {}s".format(age, threshold["staleMinutes"] * 60)
    else:
        collector_status = "ok"
        collector_reason = ""

    oneapi = data.get("oneapi") or {}
    oneapi_source = str(oneapi.get("source") or "")
    detail_raw = oneapi.get("detailAvailable")
    if detail_raw is None:
        # demo/billing/unavailable 默认没有明细；self/cookie 默认有。
        detail_available = oneapi_source not in ("demo", "billing", "unavailable")
    else:
        detail_available = bool(detail_raw)
    alerts_doc = {
        "version": 1,
        "generatedAt": now_iso,
        "dataGeneratedAt": data.get("generatedAt") or "",
        "stale": stale,
        "counts": counts,
        "alerts": alerts,
    }
    health_doc = {
        "version": 1,
        "checkedAt": now_iso,
        "dataGeneratedAt": data.get("generatedAt") or "",
        "dataAgeSec": age,
        "stale": stale,
        "collector": {
            "ok": collector_status == "ok",
            "status": collector_status,
            "stale": stale,
            "reason": collector_reason,
            "thresholdSec": threshold["staleMinutes"] * 60,
        },
        "oneapi": {
            "source": oneapi_source,
            "mode": oneapi.get("mode") or "",
            "error": str(oneapi.get("error") or "")[:200],
            "needsConnect": bool(oneapi.get("needsConnect")),
            "detailAvailable": detail_available,
        },
        "counts": {
            "agents": len(data.get("agents") or []),
            "sessions": len(data.get("sessions") or []),
            "projects": len(data.get("projects") or []),
            "knowledge": int(num((data.get("knowledge") or {}).get("count"))),
            "alerts": counts["total"],
        },
        "alerts": counts,
    }
    return alerts_doc, health_doc


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="AI 工作台告警/健康评估器")
    parser.add_argument("--data", default=DEFAULT_DATA, help="workbench-data.js 路径")
    parser.add_argument("--config", default=DEFAULT_CONFIG, help="config.json 路径")
    parser.add_argument("--out-dir", default=DEFAULT_OUT_DIR, help="alerts.json/health.json 输出目录")
    parser.add_argument("--now", default="", help="测试用 ISO 时间，默认当前时间")
    parser.add_argument("--json-summary", action="store_true", help="以 JSON 打印摘要")
    args = parser.parse_args(argv)

    try:
        data = load_payload(args.data)
    except Exception as exc:
        sys.stderr.write("[ops] 读取数据失败: {}\n".format(exc))
        return 2

    config = load_config(args.config)
    out_dir = os.path.abspath(args.out_dir)
    alerts_path = os.path.join(out_dir, "alerts.json")
    health_path = os.path.join(out_dir, "health.json")
    previous = read_previous_alerts(alerts_path)
    now = parse_dt(args.now) or now_local()

    try:
        alerts_doc, health_doc = evaluate_ops(data, config, now, previous)
        write_json_atomic(alerts_path, alerts_doc)
        write_json_atomic(health_path, health_doc)
    except Exception as exc:
        sys.stderr.write("[ops] 评估/写入失败: {}\n".format(exc))
        return 3

    summary = {
        "alerts": alerts_doc["counts"],
        "new": [a["id"] for a in alerts_doc["alerts"] if a.get("isNew")],
        "stale": alerts_doc["stale"],
        "dataAgeSec": health_doc["dataAgeSec"],
        "out": out_dir,
    }
    if args.json_summary:
        print(json.dumps(summary, ensure_ascii=False))
    else:
        print("[ops] alerts={total} critical={critical} warn={warn} info={info} new={new} stale={stale} age={age}s".format(
            total=alerts_doc["counts"]["total"],
            critical=alerts_doc["counts"]["critical"],
            warn=alerts_doc["counts"]["warn"],
            info=alerts_doc["counts"]["info"],
            new=",".join(summary["new"]) or "-",
            stale=alerts_doc["stale"],
            age=health_doc["dataAgeSec"],
        ))
    return 0


if __name__ == "__main__":
    sys.exit(main())
