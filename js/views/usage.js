/* ============================================================
   AI 工作台 · 用量视图
   范围切换（今日 / 近 7 天 / 近 30 天，存 wb:usage-range）/
   KPI / 手写 SVG 面积图 / 模型分布 / 渠道与用户 / 最近请求
   未配置时展示配置步骤与示例数据说明。
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<path d="M4 19V10M9.3 19V5M14.6 19v-5M20 19v-8"/><path d="M2.5 21h19"/>';

  var RANGE_KEY = 'usage-range';
  var RANGES = [
    { id: 'today', label: '今日', summaryKey: 'today', days: 1 },
    { id: 'd7', label: '近 7 天', summaryKey: 'd7', days: 7 },
    { id: 'd30', label: '近 30 天', summaryKey: 'd30', days: 30 }
  ];
  var state = { range: loadRange() };

  /* ---------------- 工具 ---------------- */
  function esc(value) {
    if (WB.util && typeof WB.util.escape === 'function') return WB.util.escape(value);
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function arr(value) {
    return Array.isArray(value) ? value : [];
  }

  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  function hasNum(value) {
    return value !== null && value !== undefined && value !== '' && isFinite(Number(value));
  }

  function fixed(value, digits) {
    var n = Number(value);
    if (!isFinite(n)) return '—';
    var parts = n.toFixed(digits).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }

  function int(value) {
    return fixed(value, 0);
  }

  function compact(value) {
    var n = num(value);
    var abs = Math.abs(n);
    if (abs >= 1e9) return trim1(n / 1e9) + 'B';
    if (abs >= 1e6) return trim1(n / 1e6) + 'M';
    if (abs >= 1000) return trim1(n / 1000) + 'k';
    return int(n);
  }

  function trim1(n) {
    return String(Math.round(n * 10) / 10);
  }

  function fmtCost(value) {
    if (!hasNum(value)) return '—';
    var n = Number(value);
    if (n === 0) return '$0';
    if (Math.abs(n) < 0.01) return '$' + n.toFixed(4);
    return '$' + fixed(n, 2);
  }

  function pct(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return '0%';
    var p = n * 100;
    return p >= 10 ? String(Math.round(p)) + '%' : String(Math.round(p * 10) / 10) + '%';
  }

  function shortDay(value) {
    var s = String(value === null || value === undefined ? '' : value);
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return m[2] + '.' + m[3];
    return s || '—';
  }

  function fmtAt(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.date && WB.fmt.time) {
      return WB.fmt.date(value).slice(5) + ' ' + WB.fmt.time(value);
    }
    return String(value);
  }

  function rel(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.rel) return WB.fmt.rel(value);
    return String(value);
  }

  function closest(node, selector) {
    while (node && node !== document) {
      if (node.nodeType === 1 && node.matches && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  function toast(text, type) {
    if (WB.toast) { WB.toast(text, type || 'info'); return; }
    if (window.console && console.log) console.log('[WB] ' + text);
  }

  function copyText(text, okMessage) {
    text = String(text === null || text === undefined ? '' : text);
    if (!text) { toast('没有可复制的内容', 'warn'); return; }
    function ok() { toast(okMessage || '已复制', 'success'); }
    function fallback() {
      try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', 'readonly');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
        ok();
      } catch (err) {
        toast('复制失败，请手动选择', 'error');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, fallback);
    } else {
      fallback();
    }
  }

  function openUrl(url) {
    if (!url) { toast('OneAPI 地址未配置', 'warn'); return; }
    if (WB.openExternal) { WB.openExternal(url, 'url'); return; }
    try { window.open(url, '_blank', 'noopener'); } catch (err) { toast('无法打开链接', 'error'); }
  }

  function emptyState(title, desc) {
    return '<div class="wb-empty"><div class="wb-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="wb-empty__desc">' + esc(desc) + '</div>' : '') + '</div>';
  }

  function rangeMeta(id) {
    for (var i = 0; i < RANGES.length; i++) {
      if (RANGES[i].id === id) return RANGES[i];
    }
    return RANGES[1];
  }

  function loadRange() {
    var value = '';
    if (WB.store && typeof WB.store.get === 'function') {
      value = WB.store.get(RANGE_KEY, '');
    } else {
      try {
        value = window.localStorage.getItem('wb:' + RANGE_KEY) || '';
        if (value.charAt(0) === '"') value = JSON.parse(value);
      } catch (err) { value = ''; }
    }
    value = String(value || '');
    return value === 'today' || value === 'd7' || value === 'd30' ? value : 'd7';
  }

  function saveRange(value) {
    if (WB.store && typeof WB.store.set === 'function') {
      WB.store.set(RANGE_KEY, value);
    } else {
      try { window.localStorage.setItem('wb:' + RANGE_KEY, JSON.stringify(value)); } catch (err) { /* ignore */ }
    }
  }

  function isDemo(oneapi, config) {
    return !!(config && config.demo === true) || String(oneapi && oneapi.source || '') === 'demo';
  }

  function configured(oneapi, config) {
    return !!(oneapi && oneapi.configured) || !!(config && config.oneapiConfigured);
  }

  /* ---------------- 数据聚合 ---------------- */
  function sortedSeries(oneapi) {
    var series = arr(oneapi && oneapi.series).slice();
    series.sort(function (a, b) {
      return String(a && a.date || '').localeCompare(String(b && b.date || ''));
    });
    return series;
  }

  function latestDate(series) {
    var latest = '';
    for (var i = 0; i < series.length; i++) {
      var d = String(series[i] && series[i].date || '');
      if (d > latest) latest = d;
    }
    return latest;
  }

  function pickSeries(series, rangeId) {
    if (rangeId === 'today') {
      var today = latestDate(series);
      if (!today) return [];
      var out = [];
      for (var i = 0; i < series.length; i++) {
        if (String(series[i] && series[i].date || '') === today) out.push(series[i]);
      }
      return out;
    }
    var days = rangeMeta(rangeId).days;
    return series.slice(-days);
  }

  function aggregate(points, oneapi) {
    var out = { quota: 0, cost: 0, tokens: 0, promptTokens: 0, completionTokens: 0, requests: 0, hasCost: false };
    var qpu = num(oneapi && oneapi.quotaPerUnit) || 500000;
    for (var i = 0; i < points.length; i++) {
      var p = points[i] || {};
      out.quota += num(p.quota);
      out.tokens += hasNum(p.tokens) ? num(p.tokens) : (num(p.promptTokens) + num(p.completionTokens));
      out.promptTokens += num(p.promptTokens);
      out.completionTokens += num(p.completionTokens);
      out.requests += num(p.requests);
      if (hasNum(p.cost)) { out.cost += num(p.cost); out.hasCost = true; }
    }
    if (!out.hasCost && out.quota > 0) out.cost = out.quota / qpu;
    return out;
  }

  function summaryFor(oneapi, rangeId, points) {
    var key = rangeMeta(rangeId).summaryKey;
    var summary = oneapi && oneapi.summary && oneapi.summary[key];
    if (summary && typeof summary === 'object') {
      return {
        quota: num(summary.quota),
        cost: hasNum(summary.cost) ? num(summary.cost) : null,
        tokens: num(summary.tokens),
        promptTokens: num(summary.promptTokens),
        completionTokens: num(summary.completionTokens),
        requests: num(summary.requests),
        derived: false
      };
    }
    var agg = aggregate(points, oneapi);
    return {
      quota: agg.quota,
      cost: agg.cost,
      tokens: agg.tokens,
      promptTokens: agg.promptTokens,
      completionTokens: agg.completionTokens,
      requests: agg.requests,
      derived: true
    };
  }

  function costText(summary, oneapi) {
    if (summary && hasNum(summary.cost)) return fmtCost(summary.cost);
    if (summary && hasNum(summary.quota) && summary.quota > 0) {
      var qpu = num(oneapi && oneapi.quotaPerUnit) || 500000;
      return fmtCost(num(summary.quota) / qpu);
    }
    return '—';
  }

  /* ---------------- 图表 ---------------- */
  function areaChart(points, rangeId) {
    if (!points.length) {
      return emptyState('该范围没有逐日数据', '采集器会写入近 30 天逐日用量；若刚配置 OneAPI，请先运行采集脚本。');
    }
    var w = 760;
    var h = 250;
    var padL = 52;
    var padR = 52;
    var padT = 18;
    var padB = 30;
    var plotW = w - padL - padR;
    var plotH = h - padT - padB;
    var n = points.length;
    var i;

    var tokens = [];
    var costs = [];
    var maxTokens = 0;
    var maxCost = 0;
    for (i = 0; i < n; i++) {
      var p = points[i] || {};
      var t = hasNum(p.tokens) ? num(p.tokens) : (num(p.promptTokens) + num(p.completionTokens));
      var c = hasNum(p.cost) ? num(p.cost) : 0;
      tokens.push(t);
      costs.push(c);
      if (t > maxTokens) maxTokens = t;
      if (c > maxCost) maxCost = c;
    }
    if (maxTokens <= 0) maxTokens = 1;
    if (maxCost <= 0) maxCost = 0;

    function xAt(idx) {
      if (n === 1) return padL + plotW / 2;
      return padL + plotW * (idx / (n - 1));
    }
    function yToken(v) {
      return padT + plotH - plotH * (v / maxTokens);
    }
    function yCost(v) {
      if (maxCost <= 0) return padT + plotH;
      return padT + plotH - plotH * (v / maxCost);
    }

    var grid = '';
    var labelsY = '';
    var labelsCost = '';
    var g;
    for (g = 0; g <= 4; g++) {
      var yy = padT + plotH * (g / 4);
      grid += '<line class="wv-chart__grid" x1="' + padL + '" y1="' + yy.toFixed(1) +
        '" x2="' + (padL + plotW) + '" y2="' + yy.toFixed(1) + '"></line>';
      labelsY += '<text class="wv-chart__axis" x="' + (padL - 8) + '" y="' + (yy + 3.5).toFixed(1) +
        '" text-anchor="end">' + esc(compact(maxTokens * (1 - g / 4))) + '</text>';
      if (maxCost > 0) {
        labelsCost += '<text class="wv-chart__axis wv-chart__axis--cost" x="' + (padL + plotW + 8) +
          '" y="' + (yy + 3.5).toFixed(1) + '" text-anchor="start">' +
          esc(fmtCost(maxCost * (1 - g / 4))) + '</text>';
      }
    }

    var linePath = '';
    var areaPath = '';
    var dots = '';
    var hits = '';
    var step = n > 1 ? plotW / (n - 1) : plotW;
    for (i = 0; i < n; i++) {
      var x = xAt(i);
      var y = yToken(tokens[i]);
      linePath += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
      if (n <= 14) {
        dots += '<circle class="wv-chart__dot" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.4"></circle>';
      }
      var point = points[i] || {};
      var tip = shortDay(point.date) + '\nToken ' + int(tokens[i]) +
        (maxCost > 0 ? '\n花费 ' + fmtCost(costs[i]) : '') +
        '\n请求 ' + int(point.requests) ;
      var hitW = n === 1 ? plotW : Math.max(step, 8);
      hits += '<rect class="wv-chart__hit" x="' + (x - hitW / 2).toFixed(1) + '" y="' + padT +
        '" width="' + hitW.toFixed(1) + '" height="' + plotH + '"><title>' + esc(tip) + '</title></rect>';
    }
    if (n > 1) {
      areaPath = linePath + 'L' + xAt(n - 1).toFixed(1) + ' ' + (padT + plotH).toFixed(1) +
        'L' + xAt(0).toFixed(1) + ' ' + (padT + plotH).toFixed(1) + 'Z';
    } else {
      dots = '<circle class="wv-chart__dot" cx="' + xAt(0).toFixed(1) + '" cy="' + yToken(tokens[0]).toFixed(1) + '" r="3"></circle>';
    }

    var costPath = '';
    if (maxCost > 0) {
      for (i = 0; i < n; i++) {
        costPath += (i === 0 ? 'M' : 'L') + xAt(i).toFixed(1) + ' ' + yCost(costs[i]).toFixed(1);
      }
    }

    var xLabels = '';
    var tickStep = n > 6 ? Math.ceil((n - 1) / 5) : 1;
    var seen = {};
    for (i = 0; i < n; i += tickStep) {
      xLabels += '<text class="wv-chart__axis" x="' + xAt(i).toFixed(1) + '" y="' + (h - 10) +
        '" text-anchor="middle">' + esc(shortDay(points[i] && points[i].date)) + '</text>';
      seen[i] = true;
    }
    if (!seen[n - 1] && n > 1) {
      xLabels += '<text class="wv-chart__axis" x="' + xAt(n - 1).toFixed(1) + '" y="' + (h - 10) +
        '" text-anchor="middle">' + esc(shortDay(points[n - 1] && points[n - 1].date)) + '</text>';
    }

    var legend = '<div class="wv-legend"><span class="wv-legend__item"><span class="wv-legend__swatch"></span>Token</span>' +
      (maxCost > 0 ? '<span class="wv-legend__item"><span class="wv-legend__swatch wv-legend__swatch--cost"></span>花费（右轴）</span>' : '') +
      '<span class="wb-dim">按日聚合 · 共 ' + n + ' 个数据点</span></div>';

    return '<div class="wv-chart-wrap">' + legend +
      '<svg class="wv-chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' +
      esc(rangeMeta(rangeId).label + '按日 Token 面积图') + '">' +
      '<defs><linearGradient id="wv-usage-fill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#c8ff3d" stop-opacity=".24"></stop>' +
      '<stop offset="100%" stop-color="#c8ff3d" stop-opacity="0"></stop>' +
      '</linearGradient></defs>' +
      grid + labelsY + labelsCost +
      (areaPath ? '<path class="wv-chart__area" d="' + areaPath + '"></path>' : '') +
      (costPath ? '<path class="wv-chart__cost" d="' + costPath + '"></path>' : '') +
      '<path class="wv-chart__line" d="' + linePath + '"></path>' +
      dots + hits + xLabels +
      '</svg></div>';
  }

  /* ---------------- 卡片 ---------------- */
  function toolbarCard(oneapi, demo, isConfigured) {
    var tabs = '';
    for (var i = 0; i < RANGES.length; i++) {
      var r = RANGES[i];
      var active = state.range === r.id;
      tabs += '<button type="button" class="wv-tab' + (active ? ' is-active' : '') +
        '" data-action="range" data-range="' + r.id + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
        esc(r.label) + '</button>';
    }
    var badges = '';
    if (demo) badges += '<span class="wb-badge wb-badge--amber">示例数据</span>';
    if (oneapi && oneapi.flavor) badges += '<span class="wb-badge">' + esc(oneapi.flavor) + '</span>';
    if (oneapi && oneapi.version) badges += '<span class="wb-badge">' + esc(oneapi.version) + '</span>';
    if (!isConfigured) badges += '<span class="wb-badge wb-badge--muted">未配置</span>';

    var actions = '';
    if (oneapi && oneapi.baseUrl) {
      actions += '<button type="button" class="wb-btn wb-btn--sm" data-action="open-url" data-url="' +
        esc(oneapi.baseUrl) + '">打开 OneAPI 后台</button>';
    } else {
      actions += '<button type="button" class="wb-btn wb-btn--sm" disabled title="请先在设置中配置 OneAPI">打开 OneAPI 后台</button>' +
        '<button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="settings">去配置</button>';
    }

    return '<section class="wb-card col-12 wv-toolbar">' +
      '<div class="wv-card-head"><div class="wv-toolbar__left">' +
      '<div class="wb-section-title">用量范围</div>' +
      '<div class="wv-tabs" role="group" aria-label="用量范围">' + tabs + '</div>' +
      '</div><div class="wv-actions">' + badges + actions + '</div></div>' +
      (oneapi && oneapi.baseUrl ? '<div class="wv-toolbar__url wv-mono">' + esc(oneapi.baseUrl) + '</div>' : '') +
      '</section>';
  }

  function setupCard(oneapi, demo) {
    var html = '<div class="wv-card-head"><div class="wb-section-title">连接 OneAPI' +
      '<span class="wb-muted">未配置 · 仅本机读取</span></div>' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="cp config.example.json config.json &amp;&amp; chmod 600 config.json">复制初始化命令</button></div>';
    if (demo) {
      html += '<div class="wv-callout wv-callout--amber">当前显示的是<strong>示例数据</strong>，仅用于展示布局，不代表真实用量。配置 OneAPI 后重新采集即可替换。</div>';
    }
    html += '<ol class="wv-step-list">' +
      '<li class="wv-step"><span class="wv-step__num">1</span><div class="wv-step__body">复制示例配置到 <code>config.json</code>：' +
      '<code>cp config.example.json config.json &amp;&amp; chmod 600 config.json</code></div></li>' +
      '<li class="wv-step"><span class="wv-step__num">2</span><div class="wv-step__body">填写 <code>oneapi.base_url</code> 与 <code>oneapi.access_token</code>。' +
      'access_token 是 OneAPI 控制台「设置」生成的系统访问令牌，<strong>不是</strong> <code>sk-</code> 推理令牌。</div></li>' +
      '<li class="wv-step"><span class="wv-step__num">3</span><div class="wv-step__body">运行 <code>python3 scripts/collect.py</code>，采集近 30 天日志并写入 <code>data/workbench-data.js</code>。</div></li>' +
      '<li class="wv-step"><span class="wv-step__num">4</span><div class="wv-step__body">刷新本页；token 只保存在本机 config.json（0600），页面只显示掩码。</div></li>' +
      '</ol>' +
      '<div class="wv-card-foot"><span class="wb-dim">未配置时，其他模块（Agent / 会话 / 项目 / 知识）仍使用真实本机数据。</span>' +
      '<span class="wv-actions"><button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="settings">查看字段说明</button></span></div>';
    return '<section class="wb-card col-12">' + html + '</section>';
  }

  function noticeCard(oneapi, demo, isConfigured, points, summary) {
    if (oneapi && oneapi.error) {
      return '<section class="wb-card col-12"><div class="wv-callout wv-callout--red">OneAPI 采集失败：' +
        esc(oneapi.error) + '</div><div class="wv-card-foot"><span class="wb-dim">失败只影响用量模块，不影响本机其他数据。</span>' +
        '<span class="wv-actions"><button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="python3 scripts/collect.py">复制重新采集命令</button></span></div></section>';
    }
    if (!isConfigured) return '';
    if (demo) {
      return '<section class="wb-card col-12"><div class="wv-callout wv-callout--amber">当前用量来自<strong>示例数据</strong>（source=demo）。' +
        '配置真实 OneAPI 后重新采集即可；示例数据会一直明确标注。</div>' +
        '<div class="wv-card-foot"><span class="wb-dim">示例数据说明见设置页。</span>' +
        '<span class="wv-actions"><button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="settings">去配置</button></span></div></section>';
    }
    if (!points.length && !(summary && summary.requests)) {
      return '<section class="wb-card col-12"><div class="wv-callout wv-callout--amber">已配置 OneAPI，但还没有采集到用量数据。' +
        '运行 <code>python3 scripts/collect.py</code> 后刷新本页。</div></section>';
    }
    return '';
  }

  function kpiCard(summary, oneapi, rangeId) {
    var avg = summary && summary.requests > 0 ? num(summary.tokens) / num(summary.requests) : 0;
    var cost = costText(summary, oneapi);
    var meta = rangeMeta(rangeId);
    return '<section class="wb-card col-12">' +
      '<div class="wv-card-head"><div class="wb-section-title">' + esc(meta.label) + ' KPI' +
      (summary && summary.derived ? '<span class="wb-badge wb-badge--muted">由逐日数据推算</span>' : '') +
      '</div><span class="wb-dim">quota 按 ' + esc(int(num(oneapi && oneapi.quotaPerUnit) || 500000)) + ' = $1 换算</span></div>' +
      '<div class="wv-kpi-grid">' +
      '<div class="wv-stat"><div class="wb-kpi__value wb-kpi__value--lime">' + esc(cost) + '</div><div class="wb-kpi__label">花费（USD）</div></div>' +
      '<div class="wv-stat"><div class="wb-kpi__value">' + esc(int(summary && summary.tokens)) + '</div><div class="wb-kpi__label">Token</div>' +
      '<div class="wb-kpi__delta">输入 ' + esc(compact(summary && summary.promptTokens)) + ' · 输出 ' + esc(compact(summary && summary.completionTokens)) + '</div></div>' +
      '<div class="wv-stat"><div class="wb-kpi__value">' + esc(int(summary && summary.requests)) + '</div><div class="wb-kpi__label">请求数</div></div>' +
      '<div class="wv-stat"><div class="wb-kpi__value">' + esc(compact(avg)) + '</div><div class="wb-kpi__label">平均每次请求 Token</div></div>' +
      '</div></section>';
  }

  function chartCard(points, rangeId) {
    return '<section class="wb-card col-8">' +
      '<div class="wv-card-head"><div class="wb-section-title">按日趋势' +
      '<span class="wb-muted">' + esc(rangeMeta(rangeId).label) + '</span></div>' +
      '<span class="wb-badge">SVG</span></div>' +
      areaChart(points, rangeId) + '</section>';
  }

  function modelsCard(oneapi, summary) {
    var models = arr(oneapi && oneapi.byModel).slice();
    models.sort(function (a, b) {
      var sa = hasNum(a && a.share) ? num(a.share) : num(a && a.tokens);
      var sb = hasNum(b && b.share) ? num(b.share) : num(b && b.tokens);
      return sb - sa || num(b && b.tokens) - num(a && a.tokens);
    });
    if (models.length > 8) models = models.slice(0, 8);
    var totalTokens = 0;
    var totalRequests = 0;
    var i;
    for (i = 0; i < models.length; i++) {
      totalTokens += num(models[i] && models[i].tokens);
      totalRequests += num(models[i] && models[i].requests);
    }
    var html = '<div class="wv-card-head"><div class="wb-section-title">模型分布' +
      '<span class="wb-muted">' + arr(oneapi && oneapi.byModel).length + ' 个</span></div>' +
      '<span class="wb-badge">按 Token</span></div>';
    if (!models.length) {
      html += emptyState('没有模型分布数据', '需要采集到消费日志后才有模型维度。');
      return '<section class="wb-card col-4">' + html + '</section>';
    }
    html += '<div class="wv-bars">';
    for (i = 0; i < models.length; i++) {
      var model = models[i] || {};
      var base = hasNum(model.share) ? num(model.share) : (totalTokens > 0 ? num(model.tokens) / totalTokens : (totalRequests > 0 ? num(model.requests) / totalRequests : 0));
      var width = Math.max(2, Math.min(100, base * 100));
      html += '<div class="wv-bar-row">' +
        '<div class="wv-bar-head"><span class="wv-truncate" title="' + esc(model.model || '') + '">' +
        esc(model.model || '未知模型') + '</span><span class="wv-num">' + esc(pct(base)) + '</span></div>' +
        '<div class="wv-bar-track"><div class="wv-bar-fill" style="width:' + width.toFixed(1) + '%"></div></div>' +
        '<div class="wv-bar-meta"><span>' + esc(compact(model.tokens)) + ' token</span>' +
        '<span>' + esc(int(model.requests)) + ' 次</span>' +
        '<span>' + esc(costText(model, oneapi)) + '</span></div>' +
        '</div>';
    }
    html += '</div>';
    if (summary && summary.tokens) {
      html += '<div class="wv-card-foot"><span class="wb-dim">占比按 Token 计算；无 share 字段时前端自行推算。</span></div>';
    }
    return '<section class="wb-card col-4">' + html + '</section>';
  }

  function channelNameMap(oneapi) {
    var map = {};
    var channels = arr(oneapi && oneapi.byChannel);
    for (var i = 0; i < channels.length; i++) {
      var c = channels[i] || {};
      if (c.channel !== undefined && c.channel !== null) map[String(c.channel)] = c.name || String(c.channel);
    }
    return map;
  }

  function channelCard(oneapi) {
    var rows = arr(oneapi && oneapi.byChannel).slice();
    rows.sort(function (a, b) {
      return num(b && b.quota) - num(a && a.quota);
    });
    var source = String(oneapi && oneapi.source || '');
    var badge = source === 'admin' ? '管理员日志' : (source === 'demo' ? '示例数据' : '可能不完整');
    var badgeClass = source === 'admin' ? '' : (source === 'demo' ? ' wb-badge--amber' : '');
    var html = '<div class="wv-card-head"><div class="wb-section-title">渠道' +
      '<span class="wb-muted">' + rows.length + ' 个</span></div>' +
      '<span class="wb-badge' + badgeClass + '">' + esc(badge) + '</span></div>';
    if (!rows.length) {
      html += emptyState('没有渠道数据', source === 'admin' ? '本次采集未返回渠道维度。' : '渠道名称通常需要管理员令牌；个人日志可能只有渠道 ID。');
    } else {
      if (source === 'demo') {
        html += '<div class="wv-mini-note">当前为示例数据，渠道维度仅用于演示，与真实 OneAPI 后台无关。</div>';
      } else if (source !== 'admin') {
        html += '<div class="wv-mini-note">当前为个人日志（self），渠道名称可能缺失，仅显示日志中的渠道 ID。</div>';
      }
      html += '<div class="wv-table-wrap"><table class="wb-table wv-table"><thead><tr>' +
        '<th>渠道</th><th class="is-right">花费</th><th class="is-right">请求</th></tr></thead><tbody>';
      var limit = Math.min(rows.length, 12);
      for (var i = 0; i < limit; i++) {
        var row = rows[i] || {};
        html += '<tr><td><span class="wv-mono">' + esc(row.name || ('#' + (row.channel !== undefined ? row.channel : '?'))) + '</span></td>' +
          '<td class="is-right">' + esc(costText(row, oneapi)) + '</td>' +
          '<td class="is-right">' + esc(int(row.requests)) + '</td></tr>';
      }
      html += '</tbody></table></div>';
      if (rows.length > limit) html += '<div class="wv-card-foot"><span class="wb-dim">仅展示前 ' + limit + ' 个渠道</span></div>';
    }
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  function userCard(oneapi) {
    var rows = arr(oneapi && oneapi.byUser).slice();
    rows.sort(function (a, b) {
      return num(b && b.quota) - num(a && a.quota);
    });
    var source = String(oneapi && oneapi.source || '');
    var badge = source === 'admin' ? '管理员日志' : (source === 'demo' ? '示例数据' : '可能不完整');
    var badgeClass = source === 'admin' ? '' : (source === 'demo' ? ' wb-badge--amber' : '');
    var html = '<div class="wv-card-head"><div class="wb-section-title">用户' +
      '<span class="wb-muted">' + rows.length + ' 个</span></div>' +
      '<span class="wb-badge' + badgeClass + '">' + esc(badge) + '</span></div>';
    if (!rows.length) {
      html += emptyState('没有用户数据', source === 'admin' ? '本次采集未返回用户维度。' : '按用户的汇总通常需要管理员日志权限。');
    } else {
      if (source === 'demo') {
        html += '<div class="wv-mini-note">当前为示例数据，用户维度仅用于演示，与真实账号无关。</div>';
      } else if (source !== 'admin') {
        html += '<div class="wv-mini-note">当前为个人日志（self），用户维度只包含令牌对应的账号。</div>';
      }
      html += '<div class="wv-table-wrap"><table class="wb-table wv-table"><thead><tr>' +
        '<th>用户</th><th class="is-right">花费</th><th class="is-right">请求</th></tr></thead><tbody>';
      var limit = Math.min(rows.length, 12);
      for (var i = 0; i < limit; i++) {
        var row = rows[i] || {};
        html += '<tr><td>' + esc(row.user || '未知用户') + '</td>' +
          '<td class="is-right">' + esc(costText(row, oneapi)) + '</td>' +
          '<td class="is-right">' + esc(int(row.requests)) + '</td></tr>';
      }
      html += '</tbody></table></div>';
      if (rows.length > limit) html += '<div class="wv-card-foot"><span class="wb-dim">仅展示前 ' + limit + ' 个用户</span></div>';
    }
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  function recentCard(oneapi) {
    var rows = arr(oneapi && oneapi.recent).slice();
    rows.sort(function (a, b) {
      return String(b && b.at || '').localeCompare(String(a && a.at || ''));
    });
    var names = channelNameMap(oneapi);
    var html = '<div class="wv-card-head"><div class="wb-section-title">最近请求' +
      '<span class="wb-muted">' + rows.length + ' 条</span></div>' +
      '<span class="wb-badge">消费日志</span></div>';
    if (!rows.length) {
      html += emptyState('没有最近请求', '采集器拉取消费日志后，这里会显示最近请求明细。');
    } else {
      html += '<div class="wv-table-wrap wv-table-wrap--scroll"><table class="wb-table wv-table wv-table--recent"><thead><tr>' +
        '<th>时间</th><th>模型</th><th class="is-right">Token</th><th class="is-right">额度 / 花费</th>' +
        '<th>渠道</th><th>用户</th><th class="is-right">耗时</th></tr></thead><tbody>';
      var limit = Math.min(rows.length, 30);
      for (var i = 0; i < limit; i++) {
        var row = rows[i] || {};
        var tokens = hasNum(row.tokens) ? row.tokens : (num(row.promptTokens) + num(row.completionTokens));
        var channel = row.channel !== undefined && row.channel !== null ? String(row.channel) : '';
        var chLabel = channel ? (names[channel] || ('#' + channel)) : '—';
        html += '<tr>' +
          '<td class="is-nowrap"><span title="' + esc(row.at || '') + '">' + esc(fmtAt(row.at)) + '</span>' +
          '<span class="wv-sub block">' + esc(row.at ? rel(row.at) : '') + '</span></td>' +
          '<td><span class="wv-truncate wv-cell-model" title="' + esc(row.model || '') + '">' + esc(row.model || '—') + '</span>' +
          (row.tokenName ? '<span class="wv-sub block">' + esc(row.tokenName) + '</span>' : '') + '</td>' +
          '<td class="is-right wv-num">' + esc(int(tokens)) + '</td>' +
          '<td class="is-right"><span class="wv-num">' + esc(int(row.quota)) + '</span>' +
          '<span class="wv-sub block">' + esc(costText(row, oneapi)) + '</span></td>' +
          '<td>' + esc(chLabel) + '</td>' +
          '<td>' + esc(row.user || '—') + '</td>' +
          '<td class="is-right wv-num">' + (hasNum(row.elapsedMs) ? esc(int(row.elapsedMs)) + ' ms' : '—') + '</td>' +
          '</tr>';
      }
      html += '</tbody></table></div>';
      if (rows.length > limit) html += '<div class="wv-card-foot"><span class="wb-dim">仅展示最近 ' + limit + ' 条，共 ' + rows.length + ' 条</span></div>';
    }
    return '<section class="wb-card col-12">' + html + '</section>';
  }

  /* ---------------- 事件 ---------------- */
  function bind(root) {
    if (root.__wvUsageBound) return;
    root.__wvUsageBound = true;
    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'usage') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'range') {
        var value = target.getAttribute('data-range');
        if (value !== 'today' && value !== 'd7' && value !== 'd30') return;
        state.range = value;
        saveRange(value);
        render(root);
      } else if (action === 'goto') {
        if (WB.navigate) WB.navigate(target.getAttribute('data-view') || 'usage');
      } else if (action === 'open-url') {
        openUrl(target.getAttribute('data-url'));
      } else if (action === 'copy') {
        copyText(target.getAttribute('data-copy'));
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  function render(root) {
    var data = WB.data || {};
    var config = data.config || {};
    var oneapi = data.oneapi || {};
    var demo = isDemo(oneapi, config);
    var isConfigured = configured(oneapi, config);
    var series = sortedSeries(oneapi);
    var points = pickSeries(series, state.range);
    var summary = summaryFor(oneapi, state.range, points);

    bind(root);
    root.innerHTML = '<div class="view-grid">' +
      toolbarCard(oneapi, demo, isConfigured) +
      noticeCard(oneapi, demo, isConfigured, points, summary) +
      (isConfigured ? '' : setupCard(oneapi, demo)) +
      kpiCard(summary, oneapi, state.range) +
      chartCard(points, state.range) +
      modelsCard(oneapi, summary) +
      channelCard(oneapi) +
      userCard(oneapi) +
      recentCard(oneapi) +
      '</div>';
  }

  WB.registerView({
    id: 'usage',
    label: '用量',
    icon: ICON,
    render: render
  });
})();
