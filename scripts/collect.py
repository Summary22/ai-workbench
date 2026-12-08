#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI 工作台数据采集器（仅 Python 3 标准库）。

用法:
    python3 scripts/collect.py [--config PATH] [--offline]

环境变量:
    ONEAPI_BASE_URL / ONEAPI_ACCESS_TOKEN  OneAPI 地址与 sk- 令牌（Bearer，降级）
    ONEAPI_COOKIE                         应用内登录后的会话 Cookie 头（优先于令牌，可读明细）

输出:
    data/workbench-data.js   window.WB_DATA = {...};
    data/.cache.json         Claude JSONL 增量解析缓存

设计要点:
- 任何单个模块失败都不影响其他模块。
- 访问令牌/Cookie 只保存在内存中，生成物里只出现令牌掩码（****abcd）；Cookie 绝不落盘、不写日志。
- 有 Cookie 时走应用内会话，读 /api/user/self、/api/log/、/api/channel/ 明细。
- 只有 sk- 令牌时 /api/* 会被 UUAP 拦截：只调 /v1/dashboard/billing/* 显示总额度，不做明细。
- OneAPI 不可用时生成确定性 demo 数据，并显式标记 source=demo / config.demo=true。
"""

from __future__ import annotations

import argparse
import glob as globmod
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

# 告警/健康评估器：运行时由 app 随 collect.py 一起拷贝到 scripts/ 目录。
# 缺失或导入失败时降级为“不产出 ops”，绝不影响主采集（TASKS-P0 §2.1 / §3 T1）。
try:
    from ops_health import evaluate_ops, read_previous_alerts
except Exception as _ops_import_error:  # pragma: no cover - 运行环境缺文件时
    evaluate_ops = None  # type: ignore[assignment]
    read_previous_alerts = None  # type: ignore[assignment]
    OPS_IMPORT_ERROR = _ops_import_error
else:
    OPS_IMPORT_ERROR = None

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
OUTPUT_PATH = os.path.join(DATA_DIR, "workbench-data.js")
CACHE_PATH = os.path.join(DATA_DIR, ".cache.json")
DAILY_CACHE_PATH = os.path.join(DATA_DIR, ".daily-stats.json")
DEFAULT_CONFIG_PATH = os.path.join(ROOT, "config.json")

QUOTA_PER_UNIT = 500000
HTTP_TIMEOUT = 10
HTTP_RETRIES = 1
MAX_LOG_PAGES = 60
ITEMS_PER_PAGE = 10
MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024
MAX_KNOWLEDGE = 2000
CACHE_VERSION = 6
GIT_TIMEOUT = 3
COOKIE_MAX_BYTES = 16 * 1024
SKIP_DIRS = {"node_modules", ".git", "dist", "__pycache__", ".venv", "venv"}
# 备份/临时目录默认不纳入项目盘：live-control_bak1116、xxx-backup、tmp-* 等
BACKUP_DIR_RE = re.compile(r"(^|[-_])(bak|backup|old|tmp)\d*([-_]|$)", re.I)

DEFAULT_CONFIG: Dict[str, Any] = {
    "oneapi": {
        "base_url": "",
        "access_token": "",
        "cookie": "",
        "flavor": "auto",
    },
    "scan": {
        "projects_root": "~/Projects",
        "knowledge_roots": [
            "~/.claude/projects/*/memory",
            "~/Projects/*/doc",
            "~/Projects/*/research",
            "~/Projects/*/*/doc",
            "~/Projects/*/*/research",
        ],
        "claude_dir": "~/.claude",
    },
    "session": {
        "active_minutes": 10,
        "max_sessions": 80,
        "recent_messages": 5,
    },
    "demo": False,
}


# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------

def now_local() -> datetime:
    return datetime.now().astimezone()


def iso_local(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return dt.astimezone().isoformat(timespec="seconds")


def parse_timestamp(value: Any) -> Optional[datetime]:
    """解析 unix 秒/毫秒或 ISO 字符串，返回本地时区 aware datetime。"""
    if value is None or value == "":
        return None
    try:
        if isinstance(value, (int, float)):
            n = float(value)
            if n > 1e11:  # 毫秒
                n /= 1000.0
            return datetime.fromtimestamp(n).astimezone()
        if isinstance(value, str):
            s = value.strip()
            if not s:
                return None
            if re.fullmatch(r"\d+(\.\d+)?", s):
                return parse_timestamp(float(s))
            if s.endswith("Z"):
                s = s[:-1] + "+00:00"
            dt = datetime.fromisoformat(s)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone()
    except (ValueError, OSError, OverflowError):
        return None
    return None


def ms_to_iso(value: Any) -> str:
    dt = parse_timestamp(value)
    return iso_local(dt) if dt else ""


def read_json(path: str, default: Any = None) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json_atomic(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=0, sort_keys=False)
    os.replace(tmp, path)


def deep_merge(base: Dict[str, Any], extra: Any) -> Dict[str, Any]:
    if not isinstance(extra, dict):
        return base
    out = dict(base)
    for key, val in extra.items():
        if key.startswith("_"):  # config.example.json 里的说明字段
            continue
        if isinstance(val, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], val)
        else:
            out[key] = val
    return out


def expand(path: str) -> str:
    return os.path.abspath(os.path.expanduser(os.path.expandvars(path)))


def truncate(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    if len(text) <= limit:
        return text
    return text[:limit]


def to_int(value: Any, default: int = 0) -> int:
    try:
        if isinstance(value, bool):
            return int(value)
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        return default


def safe_error(exc: BaseException, token: str = "") -> str:
    msg = f"{type(exc).__name__}: {exc}"
    if token:
        msg = msg.replace(token, "***")
    msg = re.sub(r"Bearer\s+\S+", "[redacted]", msg, flags=re.I)
    msg = re.sub(r"Bearer\s*", "[redacted] ", msg, flags=re.I)
    msg = re.sub(r"\bsk-[A-Za-z0-9_-]{6,}", "sk-[redacted]", msg, flags=re.I)
    msg = re.sub(r"(?i)\bcookie\b\s*[:=]\s*\S+", "[redacted]", msg)
    return truncate(msg, 300)


def sanitize_cookie(raw: Any) -> str:
    """清洗 ONEAPI_COOKIE：去换行/头注入、去 `Cookie:` 前缀、拒绝非法字符与超长值。"""
    if not raw:
        return ""
    text = str(raw).replace("\r", "").replace("\n", "").strip()
    text = re.sub(r"(?i)^cookie\s*:\s*", "", text).strip()
    text = text.strip(";").strip()
    if not text or "=" not in text:
        return ""
    if len(text.encode("utf-8", errors="ignore")) > COOKIE_MAX_BYTES:
        return ""
    # Cookie 头只允许可见 ASCII 与空格（含 `;` `=` 分隔符）
    if re.search(r"[^\x21-\x7e ]", text):
        return ""
    return text


def redact_secrets(text: str) -> str:
    """自由文本（会话/知识摘要）里的认证头与推理令牌脱敏；可重复调用。"""
    if not text:
        return text
    text = re.sub(r"(?i)\bBearer\b\s*(?:\[redacted\])?\s*", "[redacted] ", text)
    text = re.sub(r"(?i)\bsk-[A-Za-z0-9_-]{6,}", "sk-[redacted]", text)
    text = re.sub(r"(?i)\b(?:set-)?cookie\b\s*[:=]?\s*[^\s\"']{8,}", "[redacted]", text)
    # 32 位以上的连续字母数字在本生成物中一律不可信（哈希/令牌/长标识）
    text = re.sub(r"\b[A-Za-z0-9]{32,}\b", "[redacted]", text)
    return text


def mask_token(token: str) -> str:
    if not token:
        return ""
    return "****" + token[-4:]


def short_id(value: str) -> str:
    """缓存里只保存短哈希，避免长十六进制串被误认为令牌。"""
    return hashlib.sha1(value.encode("utf-8", errors="replace")).hexdigest()[:16]


def load_config(path: str) -> Dict[str, Any]:
    raw = read_json(path, None)
    config = deep_merge(DEFAULT_CONFIG, raw or {})
    for key in ("oneapi", "scan", "session"):
        if not isinstance(config.get(key), dict):
            config[key] = dict(DEFAULT_CONFIG[key])
    env_base = os.environ.get("ONEAPI_BASE_URL")
    env_token = os.environ.get("ONEAPI_ACCESS_TOKEN")
    env_cookie = os.environ.get("ONEAPI_COOKIE")
    # 没有 config.json 且没有环境变量凭据时，才强制 demo
    if not isinstance(raw, dict) and not (env_base and (env_token or env_cookie)):
        config["demo"] = True
    if env_base:
        config["oneapi"]["base_url"] = env_base
    if env_token:
        config["oneapi"]["access_token"] = env_token
    if env_cookie:
        config["oneapi"]["cookie"] = env_cookie
    oneapi = config.setdefault("oneapi", {})
    oneapi["base_url"] = str(oneapi.get("base_url") or "").strip()
    oneapi["access_token"] = str(oneapi.get("access_token") or "").strip()
    oneapi["cookie"] = sanitize_cookie(oneapi.get("cookie"))
    if oneapi["base_url"]:
        oneapi["base_url"] = os.path.expanduser(oneapi["base_url"])
    scan = config.setdefault("scan", {})
    sess = config.setdefault("session", {})
    try:
        sess["active_minutes"] = max(1, int(sess.get("active_minutes", 10)))
    except (TypeError, ValueError):
        sess["active_minutes"] = 10
    try:
        sess["max_sessions"] = max(1, min(500, int(sess.get("max_sessions", 80))))
    except (TypeError, ValueError):
        sess["max_sessions"] = 80
    try:
        sess["recent_messages"] = max(1, min(20, int(sess.get("recent_messages", 5))))
    except (TypeError, ValueError):
        sess["recent_messages"] = 5
    if not isinstance(scan.get("knowledge_roots"), list):
        scan["knowledge_roots"] = list(DEFAULT_CONFIG["scan"]["knowledge_roots"])
    return config


# ---------------------------------------------------------------------------
# OneAPI
# ---------------------------------------------------------------------------

class OneApiError(Exception):
    def __init__(self, message: str, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


class OneApiDenied(OneApiError):
    pass


def http_json(url: str, token: str = "", cookie: str = "") -> Dict[str, Any]:
    headers = {"Accept": "application/json", "User-Agent": "ai-workbench-collector/1.0"}
    cookie = (cookie or "").strip()
    if cookie:
        # 应用内会话优先：只带 Cookie，不再附带 sk- 令牌。
        headers["Cookie"] = cookie
    else:
        auth = token.strip()
        if auth:
            if not auth.lower().startswith("bearer "):
                auth = "Bearer " + auth
            headers["Authorization"] = auth
    last_exc: Optional[BaseException] = None
    for attempt in range(HTTP_RETRIES + 1):
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
                body = resp.read()
            try:
                payload = json.loads(body.decode("utf-8", errors="replace"))
            except ValueError as exc:
                raise OneApiError("响应不是合法 JSON") from exc
            if not isinstance(payload, dict):
                raise OneApiError("响应格式异常")
            return payload
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code in (401, 403):
                raise OneApiDenied(f"HTTP {exc.code}", exc.code) from exc
            if attempt < HTTP_RETRIES and exc.code >= 500:
                time.sleep(0.4)
                continue
            raise OneApiError(f"HTTP {exc.code}", exc.code) from exc
        except OneApiError:
            raise
        except Exception as exc:  # 网络/超时/DNS
            last_exc = exc
            if attempt < HTTP_RETRIES:
                time.sleep(0.4)
                continue
            raise OneApiError(safe_error(exc, token)) from exc
    raise OneApiError(safe_error(last_exc or Exception("unknown"), token))


def fetch_log_page(base: str, path: str, page: int, token: str,
                   start_ts: int, end_ts: int, cookie: str = "") -> List[Dict[str, Any]]:
    query = urllib.parse.urlencode({
        "p": page,
        "type": 0,
        "start_timestamp": start_ts,
        "end_timestamp": end_ts,
    })
    url = f"{base}{path}?{query}"
    payload = http_json(url, token, cookie=cookie)
    if not payload.get("success"):
        msg = str(payload.get("message") or "success=false")
        raise OneApiDenied(truncate(msg, 200))
    data = payload.get("data")
    if data is None:
        return []
    if not isinstance(data, list):
        raise OneApiError("日志 data 不是数组")
    return [row for row in data if isinstance(row, dict)]


def fetch_logs(base: str, path: str, token: str,
               start_ts: int, end_ts: int, cookie: str = "") -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for page in range(MAX_LOG_PAGES):
        try:
            page_rows = fetch_log_page(base, path, page, token, start_ts, end_ts, cookie=cookie)
        except OneApiError as exc:
            # 429 时保留已抓到的页，别整段丢弃
            if getattr(exc, "status", None) == 429:
                break
            raise
        # 兼容不同分支：消费日志以 model_name 非空为准（部分实例 type 不是 2）
        rows.extend([r for r in page_rows if str(r.get("model_name") or "").strip()])
        if len(page_rows) < ITEMS_PER_PAGE:
            break
        time.sleep(0.2)  # 避免管理端日志接口限流
    return rows


# ---------------------------------------------------------------------------
# X-RAY-lite 派生字段（TASKS-XRAY.md §2.1）
# ---------------------------------------------------------------------------

SHARE_UNITS = 1000  # share 归一到 0.1%（合计 100.0%）


def attach_model_unit_fields(models: List[Dict[str, Any]]) -> None:
    """byModel 单价 + 最大余数法归一 share。tokens 为 prompt+completion，不含缓存。"""
    if not isinstance(models, list) or not models:
        return
    for m in models:
        cost = float(m.get("cost") or 0)
        requests = to_int(m.get("requests"))
        tokens = to_int(m.get("tokens"))
        m["costPerRequest"] = round(cost / requests, 8) if requests > 0 else None
        m["costPerToken"] = round(cost / tokens, 12) if tokens > 0 else None

    weights = [max(0.0, float(m.get("quota") or 0)) for m in models]
    total = sum(weights)
    if total <= 0:
        weights = [max(0.0, float(m.get("requests") or 0)) for m in models]
        total = sum(weights)
    if total <= 0:
        for m in models:
            m["share"] = 0.0
        return
    raw = [w / total * SHARE_UNITS for w in weights]
    units = [int(x) for x in raw]
    remainder = SHARE_UNITS - sum(units)
    order = sorted(range(len(models)), key=lambda i: (-(raw[i] - units[i]), i))
    for i in order[:max(0, remainder)]:
        units[i] += 1
    for i, m in enumerate(models):
        m["share"] = round(units[i] / SHARE_UNITS, 3)


def attach_xray_oneapi(result: Dict[str, Any], now: datetime) -> None:
    """只读汇总：时间/来源/明细可用性；不新增请求、不输出凭据。"""
    if not isinstance(result, dict):
        return
    source = str(result.get("source") or "")
    detail = result.get("detailAvailable")
    if detail is None:
        detail = source not in ("demo", "unavailable", "billing")
    result["xray"] = {
        "generatedAt": iso_local(now),
        "dataSource": source,
        "mode": str(result.get("mode") or ""),
        "detailAvailable": bool(detail),
        "logTruncated": bool(result.get("logTruncated", False)),
        "logTodayComplete": bool(result.get("logTodayComplete", True)),
    }


def model_unit_prices(by_model: Any) -> Dict[str, Tuple[float, int]]:
    """model -> (cost, tokens)；tokens 仅 prompt+completion，供会话折算使用。"""
    prices: Dict[str, Tuple[float, int]] = {}
    if not isinstance(by_model, list):
        return prices
    for item in by_model:
        if not isinstance(item, dict):
            continue
        name = str(item.get("model") or "")
        tokens = to_int(item.get("tokens"))
        cost = float(item.get("cost") or 0)
        if name and tokens > 0 and cost >= 0:
            prices[name] = (cost, tokens)
    return prices


def attach_session_costs(sessions: List[Dict[str, Any]], by_model: Any) -> None:
    """displayCost 是 UI 唯一成本字段；估算只用 input+output，禁止含缓存总量。"""
    prices = model_unit_prices(by_model)
    for s in sessions or []:
        if not isinstance(s, dict):
            continue
        model = str(s.get("model") or "")
        s["costModel"] = model
        s["costWindow"] = "lifetime"  # costUsd 是会话生命周期累计，不是今日
        cost_usd = float(s.get("costUsd") or 0)
        if cost_usd > 0:
            s["displayCost"] = round(cost_usd, 6)
            s["costBasis"] = "direct"
            continue
        unit = prices.get(model) if model else None
        p_in = s.get("inputTokens")
        p_out = s.get("outputTokens")
        if unit is None or p_in is None or p_out is None:
            s["displayCost"] = None
            s["costBasis"] = "unknown"
            continue
        io_tokens = to_int(p_in) + to_int(p_out)
        unit_cost, unit_tokens = unit
        if io_tokens <= 0 or unit_tokens <= 0:
            s["displayCost"] = None
            s["costBasis"] = "unknown"
            continue
        s["displayCost"] = round(io_tokens * (unit_cost / unit_tokens), 6)
        s["costBasis"] = "model-average"


def _path_matches(cwd: str, path: str) -> bool:
    """路径边界匹配：cwd === path 或 cwd 以 path + '/' 开头，禁止裸 startsWith。"""
    if not cwd or not path:
        return False
    return cwd == path or cwd.startswith(path + "/")


def attach_project_costs(projects: List[Dict[str, Any]],
                         sessions: List[Dict[str, Any]]) -> None:
    """按 cwd 与 project.path 的最长前缀归属；任一成员成本未知则整个项目 unknown。"""
    normalized = []
    for p in projects or []:
        if not isinstance(p, dict):
            continue
        normalized.append((str(p.get("path") or "").rstrip("/"), p))

    members: Dict[int, List[Dict[str, Any]]] = {}
    for s in sessions or []:
        if not isinstance(s, dict):
            continue
        cwd = str(s.get("cwd") or "").rstrip("/")
        best = None
        best_len = -1
        for path, project in normalized:
            if _path_matches(cwd, path) and len(path) > best_len:
                best = project
                best_len = len(path)
        if best is not None:
            members.setdefault(id(best), []).append(s)

    for p in projects or []:
        if not isinstance(p, dict):
            continue
        rows = members.get(id(p), [])
        costed = [s for s in rows if s.get("displayCost") is not None]
        p["sessionCount"] = len(rows)
        p["costedSessionCount"] = len(costed)
        p["costWindow"] = "lifetime"  # 继承会话累计口径
        if rows and len(costed) == len(rows):
            total = sum(float(s.get("displayCost") or 0) for s in rows)
            p["displayCost"] = round(total, 6)
            p["costBasis"] = "session-sum"
        else:
            p["displayCost"] = None
            p["costBasis"] = "unknown"
        if costed:
            top = max(costed, key=lambda s: float(s.get("displayCost") or 0))
            p["topSession"] = str(top.get("id") or "")[:8]
        else:
            p["topSession"] = ""


# ---------------------------------------------------------------------------
# TAPE v2 今日时间带（TASKS-TAPE.md §2.2）
# ---------------------------------------------------------------------------

TAPE_BUCKET_MINUTES = 15
TAPE_TOOL_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,64}$")
TAPE_MODEL_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,64}(/[A-Za-z0-9_.\-]{1,64})?$")
TAPE_LABEL_RE = re.compile(r"^[A-Za-z0-9_\-一-龥]{1,32}$")
TAPE_LABEL_BAD_SUBSTRINGS = ("/", "\\", ":", "Users", "home")


def sanitize_tool_name(name: Any) -> str:
    """工具名白名单；不匹配统一 other（不截断原文、不保留路径片段）。"""
    text = str(name or "")
    return text if TAPE_TOOL_NAME_RE.match(text) else "other"


def sanitize_tape_model(model: Any) -> str:
    """model 同属 transcript 不可信输入：最多一个斜杠分段，禁空格、冒号与家目录标记；不合规→—。"""
    text = str(model or "").strip()
    if not text or not TAPE_MODEL_RE.match(text):
        return "—"
    if any(bad in text for bad in ("Users", "home")):
        return "—"
    return text


def sanitize_tape_label(name: Any, fallback: str) -> str:
    """label 脱敏：trim/32；含路径、冒号或家目录标记，或不合规 → 回落 8 位 id。"""
    text = str(name or "").strip()[:32]
    if not text:
        return fallback
    if any(bad in text for bad in TAPE_LABEL_BAD_SUBSTRINGS):
        return fallback
    if not TAPE_LABEL_RE.match(text):
        return fallback
    return text


def _tape_local(value: Any, tz: Any) -> Optional[datetime]:
    dt = parse_timestamp(value)
    if not dt:
        return None
    return dt.astimezone(tz)


def _tape_minute(dt: datetime, day_start: datetime) -> int:
    """生成端本地日 00:00 起的分钟索引：TAPE 所有时间字段的唯一真值。"""
    return int((dt - day_start).total_seconds() // 60)


def attach_tape(oneapi: Dict[str, Any], projects: List[Dict[str, Any]],
                ops_docs: Any, now: datetime) -> None:
    """从 oneapi.recent 派生今日时间带：15 分钟桶 + 模型泳道 + 覆盖标记。

    - 所有时间字段用本地日 00:00 起的分钟索引（minute/fromMinute/toMinute/segments）；
    - coverage.cost 只等于 buckets 合计，绝不用 summary.today.cost 冒充；
    - lanes[].requests 是覆盖内请求数；只读 recent（≤50 条），不新增请求；
    - markers.commit 取 projects[].lastCommitAt（语义=最后提交，不要求是今日提交），仅限覆盖内；
    - 不涉及 session lifetime 成本。
    """
    tz = now.tzinfo
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    recent = oneapi.get("recent") if isinstance(oneapi.get("recent"), list) else []

    entries: List[Dict[str, Any]] = []
    for row in recent:
        if not isinstance(row, dict):
            continue
        dt = _tape_local(row.get("at"), tz)
        if dt is None or dt.date() != now.date():
            continue
        if dt > now:
            continue  # 生成端时间之后的记录不属于“今日已发生”，不画到未来
        cost = max(0.0, float(row.get("cost") or 0))
        requests = to_int(row.get("requests"))
        if requests <= 0:
            requests = 1
        tokens = to_int(row.get("tokens"))
        if tokens <= 0:
            tokens = to_int(row.get("promptTokens")) + to_int(row.get("completionTokens"))
        entries.append({
            "minute": _tape_minute(dt, day_start),
            "model": str(row.get("model") or "unknown"),
            "cost": cost,
            "requests": requests,
            "tokens": tokens,
        })

    bucket_map: Dict[int, Dict[str, Any]] = {}
    lane_map: Dict[str, Dict[str, Any]] = {}
    for e in entries:
        bucket_start = (e["minute"] // TAPE_BUCKET_MINUTES) * TAPE_BUCKET_MINUTES
        bucket = bucket_map.get(bucket_start)
        if bucket is None:
            bucket = {
                "minute": bucket_start,
                "cost": 0.0,
                "requests": 0,
                "tokens": 0,
            }
            bucket_map[bucket_start] = bucket
        bucket["cost"] += e["cost"]
        bucket["requests"] += e["requests"]
        bucket["tokens"] += e["tokens"]

        lane = lane_map.get(e["model"])
        if lane is None:
            lane = {"model": e["model"], "cost": 0.0, "requests": 0, "buckets": set()}
            lane_map[e["model"]] = lane
        lane["cost"] += e["cost"]
        lane["requests"] += e["requests"]
        lane["buckets"].add(bucket_start)

    buckets = [{
        "minute": bucket["minute"],
        "cost": round(bucket["cost"], 6),
        "requests": bucket["requests"],
        "tokens": bucket["tokens"],
    } for _, bucket in sorted(bucket_map.items())]

    now_minute = _tape_minute(now, day_start)
    if bucket_map:
        coverage_from_minute = min(bucket_map)
        complete = (
            bool(oneapi.get("logTodayComplete"))
            and not bool(oneapi.get("logTruncated"))
            and coverage_from_minute == 0
        )
    else:
        coverage_from_minute = now_minute
        complete = False
    coverage_cost = round(sum(b["cost"] for b in buckets), 6)
    coverage_requests = sum(b["requests"] for b in buckets)

    lanes: List[Dict[str, Any]] = []
    for lane in lane_map.values():
        starts = sorted(lane["buckets"])
        segments: List[List[int]] = []
        seg_start = prev = starts[0]
        for start in starts[1:]:
            if start == prev + TAPE_BUCKET_MINUTES:
                prev = start
                continue
            segments.append([seg_start, prev + TAPE_BUCKET_MINUTES])
            seg_start = prev = start
        segments.append([seg_start, prev + TAPE_BUCKET_MINUTES])
        lanes.append({
            "model": lane["model"],
            "cost": round(lane["cost"], 6),
            "requests": lane["requests"],
            "segments": segments,
        })
    lanes.sort(key=lambda item: (-item["cost"], item["model"]))

    markers: List[Dict[str, Any]] = []
    if entries:
        lo, hi = coverage_from_minute, now_minute

        def minute_in_range(dt: Optional[datetime]) -> Optional[int]:
            if dt is None:
                return None
            minute = _tape_minute(dt, day_start)
            return minute if lo <= minute <= hi else None

        for p in projects or []:
            if not isinstance(p, dict):
                continue
            minute = minute_in_range(_tape_local(p.get("lastCommitAt"), tz))
            if minute is None:
                continue
            markers.append({
                "minute": minute,
                "kind": "commit",
                "tag": "LAST COMMIT",  # 语义：最后提交，不是“今日提交”
                "label": truncate("{}: {}".format(p.get("name") or "", p.get("lastCommit") or ""), 64),
            })

        alerts_doc = ops_docs[0] if ops_docs else {}
        for alert in (alerts_doc or {}).get("alerts") or []:
            if not isinstance(alert, dict):
                continue
            minute = minute_in_range(_tape_local(alert.get("lastSeen") or alert.get("firstSeen"), tz))
            if minute is None:
                continue
            markers.append({
                "minute": minute,
                "kind": "alert",
                "label": truncate(str(alert.get("title") or "告警"), 64),
                "severity": str(alert.get("severity") or ""),
            })

        if not complete:
            markers.append({
                "minute": coverage_from_minute,
                "kind": "collector",
                "label": "日志截断" if oneapi.get("logTruncated") else "日志覆盖不完整",
            })

    markers.sort(key=lambda item: (item["minute"], item["kind"]))

    oneapi["tape"] = {
        "date": now.date().isoformat(),
        "from": 0,
        "to": now_minute,
        "coverage": {
            "complete": complete,
            "from": coverage_from_minute,
            "to": now_minute,
            "cost": coverage_cost,
            "requests": coverage_requests,
            "label": "LOG COVERAGE",
        },
        "buckets": buckets,
        "lanes": lanes,
        "markers": markers,
    }


def attach_tape_agents(oneapi: Dict[str, Any], tool_stats: Any,
                       agents: List[Dict[str, Any]], now: datetime) -> None:
    """TAPE2：Agent 泳道，只输出 8 位 session id / 脱敏 label / 工具名 / 计数。

    - 事件来自 Claude JSONL 的 tool_use（name + timestamp），不读参数与正文；
    - 跨日/未来事件静默过滤且不计入 eventsSkipped；
    - complete = PARSE COMPLETE：有有效事件且 eventsSkipped==0，不要求从 00:00 开始；
    - 无事件时 lanes 为空，from/to 全为 null；不改 TAPE v1 字段。
    """
    tz = now.tzinfo
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    now_minute = _tape_minute(now, day_start)

    agent_names: Dict[str, str] = {}
    for agent in agents or []:
        if isinstance(agent, dict) and agent.get("sessionId"):
            agent_names[str(agent["sessionId"])] = str(agent.get("name") or "")

    lanes: List[Dict[str, Any]] = []
    all_minutes: List[int] = []
    total_skipped = 0

    for session_id, row in (tool_stats or {}).items():
        if not isinstance(row, dict):
            continue
        total_skipped += int(row.get("skipped") or 0)
        events = row.get("events") if isinstance(row.get("events"), list) else []
        counts: Dict[str, int] = {}
        bucket_map: Dict[int, Dict[str, Any]] = {}
        lane_minutes: List[int] = []

        for event in events:
            if not isinstance(event, (list, tuple)) or len(event) < 2:
                continue
            name = sanitize_tool_name(event[0])
            try:
                epoch_minute = int(event[1])
            except (TypeError, ValueError):
                continue
            dt = datetime.fromtimestamp(epoch_minute * 60, tz)
            if dt.date() != now.date() or dt > now:
                continue  # 跨日/未来：静默过滤，不计数
            minute = _tape_minute(dt, day_start)
            lane_minutes.append(minute)
            all_minutes.append(minute)
            counts[name] = counts.get(name, 0) + 1
            bucket_start = (minute // TAPE_BUCKET_MINUTES) * TAPE_BUCKET_MINUTES
            bucket = bucket_map.get(bucket_start)
            if bucket is None:
                bucket = {"minute": bucket_start, "count": 0, "names": set()}
                bucket_map[bucket_start] = bucket
            bucket["count"] += 1
            bucket["names"].add(name)

        if not lane_minutes:
            continue
        session_short = str(session_id)[:8]
        label = sanitize_tape_label(agent_names.get(str(session_id)), session_short)
        tools = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        buckets = [{
            "minute": bucket["minute"],
            "count": bucket["count"],
            "tools": sorted(bucket["names"])[:8],
        } for _, bucket in sorted(bucket_map.items())]
        lanes.append({
            "id": session_short,
            "label": label,
            "model": sanitize_tape_model(row.get("model")),
            "from": min(lane_minutes),
            "to": max(lane_minutes),
            "toolCount": sum(counts.values()),
            "tools": [{"name": name, "count": count} for name, count in tools],
            "buckets": buckets,
        })

    lanes.sort(key=lambda item: (-item["toolCount"], item["id"]))
    total_events = sum(lane["toolCount"] for lane in lanes)
    if all_minutes:
        span_from: Optional[int] = min(all_minutes)
        span_to: Optional[int] = max(all_minutes)
    else:
        span_from = span_to = None

    doc = {
        "date": now.date().isoformat(),
        "from": span_from,
        "to": span_to,
        "source": "claude-jsonl",
        "coverage": {
            "complete": bool(total_events > 0 and total_skipped == 0),
            "from": span_from,
            "to": span_to,
            "lanes": len(lanes),
            "toolEvents": total_events,
            "eventsSkipped": total_skipped,
        },
        "lanes": lanes,
    }

    tape = oneapi.get("tape")
    if not isinstance(tape, dict):
        tape = {}
        oneapi["tape"] = tape
    tape["agents"] = doc


def collect_oneapi(config: Dict[str, Any], now: datetime) -> Dict[str, Any]:
    one_cfg = config["oneapi"]
    base = str(one_cfg.get("base_url") or "").rstrip("/")
    token = str(one_cfg.get("access_token") or "")
    cookie = str(one_cfg.get("cookie") or "")
    force_demo = bool(config.get("demo"))
    configured = bool(token or cookie)

    result: Dict[str, Any] = {
        "configured": configured,
        "baseUrl": base,
        "flavor": "one-api",
        "version": "",
        "systemName": "",
        "source": "demo",
        # mode: cookie=应用内会话 / bearer=sk- 令牌 / billing=sk- 仅总额度 / none=未配置
        "mode": "cookie" if cookie else ("bearer" if token else "none"),
        "error": "",
        "needsConnect": False,
        "quotaPerUnit": QUOTA_PER_UNIT,
        "tokenMask": mask_token(token),
        "summary": {},
        "series": [],
        "byModel": [],
        "byChannel": [],
        "byUser": [],
        "recent": [],
    }

    if force_demo or not configured or not base:
        if force_demo:
            pass  # 显式要求 demo（--offline / config.demo）
        elif not configured:
            result["needsConnect"] = True
        else:
            result["error"] = "未配置 OneAPI base_url"
        finish_demo(result, now)
    elif cookie:
        collect_oneapi_with_cookie(result, base, cookie, one_cfg, now)
    else:
        collect_oneapi_with_token(result, base, token, one_cfg, now)

    attach_xray_oneapi(result, now)
    return result



def fetch_mine_quota(base: str, cookie: str, username: str) -> Dict[str, Any]:
    q = urllib.parse.quote(username or "")
    payload = http_json(f"{base}/api/mine/quota_info?username={q}", cookie=cookie)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    return data or {}


def fetch_mine_usage(base: str, cookie: str, username: str,
                     start_dt: datetime, end_dt: datetime) -> List[Dict[str, Any]]:
    q = urllib.parse.quote(username or "")
    url = (f"{base}/api/mine/usage_statistics?start_time={start_dt.date().isoformat()}"
           f"&end_time={end_dt.date().isoformat()}&username={q}")
    payload = http_json(url, cookie=cookie)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    rows = data.get("daily_model_stats")
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def stats_rows_to_logs(rows: List[Dict[str, Any]], now: datetime) -> List[Dict[str, Any]]:
    """把 /api/mine/usage_statistics 的日-模型行转成聚合器可用的伪日志。"""
    out: List[Dict[str, Any]] = []
    for r in rows:
        day = str(r.get("day") or "")
        try:
            d = datetime.strptime(day[:10], "%Y-%m-%d")
        except ValueError:
            continue
        dt = d.replace(hour=12, tzinfo=now.tzinfo)
        out.append({
            "created_at": int(dt.timestamp()),
            "model_name": str(r.get("model_name") or "unknown"),
            "username": str(r.get("source") or "unknown"),
            "quota": to_int(r.get("quota")),
            "prompt_tokens": to_int(r.get("prompt_tokens")),
            "completion_tokens": to_int(r.get("completion_tokens")),
            "cache_read_tokens": to_int(r.get("cache_read_tokens")),
            "cache_write_tokens": to_int(r.get("cache_write_tokens")),
            "request_count": to_int(r.get("request_count")),
            "type": 1,
        })
    return out


def format_recent_logs(logs: List[Dict[str, Any]], qpu: float) -> List[Dict[str, Any]]:
    rows: List[Tuple[int, Dict[str, Any]]] = []
    for log in logs:
        ts = to_int(log.get("created_at"))
        if ts <= 0:
            continue
        dt = parse_timestamp(ts)
        if not dt:
            continue
        prompt = to_int(log.get("prompt_tokens"))
        completion = to_int(log.get("completion_tokens"))
        cache = to_int(log.get("cache_read_tokens")) + to_int(log.get("cache_write_tokens"))
        quota = to_int(log.get("quota"))
        rows.append((ts, {
            "at": iso_local(dt),
            "model": str(log.get("model_name") or "unknown"),
            "tokens": prompt + completion,
            "promptTokens": prompt,
            "completionTokens": completion,
            "cacheTokens": cache,
            "quota": quota,
            "cost": round(quota / max(qpu, 1.0), 6),
            "channel": to_int(log.get("channel")),
            "user": str(log.get("username") or "unknown"),
            "tokenName": str(log.get("token_name") or ""),
            "elapsedMs": to_int(log.get("elapsed_time")),
        }))
    rows.sort(key=lambda x: (-x[0], x[1]["model"]))
    return [row for _, row in rows[:50]]


def collect_oneapi_with_cookie(result: Dict[str, Any], base: str, cookie: str,
                               one_cfg: Dict[str, Any], now: datetime) -> None:
    """应用内会话模式：/api/* 带 Cookie，可读明细。Cookie 失效只写 error，不降级成假数据。"""
    try:
        apply_oneapi_status(result, fetch_oneapi_status(base, cookie=cookie), one_cfg)
    except Exception:
        pass  # 版本/风格拿不到不影响明细

    try:
        self_info = verify_oneapi_session(base, cookie=cookie)
        data = self_info.get("data") if isinstance(self_info.get("data"), dict) else {}
        used_quota = data.get("used_quota")
        remain_quota = data.get("quota")
        qpu = float(result.get("quotaPerUnit") or QUOTA_PER_UNIT)
        result["account"] = {
            "id": data.get("id"),
            "username": data.get("username") or data.get("display_name") or "",
            "role": data.get("role"),
            "quota": remain_quota,
            "usedQuota": used_quota,
            "requestCount": data.get("request_count"),
            "usedUsd": round(float(used_quota or 0) / qpu, 4),
            "remainingUsd": round(float(remain_quota or 0) / qpu, 4),
        }
        # 新前端“我的”页口径：本月额度从 /api/mine/quota_info 取，用量用服务端聚合。
        qpu_now = float(result.get("quotaPerUnit") or QUOTA_PER_UNIT)
        username = str(result["account"].get("username") or "")
        if username:
            try:
                qi = fetch_mine_quota(base, cookie, username)
                result["quotaInfo"] = {
                    "monthlyLimit": float(qi.get("monthly_quota_limit") or 0),
                    "monthlyUsed": float(qi.get("monthly_used_quota") or 0),
                    "monthlyRemaining": float(qi.get("monthly_remaining_quota") or 0),
                    "permanentQuota": float(qi.get("permanent_quota") or 0),
                    "requestCount": to_int(qi.get("request_count")),
                    "autoMonthly": bool(qi.get("auto_monthly_quota")),
                    "sourceUsage": qi.get("source_usage") if isinstance(qi.get("source_usage"), dict) else {},
                }
                start_dt = datetime.combine(now.date() - timedelta(days=29), datetime.min.time()).replace(tzinfo=now.tzinfo)
                stats = fetch_mine_usage(base, cookie, username, start_dt, now)
                if stats:
                    rows = stats_rows_to_logs(stats, now)
                    fill_oneapi_aggregates(result, rows, {}, now, qpu_now)
                    result["source"] = "self"
                    result["mode"] = "cookie"
                    result["detailAvailable"] = True
                    result["logTruncated"] = False
                    result["logTodayComplete"] = True
                    result["logCoverageHours"] = 30 * 24
                    result["logOldestAt"] = start_dt.isoformat()
                    result["logCount"] = len(rows)
                    result["logEntries"] = len(rows)
                    # 本地日汇总缓存：补跨天时 OneAPI daily 统计未结算的昨日
                    daily = {}
                    for r in stats:
                        day_key = str(r.get("day") or "")[:10]
                        if not day_key:
                            continue
                        b = daily.setdefault(day_key, {"quota": 0, "tokens": 0, "requests": 0})
                        b["quota"] += to_int(r.get("quota"))
                        b["tokens"] += to_int(r.get("prompt_tokens")) + to_int(r.get("completion_tokens"))
                        b["requests"] += to_int(r.get("request_count"))
                    cache = read_json(DAILY_CACHE_PATH, {}) or {}
                    if not isinstance(cache, dict):
                        cache = {}
                    for d, v in cache.items():
                        if d not in daily and isinstance(v, dict):
                            daily[d] = v
                    today_iso = now.date().isoformat()
                    today_cost = sum(to_int(r.get("quota")) for r in stats
                                     if str(r.get("day") or "")[:10] == today_iso) / max(qpu_now, 1.0)
                    yday = (now.date() - timedelta(days=1)).isoformat()
                    if yday not in daily and now.day <= 2 and result.get("quotaInfo"):
                        ycost = max(0.0, float(result["quotaInfo"].get("monthlyUsed") or 0) - today_cost)
                        if ycost > 0:
                            daily[yday] = {"quota": int(round(ycost * qpu_now)), "tokens": 0, "requests": 0}
                    for d, v in daily.items():
                        if isinstance(v, dict) and d not in cache:
                            cache[d] = v
                    write_json_atomic(DAILY_CACHE_PATH, cache)
                    for row in result.get("series", []):
                        d = str(row.get("date") or "")
                        if d in daily and to_int(row.get("quota")) == 0:
                            v = daily[d]
                            row["quota"] = to_int(v.get("quota"))
                            row["cost"] = round(to_int(v.get("quota")) / max(qpu_now, 1.0), 6)
                            row["tokens"] = to_int(v.get("tokens"))
                            row["requests"] = to_int(v.get("requests"))
                    def sum_series(days):
                        q = sum(to_int(r.get("quota")) for r in result.get("series", []) if str(r.get("date")) >= days)
                        return {
                            "quota": q,
                            "cost": round(q / max(qpu_now, 1.0), 6),
                            "tokens": sum(to_int(r.get("tokens")) for r in result.get("series", []) if str(r.get("date")) >= days),
                            "requests": sum(to_int(r.get("requests")) for r in result.get("series", []) if str(r.get("date")) >= days),
                        }
                    result["summary"]["d7"] = sum_series((now.date() - timedelta(days=6)).isoformat())
                    result["summary"]["d30"] = sum_series((now.date() - timedelta(days=29)).isoformat())

                    # 模型/来源分布按“今日”统计，和页面“模型维度”一致
                    today_rows = [r for r in stats if str(r.get("day") or "")[:10] == today_iso]
                    if today_rows:
                        mm = {}
                        for r in today_rows:
                            name = str(r.get("model_name") or "unknown")
                            b = mm.setdefault(name, {"model": name, "quota": 0, "tokens": 0,
                                                     "cacheTokens": 0, "requests": 0})
                            b["quota"] += to_int(r.get("quota"))
                            b["tokens"] += to_int(r.get("prompt_tokens")) + to_int(r.get("completion_tokens"))
                            b["cacheTokens"] += to_int(r.get("cache_read_tokens")) + to_int(r.get("cache_write_tokens"))
                            b["requests"] += to_int(r.get("request_count"))
                        by_model_rows = sorted([{
                            "model": b["model"], "quota": b["quota"],
                            "cost": round(b["quota"] / max(qpu_now, 1.0), 6),
                            "tokens": b["tokens"], "cacheTokens": b["cacheTokens"],
                            "requests": b["requests"],
                        } for b in mm.values()], key=lambda x: -x["quota"])
                        attach_model_unit_fields(by_model_rows)
                        result["byModel"] = by_model_rows
                        src = {}
                        for r in today_rows:
                            k = str(r.get("source") or "unknown")
                            b = src.setdefault(k, {"user": k, "quota": 0, "requests": 0})
                            b["quota"] += to_int(r.get("quota")); b["requests"] += to_int(r.get("request_count"))
                        result["byUser"] = sorted([{
                            "user": b["user"], "quota": b["quota"],
                            "cost": round(b["quota"] / max(qpu_now, 1.0), 6),
                            "requests": b["requests"],
                        } for b in src.values()], key=lambda x: -x["quota"])
                    # 实时 tape 仍用日志接口的最近 20 条
                    try:
                        recent_logs = fetch_logs(base, "/api/log/self", "", int(now.timestamp()) - 86400, int(now.timestamp()), cookie=cookie)
                        recent = format_recent_logs(recent_logs, qpu_now)
                        if recent:
                            result["recent"] = recent
                    except Exception:
                        pass
                    return
            except Exception as mine_exc:
                result["detailError"] = "mine 接口不可用，回落日志聚合：" + safe_error(mine_exc)

        try:
            logs, source, channels = fetch_oneapi_logs_and_channels(
                base, "", cookie, int(log_window_start(now).timestamp()), int(now.timestamp()))
        except Exception as log_exc:
            # 日志接口限流/无权限时保留账户累计值，不把整个会话判失效
            result["source"] = "self"
            result["mode"] = "cookie"
            result["logCount"] = 0
            result["detailAvailable"] = False
            result["detailError"] = "日志接口不可用（仅账户累计）：" + safe_error(log_exc)
            fill_oneapi_aggregates(result, [], {}, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))
            return
        result["source"] = source
        result["mode"] = "cookie"
        result["logCount"] = len(logs)
        result["logEntries"] = len(logs)
        result["detailAvailable"] = len(logs) > 0
        result["logTruncated"] = len(logs) >= MAX_LOG_PAGES * 10
        if logs:
            ages = [to_int(r.get("created_at")) for r in logs if to_int(r.get("created_at")) > 0]
            if ages:
                oldest = min(ages)
                result["logCoverageHours"] = round((now.timestamp() - oldest) / 3600.0, 2)
                result["logOldestAt"] = iso_local(datetime.fromtimestamp(oldest, tz=now.tzinfo))
                today_start = datetime.combine(now.date(), datetime.min.time()).replace(tzinfo=now.tzinfo)
                result["logTodayComplete"] = oldest < int(today_start.timestamp())
        fill_oneapi_aggregates(result, logs, channels, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))
    except OneApiDenied as exc:
        result["source"] = "unavailable"
        result["mode"] = "cookie"
        result["needsConnect"] = True
        result["error"] = "OneAPI 会话已失效，请重新连接：" + safe_error(exc)
        fill_oneapi_aggregates(result, [], {}, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))  # 结构完整、全 0，不显示假数据
    except Exception as exc:
        result["source"] = "unavailable"
        result["mode"] = "cookie"
        result["error"] = "OneAPI 会话采集失败：" + safe_error(exc)
        fill_oneapi_aggregates(result, [], {}, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))


def collect_oneapi_with_token(result: Dict[str, Any], base: str, token: str,
                              one_cfg: Dict[str, Any], now: datetime) -> None:
    """sk- 令牌模式：/api/* 会被 UUAP 302 拦截，失败后退化为 /v1 计费总额。"""
    try:
        apply_oneapi_status(result, fetch_oneapi_status(base), one_cfg)
        verify_oneapi_session(base, token)
        logs, source, channels = fetch_oneapi_logs_and_channels(
            base, token, "", int(log_window_start(now).timestamp()), int(now.timestamp()))
        result["source"] = source
        result["mode"] = "bearer"
        fill_oneapi_aggregates(result, logs, channels, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))
        return
    except Exception as exc:
        admin_error: Optional[BaseException] = exc

    try:
        collect_oneapi_billing(result, base, token, now)
        return
    except Exception as exc:
        result["mode"] = "bearer"
        result["error"] = safe_error(admin_error or exc, token)
        finish_demo(result, now)


def collect_oneapi_billing(result: Dict[str, Any], base: str, token: str,
                           now: datetime) -> None:
    """sk- 降级：只读 /v1/dashboard/billing/*，显示总额度与 30 天总用量，不做明细。"""
    sub = http_json(f"{base}/v1/dashboard/billing/subscription", token)
    if sub.get("success") is False:
        raise OneApiDenied(truncate(str(sub.get("message") or "计费额度查询失败"), 200))
    sub_data = sub.get("data") if isinstance(sub.get("data"), dict) else sub
    if not isinstance(sub_data, dict):
        raise OneApiError("计费额度响应格式异常")

    hard_raw = sub_data.get("system_hard_limit_usd")
    if hard_raw in (None, ""):
        hard_raw = sub_data.get("hard_limit_usd")
    soft_raw = sub_data.get("soft_limit_usd")
    hard_usd = _to_float(hard_raw)
    soft_usd = _to_float(soft_raw)

    end_date = now.date()
    start_date = end_date - timedelta(days=29)
    query = urllib.parse.urlencode({
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
    })
    usage = http_json(f"{base}/v1/dashboard/billing/usage?{query}", token)
    if usage.get("success") is False:
        raise OneApiDenied(truncate(str(usage.get("message") or "用量查询失败"), 200))
    usage_data = usage.get("data") if isinstance(usage.get("data"), dict) else usage
    if not isinstance(usage_data, dict):
        raise OneApiError("用量响应格式异常")
    # OpenAI 兼容口径：total_usage 单位为美分
    total_usd = round(_to_float(usage_data.get("total_usage")) / 100.0, 6)

    result["source"] = "billing"
    result["mode"] = "billing"
    result["error"] = ""
    result["summary"] = {
        "today": empty_bucket(),
        "d7": empty_bucket(),
        "d30": empty_bucket(),
        "billing": {
            "hardLimitUsd": round(hard_usd, 6),
            "softLimitUsd": round(soft_usd, 6),
            "totalUsageUsd": total_usd,
            "remainingUsd": round(max(hard_usd - total_usd, 0.0), 6),
            "rangeStart": start_date.isoformat(),
            "rangeEnd": end_date.isoformat(),
            "detailAvailable": False,
        },
    }
    # 没有明细：图/模型/渠道/用户/明细列表一律留空（不用 0 冒充实测值）。
    result["series"] = []
    result["byModel"] = []
    result["byChannel"] = []
    result["byUser"] = []
    result["recent"] = []


def log_window_start(now: datetime) -> datetime:
    start_dt = datetime.combine(now.date() - timedelta(days=29), datetime.min.time())
    return start_dt.replace(tzinfo=now.tzinfo)


def _to_float(value: Any, default: float = 0.0) -> float:
    try:
        if isinstance(value, bool):
            return default
        return float(value)
    except (TypeError, ValueError, OverflowError):
        return default


def apply_oneapi_status(result: Dict[str, Any], status_data: Any,
                        one_cfg: Dict[str, Any]) -> None:
    if not isinstance(status_data, dict):
        return
    version = str(status_data.get("version") or "")
    system_name = str(status_data.get("system_name") or status_data.get("systemName") or "")
    result["version"] = version
    result["systemName"] = system_name
    try:
        qpu = int(status_data.get("quota_per_unit") or 0)
        if qpu > 0:
            result["quotaPerUnit"] = qpu
    except (TypeError, ValueError):
        pass
    flavor = str(one_cfg.get("flavor") or "auto").lower()
    if flavor in ("one-api", "new-api"):
        result["flavor"] = flavor
    else:
        joined = (system_name + " " + version).lower()
        result["flavor"] = "new-api" if ("new api" in joined or "new-api" in joined) else "one-api"


def fetch_oneapi_status(base: str, token: str = "", cookie: str = "") -> Dict[str, Any]:
    payload = http_json(f"{base}/api/status", token, cookie=cookie)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    return data or {}


def verify_oneapi_session(base: str, token: str = "", cookie: str = "") -> Dict[str, Any]:
    self_info = http_json(f"{base}/api/user/self", token, cookie=cookie)
    if not self_info.get("success"):
        raise OneApiDenied(truncate(str(self_info.get("message") or "会话校验失败"), 200))
    if self_info.get("data") is None:
        raise OneApiError("会话校验响应缺少 data")
    return self_info


def fetch_oneapi_logs_and_channels(base: str, token: str, cookie: str,
                                   start_ts: int, end_ts: int
                                   ) -> Tuple[List[Dict[str, Any]], str, Dict[int, str]]:
    source = "admin"
    try:
        logs = fetch_logs(base, "/api/log/", token, start_ts, end_ts, cookie=cookie)
    except OneApiDenied:
        source = "self"
        logs = fetch_logs(base, "/api/log/self", token, start_ts, end_ts, cookie=cookie)

    channels: Dict[int, str] = {}
    if source == "admin":
        try:
            ch_payload = http_json(f"{base}/api/channel/", token, cookie=cookie)
            ch_data = ch_payload.get("data")
            if ch_payload.get("success") and isinstance(ch_data, list):
                for item in ch_data:
                    if isinstance(item, dict) and item.get("id") is not None:
                        channels[int(item["id"])] = str(item.get("name") or "")
        except Exception:
            pass
    return logs, source, channels


def finish_demo(result: Dict[str, Any], now: datetime) -> Dict[str, Any]:
    logs, channels = demo_logs(now)
    result["source"] = "demo"
    result["flavor"] = result.get("flavor") or "one-api"
    fill_oneapi_aggregates(result, logs, channels, now, float(result.get("quotaPerUnit") or QUOTA_PER_UNIT))
    return result


def empty_bucket() -> Dict[str, Any]:
    return {"quota": 0, "cost": 0.0, "tokens": 0, "promptTokens": 0,
            "completionTokens": 0, "cacheTokens": 0, "requests": 0}


def add_to_bucket(bucket: Dict[str, Any], quota: int, prompt: int, completion: int,
                  cache: int = 0, count: int = 1) -> None:
    bucket["quota"] += quota
    bucket["tokens"] += prompt + completion
    bucket["promptTokens"] += prompt
    bucket["completionTokens"] += completion
    bucket["cacheTokens"] += cache
    bucket["requests"] += max(1, count)


def finalize_bucket(bucket: Dict[str, Any], qpu: float = QUOTA_PER_UNIT) -> Dict[str, Any]:
    bucket["cost"] = round(bucket["quota"] / max(qpu, 1.0), 6)
    return bucket


def fill_oneapi_aggregates(result: Dict[str, Any], logs: List[Dict[str, Any]],
                           channels: Dict[int, str], now: datetime,
                           qpu: float = QUOTA_PER_UNIT) -> None:
    result["quotaPerUnit"] = qpu
    days: List[str] = []
    for i in range(29, -1, -1):
        days.append((now.date() - timedelta(days=i)).isoformat())
    day_set = set(days)
    today = now.date().isoformat()
    d7_start = (now.date() - timedelta(days=6)).isoformat()
    day_buckets: Dict[str, Dict[str, Any]] = {d: empty_bucket() for d in days}
    model_buckets: Dict[str, Dict[str, Any]] = {}
    channel_buckets: Dict[int, Dict[str, Any]] = {}
    user_buckets: Dict[str, Dict[str, Any]] = {}
    recent_rows: List[Tuple[int, Dict[str, Any]]] = []

    for log in logs:
        ts = to_int(log.get("created_at"))
        if ts <= 0:
            continue
        dt = parse_timestamp(ts)
        if not dt:
            continue
        day = dt.date().isoformat()
        if day not in day_set:
            continue
        quota = to_int(log.get("quota"))
        prompt = to_int(log.get("prompt_tokens"))
        completion = to_int(log.get("completion_tokens"))
        cache = to_int(log.get("cache_read_tokens")) + to_int(log.get("cache_write_tokens"))
        req_count = to_int(log.get("request_count"))
        model = str(log.get("model_name") or log.get("model") or "unknown")
        channel = to_int(log.get("channel"))
        user = str(log.get("username") or log.get("user") or "unknown")

        add_to_bucket(day_buckets[day], quota, prompt, completion, cache, req_count)
        mb = model_buckets.setdefault(model, empty_bucket())
        add_to_bucket(mb, quota, prompt, completion, cache, req_count)
        cb = channel_buckets.setdefault(channel, empty_bucket())
        add_to_bucket(cb, quota, prompt, completion, cache, req_count)
        ub = user_buckets.setdefault(user, empty_bucket())
        add_to_bucket(ub, quota, prompt, completion, cache, req_count)

        recent_rows.append((ts, {
            "at": iso_local(dt),
            "model": model,
            "tokens": prompt + completion,
            "promptTokens": prompt,
            "completionTokens": completion,
            "cacheTokens": cache,
            "quota": quota,
            "cost": round(quota / max(qpu, 1.0), 6),
            "channel": channel,
            "user": user,
            "tokenName": str(log.get("token_name") or ""),
            "elapsedMs": to_int(log.get("elapsed_time")),
        }))

    series = []
    for d in days:
        b = finalize_bucket(day_buckets[d], qpu)
        series.append({
            "date": d,
            "quota": b["quota"],
            "cost": b["cost"],
            "tokens": b["tokens"],
            "requests": b["requests"],
        })

    def range_bucket(predicate) -> Dict[str, Any]:
        b = empty_bucket()
        for d, bucket in day_buckets.items():
            if predicate(d):
                for key in ("quota", "tokens", "promptTokens", "completionTokens", "cacheTokens", "requests"):
                    b[key] += bucket[key]
        return finalize_bucket(b, qpu)

    result["summary"] = {
        "today": range_bucket(lambda d: d == today),
        "d7": range_bucket(lambda d: d >= d7_start),
        "d30": range_bucket(lambda d: d >= days[0]),
    }
    result["series"] = series

    total_quota = sum(b["quota"] for b in model_buckets.values())
    by_model = []
    for model, b in model_buckets.items():
        finalize_bucket(b, qpu)
        by_model.append({
            "model": model,
            "quota": b["quota"],
            "cost": b["cost"],
            "tokens": b["tokens"],
            "cacheTokens": b["cacheTokens"],
            "requests": b["requests"],
        })
    by_model.sort(key=lambda x: (-x["quota"], x["model"]))
    attach_model_unit_fields(by_model)
    result["byModel"] = by_model

    by_channel = []
    for channel, b in channel_buckets.items():
        finalize_bucket(b, qpu)
        by_channel.append({
            "channel": channel,
            "name": channels.get(channel, ""),
            "quota": b["quota"],
            "cost": b["cost"],
            "requests": b["requests"],
        })
    by_channel.sort(key=lambda x: (-x["quota"], x["channel"]))
    result["byChannel"] = by_channel

    by_user = []
    for user, b in user_buckets.items():
        finalize_bucket(b, qpu)
        by_user.append({
            "user": user,
            "quota": b["quota"],
            "cost": b["cost"],
            "requests": b["requests"],
        })
    by_user.sort(key=lambda x: (-x["quota"], x["user"]))
    result["byUser"] = by_user

    recent_rows.sort(key=lambda x: (-x[0], x[1]["model"]))
    result["recent"] = [row for _, row in recent_rows[:50]]


DEMO_MODELS = [
    ("glm-5.3-flash", 3),
    ("gpt-4o", 2),
    ("claude-sonnet-4.5", 2),
    ("deepseek-v3", 2),
]
DEMO_CHANNELS = {1: "openai", 2: "anthropic", 3: "zhipu", 4: "deepseek"}
DEMO_MODEL_CHANNEL = {
    "glm-5.3-flash": 3,
    "gpt-4o": 1,
    "claude-sonnet-4.5": 2,
    "deepseek-v3": 4,
}
DEMO_RATES = {
    "glm-5.3-flash": 2,
    "gpt-4o": 10,
    "claude-sonnet-4.5": 12,
    "deepseek-v3": 4,
}
DEMO_USERS = [("alice", 3), ("bob", 2), ("carol", 1)]


def demo_logs(now: datetime) -> Tuple[List[Dict[str, Any]], Dict[int, str]]:
    """按日期播种的确定性示例数据；同一小时重复运行结果一致。"""
    logs: List[Dict[str, Any]] = []
    today = now.date()
    current_hour = now.hour
    for offset in range(29, -1, -1):
        day: date = today - timedelta(days=offset)
        rng = random.Random(int(day.strftime("%Y%m%d")))
        count = 16 + rng.randrange(0, 22)
        # 今天只生成“已完整过去的小时”，保证同一小时内重复运行结果一致
        max_hour = current_hour - 1 if day == today else 23
        if max_hour < 0:
            continue
        for _ in range(count):
            hour = rng.randint(0, max_hour)
            minute = rng.randint(0, 59)
            second = rng.randint(0, 59)
            dt = datetime(day.year, day.month, day.day, hour, minute, second,
                          tzinfo=now.tzinfo)
            model = rng.choices([m for m, _ in DEMO_MODELS],
                                weights=[w for _, w in DEMO_MODELS], k=1)[0]
            user = rng.choices([u for u, _ in DEMO_USERS],
                               weights=[w for _, w in DEMO_USERS], k=1)[0]
            prompt = int(rng.triangular(200, 6000, 1200))
            completion = int(rng.triangular(30, 1800, 300))
            quota = int((prompt + completion) * DEMO_RATES[model] * rng.uniform(0.8, 1.25))
            logs.append({
                "created_at": int(dt.timestamp()),
                "type": 2,
                "model_name": model,
                "prompt_tokens": prompt,
                "completion_tokens": completion,
                "quota": quota,
                "channel": DEMO_MODEL_CHANNEL[model],
                "username": user,
                "token_name": "default",
                "elapsed_time": int(rng.triangular(250, 9000, 1400)),
                "is_stream": True,
            })
    return logs, dict(DEMO_CHANNELS)


# ---------------------------------------------------------------------------
# Claude agents (sessions/*.json)
# ---------------------------------------------------------------------------

def pid_alive(pid: Any) -> bool:
    try:
        n = int(pid)
    except (TypeError, ValueError):
        return False
    if n <= 0:
        return False
    try:
        os.kill(n, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def collect_agents(claude_dir: str) -> List[Dict[str, Any]]:
    sess_dir = os.path.join(claude_dir, "sessions")
    agents: List[Dict[str, Any]] = []
    try:
        names = sorted(os.listdir(sess_dir))
    except OSError:
        return agents
    for fname in names:
        if not fname.endswith(".json"):
            continue
        data = read_json(os.path.join(sess_dir, fname), None)
        if not isinstance(data, dict):
            continue
        pid = data.get("pid")
        if not pid_alive(pid):
            continue
        agents.append({
            "name": str(data.get("name") or fname[:-5]),
            "status": str(data.get("status") or "unknown"),
            "cwd": str(data.get("cwd") or ""),
            "sessionId": str(data.get("sessionId") or ""),
            "pid": int(pid),
            "startedAt": ms_to_iso(data.get("startedAt")),
            "updatedAt": ms_to_iso(data.get("updatedAt")),
            "version": str(data.get("version") or ""),
            "kind": str(data.get("kind") or ""),
        })
    agents.sort(key=lambda a: (a["name"].lower(), a["pid"]))
    return agents


# ---------------------------------------------------------------------------
# Claude sessions (JSONL 增量解析)
# ---------------------------------------------------------------------------

COMMAND_TAG_RE = re.compile(
    r"<(command-name|command-message|command-args|command-contents|"
    r"local-command-stdout|local-command-stderr|local-command-caveat"
    r")>.*?</\1>",
    re.S | re.I,
)
ANY_COMMAND_TAG_RE = re.compile(
    r"</?(command-name|command-message|command-args|command-contents|"
    r"local-command-stdout|local-command-stderr|local-command-caveat)>",
    re.I,
)


def content_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text") or ""))
            elif isinstance(block, str):
                parts.append(block)
        return "\n".join(parts)
    return ""


def human_text(record: Dict[str, Any]) -> str:
    if record.get("type") != "user":
        return ""
    if record.get("isSidechain") or record.get("isMeta"):
        return ""
    if record.get("isCompactSummary") or record.get("isVisibleInTranscriptOnly"):
        return ""
    msg = record.get("message")
    if not isinstance(msg, dict) or msg.get("role") != "user":
        return ""
    content = msg.get("content")
    if isinstance(content, list) and any(
            isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
        return ""
    if record.get("toolUseResult"):
        return ""
    origin = record.get("origin")
    origin_kind = origin.get("kind") if isinstance(origin, dict) else None
    turn_origin = record.get("turnOrigin")
    prompt_source = record.get("promptSource")
    if origin_kind == "human" or turn_origin == "human":
        return content_text(content)
    if prompt_source in ("typed", "paste", "voice"):
        return content_text(content)
    if (origin_kind and origin_kind != "human") or (
            turn_origin and turn_origin != "human") or prompt_source == "system":
        # peer / system / tool 等注入消息不是人类输入
        return ""
    # 老格式没有元数据：仅接受纯字符串内容
    if origin_kind is None and turn_origin is None and prompt_source is None:
        return content_text(content) if isinstance(content, str) else ""
    return ""


def clean_title(text: str, limit: int = 60) -> str:
    text = COMMAND_TAG_RE.sub(" ", text or "")
    text = ANY_COMMAND_TAG_RE.sub(" ", text)
    text = re.sub(r"^\s*/[A-Za-z0-9_-]+", "", text)
    low = text.strip().lower()
    # 续接摘要 / 系统提示不是用户真实意图，不作为标题
    if (low.startswith("this session is being continued")
            or low.startswith("this is a continuation")
            or low.startswith("caveat:")):
        return ""
    return truncate(text, limit)


def first_user_title(path: str) -> str:
    """partial 文件可能没解析到早期消息：从头扫一小段，取第一条真实用户输入。"""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for _ in range(3000):
                line = fh.readline()
                if not line:
                    break
                if len(line) > 1_000_000:
                    continue
                try:
                    rec = json.loads(line)
                except (json.JSONDecodeError, TypeError):
                    continue
                if rec.get("type") != "user":
                    continue
                title = clean_title(human_text(rec), 60)
                if title:
                    return redact_secrets(title)
    except OSError:
        return ""
    return ""


def load_history_titles(claude_dir: str) -> Dict[str, str]:
    """history.jsonl 里按 sessionId 取最早一条真实输入，作为会话标题兜底。"""
    path = os.path.join(claude_dir, "history.jsonl")
    best: Dict[str, Tuple[int, str]] = {}
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                except (json.JSONDecodeError, TypeError):
                    continue
                sid = str(rec.get("sessionId") or "")
                display = str(rec.get("display") or "").strip()
                if not sid or not display or display.startswith("/"):
                    continue
                title = clean_title(display, 60)
                if not title:
                    continue
                ts = int(rec.get("timestamp") or 0)
                if sid not in best or ts < best[sid][0]:
                    best[sid] = (ts, title)
    except OSError:
        return {}
    return {sid: item[1] for sid, item in best.items()}


def usage_tuple(msg: Dict[str, Any]) -> Tuple[int, int, int, int]:
    usage = msg.get("usage")
    if not isinstance(usage, dict):
        usage = {}
    prompt = int(usage.get("input_tokens") or 0)
    output = int(usage.get("output_tokens") or 0)
    cache_read = int(usage.get("cache_read_input_tokens") or 0)
    cache_create = int(usage.get("cache_creation_input_tokens") or 0)
    if not cache_create:
        cache_create = (int(usage.get("claude_cache_creation_5_m_tokens") or 0)
                        + int(usage.get("claude_cache_creation_1_h_tokens") or 0))
    return prompt, output, cache_read, cache_create


def new_agg(slug: str) -> Dict[str, Any]:
    return {
        "slug": slug,
        "sessionId": "",
        "title": "",
        "aiTitle": "",
        "turns": 0,
        "byid": {},
        "model": "",
        "lastText": "",
        "lastRole": "",
        "firstAt": "",
        "lastAt": "",
        "cwd": "",
        "branch": "",
        "recent": [],
        "costUsd": 0.0,
        # TAPE2 只存 tool_use 的 name+时间（分钟），不存参数/正文
        "toolEvents": [],
        "toolSkipped": 0,
    }


def apply_record(agg: Dict[str, Any], record: Dict[str, Any],
                 recent_limit: int) -> None:
    rtype = record.get("type")
    sid = record.get("sessionId") or record.get("session_id")
    if sid and not agg["sessionId"]:
        agg["sessionId"] = str(sid)

    ts = parse_timestamp(record.get("timestamp"))
    at = iso_local(ts) if ts else ""

    if rtype == "ai-title":
        title = str(record.get("aiTitle") or "").strip()
        if title:
            agg["aiTitle"] = redact_secrets(title)
        return

    if rtype == "cost-state":
        cost = record.get("totalCostUSD")
        if isinstance(cost, (int, float)):
            agg["costUsd"] = round(float(cost), 6)
        return

    if rtype not in ("user", "assistant"):
        return

    cwd = record.get("cwd")
    if cwd:
        agg["cwd"] = str(cwd)
    branch = record.get("gitBranch")
    if branch:
        agg["branch"] = str(branch)
    if at:
        if not agg["firstAt"] or at < agg["firstAt"]:
            agg["firstAt"] = at
        if not agg["lastAt"] or at > agg["lastAt"]:
            agg["lastAt"] = at

    msg = record.get("message")
    if not isinstance(msg, dict):
        return

    # TAPE2：只取 tool_use 的 name + timestamp，绝不读取 input/正文。
    content = msg.get("content")
    if rtype == "assistant" and isinstance(content, list):
        for block in content:
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            if ts is None:
                agg["toolSkipped"] = int(agg.get("toolSkipped") or 0) + 1
                continue
            events = agg.setdefault("toolEvents", [])
            events.append([sanitize_tool_name(block.get("name")),
                           int(ts.timestamp() // 60)])

    if rtype == "user":
        text = human_text(record)
        if not text:
            return
        title = clean_title(text, 60)
        if title and not agg["title"]:
            agg["title"] = redact_secrets(title)
        text_short = truncate(text, 200)
        if text_short:
            agg["lastText"] = redact_secrets(truncate(text, 160))
            agg["lastRole"] = "user"
            agg["recent"].append({"role": "user",
                                  "text": redact_secrets(text_short), "at": at})
            agg["recent"] = agg["recent"][-recent_limit:]
        return

    # assistant
    msg_id = str(msg.get("id") or record.get("uuid") or "")
    if msg_id:
        agg["byid"][short_id(msg_id)] = list(usage_tuple(msg))
        agg["turns"] = len(agg["byid"])
    model = msg.get("model") or record.get("model")
    if model:
        agg["model"] = str(model)
    text = content_text(msg.get("content"))
    if text.strip():
        agg["lastText"] = redact_secrets(truncate(text, 160))
        agg["lastRole"] = "assistant"
        agg["recent"].append({"role": "assistant",
                              "text": redact_secrets(truncate(text, 200)), "at": at})
        agg["recent"] = agg["recent"][-recent_limit:]


def iter_complete_lines(path: str, start: int, end: int, at_line_start: bool
                        ) -> Tuple[List[str], int]:
    """读取 [start, end) 的完整行，返回 (lines, new_offset)。"""
    try:
        with open(path, "rb") as fh:
            fh.seek(start)
            raw = fh.read(max(0, end - start))
    except OSError:
        return [], start
    if at_line_start and start > 0:
        idx = raw.find(b"\n")
        if idx < 0:
            return [], start
        raw = raw[idx + 1:]
        start += idx + 1
    last_nl = raw.rfind(b"\n")
    if last_nl < 0:
        return [], start
    chunk = raw[:last_nl + 1]
    new_offset = start + len(chunk)
    text = chunk.decode("utf-8", errors="replace")
    return text.splitlines(), new_offset


def parse_transcript(path: str, stat: os.stat_result, cache_entry: Optional[Dict[str, Any]],
                     recent_limit: int) -> Dict[str, Any]:
    slug = os.path.basename(os.path.dirname(path))
    size = int(stat.st_size)
    mtime = float(stat.st_mtime)

    skip_first_line = False
    if isinstance(cache_entry, dict) and isinstance(cache_entry.get("agg"), dict):
        agg = cache_entry["agg"]
        offset = int(cache_entry.get("offset") or 0)
        partial = bool(cache_entry.get("partial"))
        if (cache_entry.get("size") == size
                and cache_entry.get("mtime") == mtime):
            return {"agg": agg, "size": size, "mtime": mtime,
                    "offset": offset, "partial": partial, "dirty": False}
        if size < offset:
            # 文件变短：重置
            agg = new_agg(slug)
            offset = 0
            partial = False
        elif size == cache_entry.get("size"):
            # 大小不变但 mtime 变了：视为原地重写，重置
            agg = new_agg(slug)
            offset = 0
            partial = False
    else:
        agg = new_agg(slug)
        offset = 0
        partial = False

    if offset == 0 and size > MAX_TRANSCRIPT_BYTES:
        offset = size - MAX_TRANSCRIPT_BYTES
        partial = True
        skip_first_line = True  # 从文件中间开始，丢弃半行

    lines, new_offset = iter_complete_lines(path, offset, size, skip_first_line)
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict):
            apply_record(agg, record, recent_limit)

    # 极端情况下（文件末尾无换行）offset 不前进，保证下次能重读该行
    return {"agg": agg, "size": size, "mtime": mtime,
            "offset": new_offset, "partial": partial, "dirty": True}


def project_label(agg: Dict[str, Any]) -> str:
    cwd = str(agg.get("cwd") or "")
    slug = str(agg.get("slug") or "")
    if "Desktop-" in slug:
        return slug.split("Desktop-", 1)[1] or os.path.basename(cwd)
    if cwd:
        return os.path.basename(cwd.rstrip("/")) or cwd
    return slug.lstrip("-") or "unknown"


def collect_sessions(config: Dict[str, Any], now: datetime,
                     agents: List[Dict[str, Any]]
                     ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    scan = config["scan"]
    sess_cfg = config["session"]
    claude_dir = expand(scan.get("claude_dir") or "~/.claude")
    projects_dir = os.path.join(claude_dir, "projects")
    history_titles = load_history_titles(claude_dir)
    max_sessions = int(sess_cfg.get("max_sessions") or 80)
    recent_limit = int(sess_cfg.get("recent_messages") or 5)
    active_seconds = int(sess_cfg.get("active_minutes") or 10) * 60

    files: List[Tuple[float, str, os.stat_result]] = []
    try:
        project_dirs = sorted(os.listdir(projects_dir))
    except OSError:
        project_dirs = []
    for project in project_dirs:
        pdir = os.path.join(projects_dir, project)
        if not os.path.isdir(pdir):
            continue
        try:
            names = os.listdir(pdir)
        except OSError:
            continue
        for fname in names:
            if not fname.endswith(".jsonl"):
                continue
            path = os.path.join(pdir, fname)
            try:
                st = os.stat(path)
            except OSError:
                continue
            if not os.path.isfile(path):
                continue
            files.append((st.st_mtime, path, st))
    files.sort(key=lambda x: (-x[0], x[1]))
    files = files[:max_sessions]

    cache_raw = read_json(CACHE_PATH, {}) or {}
    if not isinstance(cache_raw, dict) or cache_raw.get("version") != CACHE_VERSION:
        cache_raw = {"version": CACHE_VERSION, "files": {}}
    old_files = cache_raw.get("files") if isinstance(cache_raw.get("files"), dict) else {}

    sessions: List[Dict[str, Any]] = []
    new_cache_files: Dict[str, Any] = {}
    parsed_count = 0
    reused_count = 0
    for _mtime, path, st in files:
        entry = old_files.get(path)
        parsed = parse_transcript(path, st, entry, recent_limit)
        if parsed.get("dirty"):
            parsed_count += 1
        else:
            reused_count += 1
        new_cache_files[path] = {
            "size": parsed["size"],
            "mtime": parsed["mtime"],
            "offset": parsed["offset"],
            "partial": parsed["partial"],
            "agg": parsed["agg"],
        }
        agg = parsed["agg"]
        if not agg.get("lastAt") and not agg.get("title") and not agg.get("byid"):
            continue
        p_in = p_out = p_cr = p_cc = 0
        for vals in agg.get("byid", {}).values():
            try:
                p_in += int(vals[0]); p_out += int(vals[1])
                p_cr += int(vals[2]); p_cc += int(vals[3])
            except (TypeError, ValueError, IndexError):
                continue
        last_dt = parse_timestamp(agg.get("lastAt"))
        active = bool(last_dt and (now - last_dt).total_seconds() < active_seconds)
        session_id = str(agg.get("sessionId") or os.path.basename(path)[:-6])
        recent = list(agg.get("recent") or [])[-recent_limit:]
        recent = [{"role": m.get("role", ""),
                   "text": redact_secrets(str(m.get("text") or "")),
                   "at": m.get("at", "")} for m in recent if isinstance(m, dict)]
        title = str(agg.get("title") or history_titles.get(session_id) or "")
        if not title:
            title = first_user_title(path)
        if not title:
            title = str(agg.get("aiTitle") or ("会话 " + session_id[:8]))
        sessions.append({
            "id": session_id,
            "project": project_label(agg),
            "title": redact_secrets(title),
            "lastText": redact_secrets(str(agg.get("lastText") or "")),
            "lastRole": str(agg.get("lastRole") or ""),
            "turns": int(agg.get("turns") or 0),
            "inputTokens": p_in,
            "outputTokens": p_out,
            "cacheReadTokens": p_cr,
            "cacheCreateTokens": p_cc,
            "tokens": p_in + p_out + p_cr + p_cc,
            "costUsd": round(float(agg.get("costUsd") or 0), 6),
            "model": str(agg.get("model") or ""),
            "lastAt": str(agg.get("lastAt") or ""),
            "startAt": str(agg.get("firstAt") or ""),
            "active": active,
            "branch": str(agg.get("branch") or ""),
            "cwd": str(agg.get("cwd") or ""),
            "file": path,
            "partial": bool(parsed["partial"]),
            "recent": recent,
            # 内部字段：TAPE2 用，返回前剥离，不进 payload
            "_toolEvents": list(agg.get("toolEvents") or []),
            "_toolSkipped": int(agg.get("toolSkipped") or 0),
        })

    # 同一 sessionId 以最新 transcript 为准
    deduped: Dict[str, Dict[str, Any]] = {}
    for item in sessions:
        prev = deduped.get(item["id"])
        if not prev or item["lastAt"] > prev["lastAt"]:
            deduped[item["id"]] = item
    sessions = list(deduped.values())
    sessions.sort(key=lambda s: (s["lastAt"], s["id"]), reverse=True)
    sessions = sessions[:max_sessions]

    tool_stats: Dict[str, Dict[str, Any]] = {}
    for item in sessions:
        tool_stats[item["id"]] = {
            "events": item.pop("_toolEvents", []),
            "skipped": int(item.pop("_toolSkipped", 0) or 0),
            "model": item.get("model") or "",
        }

    new_cache = {"version": CACHE_VERSION, "files": new_cache_files}
    stats = {
        "scanned_files": len(files),
        "parsed_files": parsed_count,
        "reused_files": reused_count,
        "cache": new_cache,
        "tool_stats": tool_stats,
    }
    return sessions, stats


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------

def git_run(path: str, args: List[str]) -> Optional[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", path] + args,
            capture_output=True, text=True, timeout=GIT_TIMEOUT,
            errors="replace",
        )
    except (subprocess.TimeoutExpired, OSError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout


def find_git_dirs(root: str) -> List[str]:
    found: List[str] = []

    def has_git(p: str) -> bool:
        return os.path.isdir(os.path.join(p, ".git")) or os.path.isfile(os.path.join(p, ".git"))

    if not os.path.isdir(root):
        return found
    if has_git(root):
        found.append(root)
    try:
        level1 = sorted(os.listdir(root))
    except OSError:
        return found
    for name in level1:
        if name in SKIP_DIRS or name.startswith(".") or BACKUP_DIR_RE.search(name):
            continue
        p1 = os.path.join(root, name)
        if not os.path.isdir(p1):
            continue
        if has_git(p1):
            found.append(p1)
            continue
        try:
            level2 = sorted(os.listdir(p1))
        except OSError:
            continue
        for sub in level2:
            if sub in SKIP_DIRS or sub.startswith(".") or BACKUP_DIR_RE.search(sub):
                continue
            p2 = os.path.join(p1, sub)
            if os.path.isdir(p2) and has_git(p2):
                found.append(p2)
    return found


def scan_tree(path: str) -> Tuple[int, float]:
    md_count = 0
    last_mtime = 0.0
    for dirpath, dirnames, filenames in os.walk(path):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".git")]
        for fname in filenames:
            try:
                st = os.stat(os.path.join(dirpath, fname))
            except OSError:
                continue
            if st.st_mtime > last_mtime:
                last_mtime = st.st_mtime
            if fname.lower().endswith(".md"):
                md_count += 1
    return md_count, last_mtime


def collect_projects(config: Dict[str, Any]) -> List[Dict[str, Any]]:
    root = expand(config["scan"].get("projects_root") or "~/Projects")
    projects: List[Dict[str, Any]] = []
    seen = set()
    for path in find_git_dirs(root):
        real = os.path.realpath(path)
        if real in seen:
            continue
        seen.add(real)
        branch = (git_run(path, ["rev-parse", "--abbrev-ref", "HEAD"]) or "").strip()
        commit_line = git_run(path, ["log", "-1", "--format=%s%x00%cI"]) or ""
        last_commit = ""
        last_commit_at = ""
        if "\x00" in commit_line:
            subject, cdate = commit_line.rstrip("\n").split("\x00", 1)
            last_commit = subject.strip()
            last_commit_at = iso_local(parse_timestamp(cdate)) if parse_timestamp(cdate) else ""
        dirty_out = git_run(path, ["status", "--porcelain"]) or ""
        dirty = len([ln for ln in dirty_out.splitlines() if ln.strip()])
        md_count, last_mtime = scan_tree(path)
        rel = os.path.relpath(path, root)
        projects.append({
            "name": os.path.basename(path.rstrip("/")),
            "rel": rel,
            "parent": rel.split(os.sep)[0] if os.sep in rel else "",
            "path": path,
            "branch": branch or "HEAD",
            "lastCommit": redact_secrets(last_commit),
            "lastCommitAt": last_commit_at,
            "dirty": dirty,
            "mdCount": md_count,
            "lastModified": iso_local(datetime.fromtimestamp(last_mtime).astimezone())
            if last_mtime else "",
        })
    projects.sort(key=lambda p: (p["lastModified"], p["rel"]), reverse=True)
    return projects


# ---------------------------------------------------------------------------
# Knowledge
# ---------------------------------------------------------------------------

FRONTMATTER_DESC_RE = re.compile(r"^description:\s*(.+)$", re.M)


def strip_frontmatter(text: str) -> Tuple[str, str]:
    """返回 (正文, frontmatter 文本)。"""
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            fm = text[3:end]
            body_start = text.find("\n", end + 4)
            body = text[body_start + 1:] if body_start != -1 else ""
            return body, fm
    return text, ""


def markdown_plain(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[`*_>#]", "", text)
    return re.sub(r"\s+", " ", text).strip()


def parse_markdown(path: str) -> Tuple[str, str]:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read(200000)
    except OSError:
        return "", ""
    body, fm = strip_frontmatter(text)
    title = ""
    for line in body.splitlines():
        m = re.match(r"^\s*#\s+(.+?)\s*#*\s*$", line)
        if m:
            title = markdown_plain(m.group(1))
            break
    if not title:
        title = os.path.splitext(os.path.basename(path))[0]
    excerpt = ""
    para: List[str] = []
    in_code = False
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code = not in_code
            if para:
                break
            continue
        if in_code:
            continue
        if not stripped:
            if para:
                break
            continue
        if stripped.startswith("#") or stripped.startswith("|") or stripped.startswith("---"):
            if para:
                break
            continue
        para.append(stripped)
        if sum(len(x) for x in para) > 160:
            break
    if para:
        excerpt = markdown_plain(" ".join(para))
    if not excerpt and fm:
        m = FRONTMATTER_DESC_RE.search(fm)
        if m:
            excerpt = markdown_plain(m.group(1))
    return title, truncate(excerpt, 120)


def knowledge_tag(root: str) -> str:
    name = os.path.basename(root.rstrip("/"))
    if name in ("memory", "research", "doc"):
        return name
    return "其他"


def collect_knowledge(config: Dict[str, Any]) -> Dict[str, Any]:
    roots: List[str] = []
    for pattern in config["scan"].get("knowledge_roots") or []:
        pat = os.path.expanduser(os.path.expandvars(str(pattern)))
        matches = globmod.glob(pat)
        if not matches and os.path.isdir(pat):
            matches = [pat]
        for m in sorted(matches):
            if os.path.isdir(m):
                real = os.path.realpath(m)
                if real not in [os.path.realpath(r) for r in roots]:
                    roots.append(m)

    home = os.path.expanduser("~")
    items: List[Dict[str, Any]] = []
    seen_files = set()
    for root in roots:
        tag = knowledge_tag(root)
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames
                                 if d not in SKIP_DIRS and not d.startswith("."))
            for fname in sorted(filenames):
                if not fname.lower().endswith(".md"):
                    continue
                path = os.path.join(dirpath, fname)
                real = os.path.realpath(path)
                if real in seen_files:
                    continue
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                seen_files.add(real)
                title, excerpt = parse_markdown(path)
                if path.startswith(home + os.sep):
                    rel = "~/" + os.path.relpath(path, home)
                else:
                    rel = path
                items.append({
                    "title": redact_secrets(title),
                    "path": path,
                    "rel": rel,
                    "size": int(st.st_size),
                    "mtime": iso_local(datetime.fromtimestamp(st.st_mtime).astimezone()),
                    "tags": [tag],
                    "excerpt": redact_secrets(excerpt),
                    "_mtime": st.st_mtime,
                })
    items.sort(key=lambda x: (-x["_mtime"], x["path"]))
    items = items[:MAX_KNOWLEDGE]
    tag_counts: Dict[str, int] = {}
    for item in items:
        item.pop("_mtime", None)
        for tag in item["tags"]:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    tags = [{"name": k, "count": v} for k, v in
            sorted(tag_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
    return {"count": len(items), "tags": tags, "items": items}


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------

def build_payload(config: Dict[str, Any], oneapi: Dict[str, Any],
                  agents: List[Dict[str, Any]], sessions: List[Dict[str, Any]],
                  projects: List[Dict[str, Any]], knowledge: Dict[str, Any],
                  now: datetime) -> Dict[str, Any]:
    token = str(config["oneapi"].get("access_token") or "")
    cookie = str(config["oneapi"].get("cookie") or "")
    scan = config["scan"]
    demo = oneapi.get("source") == "demo"
    return {
        "generatedAt": iso_local(now),
        "config": {
            "oneapiConfigured": bool(token or cookie),
            "oneapiMode": "cookie" if cookie else ("bearer" if token else "none"),
            "demo": demo,
            "projectsRoot": str(scan.get("projects_root") or ""),
            "knowledgeRoots": [str(x) for x in (scan.get("knowledge_roots") or [])],
            "claudeDir": str(scan.get("claude_dir") or ""),
            "tokenMask": mask_token(token) if token else "",
        },
        "oneapi": oneapi,
        "agents": agents,
        "sessions": sessions,
        "projects": projects,
        "knowledge": knowledge,
    }


def write_output(payload: Dict[str, Any]) -> int:
    os.makedirs(DATA_DIR, exist_ok=True)
    body = json.dumps(payload, ensure_ascii=False, indent=2)
    content = "window.WB_DATA = " + body + ";\n"
    tmp = OUTPUT_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(content)
    os.replace(tmp, OUTPUT_PATH)
    return len(content.encode("utf-8"))


def collect_ops_docs(payload: Dict[str, Any], config: Dict[str, Any],
                     now: datetime) -> Optional[Tuple[Dict[str, Any], Dict[str, Any]]]:
    """计算 alerts/health；评估器缺失时返回 None。config 只传最小切片，不带凭据。"""
    if evaluate_ops is None or read_previous_alerts is None:
        return None
    alerts_cfg = config.get("alerts") if isinstance(config.get("alerts"), dict) else {}
    # 刷新间隔 → 评估器按 stale = 2 × refresh_interval_minutes 推导过期阈值。
    # 注：float() 后 int() 是截断（0.9 → 0 → 被 max 拉成 1 分钟），不是四舍五入。
    try:
        refresh_minutes = max(1, int(float(config.get("refresh_interval_minutes") or 5)))
    except (TypeError, ValueError):
        refresh_minutes = 5
    # previous 必须在覆盖 alerts.json 之前读取，isNew/count/firstSeen 才连续。
    previous = read_previous_alerts(os.path.join(DATA_DIR, "alerts.json"))
    return evaluate_ops(payload, {
        "alerts": alerts_cfg,
        "refresh_interval_minutes": refresh_minutes,
    }, now, previous)


def write_ops_docs(ops_docs: Optional[Tuple[Dict[str, Any], Dict[str, Any]]]) -> None:
    """两份 JSON 各自原子写；任一失败只写 stderr，不影响主产物。"""
    if not ops_docs:
        return
    try:
        alerts_doc, health_doc = ops_docs
    except Exception:
        return
    for name, doc in (("alerts.json", alerts_doc), ("health.json", health_doc)):
        try:
            write_json_atomic(os.path.join(DATA_DIR, name), doc)
        except Exception as exc:
            sys.stderr.write(f"[collect] {name} 写入失败: {safe_error(exc)}\n")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="AI 工作台数据采集器")
    parser.add_argument("--config", default=DEFAULT_CONFIG_PATH, help="config.json 路径")
    parser.add_argument("--offline", action="store_true", help="强制 demo，不访问网络")
    parser.add_argument("--json-summary", action="store_true", help="以 JSON 打印摘要")
    args = parser.parse_args(argv)

    started = time.perf_counter()
    config = load_config(args.config)
    if args.offline:
        config["demo"] = True
    now = now_local()
    timings: Dict[str, float] = {}

    t0 = time.perf_counter()
    try:
        oneapi = collect_oneapi(config, now)
    except Exception as exc:  # 兜底，理论不会走到
        oneapi = finish_demo({
            "configured": bool(config["oneapi"].get("access_token") or config["oneapi"].get("cookie")),
            "baseUrl": config["oneapi"].get("base_url") or "",
            "flavor": "one-api", "version": "", "systemName": "",
            "source": "demo", "mode": "none", "needsConnect": False,
            "error": safe_error(exc), "quotaPerUnit": QUOTA_PER_UNIT,
            "tokenMask": mask_token(config["oneapi"].get("access_token") or ""),
            "summary": {}, "series": [], "byModel": [], "byChannel": [],
            "byUser": [], "recent": [],
        }, now)
    timings["oneapi"] = time.perf_counter() - t0

    t0 = time.perf_counter()
    try:
        agents = collect_agents(expand(config["scan"].get("claude_dir") or "~/.claude"))
    except Exception:
        agents = []
    timings["agents"] = time.perf_counter() - t0

    t0 = time.perf_counter()
    try:
        sessions, sess_stats = collect_sessions(config, now, agents)
    except Exception as exc:
        sessions = []
        sess_stats = {"scanned_files": 0, "parsed_files": 0, "reused_files": 0}
        sys.stderr.write(f"[collect] sessions 采集失败: {safe_error(exc)}\n")
    try:
        if sess_stats.get("cache"):
            write_json_atomic(CACHE_PATH, sess_stats["cache"])
    except Exception as exc:
        # 缓存写失败不影响本次会话数据输出
        sys.stderr.write(f"[collect] 缓存写入失败: {safe_error(exc)}\n")
    timings["sessions"] = time.perf_counter() - t0

    t0 = time.perf_counter()
    try:
        projects = collect_projects(config)
    except Exception:
        projects = []
    timings["projects"] = time.perf_counter() - t0

    # X-RAY 派生：会话成本 → 项目归因（只读现有字段，不新增请求）
    try:
        attach_session_costs(sessions, oneapi.get("byModel") or [])
        attach_project_costs(projects, sessions)
    except Exception as exc:
        sys.stderr.write(f"[collect] xray 派生失败: {safe_error(exc)}\n")

    t0 = time.perf_counter()
    try:
        knowledge = collect_knowledge(config)
    except Exception:
        knowledge = {"count": 0, "tags": [], "items": []}
    timings["knowledge"] = time.perf_counter() - t0

    payload = build_payload(config, oneapi, agents, sessions, projects,
                            knowledge, now)

    # P0 告警/健康：先算（含读旧 alerts），把同一对象挂到 payload 再单写主产物。
    ops_docs = None
    if evaluate_ops is None:
        sys.stderr.write("[collect] ops_health 未加载，跳过 alerts/health: {}\n".format(OPS_IMPORT_ERROR))
    else:
        try:
            ops_docs = collect_ops_docs(payload, config, now)
            if ops_docs:
                payload["ops"] = {"alerts": ops_docs[0], "health": ops_docs[1]}
        except Exception as exc:
            sys.stderr.write(f"[collect] ops 评估失败: {safe_error(exc)}\n")

    # TAPE v1：依赖 recent + projects + 告警，挂在 oneapi 上后再单写主产物。
    try:
        attach_tape(oneapi, projects, ops_docs, now)
    except Exception as exc:
        sys.stderr.write(f"[collect] tape 派生失败: {safe_error(exc)}\n")

    # TAPE2：Agent 工具泳道（只读本地 JSONL 解析产物，不新增请求）
    try:
        attach_tape_agents(oneapi, sess_stats.get("tool_stats") or {}, agents, now)
    except Exception as exc:
        sys.stderr.write(f"[collect] tape agents 派生失败: {safe_error(exc)}\n")

    size = write_output(payload)
    write_ops_docs(ops_docs)
    total = time.perf_counter() - started

    if args.json_summary:
        print(json.dumps({
            "oneapi_source": oneapi.get("source"),
            "oneapi_mode": oneapi.get("mode"),
            "oneapi_error": oneapi.get("error", ""),
            "agents": len(agents),
            "sessions": len(sessions),
            "projects": len(projects),
            "knowledge": knowledge.get("count", 0),
            "scanned_files": sess_stats.get("scanned_files", 0),
            "parsed_files": sess_stats.get("parsed_files", 0),
            "reused_files": sess_stats.get("reused_files", 0),
            "bytes": size,
            "elapsed_ms": int(total * 1000),
            "timings_ms": {k: int(v * 1000) for k, v in timings.items()},
        }, ensure_ascii=False))
    else:
        print(
            "oneapi={src}({err}) {oa:.2f}s | agents={ag} {ag_t:.2f}s | "
            "sessions={se}(scan {sf}/parse {pf}/reuse {rf}) {se_t:.2f}s | "
            "projects={pr} {pr_t:.2f}s | knowledge={kn} {kn_t:.2f}s | "
            "total {total:.2f}s | {size} bytes".format(
                src=oneapi.get("source"),
                err=(oneapi.get("error") or "ok")[:80],
                oa=timings["oneapi"],
                ag=len(agents), ag_t=timings["agents"],
                se=len(sessions), sf=sess_stats.get("scanned_files", 0),
                pf=sess_stats.get("parsed_files", 0),
                rf=sess_stats.get("reused_files", 0), se_t=timings["sessions"],
                pr=len(projects), pr_t=timings["projects"],
                kn=knowledge.get("count", 0), kn_t=timings["knowledge"],
                total=total, size=size,
            )
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
