/* ============================================================
   AI 工作台 · 核心运行时（重构版）
   精简外壳：数据归一化 / store / fmt / util / toast /
   右侧抽屉 / ⌘K 命令面板 / 打开路径 / 启动
   经典脚本，无外部依赖，可直接 file:// 运行。
   ============================================================ */
(function (global) {
  'use strict';

  var document = global.document;
  var WB = global.WB || (global.WB = {});
  var PREFIX = 'wb:';
  var GROUP_ORDER = ['快捷入口', '会话', '项目', '知识', '操作'];
  var APP_NAME = 'AI 工作台';

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  /* ============================================================
     1. store —— localStorage 前缀 wb:，JSON 序列化，异常降级
     ============================================================ */
  WB.store = {
    get: function (key, fallback) {
      try {
        var raw = global.localStorage.getItem(PREFIX + key);
        if (raw === null || raw === undefined) return fallback;
        return JSON.parse(raw);
      } catch (err) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        global.localStorage.setItem(PREFIX + key, JSON.stringify(value));
        return true;
      } catch (err) {
        return false;
      }
    },
    remove: function (key) {
      try {
        global.localStorage.removeItem(PREFIX + key);
        return true;
      } catch (err) {
        return false;
      }
    }
  };

  var store = WB.store;

  /* ============================================================
     2. fmt / util
     ============================================================ */
  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function toDate(value) {
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') {
      var fromNum = new Date(value);
      return isNaN(fromNum.getTime()) ? null : fromNum;
    }
    if (typeof value !== 'string' || !value) return null;
    var d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  WB.fmt = {
    date: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate());
    },
    time: function (value) {
      var d = value instanceof Date ? value : toDate(value);
      if (!d) return '—';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    /** ISO → 11-28 11:44 */
    stamp: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    bytes: function (n) {
      n = Number(n);
      if (!isFinite(n) || n < 0) return '—';
      if (n < 1024) return n + ' B';
      var units = ['KB', 'MB', 'GB'];
      var i = -1;
      do {
        n = n / 1024;
        i++;
      } while (n >= 1024 && i < units.length - 1);
      var shown = n >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
      return shown + ' ' + units[i];
    },
    /** 大数字 → 9.8 万 / 1.2 亿 */
    count: function (n) {
      n = Number(n);
      if (!isFinite(n)) return '—';
      if (Math.abs(n) < 10000) return String(Math.round(n));
      if (Math.abs(n) < 1e8) {
        var wan = n / 10000;
        return (wan >= 100 ? Math.round(wan) : Math.round(wan * 10) / 10) + ' 万';
      }
      return Math.round(n / 1e7) / 10 + ' 亿';
    },
    /** 金额：$1.19 / $0.42 */
    money: function (n) {
      n = Number(n);
      if (!isFinite(n)) return '—';
      if (n === 0) return '¥0';
      if (n < 0.01) return '¥' + n.toFixed(4);
      if (n >= 1000) return '¥' + n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
      return '¥' + n.toFixed(2);
    },
    /** Token：98315 → 98.3k；2509122 → 2.51M */
    tokens: function (n) {
      n = Number(n);
      if (!isFinite(n)) return '—';
      if (n < 1000) return String(Math.round(n));
      if (n < 1e6) return (Math.round(n / 100) / 10) + 'k';
      return (Math.round(n / 1e4) / 100) + 'M';
    },
    rel: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      var diff = Date.now() - d.getTime();
      if (diff < 0) return WB.fmt.date(value);
      var minutes = Math.floor(diff / 60000);
      if (minutes < 1) return '刚刚';
      if (minutes < 60) return minutes + ' 分钟前';
      var hours = Math.floor(minutes / 60);
      if (hours < 24) return hours + ' 小时前';
      var days = Math.floor(hours / 24);
      if (days < 7) return days + ' 天前';
      return WB.fmt.date(value);
    }
  };

  /** 统一路径打码：末两级 + 内容级替换 Users/<name>（含 slug 化目录名） */
  function shortPath(path) {
    var p = String(path === null || path === undefined ? '' : path)
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
    if (!p) return '';
    /* slug 化 home：-Users-<name>- / -home-<name>- */
    p = p.replace(/-Users-[^\/\-]+(?=[\/\-]|$)/g, '-Users-***');
    p = p.replace(/-home-[^\/\-]+(?=[\/\-]|$)/g, '-home-***');
    /* Windows / macOS / Linux home */
    p = p.replace(/([A-Za-z]:\/Users\/)[^\/]+/g, '$1***');
    p = p.replace(/(\/Users\/)[^\/]+/g, '$1***');
    p = p.replace(/(\/home\/)[^\/]+/g, '$1***');
    p = p.replace(/^\$HOME(?=\/|$)/, '~');
    var parts = p.split('/').filter(Boolean);
    return parts.length ? ('…/' + parts.slice(-2).join('/')) : '—';
  }

  /**
   * 展示文本唯一清洗入口。
   * - 去控制字符、剥 < >、trim
   * - 路径/家目录/slug 家目录 → shortPath 掩码
   * - 超长截断（默认 80）
   * - 空值回落 fallback（默认 ''）
   * 不改动作参数：run() 里的 path/cwd/url 一律用原始值。
   */
  function displayText(value, opts) {
    var o = (opts && typeof opts === 'object') ? opts : {};
    var limit = (typeof o.max === 'number' && isFinite(o.max) && o.max > 0) ? Math.floor(o.max) : 80;
    var fallback = (o.fallback == null) ? '' : String(o.fallback);
    var t = String(value === null || value === undefined ? '' : value)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/[<>]/g, '')
      .trim();
    if (!t) return fallback.slice(0, limit);
    var isUrl = /^(https?:|mailto:)/i.test(t);
    var n = t.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    if (/^(users|home)\//i.test(n)) n = '/' + n;
    if (/^[A-Za-z]:\/(users|home)\//i.test(n)) n = n.replace(/^[A-Za-z]:/, '');
    var homeLike = /(^|[\/\\_-])(users|home)([\/\\_-]|$)/i.test(n) || /^\$HOME(?=\/|$)/.test(n);
    if (isUrl) {
      if (!homeLike) return t.slice(0, limit);
      return '…/***';
    }
    t = n;
    var barePath = /[\/\\]/.test(t);
    if (homeLike || (o.path !== false && barePath)) {
      t = shortPath(t);
      t = t.replace(/^(?:…\/)?(users|home)\/[^\/]+(?:\/.*)?$/i, '…/***');
    }
    return t.slice(0, limit);
  }

  /** NEEDS-YOU：只消费 ops.alerts / agents，纯函数（不读 localStorage） */
  function ackKey(alert) {
    var fp = alert && alert.fingerprint;
    if (!fp) return null;   /* v2.1：缺 fingerprint 不可 ACK，禁止用 id 兜底 */
    return 'ack:' + String(alert && alert.id || '') + ':' + String(fp);
  }

  function needsYouState(data, now) {
    var d = isObject(data) ? data : {};
    var ops = isObject(d.ops) ? d.ops : null;
    if (!ops) return { unknown: true, alerts: [], stuck: [], noSignal: false };
    var alertsDoc = isObject(ops.alerts) ? ops.alerts : null;
    var alerts = (alertsDoc && Array.isArray(alertsDoc.alerts)) ? alertsDoc.alerts.filter(isObject) : [];
    var outAlerts = [];
    for (var i = 0; i < alerts.length; i++) {
      var a = alerts[i];
      outAlerts.push({
        id: a.id,
        severity: a.severity,
        title: a.title,
        detail: a.detail,
        fingerprint: a.fingerprint,
        lastSeen: a.lastSeen,
        action: a.action,
        key: ackKey(a)
      });
    }
    var agents = Array.isArray(d.agents) ? d.agents : [];
    var active = { busy: 1, active: 1, working: 1, waiting: 1 };
    var ts = (now === undefined || now === null) ? Date.now() : Number(now);
    if (!isFinite(ts)) ts = Date.now();
    var stuck = [];
    for (var j = 0; j < agents.length; j++) {
      var ag = agents[j];
      if (!isObject(ag)) continue;
      if (!active[String(ag.status || '').toLowerCase()]) continue;
      var raw = ag.updatedAt || ag.lastAt;
      if (!raw) continue;
      var dt = new Date(raw);
      if (isNaN(dt.getTime())) continue;
      var diff = ts - dt.getTime();
      if (diff < 6 * 3600 * 1000) continue;
      var sid = ag.sessionId || ag.id;
      stuck.push({
        agent: ag,
        hours: Math.round((diff / 3600000) * 10) / 10,
        updatedAt: raw,
        /* 缺 sessionId/id 时不生成可碰撞的 name key；DONE 不可用 */
        key: sid ? ('handled:' + String(sid) + ':' + String(raw)) : null
      });
    }
    /* 同名/同 key 冲突：两张卡 DONE 均不可用，避免一次隐藏两条 */
    var keyCount = {};
    var looseCount = {};
    for (var k = 0; k < stuck.length; k++) {
      var it = stuck[k];
      if (it.key) keyCount[it.key] = (keyCount[it.key] || 0) + 1;
      else {
        var loose = String((it.agent && it.agent.name) || '') + '|' + String(it.updatedAt || '');
        looseCount[loose] = (looseCount[loose] || 0) + 1;
      }
    }
    for (var c = 0; c < stuck.length; c++) {
      var entry = stuck[c];
      if (entry.key) entry.collision = keyCount[entry.key] > 1;
      else {
        var lk = String((entry.agent && entry.agent.name) || '') + '|' + String(entry.updatedAt || '');
        entry.collision = looseCount[lk] > 1;
      }
    }
    return { unknown: false, alerts: outAlerts, stuck: stuck, noSignal: !outAlerts.length && !stuck.length };
  }

  WB.util = {
    shortPath: shortPath,
    displayText: displayText,
    ackKey: ackKey,
    needsYouState: needsYouState,
    el: function (tag, cls, text) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    },
    escape: function (s) {
      return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    },
    debounce: function (fn, ms) {
      var timer = null;
      return function () {
        var self = this;
        var args = arguments;
        clearTimeout(timer);
        timer = setTimeout(function () {
          fn.apply(self, args);
        }, ms || 0);
      };
    },
    num: function (value, fallback) {
      var n = Number(value);
      return isFinite(n) ? n : (fallback || 0);
    },
    arr: function (value) {
      return Array.isArray(value) ? value : [];
    },
    svg: function (path, size) {
      var s = size || 16;
      return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
    }
  };

  var util = WB.util;

  /* ============================================================
     3. 数据 —— 容忍 WB_DATA 缺失 / 字段缺失
     ============================================================ */
  var FALLBACK_DATA = {
    generatedAt: '',
    config: {},
    oneapi: {
      configured: false, baseUrl: '', source: 'demo', error: '',
      quotaPerUnit: 500000,
      summary: { today: {}, d7: {}, d30: {} },
      series: [], byModel: [], byChannel: [], byUser: [], recent: []
    },
    agents: [],
    sessions: [],
    projects: [],
    knowledge: { count: 0, tags: [], items: [] },
    quickLinks: []
  };

  function normalizeOneapi(raw, config) {
    var src = isObject(raw) ? raw : {};
    var out = {};
    var summary = isObject(src.summary) ? src.summary : {};
    out.configured = src.configured === true;
    out.baseUrl = typeof src.baseUrl === 'string' ? src.baseUrl : '';
    out.flavor = typeof src.flavor === 'string' ? src.flavor : '';
    out.version = typeof src.version === 'string' ? src.version : '';
    out.systemName = typeof src.systemName === 'string' ? src.systemName : '';
    out.error = typeof src.error === 'string' ? src.error : '';
    out.tokenMask = typeof src.tokenMask === 'string' ? src.tokenMask : '';
    /* 日志覆盖口径：collect.py 在日志被截断时给出 */
    out.logTruncated = src.logTruncated === true;
    out.logCoverageHours = Number(src.logCoverageHours) > 0 ? Number(src.logCoverageHours) : 0;
    out.logOldestAt = typeof src.logOldestAt === 'string' ? src.logOldestAt : '';
    out.logEntries = Number(src.logEntries) > 0 ? Number(src.logEntries) : 0;
    out.logTodayComplete = typeof src.logTodayComplete === 'boolean' ? src.logTodayComplete : null;
    /* T-X2：xray 元信息透传给全页（便签直接读原始 data） */
    out.xray = isObject(src.xray) ? src.xray : null;
    /* T-T2：TAPE 数据透传（全页与便签共用同一份 oneapi.tape） */
    out.tape = isObject(src.tape) ? src.tape : null;
    out.quotaPerUnit = Number(src.quotaPerUnit) > 0 ? Number(src.quotaPerUnit) : 500000;
    out.summary = {
      today: isObject(summary.today) ? summary.today : {},
      d7: isObject(summary.d7) ? summary.d7 : {},
      d30: isObject(summary.d30) ? summary.d30 : {},
      billing: isObject(summary.billing) ? summary.billing : (isObject(src.billing) ? src.billing : {})
    };
    out.mode = typeof src.mode === 'string' ? src.mode : '';
    out.needsConnect = src.needsConnect === true;
    out.account = isObject(src.account) ? src.account : {};
    out.quotaInfo = isObject(src.quotaInfo) ? src.quotaInfo : {};
    out.detailAvailable = src.detailAvailable !== false;
    out.logCount = Number(src.logCount) || 0;
    out.series = util.arr(src.series);
    out.byModel = util.arr(src.byModel);
    out.byChannel = util.arr(src.byChannel);
    out.byUser = util.arr(src.byUser);
    out.recent = util.arr(src.recent);

    var source = typeof src.source === 'string' ? src.source.toLowerCase() : '';
    if (source === 'admin' || source === 'self' || source === 'demo' ||
        source === 'billing' || source === 'unavailable') {
      out.source = source;
    } else if (config && config.demo === true) {
      out.source = 'demo';
    } else if (out.configured) {
      out.source = 'self';
    } else {
      out.source = 'demo';
    }
    return out;
  }

  function normalizeData(raw) {
    var source = isObject(raw) ? raw : {};
    var data = {};
    var key;
    for (key in source) {
      if (hasOwn(source, key)) data[key] = source[key];
    }
    data.generatedAt = typeof source.generatedAt === 'string' ? source.generatedAt : '';
    data.config = isObject(source.config) ? source.config : {};
    data.oneapi = normalizeOneapi(source.oneapi, data.config);
    data.agents = util.arr(source.agents);
    data.sessions = util.arr(source.sessions);
    data.projects = util.arr(source.projects);
    var kn = isObject(source.knowledge) ? source.knowledge : {};
    data.knowledge = {
      count: typeof kn.count === 'number' ? kn.count : util.arr(kn.items).length,
      tags: util.arr(kn.tags),
      items: util.arr(kn.items)
    };
    data.quickLinks = util.arr(source.quickLinks);
    if (!data.quickLinks.length) data.quickLinks = deriveQuickLinks(data);
    data.reminders = util.arr(source.reminders);
    data.todos = util.arr(source.todos);
    return data;
  }

  /** config 缺失快捷入口时，按配置推导（OneAPI 后台 / Claude 目录 / 项目根 / 知识根） */
  function deriveQuickLinks(data) {
    var cfg = isObject(data.config) ? data.config : {};
    var out = [];
    var base = data.oneapi && data.oneapi.baseUrl;
    if (base) out.push({ id: 'oneapi', label: 'OneAPI 后台', target: base, kind: 'url' });
    if (cfg.claudeDir) out.push({ id: 'claude-dir', label: 'Claude 目录', target: String(cfg.claudeDir), kind: 'path' });
    if (cfg.projectsRoot) out.push({ id: 'projects-root', label: '项目根', target: String(cfg.projectsRoot), kind: 'path' });
    if (util.arr(cfg.knowledgeRoots).length) {
      out.push({ id: 'knowledge-root', label: '知识根', target: String(cfg.knowledgeRoots[0]), kind: 'path' });
    }
    return out;
  }

  WB.data = normalizeData(global.WB_DATA);
  WB.hasData = isObject(global.WB_DATA);

  /* ============================================================
     4. toast
     ============================================================ */
  var TOAST_TYPES = { info: 1, success: 1, warn: 1, error: 1 };

  function toastHost() {
    var host = document.getElementById('wb-toasts');
    if (!host) {
      host = util.el('div', 'wb-toasts');
      host.id = 'wb-toasts';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    return host;
  }

  WB.toast = function (text, type) {
    var kind = TOAST_TYPES[type] ? type : 'info';
    var host = toastHost();
    var node = util.el('div', 'wb-toast wb-toast--' + kind);
    node.appendChild(util.el('span', 'wb-toast__text', String(text === null || text === undefined ? '' : text)));
    host.appendChild(node);
    while (host.children.length > 4) host.removeChild(host.firstChild);
    setTimeout(function () {
      node.classList.add('is-out');
      setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 200);
    }, 2800);
    return node;
  };

  /* ============================================================
     5. 右侧抽屉
     ============================================================ */
  var drawerEl = null;
  var drawerParts = null;
  var drawerLastFocus = null;
  var drawerOpen = false;

  function ensureDrawer() {
    if (drawerEl) return;
    var root = document.getElementById('wb-drawer-root') || document.body;
    drawerEl = document.createElement('div');
    drawerEl.className = 'wb-drawer';
    drawerEl.id = 'wb-drawer';
    drawerEl.setAttribute('aria-hidden', 'true');
    drawerEl.innerHTML = [
      '<div class="wb-drawer__backdrop" data-drawer-close></div>',
      '<div class="wb-drawer__panel" role="dialog" aria-modal="true" aria-labelledby="wb-drawer-title">',
      '  <header class="wb-drawer__header">',
      '    <div class="wb-drawer__heading">',
      '      <div class="wb-drawer__title" id="wb-drawer-title"></div>',
      '      <div class="wb-drawer__subtitle"></div>',
      '    </div>',
      '    <button type="button" class="wb-drawer__close" data-drawer-close aria-label="关闭抽屉">',
      util.svg('<path d="M6 6l12 12M18 6 6 18"/>', 15),
      '    </button>',
      '  </header>',
      '  <div class="wb-drawer__body"></div>',
      '  <div class="wb-drawer__footer"></div>',
      '</div>'
    ].join('');
    root.appendChild(drawerEl);

    drawerParts = {
      panel: drawerEl.querySelector('.wb-drawer__panel'),
      title: drawerEl.querySelector('.wb-drawer__title'),
      subtitle: drawerEl.querySelector('.wb-drawer__subtitle'),
      body: drawerEl.querySelector('.wb-drawer__body'),
      footer: drawerEl.querySelector('.wb-drawer__footer'),
      close: drawerEl.querySelector('.wb-drawer__close')
    };

    drawerEl.addEventListener('click', function (event) {
      if (event.target.closest('[data-drawer-close]')) {
        closeDrawer();
        return;
      }
      var action = event.target.closest('[data-drawer-action]');
      if (action && typeof action._run === 'function') action._run();
    });
  }

  function closeDrawer() {
    if (!drawerOpen || !drawerEl) return;
    drawerOpen = false;
    drawerEl.classList.remove('is-open');
    drawerEl.setAttribute('aria-hidden', 'true');
    document.documentElement.classList.remove('wb-drawer-open');
    var target = drawerLastFocus;
    drawerLastFocus = null;
    if (target && typeof target.focus === 'function') {
      try { target.focus(); } catch (err) { /* ignore */ }
    }
  }

  WB.drawer = {
    /**
     * open({ title, subtitle, body, footer, wide })
     * body: Node | string(HTML 会按文本插入，需 HTML 请传 Node/用 html 字段)
     */
    open: function (opts) {
      ensureDrawer();
      opts = opts || {};
      drawerLastFocus = document.activeElement;
      drawerParts.title.textContent = opts.title ? String(opts.title) : '';
      drawerParts.subtitle.textContent = opts.subtitle ? String(opts.subtitle) : '';

      drawerParts.body.innerHTML = '';
      if (opts.body instanceof global.Node) {
        drawerParts.body.appendChild(opts.body);
      } else if (opts.html) {
        drawerParts.body.innerHTML = String(opts.html);
      } else if (opts.body !== undefined && opts.body !== null) {
        drawerParts.body.appendChild(util.el('div', 'td-msg', String(opts.body)));
      }

      drawerParts.footer.innerHTML = '';
      var footer = util.arr(opts.footer);
      drawerParts.footer.hidden = !footer.length;
      for (var i = 0; i < footer.length; i++) {
        (function (item) {
          var btn = util.el('button', 'wb-btn ' + (item.primary ? 'wb-btn--primary' : ''), item.label || '操作');
          btn.type = 'button';
          if (item.run) {
            btn._run = function () {
              closeDrawer();
              setTimeout(function () { item.run(); }, 0);
            };
            btn.setAttribute('data-drawer-action', '1');
          }
          drawerParts.footer.appendChild(btn);
        })(footer[i]);
      }

      drawerEl.classList.toggle('wb-drawer--wide', !!opts.wide);

      drawerOpen = true;
      drawerEl.classList.add('is-open');
      drawerEl.setAttribute('aria-hidden', 'false');
      document.documentElement.classList.add('wb-drawer-open');
      drawerParts.body.scrollTop = 0;
      setTimeout(function () {
        if (drawerOpen) {
          try { drawerParts.close.focus(); } catch (err) { /* ignore */ }
        }
      }, 0);
    },
    close: closeDrawer,
    isOpen: function () { return drawerOpen; }
  };

  /* ============================================================
     6. 命令面板（⌘K）
     ============================================================ */
  var paletteEl = null;
  var paletteInput = null;
  var paletteList = null;
  var paletteLastFocus = null;
  var paletteSeq = 0;
  var paletteItems = [];
  var paletteIndex = Object.create(null);
  var paletteState = { open: false, query: '', active: 0, flat: [] };
  var GROUP_PREVIEW = { '快捷入口': 8, '会话': 8, '项目': 10, '知识': 8, '操作': 8 };

  var GROUP_ICONS = {
    '快捷入口': '<path d="M14 3h7v7"/><path d="M21 3l-7 7"/><path d="M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
    '会话': '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7.5 10 2.5 2.5-2.5 2.5"/><path d="M13 15h4"/>',
    '项目': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
    '知识': '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/>',
    '操作': '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>'
  };

  function svgWrap(path) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
  }

  function iconFor(item, group) {
    return svgWrap(item && item.icon ? item.icon : (GROUP_ICONS[group] || GROUP_ICONS['操作']));
  }

  function ensurePalette() {
    if (paletteEl) return;
    var root = document.getElementById('wb-palette-root') || document.body;
    var shell = document.createElement('div');
    shell.className = 'wb-palette';
    shell.id = 'wb-palette';
    shell.setAttribute('aria-hidden', 'true');
    shell.innerHTML = [
      '<div class="wb-palette__panel" role="dialog" aria-modal="true" aria-label="命令面板">',
      '  <div class="wb-palette__search">',
      '    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.4-3.4"></path></svg>',
      '    <input id="wb-palette-input" class="wb-palette__input" type="text" placeholder="搜索会话、项目、知识、操作…" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="wb-palette-list">',
      '    <kbd class="wb-kbd" aria-hidden="true">esc</kbd>',
      '  </div>',
      '  <div class="wb-palette__list" id="wb-palette-list" role="listbox" aria-label="命令"></div>',
      '  <div class="wb-palette__footer">',
      '    <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>',
      '    <span><kbd>↵</kbd> 打开</span>',
      '    <span><kbd>esc</kbd> 关闭</span>',
      '  </div>',
      '</div>'
    ].join('');
    root.appendChild(shell);

    paletteEl = shell;
    paletteInput = shell.querySelector('#wb-palette-input');
    paletteList = shell.querySelector('#wb-palette-list');

    paletteInput.addEventListener('input', function () {
      paletteState.query = paletteInput.value;
      paletteState.active = 0;
      renderPalette();
    });
    paletteInput.addEventListener('keydown', onPaletteKeydown);
    shell.addEventListener('mousedown', function (event) {
      if (event.target === shell) closePalette();
    });
    paletteList.addEventListener('click', function (event) {
      var node = event.target;
      while (node && node !== paletteList && !node.getAttribute('data-palette-index')) {
        node = node.parentNode;
      }
      if (!node || node === paletteList) return;
      var idx = parseInt(node.getAttribute('data-palette-index'), 10);
      var entry = paletteState.flat[idx];
      if (entry) runEntry(entry);
    });
  }

  function normalizeGroup(group) {
    return GROUP_ORDER.indexOf(group) >= 0 ? group : '操作';
  }

  WB.palette = {
    register: function (item) {
      if (!item || typeof item !== 'object') return null;
      var id = item.id ? String(item.id).trim() : '';
      if (!id) id = 'palette:' + (++paletteSeq);
      var normalized = {
        id: id,
        title: item.title ? String(item.title) : id,
        subtitle: item.subtitle ? String(item.subtitle) : '',
        group: normalizeGroup(item.group),
        icon: item.icon ? String(item.icon) : '',
        keywords: item.keywords ? String(item.keywords) : '',
        run: typeof item.run === 'function' ? item.run : function () {}
      };
      var existing = paletteIndex[id];
      if (existing) {
        var at = paletteItems.indexOf(existing);
        if (at >= 0) paletteItems[at] = normalized;
        else paletteItems.push(normalized);
      } else {
        paletteItems.push(normalized);
      }
      paletteIndex[id] = normalized;
      return normalized;
    },
    open: function (query) {
      ensureDrawer();
      ensurePalette();
      if (paletteState.open) {
        if (query !== undefined) {
          paletteInput.value = String(query || '');
          paletteState.query = paletteInput.value;
          paletteState.active = 0;
          renderPalette();
        }
        paletteInput.focus();
        return;
      }
      paletteState.open = true;
      paletteState.query = query === undefined ? '' : String(query || '');
      paletteState.active = 0;
      paletteLastFocus = document.activeElement;
      paletteInput.value = paletteState.query;
      paletteInput.setAttribute('aria-expanded', 'true');
      paletteEl.classList.add('is-open');
      paletteEl.setAttribute('aria-hidden', 'false');
      document.documentElement.classList.add('wb-palette-open');
      renderPalette();
      paletteInput.focus();
      if (document.activeElement !== paletteInput && typeof global.requestAnimationFrame === 'function') {
        global.requestAnimationFrame(function () {
          if (paletteState.open) paletteInput.focus();
        });
      }
    },
    close: closePalette
  };

  function closePalette() {
    if (!paletteState.open) return;
    paletteState.open = false;
    if (paletteEl) {
      paletteEl.classList.remove('is-open');
      paletteEl.setAttribute('aria-hidden', 'true');
    }
    if (paletteInput) {
      paletteInput.setAttribute('aria-expanded', 'false');
      paletteInput.removeAttribute('aria-activedescendant');
    }
    document.documentElement.classList.remove('wb-palette-open');
    var target = paletteLastFocus;
    paletteLastFocus = null;
    if (target && typeof target.focus === 'function' && target !== document.body) {
      try { target.focus(); } catch (err) { /* ignore */ }
    }
  }

  function fuzzyFind(text, needle) {
    text = String(text === null || text === undefined ? '' : text);
    if (!needle) return { hits: [], span: 0 };
    var lower = text.toLowerCase();
    var query = needle.toLowerCase();
    var hits = [];
    var from = 0;
    for (var i = 0; i < query.length; i++) {
      var pos = lower.indexOf(query.charAt(i), from);
      if (pos === -1) return null;
      hits.push(pos);
      from = pos + 1;
    }
    return { hits: hits, span: hits.length ? hits[hits.length - 1] - hits[0] : 0 };
  }

  function filterHits(hits, limit) {
    if (!hits) return null;
    var out = [];
    for (var i = 0; i < hits.length; i++) {
      if (hits[i] < limit) out.push(hits[i]);
    }
    return out.length ? out : null;
  }

  function evaluateItem(item, needle) {
    var titleHit = fuzzyFind(item.title, needle);
    var subtitle = item.subtitle || '';
    var metaHit = fuzzyFind(subtitle + ' ' + (item.keywords || ''), needle);
    if (!titleHit && !metaHit) return null;
    return {
      item: item,
      titleHits: titleHit ? titleHit.hits : null,
      subtitleHits: metaHit ? filterHits(metaHit.hits, subtitle.length) : null,
      score: titleHit
        ? titleHit.span + (titleHit.hits[0] === 0 ? -10 : 0)
        : 20 + metaHit.span
    };
  }

  function buildGroups() {
    var rawQuery = paletteState.query.trim();
    var groups = [];
    var g, i, name, entries;

    if (!rawQuery) {
      for (g = 0; g < GROUP_ORDER.length; g++) {
        name = GROUP_ORDER[g];
        var limit = GROUP_PREVIEW[name] || 8;
        entries = [];
        for (i = 0; i < paletteItems.length && entries.length < limit; i++) {
          if (paletteItems[i].group === name) {
            entries.push({ item: paletteItems[i], titleHits: null, subtitleHits: null });
          }
        }
        if (entries.length) groups.push({ name: name, entries: entries });
      }
      return groups;
    }

    var needle = rawQuery.replace(/\s+/g, '');
    for (g = 0; g < GROUP_ORDER.length; g++) {
      name = GROUP_ORDER[g];
      var hits = [];
      for (i = 0; i < paletteItems.length; i++) {
        if (paletteItems[i].group !== name) continue;
        var entry = evaluateItem(paletteItems[i], needle);
        if (entry) hits.push(entry);
      }
      hits.sort(function (a, b) { return a.score - b.score; });
      if (hits.length > 40) hits = hits.slice(0, 40);
      if (hits.length) groups.push({ name: name, entries: hits });
    }
    return groups;
  }

  function appendHighlighted(parent, text, hits) {
    text = String(text === null || text === undefined ? '' : text);
    if (!hits || !hits.length) {
      parent.appendChild(document.createTextNode(text));
      return;
    }
    var marked = Object.create(null);
    for (var h = 0; h < hits.length; h++) marked[hits[h]] = true;
    var i = 0;
    while (i < text.length) {
      if (marked[i]) {
        var mark = document.createElement('mark');
        mark.className = 'wb-hl';
        while (i < text.length && marked[i]) {
          mark.appendChild(document.createTextNode(text.charAt(i)));
          i++;
        }
        parent.appendChild(mark);
      } else {
        var end = i;
        while (end < text.length && !marked[end]) end++;
        parent.appendChild(document.createTextNode(text.slice(i, end)));
        i = end;
      }
    }
  }

  function applyActive() {
    if (!paletteList) return;
    var options = paletteList.querySelectorAll('[data-palette-index]');
    var activeEl = null;
    for (var i = 0; i < options.length; i++) {
      var selected = i === paletteState.active;
      options[i].setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        options[i].classList.add('is-active');
        activeEl = options[i];
      } else {
        options[i].classList.remove('is-active');
      }
    }
    if (activeEl) {
      paletteInput.setAttribute('aria-activedescendant', activeEl.id);
      if (typeof activeEl.scrollIntoView === 'function') {
        try { activeEl.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ }
      }
    } else {
      paletteInput.removeAttribute('aria-activedescendant');
    }
  }

  function renderPalette() {
    if (!paletteList) return;
    var groups = buildGroups();
    paletteList.innerHTML = '';
    paletteState.flat = [];
    var index = 0;

    for (var g = 0; g < groups.length; g++) {
      var group = groups[g];
      var header = util.el('div', 'wb-palette__group', group.name);
      header.setAttribute('role', 'presentation');
      paletteList.appendChild(header);

      for (var e = 0; e < group.entries.length; e++) {
        var entry = group.entries[e];
        var item = entry.item;
        var option = document.createElement('div');
        option.className = 'wb-palette__item';
        option.id = 'wb-pal-opt-' + index;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.setAttribute('data-palette-index', String(index));

        var icon = util.el('span', 'wb-palette__icon');
        icon.innerHTML = iconFor(item, group.name);
        option.appendChild(icon);

        var body = util.el('div', 'wb-palette__body');
        var title = util.el('div', 'wb-palette__title');
        appendHighlighted(title, item.title, entry.titleHits);
        body.appendChild(title);
        if (item.subtitle) {
          var subtitle = util.el('div', 'wb-palette__subtitle');
          appendHighlighted(subtitle, item.subtitle, entry.subtitleHits);
          body.appendChild(subtitle);
        }
        option.appendChild(body);
        option.appendChild(util.el('span', 'wb-palette__enter', '↵'));

        paletteList.appendChild(option);
        paletteState.flat.push(entry);
        index++;
      }
    }

    if (!paletteState.flat.length) {
      paletteList.appendChild(util.el('div', 'wb-palette__empty', '没有匹配项，换个关键词试试。'));
      paletteInput.removeAttribute('aria-activedescendant');
      return;
    }

    if (paletteState.active >= paletteState.flat.length) paletteState.active = 0;
    if (paletteState.active < 0) paletteState.active = 0;
    applyActive();
  }

  function moveActive(delta) {
    var len = paletteState.flat.length;
    if (!len) return;
    paletteState.active = (paletteState.active + delta + len) % len;
    applyActive();
  }

  function runEntry(entry) {
    if (!entry || !entry.item) return;
    var item = entry.item;
    closePalette();
    if (typeof item.run === 'function') {
      try {
        item.run();
      } catch (err) {
        WB.toast('执行失败：' + (err && err.message ? err.message : err), 'error');
        if (global.console && global.console.error) global.console.error('[WB] palette action failed', err);
      }
    }
  }

  function onPaletteKeydown(event) {
    var key = event.key;
    if (key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (key === 'Enter') {
      event.preventDefault();
      var entry = paletteState.flat[paletteState.active];
      if (entry) runEntry(entry);
    } else if (key === 'Escape') {
      event.preventDefault();
      closePalette();
    } else if (key === 'Tab') {
      event.preventDefault();
      paletteInput.focus();
    }
  }

  function isTypingTarget(node) {
    if (!node || node === document) return false;
    var tag = String(node.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return !!node.isContentEditable;
  }

  function onGlobalKeydown(event) {
    var key = event.key || '';

    if (paletteState.open) {
      if ((event.metaKey || event.ctrlKey) && (key === 'k' || key === 'K')) {
        event.preventDefault();
        closePalette();
        return;
      }
      if (key === 'Escape') {
        event.preventDefault();
        closePalette();
        return;
      }
      if (key === 'Tab') {
        event.preventDefault();
        if (paletteInput) paletteInput.focus();
        return;
      }
      return;
    }

    if ((event.metaKey || event.ctrlKey) && (key === 'k' || key === 'K')) {
      event.preventDefault();
      WB.palette.open();
      return;
    }

    if (key === 'Escape' && drawerOpen) {
      event.preventDefault();
      closeDrawer();
      return;
    }

    if (key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      WB.palette.open();
    }
  }

  /* ============================================================
     7. 打开链接 / 本地路径 / 复制
     ============================================================ */
  function expandHome(path) {
    if (!path) return path;
    if (path !== '~' && path.indexOf('~/') !== 0) return path;
    var home = '';
    try {
      var m = String((global.location && global.location.pathname) || '').match(/^\/(?:Users|home)\/[^\/]+/);
      if (m) home = m[0];
    } catch (err) { /* ignore */ }
    if (!home) return path;
    return home + path.slice(1);
  }

  function toFileUrl(path) {
    var p = expandHome(String(path === null || path === undefined ? '' : path).trim());
    if (!p) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return p;
    return 'file://' + (p.charAt(0) === '/' ? p : '/' + p);
  }

  function clickLink(url) {
    var link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    setTimeout(function () {
      if (link.parentNode) link.parentNode.removeChild(link);
    }, 0);
  }

  WB.openPath = function (path) {
    var raw = String(path === null || path === undefined ? '' : path).trim();
    if (!raw) {
      WB.toast('路径为空', 'warn');
      return false;
    }
    var url = toFileUrl(raw);
    try {
      clickLink(url);
      return true;
    } catch (err) {
      WB.toast('无法打开路径：' + raw, 'error');
      return false;
    }
  };

  WB.openExternal = function (target, kind) {
    var value = String(target === null || target === undefined ? '' : target).trim();
    if (!value) {
      WB.toast('链接为空', 'warn');
      return false;
    }
    if (kind === 'path' || kind === 'file') return WB.openPath(value);
    var url = value;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    try {
      clickLink(url);
      return true;
    } catch (err) {
      WB.toast('无法打开链接：' + value, 'error');
      return false;
    }
  };

  WB.copy = function (text) {
    var value = String(text === null || text === undefined ? '' : text);
    if (!value) {
      WB.toast('没有可复制的内容', 'warn');
      return false;
    }
    var short = value.length > 56 ? value.slice(0, 53) + '…' : value;
    var onOk = function () { WB.toast('已复制：' + short, 'success'); };
    var fallback = function () {
      try {
        var area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-1000px';
        area.style.left = '-1000px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        var copied = false;
        try { copied = document.execCommand && document.execCommand('copy'); } catch (err2) { copied = false; }
        document.body.removeChild(area);
        if (copied) onOk();
        else WB.toast('复制失败，请手动选择文本', 'error');
      } catch (err) {
        WB.toast('复制失败：' + (err && err.message ? err.message : err), 'error');
      }
    };
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      try {
        global.navigator.clipboard.writeText(value).then(onOk, fallback);
        return true;
      } catch (err) {
        fallback();
        return true;
      }
    }
    fallback();
    return true;
  };

  /* ============================================================
     8. 数据来源徽标 / 更新时间
     ============================================================ */
  function renderSource() {
    var host = document.querySelector('[data-wb="source"]');
    var foot = document.querySelector('[data-wb="foot-source"]');
    var oneapi = WB.data.oneapi || {};
    var source = String(oneapi.source || 'demo');
    var iso = WB.data.generatedAt;

    if (foot) {
      foot.textContent = WB.hasData
        ? '数据采集 ' + WB.fmt.stamp(iso) + (source === 'demo' ? ' · 示例数据' : (source === 'billing' ? ' · 仅总额度' : ' · live'))
        : '未找到数据文件';
    }
    if (!host) return;

    host.className = 'wb-source';
    host.innerHTML = '';
    var dot = util.el('span', 'wb-source__dot');
    var label = util.el('span', 'wb-source__label');
    var time = util.el('span', 'wb-source__time');

    if (!WB.hasData) {
      host.classList.add('is-missing');
      label.textContent = '无数据';
      time.textContent = '未生成';
      host.title = '未找到 data/workbench-data.js；当前展示空态。运行 python3 scripts/collect.py 生成数据。';
    } else if (source === 'demo') {
      host.classList.add('wb-source--demo');
      label.textContent = '示例数据';
      time.textContent = '采集 ' + WB.fmt.stamp(iso);
      host.title = '数据来源 demo（示例数据）· 生成时间 ' + (iso || '未标注');
    } else if (source === 'billing') {
      host.classList.add('wb-source--live');
      label.textContent = '仅总额度';
      time.textContent = '采集 ' + WB.fmt.stamp(iso);
      host.title = 'OneAPI 仅总额度：登录后可查看每日/模型明细';
    } else if (source === 'unavailable' || (WB.data.oneapi && WB.data.oneapi.needsConnect)) {
      host.classList.add('is-missing');
      label.textContent = '待连接 OneAPI';
      time.textContent = '采集 ' + WB.fmt.stamp(iso);
      host.title = 'OneAPI 会话失效，请通过菜单栏「连接 OneAPI…」重新登录';
    } else {
      host.classList.add('wb-source--live');
      label.textContent = source === 'admin' ? 'live · admin' : 'live · self';
      time.textContent = '采集 ' + WB.fmt.stamp(iso);
      host.title = '数据来源 ' + source + ' · 生成时间 ' + (iso || '未标注');
    }

    host.appendChild(dot);
    host.appendChild(label);
    host.appendChild(time);
  }

  /* ============================================================
     9. 内置命令 / boot
     ============================================================ */
  function baseName(path) {
    var parts = String(path || '').split(/[\\/]/);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function linkKind(link, target) {
    var kind = String(link.kind || '').toLowerCase();
    if (kind === 'file' || kind === 'path' || kind === 'dir' || kind === 'folder') return 'path';
    if (kind === 'url' || kind === 'external' || kind === 'http') return 'url';
    return /^(https?:|mailto:)/i.test(target) ? 'url' : 'path';
  }

  /* palette 只做字符串清洗：不改命令集合、排序、触发方式与 run 行为 */
  function paletteCleanText(value, max) {
    return displayText(value, { max: max });
  }

  function paletteSessionTitle(value, id) {
    var t = displayText(value, { max: 80 });
    var fallback = String(id || '').slice(0, 8) || '—';
    if (!t || /[\/\\]/.test(t) || /Users|home/i.test(t)) return fallback;
    return t;
  }

  function paletteModel(value) {
    var m = String(value === null || value === undefined ? '' : value).trim();
    return /^[A-Za-z0-9_.\-]{1,64}(\/[A-Za-z0-9_.\-]{1,64})?$/.test(m) ? m : '—';
  }

  function seedPaletteCommands() {
    var data = WB.data;

    /* 快捷入口 */
    var links = util.arr(data.quickLinks);
    for (var l = 0; l < links.length; l++) {
      (function (link, index) {
        if (!isObject(link)) return;
        var id = String(link.id || link.key || ('quick-' + index));
        var title = String(link.label || link.title || link.name || id);
        var target = String(link.target || link.path || link.url || link.href || '');
        var kind = linkKind(link, target);
        var safeTitle = paletteCleanText(title) || id;
        var safeTarget = kind === 'path' ? paletteCleanText(shortPath(target)) : paletteCleanText(target);
        WB.palette.register({
          id: 'link:' + id,
          title: safeTitle,
          subtitle: paletteCleanText(link.desc || link.description || safeTarget),
          group: '快捷入口',
          keywords: [id, safeTitle, safeTarget, 'quick 快捷入口 打开'].join(' '),
          run: function () {
            if (!target) { WB.toast('「' + safeTitle + '」缺少路径', 'warn'); return; }
            if (kind === 'url') WB.openExternal(target, 'url');
            else WB.openPath(target);
          }
        });
      })(links[l], l);
    }

    /* 会话 → 详情抽屉 */
    var sessions = util.arr(data.sessions);
    for (var s = 0; s < sessions.length && s < 20; s++) {
      (function (session, index) {
        if (!isObject(session)) return;
        var id = String(session.id || session.sessionId || ('session-' + index));
        var title = paletteSessionTitle(session.title || session.lastText, id);
        WB.palette.register({
          id: 'session:' + id,
          title: title,
          subtitle: [paletteCleanText(session.project), paletteModel(session.model), session.lastAt ? WB.fmt.rel(session.lastAt) : ''].filter(Boolean).join(' · '),
          group: '会话',
          keywords: [id, title, paletteCleanText(session.project), paletteCleanText(session.cwd), 'session 会话'].join(' '),
          run: function () {
            if (WB.home && WB.home.openSession) WB.home.openSession(id);
          }
        });
      })(sessions[s], s);
    }

    /* 项目 → 打开目录 */
    var projects = util.arr(data.projects);
    for (var p = 0; p < projects.length && p < 20; p++) {
      (function (project, index) {
        if (!isObject(project)) return;
        var path = String(project.path || project.dir || '');
        var rel = String(project.rel || project.name || baseName(path) || ('project-' + index));
        var relSafe = paletteCleanText(rel) || ('project-' + index);
        var branchSafe = paletteCleanText(project.branch);
        WB.palette.register({
          id: 'project:' + rel,
          title: relSafe,
          subtitle: [project.branch ? '⎇ ' + (branchSafe || '—') : '', project.dirty ? project.dirty + ' 个改动' : '干净'].filter(Boolean).join(' · '),
          group: '项目',
          keywords: [relSafe, paletteCleanText(path), branchSafe, paletteCleanText(project.lastCommit), 'project 项目 repo 仓库'].join(' '),
          run: function () {
            if (path) WB.openPath(path);
            else WB.toast('「' + relSafe + '」缺少路径', 'warn');
          }
        });
      })(projects[p], p);
    }

    /* 知识 → 打开文件 */
    var items = util.arr(data.knowledge && data.knowledge.items);
    for (var k = 0; k < items.length && k < 40; k++) {
      (function (item, index) {
        if (!isObject(item)) return;
        var path = String(item.path || '');
        var title = String(item.title || baseName(path) || ('知识 ' + (index + 1)));
        var tags = util.arr(item.tags).join(' ');
        var titleSafe = paletteCleanText(title) || ('知识 ' + (index + 1));
        WB.palette.register({
          id: 'knowledge:' + (path || ('item-' + index)),
          title: titleSafe,
          subtitle: [paletteCleanText(item.rel || path), item.mtime ? WB.fmt.rel(item.mtime) : ''].filter(Boolean).join(' · '),
          group: '知识',
          keywords: [paletteCleanText(item.rel), paletteCleanText(path), paletteCleanText(tags), titleSafe, 'knowledge 知识 doc markdown md'].join(' '),
          run: function () {
            if (!path) { WB.toast('「' + titleSafe + '」缺少文件路径', 'warn'); return; }
            WB.openPath(path);
          }
        });
      })(items[k], k);
    }

    /* 操作 */
    WB.palette.register({
      id: 'action:usage',
      title: '打开用量详情',
      subtitle: '30 天趋势 · 渠道 · 用户',
      group: '操作',
      keywords: 'usage 用量 花费 token 请求 详情',
      run: function () { if (WB.home && WB.home.openUsage) WB.home.openUsage(); }
    });

    WB.palette.register({
      id: 'action:settings',
      title: '打开设置',
      subtitle: 'OneAPI 状态 · 扫描范围 · 数据来源',
      group: '操作',
      keywords: 'settings 设置 配置 config oneapi',
      run: function () { if (WB.home && WB.home.openSettings) WB.home.openSettings(); }
    });

    WB.palette.register({
      id: 'action:sticky',
      title: '打开桌面便签页',
      subtitle: 'sticky.html · 320×250 只读摘要',
      group: '操作',
      keywords: 'sticky 便签 桌面 摘要',
      run: function () { WB.openPath(String(global.location.pathname || '').replace(/[^/]*$/, 'sticky.html')); }
    });

    WB.palette.register({
      id: 'action:spark',
      title: '切换点击特效',
      subtitle: 'ClickSpark / 指针柔光（可关，偏好持久化）',
      group: '操作',
      keywords: 'spark cursor 点击 特效 光标 splash',
      run: function () {
        if (!WB.fx || typeof WB.fx.setSpark !== 'function') { WB.toast('动效脚本未加载', 'warn'); return; }
        var on = WB.fx.setSpark(!WB.fx.sparkEnabled());
        WB.toast('点击特效已' + (on ? '开启' : '关闭'), on ? 'success' : 'info');
      }
    });

    WB.palette.register({
      id: 'action:refresh',
      title: '刷新数据',
      subtitle: '重新加载页面与最新 workbench-data.js',
      group: '操作',
      keywords: 'refresh reload 刷新 重新加载 data 数据',
      run: function () { global.location.reload(); }
    });
  }

  var booted = false;

  WB.boot = function () {
    if (booted) return;
    booted = true;

    try {
      renderSource();
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] source render failed', err);
    }

    var searchBtn = document.querySelector('[data-wb="search"]');
    if (searchBtn) {
      searchBtn.addEventListener('click', function (event) {
        event.preventDefault();
        WB.palette.open();
      });
    }

    var settingsBtn = document.querySelector('[data-wb="settings"]');
    if (settingsBtn) {
      settingsBtn.addEventListener('click', function (event) {
        event.preventDefault();
        if (WB.home && WB.home.openSettings) WB.home.openSettings();
      });
    }

    try {
      seedPaletteCommands();
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] palette seed failed', err);
    }

    document.addEventListener('keydown', onGlobalKeydown, true);

    var root = document.getElementById('view-root');
    try {
      if (WB.home && typeof WB.home.render === 'function') {
        WB.home.render(root);
      } else if (root) {
        root.innerHTML = '<div class="td-empty">今日页脚本未加载（js/home.js）。</div>';
      }
    } catch (err) {
      if (global.console && global.console.error) global.console.error('[WB] home render failed', err);
      if (root) {
        root.innerHTML = '';
        var box = util.el('div', 'td-empty', '今日页渲染失败：' + (err && err.message ? err.message : err));
        root.appendChild(box);
      }
    }

    try {
      document.title = '今日 · ' + APP_NAME;
    } catch (err) { /* ignore */ }

    /* 动效接管：数字 count-up / 图表绘入（effects.js 可选） */
    try {
      if (WB.fx && typeof WB.fx.scan === 'function') WB.fx.scan(root || document);
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] effects scan failed', err);
    }

    /* Nebula 背景：c0 的 nebula.js 缺失时 canvas 隐藏，保留 CSS 背景 */
    try {
      var nebulaCanvas = document.getElementById('wb-nebula');
      if (nebulaCanvas && WB.fx && typeof WB.fx.initNebula === 'function') {
        WB.fx.initNebula(nebulaCanvas, WB.data, document.body);
      }
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] nebula init failed', err);
    }
  };
})(window);
