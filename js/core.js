/* ============================================================
   AI 工作台 · 核心运行时
   实现 SPEC §5 的 window.WB API：
   store / registerView + navigate / 命令面板 / toast / fmt / util / boot
   额外：openPath（本地路径）/ copy（剪贴板）/ 数据来源徽标
   经典脚本，无外部依赖，可直接 file:// 运行。
   ============================================================ */
(function (global) {
  'use strict';

  var document = global.document;
  var WB = global.WB || (global.WB = {});
  var PREFIX = 'wb:';
  var GROUP_ORDER = ['导航', '快捷入口', '知识', '操作'];
  var WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var APP_NAME = 'AI 工作台';

  /* 六个固定视图：id / 标签 / 内联 SVG（24×24 路径） */
  var DEFAULT_VIEWS = [
    {
      id: 'overview',
      label: '总览',
      icon: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'
    },
    {
      id: 'usage',
      label: '用量',
      icon: '<path d="M4 19V10M9.3 19V5M14.6 19v-5M20 19v-8"/><path d="M2.5 21h19"/>'
    },
    {
      id: 'sessions',
      label: '会话',
      icon: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7.5 10 2.5 2.5-2.5 2.5"/><path d="M13 15h4"/>'
    },
    {
      id: 'projects',
      label: '项目',
      icon: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>'
    },
    {
      id: 'knowledge',
      label: '知识',
      icon: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/>'
    },
    {
      id: 'settings',
      label: '设置',
      icon: '<path d="M4 6h7M15 6h5M4 12h2M10 12h10M4 18h9M17 18h3"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>'
    }
  ];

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
    /** ISO / Date → 2026.11.28 */
    date: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate());
    },
    /** Date / ISO → HH:MM */
    time: function (value) {
      var d = value instanceof Date ? value : toDate(value);
      if (!d) return '—';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    /** 12345 → 12.1 KB */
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
    /** ISO → 刚刚 / 5 分钟前 / 3 天前 / 2026.11.28 */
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

  WB.util = {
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
    /** 深合并式取值：只用 fallback 的键补缺，不覆盖已有值 */
    pick: function (raw, fallback) {
      var out = {};
      var key;
      if (isObject(fallback)) {
        for (key in fallback) {
          if (hasOwn(fallback, key)) out[key] = fallback[key];
        }
      }
      if (isObject(raw)) {
        for (key in raw) {
          if (hasOwn(raw, key)) out[key] = raw[key];
        }
      }
      return out;
    }
  };

  var util = WB.util;

  /* ============================================================
     3. 数据 —— 容忍 WB_DATA 缺失 / 字段缺失
     ============================================================ */
  var FALLBACK_ONEAPI = {
    configured: false,
    baseUrl: '',
    flavor: '',
    version: '',
    systemName: 'OneAPI',
    source: 'demo',          /* admin | self | demo */
    error: '',
    quotaPerUnit: 500000,
    summary: { today: {}, d7: {}, d30: {} },
    series: [],
    byModel: [],
    byChannel: [],
    byUser: [],
    recent: []
  };

  var FALLBACK_DATA = {
    generatedAt: '',
    config: {},
    oneapi: FALLBACK_ONEAPI,
    agents: [],
    sessions: [],
    projects: [],
    knowledge: { count: 0, tags: [], items: [] },
    quickLinks: []
  };

  function normalizeOneapi(raw, config) {
    var src = isObject(raw) ? raw : {};
    var out = util.pick(src, FALLBACK_ONEAPI);
    var summary = isObject(src.summary) ? src.summary : {};
    out.summary = {
      today: isObject(summary.today) ? summary.today : {},
      d7: isObject(summary.d7) ? summary.d7 : {},
      d30: isObject(summary.d30) ? summary.d30 : {}
    };
    out.series = Array.isArray(src.series) ? src.series : [];
    out.byModel = Array.isArray(src.byModel) ? src.byModel : [];
    out.byChannel = Array.isArray(src.byChannel) ? src.byChannel : [];
    out.byUser = Array.isArray(src.byUser) ? src.byUser : [];
    out.recent = Array.isArray(src.recent) ? src.recent : [];
    out.configured = src.configured === true;
    out.baseUrl = typeof src.baseUrl === 'string' ? src.baseUrl : '';
    out.error = typeof src.error === 'string' ? src.error : '';
    out.quotaPerUnit = Number(src.quotaPerUnit) > 0 ? Number(src.quotaPerUnit) : 500000;

    var source = typeof src.source === 'string' ? src.source.toLowerCase() : '';
    if (source === 'admin' || source === 'self' || source === 'demo') {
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

  function normalizeKnowledge(raw) {
    var src = isObject(raw) ? raw : {};
    var items = Array.isArray(src.items) ? src.items : [];
    return {
      count: typeof src.count === 'number' ? src.count : items.length,
      tags: Array.isArray(src.tags) ? src.tags : [],
      items: items
    };
  }

  /** config 缺失时由配置推导快捷入口（SPEC §1 总览四项） */
  function deriveQuickLinks(data) {
    var cfg = isObject(data.config) ? data.config : {};
    var out = [];
    var base = data.oneapi && data.oneapi.baseUrl;
    if (base) {
      out.push({ id: 'oneapi', label: 'OneAPI 后台', target: base, kind: 'url' });
    }
    if (cfg.claudeDir) {
      out.push({ id: 'claude-dir', label: 'Claude 目录', target: String(cfg.claudeDir), kind: 'path' });
    }
    if (cfg.projectsRoot) {
      out.push({ id: 'projects-root', label: '项目根', target: String(cfg.projectsRoot), kind: 'path' });
    }
    if (Array.isArray(cfg.knowledgeRoots) && cfg.knowledgeRoots.length) {
      out.push({ id: 'knowledge-root', label: '知识根', target: String(cfg.knowledgeRoots[0]), kind: 'path' });
    }
    return out;
  }

  function normalizeData(raw) {
    var source = isObject(raw) ? raw : {};
    var data = {};
    var key;
    /* 先保留未知字段，视图可自行取用 */
    for (key in source) {
      if (hasOwn(source, key)) data[key] = source[key];
    }
    data.generatedAt = typeof source.generatedAt === 'string' ? source.generatedAt : '';
    data.config = isObject(source.config) ? source.config : {};
    data.oneapi = normalizeOneapi(source.oneapi, data.config);
    data.agents = Array.isArray(source.agents) ? source.agents : [];
    data.sessions = Array.isArray(source.sessions) ? source.sessions : [];
    data.projects = Array.isArray(source.projects) ? source.projects : [];
    data.knowledge = normalizeKnowledge(source.knowledge);

    var links = Array.isArray(source.quickLinks) ? source.quickLinks.filter(isObject) : [];
    data.quickLinks = links.length ? links : deriveQuickLinks(data);
    return data;
  }

  WB.data = normalizeData(global.WB_DATA);
  WB.hasData = isObject(global.WB_DATA);

  /* ============================================================
     4. 视图注册 / hash 路由
     ============================================================ */
  WB.views = [];
  var viewMap = Object.create(null);
  var currentViewId = null;

  WB.registerView = function (view) {
    if (!view || !view.id) return null;
    var normalized = {
      id: String(view.id),
      label: view.label ? String(view.label) : String(view.id),
      icon: view.icon || '',
      render: typeof view.render === 'function' ? view.render : function () {}
    };
    var existing = viewMap[normalized.id];
    if (existing) {
      var at = WB.views.indexOf(existing);
      if (at >= 0) WB.views[at] = normalized;
      else WB.views.push(normalized);
    } else {
      WB.views.push(normalized);
    }
    viewMap[normalized.id] = normalized;
    return normalized;
  };

  function defaultViewId() {
    if (viewMap.overview) return 'overview';
    return WB.views.length ? WB.views[0].id : 'overview';
  }

  function defaultViewDef(id) {
    for (var i = 0; i < DEFAULT_VIEWS.length; i++) {
      if (DEFAULT_VIEWS[i].id === id) return DEFAULT_VIEWS[i];
    }
    return null;
  }

  function viewLabel(id) {
    if (viewMap[id] && viewMap[id].label) return viewMap[id].label;
    var base = defaultViewDef(id);
    if (base) return base.label;
    return id || '总览';
  }

  /* 六个固定视图即使脚本未加载也保留路由，渲染空态而不是回落 */
  function isKnownView(id) {
    return !!viewMap[id] || !!defaultViewDef(id);
  }

  function renderFallback(root, title, desc) {
    root.innerHTML = '';
    var wrap = util.el('div', 'view-grid');
    var card = util.el('section', 'wb-card col-12');
    var empty = util.el('div', 'wb-empty');
    empty.appendChild(util.el('div', 'wb-empty__title', title));
    if (desc) empty.appendChild(util.el('div', 'wb-empty__desc', desc));
    card.appendChild(empty);
    wrap.appendChild(card);
    root.appendChild(wrap);
  }

  function updateChrome(id) {
    currentViewId = id;
    WB.currentView = id;
    var nameEl = document.querySelector('[data-wb="view-name"]');
    if (nameEl) nameEl.textContent = viewLabel(id);
    var navs = document.querySelectorAll('[data-nav]');
    for (var i = 0; i < navs.length; i++) {
      if (navs[i].getAttribute('data-nav') === id) {
        navs[i].setAttribute('aria-current', 'page');
      } else {
        navs[i].removeAttribute('aria-current');
      }
    }
    try {
      document.title = viewLabel(id) + ' · ' + APP_NAME;
    } catch (err) { /* ignore */ }
  }

  function emit(name, detail) {
    try {
      var ev;
      if (typeof global.CustomEvent === 'function') {
        ev = new global.CustomEvent(name, { detail: detail });
      } else {
        ev = document.createEvent('CustomEvent');
        ev.initCustomEvent(name, false, false, detail);
      }
      document.dispatchEvent(ev);
    } catch (err) { /* ignore */ }
  }

  function renderView(id) {
    var root = document.getElementById('view-root');
    if (!root) return;
    var view = viewMap[id] || null;
    root.innerHTML = '';
    if (view) {
      try {
        view.render(root);
      } catch (err) {
        if (global.console && global.console.error) {
          global.console.error('[WB] view "' + id + '" render failed', err);
        }
        renderFallback(root, '视图渲染失败', err && err.message ? String(err.message) : String(err));
      }
    } else {
      renderFallback(
        root,
        '「' + viewLabel(id) + '」视图尚未加载',
        '请确认 js/views 下对应的视图脚本已经生成；数据缺失时工作台仍可正常显示空态。'
      );
    }
    updateChrome(id);
    try {
      if (typeof global.scrollTo === 'function') global.scrollTo(0, 0);
    } catch (err) { /* ignore */ }
    root.scrollTop = 0;
    emit('wb:view', { id: id });
  }

  function handleRoute() {
    var hash = String(global.location.hash || '');
    var id = hash.replace(/^#\/?/, '').split(/[?&]/)[0];
    if (!id) id = defaultViewId();
    if (!isKnownView(id)) {
      var fallback = defaultViewId();
      /* 未知视图回落 overview，并纠正地址栏 */
      if (hash && hash !== '#/' + fallback) {
        try {
          global.history.replaceState(null, '', '#/' + fallback);
        } catch (err) {
          try { global.location.hash = '#/' + fallback; } catch (err2) { /* ignore */ }
        }
      }
      id = fallback;
    }
    renderView(id);
  }

  WB.navigate = function (id) {
    id = String(id || '');
    if (!isKnownView(id)) id = defaultViewId();
    var target = '#/' + id;
    if (String(global.location.hash || '') !== target) {
      global.location.hash = target;
    } else {
      renderView(id);
    }
  };

  /* ============================================================
     5. toast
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
     6. 命令面板
     ============================================================ */
  var paletteEl = null;
  var paletteInput = null;
  var paletteList = null;
  var lastFocus = null;
  var paletteSeq = 0;
  var paletteItems = [];
  var paletteIndex = Object.create(null);
  var paletteState = { open: false, query: '', active: 0, flat: [] };
  var KNOWLEDGE_PREVIEW = 8;

  var GROUP_ICONS = {
    '导航': '<circle cx="12" cy="12" r="9"/><path d="m15.2 8.8-1.7 4.7-4.7 1.7 1.7-4.7 4.7-1.7Z"/>',
    '快捷入口': '<path d="M14 3h7v7"/><path d="M21 3l-7 7"/><path d="M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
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
      '    <input id="wb-palette-input" class="wb-palette__input" type="text" placeholder="搜索视图、快捷入口、知识、操作…" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="wb-palette-list">',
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
    open: function () {
      ensurePalette();
      if (paletteState.open) {
        paletteInput.focus();
        return;
      }
      paletteState.open = true;
      paletteState.query = '';
      paletteState.active = 0;
      lastFocus = document.activeElement;
      paletteInput.value = '';
      paletteInput.setAttribute('aria-expanded', 'true');
      paletteEl.classList.add('is-open');
      paletteEl.setAttribute('aria-hidden', 'false');
      document.documentElement.classList.add('wb-palette-open');
      renderPalette();
      paletteInput.focus();
      /* 刚显示时个别浏览器要等一帧才允许聚焦，这里补一次 */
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
    var target = lastFocus;
    lastFocus = null;
    if (target && typeof target.focus === 'function' && target !== document.body && target !== document.documentElement) {
      try { target.focus(); } catch (err) { /* ignore */ }
    } else {
      var search = document.querySelector('[data-wb="search"]');
      if (search && typeof search.focus === 'function') {
        try { search.focus(); } catch (err2) { /* ignore */ }
      }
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
    if (!rawQuery) {
      /* 无查询：固定顺序展示全部组；知识只预览前 8 条 */
      for (var g = 0; g < GROUP_ORDER.length; g++) {
        var groupName = GROUP_ORDER[g];
        var limit = groupName === '知识' ? KNOWLEDGE_PREVIEW : Infinity;
        var entries = [];
        for (var i = 0; i < paletteItems.length && entries.length < limit; i++) {
          if (paletteItems[i].group === groupName) {
            entries.push({ item: paletteItems[i], titleHits: null, subtitleHits: null });
          }
        }
        if (entries.length) groups.push({ name: groupName, entries: entries });
      }
      return groups;
    }

    var needle = rawQuery.replace(/\s+/g, '');
    for (var h = 0; h < GROUP_ORDER.length; h++) {
      var name = GROUP_ORDER[h];
      var hits = [];
      for (var j = 0; j < paletteItems.length; j++) {
        var item = paletteItems[j];
        if (item.group !== name) continue;
        var entry = evaluateItem(item, needle);
        if (entry) hits.push(entry);
      }
      hits.sort(function (a, b) { return a.score - b.score; });
      if (hits.length > 60) hits = hits.slice(0, 60);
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
      paletteList.appendChild(util.el('div', 'wb-palette__empty', '没有匹配的命令，换个关键词试试。'));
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

  function pushRecent(id) {
    if (!id) return;
    var previous = store.get('recent', []);
    var next = [id];
    if (Array.isArray(previous)) {
      for (var i = 0; i < previous.length && next.length < 8; i++) {
        if (previous[i] !== id) next.push(previous[i]);
      }
    }
    store.set('recent', next);
  }

  function runEntry(entry) {
    if (!entry || !entry.item) return;
    var item = entry.item;
    closePalette();
    pushRecent(item.id);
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
        /* 焦点陷阱：始终留在命令面板输入框 */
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

    if (key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      WB.palette.open();
    }
  }

  /* ============================================================
     7. 打开链接 / 本地路径 / 复制
     ============================================================ */
  /* 从 file:// 页面反推 home，用于展开 ~/xxx（浏览器不识别 ~） */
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

  /** 打开本地文件 / 目录（file://），也接受 http(s) URL */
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

  /** 打开外部 URL（保留旧 API；kind=file/path 时走 openPath） */
  WB.openExternal = function (target, kind) {
    var value = String(target === null || target === undefined ? '' : target).trim();
    if (!value) {
      WB.toast('链接为空', 'warn');
      return false;
    }
    if (kind === 'path' || kind === 'file') {
      return WB.openPath(value);
    }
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

  /** 复制文本：优先 navigator.clipboard，失败降级 execCommand */
  WB.copy = function (text) {
    var value = String(text === null || text === undefined ? '' : text);
    if (!value) {
      WB.toast('没有可复制的内容', 'warn');
      return false;
    }
    var short = value.length > 56 ? value.slice(0, 53) + '…' : value;
    var onOk = function () {
      WB.toast('已复制：' + short, 'success');
    };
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
     8. 顶栏时钟 / 数据来源徽标
     ============================================================ */
  var clockTimer = null;

  function tickClock() {
    var now = new Date();
    var timeEl = document.querySelector('[data-wb="clock-time"]');
    var dateEl = document.querySelector('[data-wb="clock-date"]');
    if (timeEl) timeEl.textContent = WB.fmt.time(now);
    if (dateEl) dateEl.textContent = WB.fmt.date(now) + ' ' + WEEKDAYS[now.getDay()];
  }

  function shortStamp(iso) {
    var d = toDate(iso);
    if (!d) return '时间未知';
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + WB.fmt.time(d);
  }

  function renderSource() {
    var host = document.querySelector('[data-wb="source"]');
    if (!host) return;
    var oneapi = WB.data.oneapi || {};
    var source = String(oneapi.source || 'demo');
    var iso = WB.data.generatedAt;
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
      time.textContent = '采集 ' + shortStamp(iso);
      host.title = '数据来源 demo（示例数据）· 生成时间 ' + (iso || '未标注');
    } else {
      host.classList.add('wb-source--live');
      label.textContent = source === 'admin' ? 'live · admin' : 'live · self';
      time.textContent = '采集 ' + shortStamp(iso);
      host.title = '数据来源 ' + source + ' · 生成时间 ' + (iso || '未标注');
    }

    host.appendChild(dot);
    host.appendChild(label);
    host.appendChild(time);
  }

  /* ============================================================
     9. 内置命令 / boot
     ============================================================ */
  function navViewDefs() {
    var labels = Object.create(null);
    var icons = Object.create(null);
    for (var v = 0; v < WB.views.length; v++) {
      labels[WB.views[v].id] = WB.views[v].label;
      if (WB.views[v].icon) icons[WB.views[v].id] = WB.views[v].icon;
    }
    var list = [];
    var seen = Object.create(null);
    for (var i = 0; i < DEFAULT_VIEWS.length; i++) {
      var base = DEFAULT_VIEWS[i];
      list.push({
        id: base.id,
        label: labels[base.id] || base.label,
        icon: icons[base.id] || base.icon
      });
      seen[base.id] = true;
    }
    for (var w = 0; w < WB.views.length; w++) {
      if (!seen[WB.views[w].id]) {
        list.push({
          id: WB.views[w].id,
          label: WB.views[w].label,
          icon: WB.views[w].icon || ''
        });
        seen[WB.views[w].id] = true;
      }
    }
    return list;
  }

  function linkKind(link, target) {
    var kind = String(link.kind || '').toLowerCase();
    if (kind === 'file' || kind === 'path' || kind === 'dir' || kind === 'folder') return 'path';
    if (kind === 'url' || kind === 'external' || kind === 'http') return 'url';
    return /^(https?:|mailto:)/i.test(target) ? 'url' : 'path';
  }

  function baseName(path) {
    var parts = String(path || '').split(/[\\/]/);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function seedPaletteCommands() {
    /* 导航：固定六项 + 额外注册视图 */
    var navs = navViewDefs();
    for (var i = 0; i < navs.length; i++) {
      (function (view) {
        WB.palette.register({
          id: 'nav:' + view.id,
          title: view.label,
          subtitle: '前往「' + view.label + '」',
          group: '导航',
          icon: view.icon,
          keywords: view.id + ' ' + view.label + ' navigate view 视图 导航',
          run: function () { WB.navigate(view.id); }
        });
      })(navs[i]);
    }

    /* 快捷入口：来自 WB.data.quickLinks（缺失时已按 config 推导） */
    var links = Array.isArray(WB.data.quickLinks) ? WB.data.quickLinks : [];
    for (var l = 0; l < links.length; l++) {
      (function (link, index) {
        if (!isObject(link)) return;
        var id = String(link.id || link.key || ('quick-' + index));
        var title = String(link.label || link.title || link.name || id);
        var target = String(link.target || link.path || link.url || link.href || '');
        var kind = linkKind(link, target);
        var desc = String(link.desc || link.description || target);
        WB.palette.register({
          id: 'link:' + id,
          title: title,
          subtitle: desc,
          group: '快捷入口',
          keywords: [id, title, desc, target, 'quick link 快捷入口 打开'].join(' '),
          run: function () {
            if (!target) {
              WB.toast('「' + title + '」缺少路径', 'warn');
              return;
            }
            if (kind === 'url') WB.openExternal(target, 'url');
            else WB.openPath(target);
          }
        });
        /* 本地路径额外提供“复制路径” */
        if (kind === 'path' && target) {
          WB.palette.register({
            id: 'copy-link:' + id,
            title: '复制路径 · ' + title,
            subtitle: target,
            group: '操作',
            icon: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/>',
            keywords: 'copy 复制 path 路径 ' + target + ' ' + title,
            run: function () { WB.copy(target); }
          });
        }
      })(links[l], l);
    }

    /* 知识条目：来自 WB.data.knowledge.items */
    var items = WB.data.knowledge && Array.isArray(WB.data.knowledge.items) ? WB.data.knowledge.items : [];
    for (var k = 0; k < items.length; k++) {
      (function (item, index) {
        if (!isObject(item)) return;
        var path = String(item.path || '');
        var title = String(item.title || baseName(path) || ('知识 ' + (index + 1)));
        var tags = Array.isArray(item.tags) ? item.tags.join(' ') : String(item.tags || '');
        var meta = [
          item.rel || path,
          item.size !== undefined ? WB.fmt.bytes(item.size) : '',
          item.mtime ? WB.fmt.rel(item.mtime) : ''
        ].filter(Boolean).join(' · ');
        WB.palette.register({
          id: 'knowledge:' + (path || ('item-' + index)),
          title: title,
          subtitle: meta,
          group: '知识',
          icon: GROUP_ICONS['知识'],
          keywords: [item.rel, path, tags, title, 'knowledge 知识 doc markdown md'].join(' '),
          run: function () {
            if (!path) {
              WB.toast('「' + title + '」缺少文件路径', 'warn');
              return;
            }
            WB.openPath(path);
          }
        });
      })(items[k], k);
    }

    /* 操作：刷新数据（复制路径动作随快捷入口动态生成） */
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
      tickClock();
      if (!clockTimer) clockTimer = setInterval(tickClock, 1000);
      renderSource();
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] chrome init failed', err);
    }

    var searchBtn = document.querySelector('[data-wb="search"]');
    if (searchBtn) {
      searchBtn.addEventListener('click', function (event) {
        event.preventDefault();
        WB.palette.open();
      });
    }

    try {
      seedPaletteCommands();
    } catch (err) {
      if (global.console && global.console.warn) global.console.warn('[WB] palette seed failed', err);
    }

    document.addEventListener('keydown', onGlobalKeydown, true);
    global.addEventListener('hashchange', handleRoute);

    if (!global.location.hash) {
      try {
        global.history.replaceState(null, '', '#/overview');
      } catch (err) { /* file:// 下可能不允许，交给 handleRoute 默认 overview */ }
    }

    try {
      handleRoute();
    } catch (err) {
      if (global.console && global.console.error) global.console.error('[WB] route failed', err);
      var root = document.getElementById('view-root');
      if (root) renderFallback(root, '工作台启动异常', err && err.message ? String(err.message) : String(err));
    }
    emit('wb:booted', {});
  };
})(window);
