/* ============================================================
   AI 工作台 · 今日单页
   单列 feed：用量 → Agent/会话 → 项目 → 知识 → 提醒
   会话详情 / 用量详情 / 设置 走右侧抽屉
   ============================================================ */
(function (global) {
  'use strict';

  var WB = global.WB;
  if (!WB || !WB.fmt) return;

  var document = global.document;
  var fmt = WB.fmt;
  var util = WB.util;
  var H = (WB.home = WB.home || {});

  var FAVICON_STAR = '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><circle cx="12" cy="12" r="3"/>';
  var WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  /* ---------------- 小工具 ---------------- */
  function money(n) { return fmt.money(util.num(n, 0)); }

  function hoursSince(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return 0;
    return (Date.now() - d.getTime()) / 3600000;
  }

  function rel(value) {
    if (!value) return '—';
    return fmt.rel(value);
  }

  function sum(list, key) {
    var total = 0;
    for (var i = 0; i < list.length; i++) total += util.num(list[i] && list[i][key], 0);
    return total;
  }

  function byTimeDesc(key) {
    return function (a, b) {
      var ta = a && a[key] ? new Date(a[key]).getTime() : 0;
      var tb = b && b[key] ? new Date(b[key]).getTime() : 0;
      return tb - ta;
    };
  }

  /* ---------- 日志覆盖口径（logTruncated / logCoverageHours） ---------- */
  function coverageOf(oneapi) {
    var src = oneapi || {};
    var hours = util.num(src.logCoverageHours, 0);
    /* 双读兼容：oneapi.logTruncated 与 oneapi.xray.logTruncated */
    var truncated = src.logTruncated === true || !!(src.xray && src.xray.logTruncated === true);
    /* logTodayComplete 优先：最老日志早于今天 0 点 → 今日聚合完整 */
    var todayComplete;
    if (typeof src.logTodayComplete === 'boolean') todayComplete = src.logTodayComplete;
    else if (src.xray && typeof src.xray.logTodayComplete === 'boolean') todayComplete = src.xray.logTodayComplete;
    else todayComplete = !truncated || hours >= 24;
    var todayReqs = util.num(src.summary && src.summary.today && src.summary.today.requests, 0);
    return {
      truncated: truncated,
      hours: hours,
      entries: util.num(src.logEntries, 0) || todayReqs,
      todayComplete: todayComplete,
      partialToday: truncated && !todayComplete,
      needCoverageLabel: (todayComplete !== true) || truncated === true,
      sparse7: truncated && (hours <= 0 || hours < 24 * 7),
      sparse30: truncated && (hours <= 0 || hours < 24 * 30)
    };
  }

  /** 截断时只保留覆盖范围内的序列，避免把所有日志都算到某一天形成单点尖峰 */
  function seriesInCoverage(oneapi) {
    var list = util.arr(oneapi && oneapi.series);
    var cov = coverageOf(oneapi);
    if (!cov.truncated) return list;
    var oldest = oneapi && oneapi.logOldestAt ? new Date(oneapi.logOldestAt) : null;
    if (oldest && !isNaN(oldest.getTime())) {
      var kept = [];
      for (var i = 0; i < list.length; i++) {
        var d = new Date(String(list[i].date) + 'T00:00:00');
        /* 该日桶与 [oldest, now] 有交集才保留（单日桶 end > oldest） */
        if (!isNaN(d.getTime()) && d.getTime() + 86400000 > oldest.getTime()) kept.push(list[i]);
      }
      return kept;
    }
    if (cov.hours > 0) return list.slice(-Math.max(1, Math.ceil(cov.hours / 24)));
    return list.slice(-1);
  }

  function coverageBanner(cov) {
    return '日志覆盖 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分时段') +
      '（' + (cov.entries || '—') + ' 条）· ' +
      (cov.todayComplete ? '今日完整' : '今日仅部分窗口') +
      ' · 7 / 30 天数据不足';
  }

  /* ---------- 采集健康（ops.health） ---------- */
  function healthStats() {
    var ops = WB.data.ops;
    var h = ops && ops.health;
    if (!h) return null;
    var c = h.collector || {};
    var stale = h.stale === true || c.stale === true || String(c.status || '').toLowerCase() === 'stale';
    var age = util.num(h.dataAgeSec, 0);
    var ageText = age < 120 ? Math.round(age) + ' 秒' : (age < 3600 ? Math.round(age / 60) + ' 分钟' : (Math.round(age / 360) / 10) + ' 小时');
    var counts = h.counts || {};
    var countsText = ['agents', 'sessions', 'projects', 'knowledge'].map(function (key) {
      if (counts[key] === undefined) return '';
      return key.charAt(0).toUpperCase() + ':' + util.num(counts[key], 0);
    }).filter(Boolean).join(' / ');
    return {
      stale: stale,
      status: String(c.status || 'unknown'),
      ageText: ageText,
      countsText: countsText,
      reason: String(c.reason || '')
    };
  }

  function renderHealthBar() {
    var host = document.getElementById('wb-health');
    if (!host) return;
    var st = healthStats();
    if (!st || !st.stale) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    host.innerHTML = '';
    var bar = util.el('div', 'td-banner td-health is-stale');
    bar.appendChild(util.el('b', 'td-health__tag', 'STALE'));
    bar.appendChild(document.createTextNode(' 采集过期 · 数据 ' + st.ageText + '未更新'));
    if (st.countsText) bar.appendChild(util.el('span', '', ' · ' + st.countsText));
    if (st.reason) bar.appendChild(util.el('span', '', ' · ' + st.reason));
    host.appendChild(bar);
  }

  function section(id, title, sub) {
    var card = util.el('section', 'td-card');
    card.id = id;
    var head = util.el('div', 'td-card__head');
    var heading = util.el('h2', 'td-card__title', title);
    head.appendChild(heading);
    if (sub) head.appendChild(util.el('span', 'td-card__sub', sub));
    head.appendChild(util.el('span', 'td-card__spacer'));
    card.appendChild(head);
    return { card: card, head: head };
  }

  function moreButton(label, run) {
    var btn = util.el('button', 'td-more');
    btn.type = 'button';
    btn.innerHTML = label + ' ' + util.svg('<path d="M9 6l6 6-6 6"/>', 13);
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      run();
    });
    return btn;
  }

  /* ---------------- 图表 ---------------- */
  /**
   * 折线 + 面积图（纯 SVG，数值内联，无文本注入）
   * items: [{ label, value }]
   */
  function lineChart(items, height) {
    var h = height || 96;
    var w = 600;
    var padX = 2;
    var padY = 8;
    var base = h - padY;
    var wrap = util.el('div', 'td-chart');
    if (!items || items.length < 2) {
      wrap.appendChild(util.el('div', 'td-empty', '暂无趋势数据'));
      return wrap;
    }

    var min = Infinity;
    var max = -Infinity;
    var i;
    for (i = 0; i < items.length; i++) {
      var v = util.num(items[i].value, 0);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (min === max) {
      min = 0;
      if (max === 0) max = 1;
    }
    var span = max - min;
    var innerW = w - padX * 2;
    var step = items.length > 1 ? innerW / (items.length - 1) : 0;

    var pts = [];
    for (i = 0; i < items.length; i++) {
      var x = padX + step * i;
      var y = padY + (1 - (util.num(items[i].value, 0) - min) / span) * (base - padY);
      pts.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }

    var line = 'M' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' L');
    var area = line + ' L' + pts[pts.length - 1][0] + ',' + base + ' L' + pts[0][0] + ',' + base + ' Z';
    var grid = '';
    for (var g = 0; g < 3; g++) {
      var gy = padY + ((base - padY) / 3) * g;
      grid += '<line class="td-chart__grid" x1="0" y1="' + gy + '" x2="' + w + '" y2="' + gy + '"></line>';
    }
    var last = pts[pts.length - 1];

    wrap.innerHTML =
      '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-label="趋势图">' +
      grid +
      '<path class="td-chart__area" d="' + area + '"></path>' +
      '<path class="td-chart__line" d="' + line + '"></path>' +
      '<circle class="td-chart__dot" cx="' + last[0] + '" cy="' + last[1] + '" r="3"></circle>' +
      '</svg>';

    var axis = util.el('div', 'td-chart__axis');
    axis.appendChild(util.el('span', '', items[0].label || ''));
    axis.appendChild(util.el('span', '', items[items.length - 1].label || ''));
    wrap.appendChild(axis);
    return wrap;
  }

  function barList(rows, valueKey, labelKey, maxValue, tone) {
    var box = util.el('div', 'td-bars');
    if (!rows || !rows.length) {
      box.appendChild(util.el('div', 'td-empty', '暂无数据'));
      return box;
    }
    var scale = maxValue || 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i] || {};
      var value = util.num(row[valueKey], 0);
      var pct = scale > 0 ? Math.max(2, Math.round((value / scale) * 100)) : 0;
      var item = util.el('div', 'td-bar');
      var top = util.el('div', 'td-bar__top');
      var rowLabel = row[labelKey];
      var missing = rowLabel === undefined || rowLabel === null || rowLabel === '' ||
        /^(unknown|n\/a|na|null|undefined)$/i.test(String(rowLabel).trim());
      if (missing) {
        rowLabel = labelKey === 'user' ? '未解析用户' : (labelKey === 'name' ? '未知渠道' : '—');
      }
      top.appendChild(util.el('span', 'td-bar__name', String(rowLabel)));
      top.appendChild(util.el('span', 'td-bar__value', money(value)));
      item.appendChild(top);
      var track = util.el('div', 'td-bar__track');
      var fill = util.el('div', 'td-bar__fill' + (tone === 'cyan' ? ' td-bar__fill--cyan' : ''));
      fill.style.setProperty('--i', String(i));
      fill.style.width = pct + '%';
      track.appendChild(fill);
      item.appendChild(track);
      box.appendChild(item);
    }
    return box;
  }

  /* ---------------- 提醒推导 ---------------- */
  function buildReminders() {
    var data = WB.data;
    var oneapi = data.oneapi || {};
    var cov = coverageOf(oneapi);
    var out = [];

    /* 1) 上游显式提供的提醒（wb-data.reminders）优先，兼容字符串 / 对象 */
    var explicit = util.arr(data.reminders);
    for (var r = 0; r < explicit.length; r++) {
      var item = explicit[r];
      if (typeof item === 'string') {
        out.push({ kind: 'info', text: item, meta: '提醒' });
      } else if (item && typeof item === 'object') {
        var level = String(item.level || item.kind || item.type || 'info').toLowerCase();
        if (level === 'p0' || level === 'error' || level === 'block') level = 'block';
        else if (level === 'warn' || level === 'warning' || level === 'p1') level = 'warn';
        else level = 'info';
        out.push({
          kind: level,
          text: String(item.text || item.title || item.message || ''),
          meta: String(item.meta || item.tag || '提醒')
        });
      }
    }

    /* 2) 数据健康 */
    if (!WB.hasData) {
      out.push({ kind: 'block', text: '未找到 data/workbench-data.js，今日页为空态', meta: 'P0' });
    } else if (oneapi.source === 'demo' || String(oneapi.mode || '') === 'none') {
      out.push({ kind: 'block', text: 'OneAPI 未连接，菜单栏「连接 OneAPI…」登录后查看真实用量', meta: 'P0' });
    } else if (oneapi.source === 'unavailable' || oneapi.needsConnect) {
      out.push({ kind: 'block', text: 'OneAPI 会话已失效，请重新连接', meta: 'P0' });
    } else if (String(oneapi.source || '') === 'billing' || String(oneapi.mode || '') === 'billing') {
      out.push({ kind: 'info', text: '当前仅总额度：登录 OneAPI 后可查看每日/模型明细', meta: '额度' });
    } else if (oneapi.error) {
      out.push({ kind: 'block', text: 'OneAPI 采集报错：' + String(oneapi.error).slice(0, 80), meta: 'P0' });
    }

    /* 2.5) 日志覆盖不足 */
    if (oneapi.logTruncated) {
      out.push({
        kind: cov.todayComplete ? 'info' : 'warn',
        text: cov.todayComplete
          ? '日志被截断：今日完整，7 / 30 天数据不足'
          : ('日志被截断：仅覆盖最近 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分时段')),
        meta: '范围'
      });
    }

    /* 3) 未提交改动最多的项目（最多 2 条） */
    var dirty = util.arr(data.projects)
      .filter(function (p) { return util.num(p && p.dirty, 0) > 0; })
      .sort(function (a, b) { return util.num(b.dirty, 0) - util.num(a.dirty, 0); });
    for (var d = 0; d < dirty.length && d < 2; d++) {
      out.push({
        kind: 'warn',
        text: util.displayText(dirty[d].rel || dirty[d].name, { fallback: '项目' }) + ' 有 ' + util.num(dirty[d].dirty, 0) + ' 个未提交改动',
        meta: 'WIP'
      });
    }

    /* 4) 停滞的活跃会话 */
    var stale = util.arr(data.sessions).filter(function (s) {
      return s && s.active === true && hoursSince(s.lastAt) > 6;
    });
    if (stale.length) {
      out.push({
        kind: 'warn',
        text: stale.length + ' 个标记活跃的会话超过 6 小时无更新',
        meta: '会话'
      });
    }

    /* 5) 最近 24h 有改动的项目（取最新 1 条） */
    var fresh = util.arr(data.projects)
      .filter(function (p) { return p && hoursSince(p.lastModified) < 24; })
      .sort(byTimeDesc('lastModified'));
    if (fresh.length) {
      out.push({
        kind: 'info',
        text: util.displayText(fresh[0].rel || fresh[0].name, { fallback: '项目' }) + ' 最近 24 小时有改动',
        meta: 'INFO'
      });
    }

    return out.slice(0, 6);
  }

  /* ============================================================
     Hero：今日 · 日期 + 额度环（account.usedUsd / remainingUsd）
     ============================================================ */
  function heroBand() {
    var now = new Date();
    var oneapi = WB.data.oneapi || {};
    var account = oneapi.account || {};
    var billing = oneapi.billing || (oneapi.summary && oneapi.summary.billing) || {};

    var used = null;
    var remain = null;
    var ringSource = '';
    var ringKind = 'none';
    var qi = oneapi.quotaInfo || {};
    if (util.num(qi.monthlyLimit, 0) > 0) {
      used = util.num(qi.monthlyUsed, 0);
      remain = util.num(qi.monthlyRemaining, 0);
      ringSource = '本月额度';
      ringKind = 'monthly';
    } else if (account.usedUsd != null) {
      used = util.num(account.usedUsd, 0);
      remain = util.num(account.remainingUsd, 0);
      ringSource = '账户额度';
      ringKind = 'budget';
    } else if (billing.totalUsageUsd != null) {
      used = util.num(billing.totalUsageUsd, 0);
      remain = util.num(billing.remainingUsd, 0);
      ringSource = '总额度';
      ringKind = 'billing';
    }
    var total = (ringKind === 'monthly') ? util.num(qi.monthlyLimit, 0) : ((used != null && remain != null) ? used + remain : 0);
    var hasRing = ringKind !== 'none' && total > 0;
    var ratio = hasRing ? Math.min(1, Math.max(0, remain / total)) : 0;
    var cap = '余额';
    var note = hasRing ? (ringKind === 'monthly'
      ? ('本月已用 ' + money(used) + ' · 剩余 ' + money(remain) + ' / 上限 ' + money(total))
      : (ringSource + ' · 剩余 ' + money(remain) + ' / 总额 ' + money(total))) : '';

    /* 降级：没有 account/billing 时，用「今日占 30 天」的真实占比驱动环 */
    if (!hasRing && !oneapi.logTruncated) {
      var d30cost = util.num((oneapi.summary && oneapi.summary.d30 || {}).cost, 0);
      var todayCost = util.num((oneapi.summary && oneapi.summary.today || {}).cost, 0);
      if (d30cost > 0) {
        ratio = Math.min(1, Math.max(0, todayCost / d30cost));
        hasRing = true;
        cap = '占 30 天';
        note = '额度未接入 · 显示 30 天占比';
      } else {
        note = '连接 OneAPI 后显示额度';
      }
    }
    var pctNum = Math.round(ratio * 100);

    var hero = util.el('section', 'td-hero');
    hero.id = 'sec-hero';

    var main = util.el('div', 'td-hero__main');
    main.appendChild(util.el('div', 'td-hero__eyebrow',
      'TODAY · ' + fmt.date(now) + ' ' + WEEKDAYS[now.getDay()]));

    var title = util.el('h1', 'td-hero__title');
    title.appendChild(util.el('span', '', '今日'));
    title.appendChild(util.el('span', 'td-hero__date',
      '· ' + ('0' + (now.getMonth() + 1)).slice(-2) + '.' + ('0' + now.getDate()).slice(-2)));
    main.appendChild(title);

    main.appendChild(util.el('p', 'td-hero__meta', '用量、会话、项目与知识，一屏看完 · ⌘K 直达任意条目'));
    hero.appendChild(main);

    var side = util.el('div', 'td-hero__side');
    var ring = util.el('div', 'td-hero__ring' + (hasRing ? '' : ' is-empty'));
    ring.setAttribute('role', 'img');
    ring.setAttribute('aria-label', hasRing
      ? (cap === '余额' ? ('余额 ' + pctNum + '%') : ('今日占 30 天 ' + pctNum + '%'))
      : '额度数据未接入');
    ring.title = hasRing
      ? (note + (remain != null ? '（' + ringSource + '）' : ''))
      : '额度环读取 oneapi.account.usedUsd / remainingUsd，缺失时回退为今日 / 30 天占比';

    var usedRing = util.el('div', 'td-hero__used');
    usedRing.style.setProperty('--u', hasRing ? String(1 - pctNum / 100) : '0');
    ring.appendChild(usedRing);

    if (hasRing) {
      var flame = util.el('div', 'td-hero__flame');
      flame.style.setProperty('--deg', pctNum * 3.6 + 'deg');
      ring.appendChild(flame);
    }

    var dial = util.el('div', 'td-hero__dial');
    dial.style.setProperty('--p', hasRing ? String(pctNum / 100) : '0');
    ring.appendChild(dial);

    if (hasRing) {
      var spin = util.el('div', 'td-hero__spin');
      spin.appendChild(util.el('span', 'td-hero__dot'));
      ring.appendChild(spin);
    }

    var hole = util.el('div', 'td-hero__hole');
    var pctEl = util.el('b', 'td-hero__pct' + (hasRing ? '' : ' is-empty'), hasRing ? pctNum + '%' : '—');
    if (hasRing) {
      pctEl.setAttribute('data-count-to', String(pctNum));
      pctEl.setAttribute('data-count-fmt', 'pct');
    }
    hole.appendChild(pctEl);
    hole.appendChild(util.el('span', 'td-hero__cap', hasRing ? cap : '未接入'));
    ring.appendChild(hole);
    side.appendChild(ring);

    side.appendChild(util.el('div', 'td-hero__ring-note', note));
    hero.appendChild(side);

    return hero;
  }

  /* ============================================================
     区块 1：用量
     ============================================================ */

  /* ---------- T-T2：全页 TAPE 时间带（与便签共用 oneapi.tape） ---------- */
  function tapecount(list, key) {
    return list.reduce(function (acc, item) { return acc + util.num(item && item[key], 0); }, 0);
  }
  function tapeMinute(value) {
    var n = Number(value);
    return isFinite(n) ? Math.max(0, Math.min(1440, Math.round(n))) : null;
  }
  function tapeHHMM(min) {
    if (min == null) return '—:—';
    var h = Math.floor(min / 60), m = min % 60;
    return ('0' + h).slice(-2) + ':' + ('0' + m).slice(-2);
  }
  function tapeSafeLabel(lane) {
    var raw = String((lane && lane.label) || '').trim().slice(0, 32);
    if (!raw) return String((lane && lane.id) || '').slice(0, 8) || '—';
    if (/[\/\\:]/.test(raw) || /Users|home/i.test(raw)) return String((lane && lane.id) || '').slice(0, 8) || '—';
    return raw;
  }

  /** 全页 TAPE：view = model | agent（默认 model；TAPE v1 MODEL 行为不变） */
  function renderTapePanel(view) {
    view = view === 'agent' ? 'agent' : 'model';
    var oneapi = WB.data.oneapi || {};
    var tape = oneapi.tape || null;
    var host = util.el('div', 'td-tapeband');
    host.tabIndex = 0;

    var head = util.el('div', 'td-tapeband__head');
    var toggle = util.el('span', 'td-tapeband__toggle');
    var bModel = util.el('button', 'td-tapeband__tab' + (view === 'model' ? ' is-active' : ''), 'MODEL');
    var bAgent = util.el('button', 'td-tapeband__tab' + (view === 'agent' ? ' is-active' : ''), 'AGENT');
    bModel.type = 'button';
    bAgent.type = 'button';
    bModel.setAttribute('data-tape-view', 'model');
    bAgent.setAttribute('data-tape-view', 'agent');
    toggle.appendChild(bModel);
    toggle.appendChild(bAgent);
    var covEl = util.el('span', 'td-tapeband__cov', '');
    var totalEl = util.el('span', 'td-tapeband__total', '');
    head.appendChild(toggle);
    head.appendChild(covEl);
    head.appendChild(totalEl);
    host.appendChild(head);

    if (!tape) {
      covEl.textContent = 'NOT WIRED';
      host.appendChild(util.el('div', 'td-tapeband__empty', 'NOT WIRED · oneapi.tape 未接入（禁止用 recent 拼全天）'));
      return host;
    }

    if (view === 'agent') {
      var agentsTape = tape.agents || null;
      if (!agentsTape) {
        covEl.textContent = 'NOT WIRED · agent tape 未接入';
        host.appendChild(util.el('div', 'td-tapeband__empty', 'NOT WIRED · agent tape 未接入'));
        return host;
      }
      var lanes = util.arr(agentsTape.lanes).slice().sort(function (a, b) { return util.num(b.toolCount, 0) - util.num(a.toolCount, 0); });
      var acov = agentsTape.coverage || {};
      totalEl.textContent = ''; /* AGENT 不显示金额 */
      if (!lanes.length) {
        covEl.textContent = 'NO AGENT ACTIVITY';
        host.appendChild(util.el('div', 'td-tapeband__empty', 'NO AGENT ACTIVITY'));
        return host;
      }
      var complete = acov.complete === true && util.num(acov.toolEvents, 0) > 0 && util.num(acov.eventsSkipped, 0) === 0;
      covEl.textContent = complete ? 'PARSE COMPLETE / 解析完整' : 'PARSE INCOMPLETE / 解析不完整';

      var axis = util.el('div', 'td-tapeband__axis');
      for (var h = 0; h <= 24; h += 3) axis.appendChild(util.el('span', '', h < 10 ? '0' + h : String(h)));
      host.appendChild(axis);

      var body = util.el('div', 'td-tapeband__body td-tapeband__body--agent');
      for (var li = 0; li < lanes.length; li++) {
        (function (lane) {
          var row = util.el('button', 'td-tapeband__lane td-tapeband__lane--agent');
          row.type = 'button';
          row.appendChild(util.el('span', 'td-tapeband__lane-name', tapeSafeLabel(lane)));
          row.appendChild(util.el('span', 'td-tapeband__lane-model', String(lane.model || '—')));
          var track = util.el('span', 'td-tapeband__track');
          var buckets = util.arr(lane.buckets);
          var maxCount = buckets.reduce(function (m, b) { return Math.max(m, util.num(b.count, 0)); }, 1);
          for (var bi = 0; bi < buckets.length; bi++) {
            (function (b) {
              var min = tapeMinute(b.minute);
              if (min == null) return;
              var bar = util.el('i', 'td-tapeband__heat');
              bar.style.left = (min / 1440 * 100) + '%';
              bar.style.opacity = String(Math.max(0.25, util.num(b.count, 0) / maxCount));
              bar.addEventListener('mouseenter', function (ev) {
                var tip = ensureTapeTip(host);
                tip.textContent = tapeHHMM(min) + ' · ' + util.num(b.count, 0) + ' tools · ' + (util.arr(b.tools).join('/') || '—');
                tip.hidden = false;
                var r = host.getBoundingClientRect();
                tip.style.left = Math.max(6, Math.min(r.width - 180, ev.clientX - r.left)) + 'px';
                tip.style.top = Math.max(24, ev.clientY - r.top - 24) + 'px';
              });
              bar.addEventListener('mouseleave', function () {
                var tip = host.querySelector('.td-tapeband__tip');
                if (tip) tip.hidden = true;
              });
              bar.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var tip = ensureTapeTip(host);
                tip.textContent = tapeHHMM(min) + ' · ' + util.num(b.count, 0) + ' tools · ' + (util.arr(b.tools).join('/') || '—');
                tip.hidden = false;
                var r = host.getBoundingClientRect();
                tip.style.left = Math.max(6, Math.min(r.width - 180, ev.clientX - r.left)) + 'px';
                tip.style.top = Math.max(24, ev.clientY - r.top - 24) + 'px';
                var detail = host.querySelector('.td-tapeband__detail');
                if (detail) detail.textContent = 'AGENT · ' + tapeHHMM(min) + ' · ' + util.num(b.count, 0) + ' tools · ' + (util.arr(b.tools).join('/') || '—');
              });
              track.appendChild(bar);
            })(buckets[bi]);
          }
          row.appendChild(track);
          row.addEventListener('click', function () { openSessionByLane(lane); });
          body.appendChild(row);
        })(lanes[li]);
      }
      host.appendChild(body);
      var lastLane = lanes[0];
      var lastBucket = lastLane && util.arr(lastLane.buckets)[util.arr(lastLane.buckets).length - 1];
      host.appendChild(util.el('div', 'td-tapeband__detail', lastBucket
        ? ('AGENT · ' + tapeHHMM(tapeMinute(lastBucket.minute)) + ' · ' + util.num(lastBucket.count, 0) + ' tools · ' + (util.arr(lastBucket.tools).join('/') || '—'))
        : 'AGENT · 无工具事件'));
      return host;
    }

    /* ---------- MODEL（TAPE v1，行为不变） ---------- */
    var buckets = util.arr(tape.buckets);
    var lanesM = util.arr(tape.lanes);
    var markers = util.arr(tape.markers);
    var empty = !buckets.length && !lanesM.length;
    var cov = tape.coverage || {};
    var earliest = buckets.reduce(function (m, b) {
      var v = Number(b && b.minute);
      return isFinite(v) ? Math.min(m, v) : m;
    }, Infinity);
    var completeM = cov.complete === true && earliest === 0;
    covEl.textContent = (tape.demo ? 'DEMO · ' : '') + (empty
      ? 'UNKNOWN · TAPE 无 buckets/lanes'
      : (completeM ? 'TAPE COVERAGE · COMPLETE' : ('TAPE COVERAGE · ' + String(cov.label || 'LOG COVERAGE'))) +
        ' · ' + money(util.num(cov.cost, 0)) + ' · ' + Math.round(util.num(cov.requests, 0)) + ' req');
    totalEl.textContent = 'TODAY TOTAL ' + money(util.num((oneapi.summary && oneapi.summary.today || {}).cost, 0));

    if (empty) {
      host.appendChild(util.el('div', 'td-tapeband__empty', 'UNKNOWN · TAPE 已有字段但 buckets/lanes 为空（不伪造全天）'));
      return host;
    }

    var axisM = util.el('div', 'td-tapeband__axis');
    for (var hm = 0; hm <= 24; hm += 3) axisM.appendChild(util.el('span', '', hm < 10 ? '0' + hm : String(hm)));
    host.appendChild(axisM);

    var bodyM = util.el('div', 'td-tapeband__body');
    var maxReq = buckets.reduce(function (m, b) { return Math.max(m, util.num(b.requests, 0)); }, 1);
    var strip = util.el('div', 'td-tapeband__strip');
    for (var bi2 = 0; bi2 < buckets.length; bi2++) {
      (function (b) {
        var min = tapeMinute(b.minute);
        if (min == null) return;
        var bar = util.el('button', 'td-tapeband__bar');
        bar.type = 'button';
        bar.style.left = (min / 1440 * 100) + '%';
        bar.style.height = Math.max(2, Math.round((util.num(b.requests, 0) / maxReq) * 72)) + 'px';
        bar.title = tapeHHMM(min) + ' · ' + money(b.cost) + ' · ' + Math.round(util.num(b.requests, 0)) + ' req';
        bar.addEventListener('click', function () {
          H.openXray({ kind: 'request', item: { model: '—', at: min, cost: b.cost, tokens: b.tokens } });
        });
        strip.appendChild(bar);
      })(buckets[bi2]);
    }
    bodyM.appendChild(strip);

    for (var li2 = 0; li2 < lanesM.length; li2++) {
      (function (lane) {
        var row = util.el('button', 'td-tapeband__lane');
        row.type = 'button';
        row.appendChild(util.el('span', 'td-tapeband__lane-name', String(lane.model || '—')));
        var track = util.el('span', 'td-tapeband__track');
        var segs = util.arr(lane.segments);
        for (var si = 0; si < segs.length; si++) {
          var seg = segs[si] || [];
          var a = Math.max(0, Math.min(1440, util.num(seg[0], 0)));
          var b2 = Math.max(0, Math.min(1440, util.num(seg[1], 0)));
          if (b2 <= a) continue;
          var fill = util.el('i', 'td-tapeband__seg');
          fill.style.left = (a / 1440 * 100) + '%';
          fill.style.width = Math.max(0.4, ((b2 - a) / 1440 * 100)) + '%';
          track.appendChild(fill);
        }
        row.appendChild(track);
        row.addEventListener('click', function () { H.openXray({ kind: 'model', model: lane.model }); });
        bodyM.appendChild(row);
      })(lanesM[li2]);
    }

    var markerRow = util.el('div', 'td-tapeband__markers');
    for (var mi = 0; mi < markers.length; mi++) {
      (function (mk) {
        var min = tapeMinute(mk.minute);
        if (min == null) return;
        var btn = util.el('button', 'td-tapeband__marker is-' + String(mk.kind || 'info'));
        btn.type = 'button';
        btn.style.left = (min / 1440 * 100) + '%';
        btn.textContent = mk.kind === 'commit' ? '◆' : '▲';
        btn.title = (mk.kind === 'commit' ? 'LAST COMMIT / 最后提交 · ' : '') + tapeHHMM(min) + ' · ' + String(mk.label || '');
        btn.addEventListener('click', function () {
          if (mk.kind === 'alert') { H.openSettings('alerts'); return; }
          var projects = util.arr(WB.data.projects);
          var hit = null;
          for (var pi = 0; pi < projects.length; pi++) {
            var rel = String(projects[pi].rel || projects[pi].name || '');
            if (rel && String(mk.label || '').indexOf(rel.split('/').pop()) >= 0) { hit = projects[pi]; break; }
          }
          if (hit) H.openXray({ kind: 'project', project: hit });
          else WB.toast('提交标记未匹配到项目', 'warn');
        });
        markerRow.appendChild(btn);
      })(markers[mi]);
    }
    bodyM.appendChild(markerRow);
    var legend = util.el('div', 'td-tapeband__legend');
    legend.appendChild(util.el('span', 'is-commit', '◆ LAST COMMIT / 最后提交'));
    legend.appendChild(util.el('span', 'is-alert', '▲ ALERT / 告警'));
    bodyM.appendChild(legend);
    host.appendChild(bodyM);

    var last = buckets[buckets.length - 1];
    if (last) {
      host.appendChild(util.el('div', 'td-tapeband__detail',
        tapeHHMM(tapeMinute(last.minute)) + ' · ' + money(last.cost) + ' · ' + fmt.tokens(util.num(last.tokens, 0)) + ' tok'));
    }
    return host;
  }

  function ensureTapeTip(host) {
    var tip = host.querySelector('.td-tapeband__tip');
    if (!tip) {
      tip = util.el('div', 'td-tapeband__tip');
      tip.hidden = true;
      host.appendChild(tip);
    }
    return tip;
  }

  function findSessionById8(id8) {
    var sessions = util.arr(WB.data.sessions);
    for (var i = 0; i < sessions.length; i++) {
      if (String(sessions[i].id || '').indexOf(String(id8 || '')) === 0) return sessions[i];
    }
    return null;
  }

  function openSessionByLane(lane) {
    var session = findSessionById8(lane && lane.id);
    if (!session) { WB.toast('会话未找到', 'warn'); return; }
    H.openSession(session.id, { titleOverride: tapeSafeLabel(lane) });
  }

  function usageCard() {
    var oneapi = WB.data.oneapi || {};
    var today = (oneapi.summary && oneapi.summary.today) || {};
    var d7 = (oneapi.summary && oneapi.summary.d7) || {};
    var billing = (oneapi.summary && oneapi.summary.billing) || oneapi.billing || {};
    var source = String(oneapi.source || 'demo');
    var mode = String(oneapi.mode || '');
    var isBilling = source === 'billing' || mode === 'billing';
    var isUnavailable = source === 'unavailable' || oneapi.needsConnect === true;
    var isDemo = source === 'demo' || mode === 'none';
    var account = oneapi.account || {};
    var cov = coverageOf(oneapi);
    var detail = oneapi.detailAvailable !== false;
    var isAccount = !detail && account.usedUsd != null && (source === 'self' || source === 'admin');
    var costs = isBilling ? util.num(billing.totalUsageUsd, 0) : (isAccount ? util.num(account.usedUsd, 0) : util.num(today.cost, 0));
    var tokens = isBilling ? 0 : util.num(today.tokens, 0);
    var requests = isBilling ? 0 : (isAccount ? util.num(account.requestCount, 0) : util.num(today.requests, 0));

    var parts = section('sec-usage', '用量', isBilling ? '30 天' : (isAccount ? '累计' : (cov.partialToday ? '最近 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分') : '今日')));
    if (isDemo && WB.hasData) parts.head.appendChild(util.el('span', 'wb-badge wb-badge--amber', '示例'));
    else if (cov.truncated) parts.head.appendChild(util.el('span', 'wb-badge wb-badge--amber', '样本日志'));
    else if (isBilling) parts.head.appendChild(util.el('span', 'wb-badge', '仅总额度'));
    else if (isAccount) parts.head.appendChild(util.el('span', 'wb-badge', '账户累计'));
    else if (isUnavailable) parts.head.appendChild(util.el('span', 'wb-badge wb-badge--red', '待连接'));
    parts.head.appendChild(moreButton(cov.sparse30 ? '30 天 · 数据不足' : '30 天 · 渠道 · 用户', function () { H.openUsage(); }));

    var usageTabs = util.el('div', 'td-tabs td-usage-tabs');
    var tabSummary = util.el('button', 'td-tab is-active', 'SUMMARY');
    var tabTape = util.el('button', 'td-tab', 'TAPE');
    tabSummary.type = 'button';
    tabTape.type = 'button';
    usageTabs.appendChild(tabSummary);
    usageTabs.appendChild(tabTape);
    parts.head.appendChild(usageTabs);

    if (cov.truncated) {
      parts.card.appendChild(util.el('div', 'td-banner', coverageBanner(cov)));
    }

    /* KPI */
    var kpis = util.el('div', 'td-kpis');
    var avg = util.num(d7.cost, 0) / 7;

    var todayLabel = cov.partialToday ? ('近 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分')) : '今日';
    var todayGap = cov.partialToday ? ' ' : '';
    var spec = [
      {
        value: costs, unit: '', label: isBilling ? '30 天花费' : (isAccount ? '累计已用' : (todayLabel + todayGap + '花费')),
        delta: isBilling ? ('剩余额度 ' + money(util.num(billing.remainingUsd, 0)))
          : (isAccount ? ('剩余额度 ' + money(util.num(account.remainingUsd, 0)))
            : (cov.truncated ? (cov.todayComplete ? '今日完整 · 7/30 不足' : ('仅覆盖 ' + (cov.hours || 0) + 'h')) : (avg > 0 ? ('7 日均 ' + money(avg) + ' · ' + (costs >= avg ? '+' : '') + Math.round(((costs - avg) / avg) * 100) + '%') : ''))),
        lime: true
      },
      {
        value: isBilling ? 0 : tokens, unit: '', label: isBilling ? 'Token 明细' : (isAccount ? 'Token 明细' : (todayLabel + todayGap + ' Token')),
        delta: isBilling ? '登录后可见' : (isAccount ? '日志未开启' : ('输入 ' + fmt.tokens(util.num(today.promptTokens, 0)) + ' · 输出 ' + fmt.tokens(util.num(today.completionTokens, 0)) + (util.num(today.cacheTokens, 0) ? ' · 缓存 ' + fmt.tokens(util.num(today.cacheTokens, 0)) : '')))
      },
      {
        value: isBilling ? 0 : requests, unit: '', label: isBilling ? '请求明细' : (isAccount ? '累计请求' : (todayLabel + todayGap + '请求')),
        delta: isBilling ? '登录后可见' : (isAccount ? '账户累计' : (cov.truncated ? (cov.todayComplete ? '今日完整 · 7/30 不足' : ('仅覆盖 ' + (cov.hours || 0) + 'h')) : ('7 日共 ' + fmt.count(util.num(d7.requests, 0)) + ' 次')))
      }
    ];

    for (var i = 0; i < spec.length; i++) {
      var cell = util.el('div', 'td-kpi');
      var value = util.el('div', 'td-kpi__value' + (spec[i].lime ? ' td-kpi__value--lime' : ''));
      var fmtKind = i === 0 ? 'money' : (i === 1 ? 'tokens' : 'count');
      var shown = i === 0 ? money(spec[i].value) : (i === 1 ? fmt.tokens(spec[i].value) : fmt.count(spec[i].value));
      value.textContent = shown;
      /* 数字动效：由 effects.js 从 0 count-up 到终值 */
      value.setAttribute('data-count-to', String(util.num(spec[i].value, 0)));
      value.setAttribute('data-count-fmt', fmtKind);
      if (i === 0) {
        value.setAttribute('data-fx-scramble', '1');
        value.classList.add('td-clickable');
        value.setAttribute('role', 'button');
        value.setAttribute('tabindex', '0');
        value.title = '点击查看 X-RAY';
        value.addEventListener('click', function () { H.openXray({ kind: 'today' }); });
        value.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); H.openXray({ kind: 'today' }); }
        });
      }
      cell.appendChild(value);
      cell.appendChild(util.el('div', 'td-kpi__label', spec[i].label));

      if (spec[i].delta) {
        var deltaEl = util.el('div', 'td-kpi__delta');
        var pctVal = (i === 0 && !isBilling && !isAccount && !cov.truncated && avg > 0)
          ? Math.round(((costs - avg) / avg) * 100)
          : null;
        if (pctVal !== null) {
          deltaEl.appendChild(document.createTextNode('7 日均 ' + money(avg) + ' · '));
          var pctEl = util.el('span', '', (pctVal >= 0 ? '+' : '') + pctVal + '%');
          pctEl.setAttribute('data-count-to', String(pctVal));
          pctEl.setAttribute('data-count-fmt', 'pct-signed');
          deltaEl.appendChild(pctEl);
        } else {
          deltaEl.textContent = spec[i].delta;
        }
        cell.appendChild(deltaEl);
      }
      kpis.appendChild(cell);
    }
    parts.card.appendChild(kpis);

    /* 7 日趋势 + 模型 Top3 */
    var body = util.el('div', 'td-usage__body');

    var chartBlock = util.el('div', 'td-chart-block');
    var chartHead = util.el('div', 'td-chart-head');
    chartHead.appendChild(util.el('strong', '', cov.sparse7 ? '趋势 · 数据不足' : '7 日花费趋势'));
    var series = seriesInCoverage(oneapi).slice(-7);
    chartHead.appendChild(util.el('span', '', series.length > 1
      ? (fmt.date(series[0].date) + ' → ' + fmt.date(series[series.length - 1].date))
      : ''));
    chartBlock.appendChild(chartHead);
    if (series.length < 2) {
      chartBlock.appendChild(util.el('div', 'td-empty', cov.truncated
        ? ('日志仅覆盖 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分时段') + '，无法绘制趋势')
        : '暂无趋势数据'));
    } else {
      chartBlock.appendChild(lineChart(series.map(function (s) {
        return { label: String(s.date || '').slice(5), value: util.num(s.cost, 0) };
      }), 92));
    }
    body.appendChild(chartBlock);

    var models = util.el('div', 'td-models');
    models.appendChild(util.el('div', 'td-models__title', '模型 Top 3 · 按花费'));
    var mlist = util.el('div', 'td-models__list');
    var topModels = util.arr(oneapi.byModel).slice(0, 3);
    var maxCost = topModels.length ? util.num(topModels[0].cost, 0) : 0;
    if (!topModels.length) {
      mlist.appendChild(util.el('div', 'td-empty', '暂无模型数据'));
    }
    for (var m = 0; m < topModels.length; m++) {
      var model = topModels[m] || {};
      var item = util.el('div', 'td-model');
      var top = util.el('div', 'td-model__top');
      top.appendChild(util.el('span', 'td-model__name', String(model.model || '—')));
      top.appendChild(util.el('span', 'td-model__value', money(model.cost)));
      item.appendChild(top);
      var bar = util.el('div', 'td-model__bar');
      var fill = util.el('div', 'td-model__fill');
      fill.style.setProperty('--i', String(m));
      fill.style.width = (maxCost > 0 ? Math.max(3, Math.round((util.num(model.cost, 0) / maxCost) * 100)) : 0) + '%';
      bar.appendChild(fill);
      item.appendChild(bar);
      item.classList.add('td-clickable');
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
      item.addEventListener('click', function () { H.openXray({ kind: 'model', model: model.model }); });
      item.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); H.openXray({ kind: 'model', model: model.model }); }
      });
      mlist.appendChild(item);
    }
    models.appendChild(mlist);
    body.appendChild(models);
    parts.card.appendChild(body);

    /* TAPE tab：MODEL | AGENT；boot 优先读 location.search，localStorage 仅同页预览 */
    function queryParam(name) {
      var m = String(global.location.search || '').match(new RegExp('[?&]' + name + '=([^&]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    }
    var tapePanel = util.el('div', 'td-tapepanel');
    tapePanel.hidden = true;
    var tapeView = 'model';
    var tapeRendered = false;
    function paintTape() {
      tapePanel.innerHTML = '';
      tapePanel.appendChild(renderTapePanel(tapeView));
      tapeRendered = true;
    }
    function activateTape() {
      if (!tapeRendered) paintTape();
      kpis.hidden = true;
      body.hidden = true;
      tapePanel.hidden = false;
      tabTape.classList.add('is-active');
      tabSummary.classList.remove('is-active');
    }
    tabSummary.addEventListener('click', function () {
      kpis.hidden = false;
      body.hidden = false;
      tapePanel.hidden = true;
      tabSummary.classList.add('is-active');
      tabTape.classList.remove('is-active');
    });
    tabTape.addEventListener('click', activateTape);
    tapePanel.addEventListener('click', function (ev) {
      var btn = ev.target;
      while (btn && btn !== tapePanel && !(btn.getAttribute && btn.getAttribute('data-tape-view'))) btn = btn.parentNode;
      if (!btn || btn === tapePanel) return;
      tapeView = btn.getAttribute('data-tape-view') === 'agent' ? 'agent' : 'model';
      /* 每次 boot 默认 MODEL；跨页只认 location.search / expand payload */
      paintTape();
    });
    parts.card.appendChild(tapePanel);

    /* boot：query 优先；focusSession 自动切 AGENT 并打开 session drawer */
    (function bootTapeView() {
      var qView = queryParam('tape');
      var qFocus = queryParam('focusSession');
      if (qView === 'agent' || qFocus) tapeView = 'agent';
      if (qView === 'agent' || qFocus) activateTape();
      if (qFocus) {
        setTimeout(function () {
          var session = findSessionById8(qFocus);
          if (!session) { WB.toast('会话未找到', 'warn'); return; }
          var lane = null;
          var lanes = util.arr((WB.data.oneapi.tape && WB.data.oneapi.tape.agents && WB.data.oneapi.tape.agents.lanes));
          for (var i = 0; i < lanes.length; i++) if (String(lanes[i].id || '') === String(qFocus)) { lane = lanes[i]; break; }
          H.openSession(session.id, { titleOverride: lane ? tapeSafeLabel(lane) : String(qFocus) });
        }, 60);
      }
      /* 跨页只走 query / expand payload；不再读写 wb:tapeView / wb:focusSession */
    })();

    /* 实时请求流（与便签同一视觉语言） */
    var recent = util.arr(oneapi.recent).slice().sort(function (a, b) {
      var ta = a && a.at ? new Date(a.at).getTime() : 0;
      var tb = b && b.at ? new Date(b.at).getTime() : 0;
      return tb - ta;
    }).slice(0, 6);
    var tape = util.el('div', 'td-tape');
    var tapeHead = util.el('span', 'td-tape__head');
    tapeHead.appendChild(util.el('i', 'td-tape__dot'));
    tapeHead.appendChild(document.createTextNode('实时请求'));
    tape.appendChild(tapeHead);
    var tapeList = util.el('div', 'td-tape__list');
    if (!recent.length) {
      tapeList.appendChild(util.el('span', 'td-tape__wait', '等待数据…'));
    } else {
      for (var ri = 0; ri < recent.length; ri++) {
        (function (item, index) {
          var chip = util.el('span', 'td-tape__item');
          chip.style.setProperty('--i', String(index));
          chip.appendChild(document.createTextNode(String(item.model || '未知模型')));
          chip.appendChild(util.el('b', '', money(item.cost)));
          chip.appendChild(util.el('i', '', fmt.time(item.at)));
          chip.classList.add('td-clickable');
          chip.setAttribute('role', 'button');
          chip.setAttribute('tabindex', '0');
          chip.title = '点击查看 X-RAY';
          chip.addEventListener('click', function () { H.openXray({ kind: 'request', item: item }); });
          chip.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); H.openXray({ kind: 'request', item: item }); }
          });
          tapeList.appendChild(chip);
        })(recent[ri], ri);
      }
    }
    tape.appendChild(tapeList);
    parts.card.appendChild(tape);

    return parts.card;
  }

  /* ============================================================
     区块 2：Agent 与会话
     ============================================================ */

  /* ---------- NEEDS-YOU v1（全页，与便签共用 core 纯函数 + localStorage） ---------- */
  function mountNeedsYou(card) {
    var entry = util.el('button', 'wb-needsyou-entry');
    entry.type = 'button';
    entry.setAttribute('aria-expanded', 'false');
    var nEl = util.el('b', '', '—');
    var suffixEl = util.el('span', '', '· 数据未接入');
    entry.appendChild(document.createTextNode('NEEDS YOU '));
    entry.appendChild(nEl);
    entry.appendChild(document.createTextNode(' '));
    entry.appendChild(suffixEl);

    var root = util.el('div', 'wb-needsyou');
    root.hidden = true;
    var panel = util.el('div', 'wb-needsyou__panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'NEEDS YOU');
    var head = util.el('div', 'wb-needsyou__head');
    head.appendChild(util.el('span', 'wb-needsyou__title', 'NEEDS YOU'));
    var countEl = util.el('span', 'wb-needsyou__count', '');
    head.appendChild(countEl);
    var closeBtn = util.el('button', 'wb-needsyou__close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭 NEEDS YOU');
    head.appendChild(closeBtn);
    panel.appendChild(head);
    var body = util.el('div', 'wb-needsyou__body');
    panel.appendChild(body);
    panel.appendChild(util.el('div', 'wb-needsyou__foot', 'WAITING INPUT / DONE · NOT WIRED'));
    root.appendChild(panel);
    card.appendChild(root);

    var lastFocus = null;
    function readAck(key) {
      if (!key) return false;
      try { return localStorage.getItem(key) === '1'; } catch (e) { return false; }
    }
    function writeAck(key, on) {
      if (!key) return;
      try { if (on) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch (e) { /* ignore */ }
    }
    function pending() {
      var st = WB.util.needsYouState(WB.data, Date.now());
      if (st.unknown) return { unknown: true, n: null, alerts: [], stuck: [] };
      var alerts = (st.alerts || []).filter(function (a) { return !readAck(a.key); });
      var stuck = (st.stuck || []).filter(function (x) { return !readAck(x.key); });
      return { unknown: false, n: alerts.length + stuck.length, alerts: alerts, stuck: stuck };
    }
    function syncEntry() {
      var p = pending();
      nEl.textContent = p.unknown ? '—' : String(p.n);
      suffixEl.textContent = p.unknown ? '· 数据未接入' : '· 告警+卡住';
      entry.setAttribute('aria-expanded', root.hidden ? 'false' : 'true');
    }
    function actionLabel(alert) {
      var act = alert && alert.action || {};
      if (!act.type) return 'NOT WIRED';
      if (act.type === 'open_settings') {
        /* target 缺失也走 SETTINGS 顶部（深链未接入） */
        return act.target === 'alerts' ? 'SETTINGS · ALERTS' : 'SETTINGS';
      }
      if (act.type === 'open_agents') return 'AGENTS';
      if (act.type === 'refresh') return 'REFRESH';
      return 'NOT WIRED';
    }
    function deepNote(alert) {
      var act = alert && alert.action || {};
      if (act.type !== 'open_settings' || act.target === 'alerts') return '';
      return '深链未接入 · 打开 SETTINGS 顶部';
    }
    function runAction(alert) {
      var act = alert && alert.action || {};
      if (act.type === 'open_settings') {
        close();
        H.openSettings(act.target === 'alerts' ? 'alerts' : undefined);
        if (act.target !== 'alerts') WB.toast('深链未接入 · 已打开设置顶部', 'warn');
        return;
      }
      if (act.type === 'open_agents') {
        close();
        var sec = document.getElementById('sec-agents');
        if (sec) sec.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
        return;
      }
      if (act.type === 'refresh') { global.location.reload(); return; }
      WB.toast('该动作未接入', 'warn');
    }
    function reducedMotion() {
      try { return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
    }
    function button(label, handler, disabled, hint) {
      var b = util.el('button', 'wb-ny-btn', label);
      b.type = 'button';
      if (disabled) b.disabled = true;
      if (hint) b.title = hint;
      if (!disabled) b.addEventListener('click', function (ev) { ev.stopPropagation(); handler(); });
      return b;
    }
    function cardEl(title, sev, detail, actions) {
      var c = util.el('div', 'wb-ny-card is-' + String(sev || 'info'));
      var head = util.el('div', 'wb-ny-card__head');
      head.appendChild(util.el('span', 'wb-ny-card__sev', String(sev || 'info').toUpperCase()));
      head.appendChild(util.el('b', '', String(title || '')));
      c.appendChild(head);
      if (detail) c.appendChild(util.el('div', 'wb-ny-card__detail', String(detail)));
      var acts = util.el('div', 'wb-ny-card__acts');
      for (var i = 0; i < actions.length; i++) acts.appendChild(actions[i]);
      c.appendChild(acts);
      c.tabIndex = 0;
      return c;
    }
    function render() {
      var p = pending();
      body.innerHTML = '';
      countEl.textContent = p.unknown ? 'UNKNOWN' : (p.n + ' ITEM' + (p.n === 1 ? '' : 'S'));
      syncEntry();
      if (p.unknown) {
        body.appendChild(util.el('div', 'wb-ny-empty', 'UNKNOWN · ops 未接入'));
        return;
      }
      if (!p.alerts.length && !p.stuck.length) {
        body.appendChild(util.el('div', 'wb-ny-empty', 'NO SIGNAL · 静默'));
        return;
      }
      for (var i = 0; i < p.alerts.length; i++) {
        (function (alert) {
          var acts = [];
          if (alert.key) acts.push(button('1 ACK', function () { writeAck(alert.key, true); render(); }));
          else acts.push(button('ACK NOT WIRED', function () {}, true, '缺少 fingerprint，暂不可确认'));
          acts.push(button('2 ' + actionLabel(alert), function () { runAction(alert); }, /NOT WIRED/.test(actionLabel(alert))));
          var note = deepNote(alert);
          body.appendChild(cardEl(alert.title || alert.id, alert.severity, String(alert.detail || '') + (note ? ' · ' + note : ''), acts));
        })(p.alerts[i]);
      }
      for (var j = 0; j < p.stuck.length; j++) {
        (function (item) {
          var ag = item.agent || {};
          var acts = [
            button('RESUME', function () { WB.copy('claude --resume ' + String(ag.sessionId || '')); }),
            button('OPEN', function () {
              close();
              var wb = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.wb;
              if (wb && wb.postMessage) {
                try { wb.postMessage({ type: 'agent.focus', sessionId: String(ag.sessionId || ''), cwd: String(ag.cwd || '') }); return; } catch (e) { /* ignore */ }
              }
              var sec = document.getElementById('sec-agents');
              if (sec) sec.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
              WB.toast('预览模式：已定位 AGENTS 区', 'warn');
            }),
            !item.key
              ? button('DONE NOT WIRED', function () {}, true, item.collision ? '无法区分同名 Agent' : '缺少 sessionId/id，暂不可完成')
              : (item.collision
                ? button('DONE', function () {}, true, '无法区分同名 Agent')
                : button('DONE', function () { writeAck(item.key, true); render(); }))
          ];
          body.appendChild(cardEl('STUCK · ' + util.displayText(ag.name, { fallback: 'agent' }), 'stuck',
            item.hours + 'h 无更新 · ' + xrayShortPath(ag.cwd) + ' · 更新 ' + fmt.stamp(item.updatedAt) +
            (item.collision ? ' · 无法区分同名 Agent' : ''), acts));
        })(p.stuck[j]);
      }
    }
    function open() {
      lastFocus = document.activeElement;
      render();
      root.hidden = false;
      entry.setAttribute('aria-expanded', 'true');
      var first = body.querySelector('.wb-ny-card');
      if (first) first.focus();
      else closeBtn.focus();
    }
    function close() {
      root.hidden = true;
      entry.setAttribute('aria-expanded', 'false');
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* ignore */ } }
      lastFocus = null;
    }
    entry.addEventListener('click', function (ev) { ev.preventDefault(); if (root.hidden) open(); else close(); });
    closeBtn.addEventListener('click', close);
    root.addEventListener('click', function (ev) { if (ev.target === root) close(); });
    document.addEventListener('keydown', function (ev) {
      if (root.hidden) return;
      if (ev.key === 'Escape') { ev.preventDefault(); close(); return; }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        var cards = [].slice.call(body.querySelectorAll('.wb-ny-card'));
        if (!cards.length) return;
        ev.preventDefault();
        var at = cards.indexOf(document.activeElement);
        cards[ev.key === 'ArrowDown' ? Math.min(cards.length - 1, at + 1) : Math.max(0, at - 1)].focus();
      }
    });
    setInterval(syncEntry, 60000);
    syncEntry();
    return entry;
  }

  function agentsSessionsCard() {
    var agents = util.arr(WB.data.agents);
    var sessions = util.arr(WB.data.sessions).slice().sort(byTimeDesc('lastAt'));
    var online = agents.filter(function (a) { return a && a.status !== 'offline'; }).length;
    var active = sessions.filter(function (s) { return s && s.active === true; }).length;

    var parts = section('sec-agents', 'Agent 与会话', '在线 ' + online + ' · 活跃会话 ' + active);
    parts.head.appendChild(mountNeedsYou(parts.card));
    parts.head.appendChild(moreButton('全部会话', function () { WB.palette.open(); }));

    if (agents.length) {
      var row = util.el('div', 'td-agents');
      for (var i = 0; i < agents.length; i++) {
        (function (agent) {
          var busy = agent.status === 'busy';
          var chip = util.el('button', 'td-agent' + (busy ? ' td-agent--busy' : ''));
          chip.type = 'button';
          var name = util.el('div', 'td-agent__name');
          var dot = util.el('span', 'wb-dot ' + (busy ? 'wb-dot--lime wb-dot--pulse' : 'wb-dot--muted'));
          name.appendChild(dot);
          name.appendChild(util.el('span', '', util.displayText(agent.name, { fallback: 'agent' })));
          chip.appendChild(name);
          chip.appendChild(util.el('div', 'td-agent__meta', String(agent.kind || '') + ' · ' + rel(agent.updatedAt)));
          chip.title = xrayShortPath(agent.cwd);
          chip.addEventListener('click', function () {
            var match = null;
            for (var j = 0; j < sessions.length; j++) {
              if (agent.sessionId && sessions[j].id === agent.sessionId) { match = sessions[j]; break; }
            }
            if (match) H.openSession(match.id);
            else WB.toast(util.displayText(agent.name, { fallback: 'agent' }) + ' · ' + (xrayShortPath(agent.cwd) || '无工作目录'), 'info');
          });
          row.appendChild(chip);
        })(agents[i]);
      }
      parts.card.appendChild(row);
    }

    var list = util.el('div', 'td-rows');
    var recent = sessions.slice(0, 5);
    if (!recent.length) list.appendChild(util.el('div', 'td-empty', '暂无会话记录'));
    for (var s = 0; s < recent.length; s++) {
      (function (session) {
        var item = util.el('button', 'td-row');
        item.type = 'button';
        var main = util.el('div', 'td-row__main');
        main.appendChild(util.el('span', 'td-row__title', sanitizeSessionTitle(session.title || session.lastText || session.id || '未命名会话', session.id)));
        var meta = util.el('div', 'td-row__meta');
        if (session.active === true) meta.appendChild(util.el('span', 'wb-badge wb-badge--lime', '活跃'));
        meta.appendChild(util.el('span', '', safeSessionProject(session.project, session.id)));
        meta.appendChild(util.el('span', '', '·'));
        meta.appendChild(util.el('span', 'td-hide-xs', safeSessionModel(session.model)));
        meta.appendChild(util.el('span', 'td-hide-xs', '·'));
        meta.appendChild(util.el('span', 'td-hide-xs', fmt.tokens(util.num(session.tokens, 0)) + ' tok'));
        main.appendChild(meta);
        item.appendChild(main);
        item.appendChild(util.el('span', 'td-row__side', rel(session.lastAt)));
        item.addEventListener('click', function () { H.openSession(session.id); });
        list.appendChild(item);
      })(recent[s]);
    }
    parts.card.appendChild(list);
    return parts.card;
  }

  /* ============================================================
     区块 3：项目
     ============================================================ */
  function projectsCard() {
    var projects = util.arr(WB.data.projects).slice().sort(byTimeDesc('lastModified'));
    var dirtyCount = projects.filter(function (p) { return util.num(p && p.dirty, 0) > 0; }).length;

    var parts = section('sec-projects', '项目', '共 ' + projects.length + ' 个 · ' + dirtyCount + ' 个有改动');
    parts.head.appendChild(moreButton('打开项目根', function () {
      var root = WB.data.config && WB.data.config.projectsRoot;
      if (root) WB.openPath(root);
      else WB.toast('未配置 projectsRoot', 'warn');
    }));

    var list = util.el('div', 'td-rows');
    var recent = projects.slice(0, 5);
    if (!recent.length) list.appendChild(util.el('div', 'td-empty', '暂无项目'));
    for (var i = 0; i < recent.length; i++) {
      (function (project) {
        var item = util.el('button', 'td-row');
        item.type = 'button';
        var main = util.el('div', 'td-row__main');
        main.appendChild(util.el('span', 'td-row__title', util.displayText(project.rel || project.name, { fallback: 'project-' + i })));
        var meta = util.el('div', 'td-row__meta');
        meta.appendChild(util.el('span', 'td-mono', '⎇ ' + util.displayText(project.branch, { fallback: '—' })));
        if (project.mdCount) {
          meta.appendChild(util.el('span', '', '·'));
          meta.appendChild(util.el('span', '', util.num(project.mdCount, 0) + ' 篇文档'));
        }
        meta.appendChild(util.el('span', 'td-hide-xs', '·'));
        meta.appendChild(util.el('span', 'td-hide-xs', '改于 ' + rel(project.lastModified)));
        main.appendChild(meta);
        item.appendChild(main);

        var dirty = util.num(project.dirty, 0);
        var side = util.el('span', 'td-row__side');
        side.appendChild(util.el('span', dirty > 0 ? 'td-dirty' : 'td-dirty--clean', dirty > 0 ? dirty + ' 改动' : '干净'));
        item.appendChild(side);

        item.title = xrayShortPath(project.path);
        item.addEventListener('click', function () { H.openXray({ kind: 'project', project: project }); });
        list.appendChild(item);
      })(recent[i]);
    }
    parts.card.appendChild(list);
    return parts.card;
  }

  /* ============================================================
     区块 4：知识
     ============================================================ */
  function knowledgeCard() {
    var knowledge = WB.data.knowledge || {};
    var items = util.arr(knowledge.items).slice().sort(byTimeDesc('mtime'));
    var tagText = util.arr(knowledge.tags).map(function (t) {
      return (t && (t.name || t.tag) ? String(t.name || t.tag) : '') + ' ' + util.num(t && t.count, 0);
    }).filter(Boolean).join(' · ');

    var parts = section('sec-knowledge', '知识', util.num(knowledge.count, items.length) + ' 篇' + (tagText ? ' · ' + tagText : ''));

    var search = util.el('button', 'td-more');
    search.type = 'button';
    search.innerHTML = '搜索 ' + util.svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4"/>', 13);
    search.addEventListener('click', function () { WB.palette.open(); });
    parts.head.appendChild(search);

    var list = util.el('div', 'td-rows');
    var recent = items.slice(0, 5);
    if (!recent.length) list.appendChild(util.el('div', 'td-empty', '暂无知识条目'));
    for (var i = 0; i < recent.length; i++) {
      (function (doc) {
        var item = util.el('button', 'td-row');
        item.type = 'button';
        var main = util.el('div', 'td-row__main');
        main.appendChild(util.el('span', 'td-doc__title', util.displayText(doc.title || doc.rel || doc.path, { fallback: '未命名' })));
        var meta = util.el('div', 'td-row__meta');
        meta.appendChild(util.el('span', 'td-doc__rel', util.displayText(doc.rel || doc.path)));
        var tags = util.arr(doc.tags);
        if (tags.length) {
          meta.appendChild(util.el('span', 'td-hide-xs', '·'));
          meta.appendChild(util.el('span', 'td-hide-xs', tags.map(String).join(' / ')));
        }
        main.appendChild(meta);
        item.appendChild(main);
        item.appendChild(util.el('span', 'td-row__side', doc.mtime ? rel(doc.mtime) : ''));
        item.title = xrayShortPath(doc.path);
        item.addEventListener('click', function () {
          if (doc.path) WB.openPath(doc.path);
          else WB.toast('「' + util.displayText(doc.title) + '」缺少文件路径', 'warn');
        });
        list.appendChild(item);
      })(recent[i]);
    }
    parts.card.appendChild(list);
    return parts.card;
  }

  /* ============================================================
     区块 5：提醒
     ============================================================ */
  function remindersCard() {
    var list = buildReminders();
    var parts = section('sec-reminders', '提醒', '数据健康 · 改动 · 会话');

    var box = util.el('div', 'td-reminders');
    if (!list.length) {
      box.appendChild(util.el('div', 'td-empty', '没有需要处理的事项'));
    }
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var row = util.el('div', 'td-reminder td-reminder--' + item.kind);
      row.appendChild(util.el('span', 'td-reminder__dot'));
      row.appendChild(util.el('span', 'td-reminder__text', item.text));
      row.appendChild(util.el('span', 'td-reminder__meta', item.meta || ''));
      box.appendChild(row);
    }
    parts.card.appendChild(box);
    return parts.card;
  }

  /* ============================================================
     渲染入口
     ============================================================ */

  /* ============================================================
     T-X2：X-RAY-lite（全页；复用 WB.drawer，一个抽屉）
     金额只取 workbench-data 字段 + 本页 money()；LIFETIME 单独标注
     ============================================================ */
  function xrayState() {
    var oneapi = WB.data.oneapi || {};
    var src = String(oneapi.source || '').toLowerCase();
    if (src === 'demo') return 'DEMO';
    var ops = WB.data.ops;
    var h = ops && ops.health;
    var xr = oneapi.xray;
    if (!h || !xr || String(((h.collector || {}).status) || '').toLowerCase() === 'unknown' || oneapi.needsConnect) return 'UNKNOWN';
    var c = h.collector || {};
    if (h.stale === true || c.stale === true || String(c.status || '').toLowerCase() === 'stale') return 'STALE';
    return 'LIVE';
  }

  function xrayShortPath(path) {
    if (util && typeof util.displayText === 'function') return util.displayText(path, { max: 80 }) || '—';
    if (WB.util && typeof WB.util.shortPath === 'function') return WB.util.shortPath(path) || '—';
    var p = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!p) return '—';
    var parts = p.split('/').filter(Boolean);
    return '…/' + parts.slice(-2).join('/');
  }

  function xrayShortId(id) { return String(id || '').slice(0, 8) || '—'; }

  /* session 派生串清洗：project 走路径末两级；model 走白名单 */
  function safeSessionProject(value, id) {
    var p = (util && typeof util.displayText === 'function')
      ? util.displayText(value, { max: 32 })
      : String(value === null || value === undefined ? '' : value).trim().slice(0, 32);
    if (!p || /[\/\\:]/.test(p) || /Users|home/i.test(p)) return xrayShortId(id);
    return p;
  }
  function sanitizeSessionTitle(value, id) {
    var t = (util && typeof util.displayText === 'function')
      ? util.displayText(value, { max: 80 })
      : String(value === null || value === undefined ? '' : value).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    if (!t || /[\/\\]/.test(t) || /Users|home/i.test(t)) return xrayShortId(id);
    return t;
  }
  function safeSessionModel(value) {
    var m = String(value === null || value === undefined ? '' : value).trim();
    if (!m) return '—';
    return /^[A-Za-z0-9_.\-]{1,64}(\/[A-Za-z0-9_.\-]{1,64})?$/.test(m) ? m : '—';
  }

  function xrayDisplayCost(obj) {
    return (obj && obj.displayCost != null) ? util.num(obj.displayCost, 0) : null;
  }

  function xrayMoneySpan(value, lifetime) {
    var span = util.el('span', '', value == null ? '—' : money(value));
    if (value != null && lifetime) {
      var tag = util.el('i', 'wb-badge', 'LIFETIME');
      tag.style.marginLeft = '6px';
      span.appendChild(tag);
    }
    return span;
  }

  function xrayKv(pairs) {
    var kv = util.el('dl', 'td-kv');
    for (var i = 0; i < pairs.length; i++) {
      kv.appendChild(util.el('dt', '', pairs[i][0]));
      var dd = util.el('dd');
      if (pairs[i][1] && pairs[i][1].nodeType) dd.appendChild(pairs[i][1]);
      else dd.textContent = String(pairs[i][1] == null ? '—' : pairs[i][1]);
      kv.appendChild(dd);
    }
    return kv;
  }

  function xraySection(title) {
    var sec = util.el('div', 'td-drawer__section');
    sec.appendChild(util.el('div', 'td-drawer__label', title));
    return sec;
  }

  function xrayModelList(limit) {
    var list = util.arr((WB.data.oneapi || {}).byModel).slice(0, limit || 5);
    if (!list.length) return util.el('div', 'td-empty', 'byModel 未接入');
    var box = util.el('div', 'td-rows');
    for (var i = 0; i < list.length; i++) {
      (function (m) {
        var row = util.el('button', 'td-row');
        row.type = 'button';
        var main = util.el('div', 'td-row__main');
        main.appendChild(util.el('span', 'td-row__title', String(m.model || '—')));
        var meta = util.el('div', 'td-row__meta');
        var share = (m.share != null && isFinite(Number(m.share))) ? (Number(m.share) * 100).toFixed(1) + '%' : '—';
        meta.appendChild(util.el('span', '', 'share ' + share));
        meta.appendChild(util.el('span', '', '·'));
        meta.appendChild(util.el('span', '', fmt.tokens(util.num(m.tokens, 0)) + ' tok'));
        main.appendChild(meta);
        row.appendChild(main);
        row.appendChild(util.el('span', 'td-row__side', money(m.cost)));
        row.addEventListener('click', function () { H.openXray({ kind: 'model', model: m.model }); });
        box.appendChild(row);
      })(list[i]);
    }
    return box;
  }

  H.openXray = function (scope) {
    scope = scope || { kind: 'today' };
    var oneapi = WB.data.oneapi || {};
    var summary = oneapi.summary || {};
    var today = summary.today || {};
    var state = xrayState();
    var body = util.el('div', 'td-drawer');
    var title = 'X-RAY · 今日花费';
    var windowLabel = 'TODAY';
    var cost = util.num(today.cost, 0);
    var tokens = util.num(today.tokens, 0);
    var requests = util.num(today.requests, 0);
    var cache = util.num(today.cacheTokens, 0);
    var modelObj = null;
    var footer = [];
    var cov = coverageOf(oneapi);
    var covLabel = cov.needCoverageLabel ? (' · LOG COVERAGE' + (cov.hours > 0 ? ' ' + cov.hours + 'h' : '') + ' / 覆盖内') : '';

    if (scope.kind === 'model') {
      var all = util.arr(oneapi.byModel);
      for (var i = 0; i < all.length; i++) if (String(all[i].model) === String(scope.model)) { modelObj = all[i]; break; }
      title = 'X-RAY · MODEL · ' + String(scope.model || '—');
      cost = modelObj ? util.num(modelObj.cost, 0) : null;
      tokens = modelObj ? util.num(modelObj.tokens, 0) : null;
      requests = modelObj ? util.num(modelObj.requests, 0) : null;
      cache = modelObj ? util.num(modelObj.cacheTokens, 0) : null;
      footer.push({ label: '查看用量详情', run: function () { H.openUsage(); } });
    } else if (scope.kind === 'request') {
      var item = scope.item || {};
      title = 'X-RAY · REQUEST · ' + String(item.model || '—');
      cost = item.cost;
      tokens = item.tokens;
      requests = 1;
      cache = null;
      var recentModels = util.arr(oneapi.recent);
      for (var r = 0; r < recentModels.length; r++) {
        if (String(recentModels[r].model) === String(item.model)) { modelObj = { model: item.model }; break; }
      }
    } else if (scope.kind === 'project') {
      var project = scope.project || {};
      title = 'X-RAY · PROJECT · ' + util.displayText(project.rel || project.name, { fallback: '—' });
      windowLabel = 'LIFETIME';
      var pcost = xrayDisplayCost(project);
      var psec = xraySection('PROJECT · LIFETIME');
      psec.appendChild(xrayKv([
        ['项目', util.displayText(project.rel || project.name, { fallback: '—' })],
        ['路径', xrayShortPath(project.path)],
        ['累计成本', xrayMoneySpan(pcost, true)],
        ['成本依据', String(project.costBasis || (pcost == null ? 'unknown' : 'session-sum'))],
        ['Top 会话', xrayShortId(project.topSession)],
        ['会话数', util.num(project.sessionCount, 0)],
        ['分支 / 脏文件', util.displayText(project.branch, { fallback: '—' }) + ' / ' + util.num(project.dirty, 0)]
      ]));
      body.appendChild(psec);
      var note = util.el('div', 'td-msg', 'X-RAY 证据：项目成本为生命周期累计（LIFETIME），不含今日归因；上下文明细 / 路由证据 NOT WIRED。');
      body.appendChild(note);
      footer.push({
        label: '打开项目目录',
        run: function () { if (project.path) WB.openPath(project.path); }
      });
      WB.drawer.open({ title: title, subtitle: xrayState() + ' · 口径 ' + windowLabel, body: body, footer: footer, wide: true });
      return;
    }

    /* 顶部元信息 */
    var meta = util.el('div', 'td-msg');
    var ts = (oneapi.xray && oneapi.xray.generatedAt) || WB.data.generatedAt || '';
    var truncated = (oneapi.xray && oneapi.xray.logTruncated) || oneapi.logTruncated;
    meta.textContent = state + ' · 数据 ' + fmt.stamp(ts) + ' · 来源 ' + String(oneapi.source || '—') +
      ' · ' + (truncated ? '截断' : '完整') + ' · 成本口径 ' + windowLabel;
    body.appendChild(meta);

    var costLabel = (scope.kind === 'model') ? ('COST' + covLabel) : ('COST · ' + windowLabel);
    var secCost = xraySection(costLabel);
    secCost.appendChild(xrayKv([
      ['金额', xrayMoneySpan(cost, false)],
      ['Token', tokens == null ? '—' : fmt.tokens(tokens)],
      ['请求', requests == null ? '—' : fmt.count(requests)],
      ['缓存 Token', cache == null ? '—' : fmt.tokens(cache)],
      ['缓存节省', '— / NOT WIRED']
    ]));
    body.appendChild(secCost);

    if (scope.kind === 'today' || scope.kind === 'model' || scope.kind === 'request') {
      var secModel = xraySection('MODEL ATTRIBUTION' + covLabel);
      if (scope.kind === 'model' && modelObj) {
        var share = (modelObj.share != null && isFinite(Number(modelObj.share))) ? (Number(modelObj.share) * 100).toFixed(1) + '%' : '—';
        secModel.appendChild(xrayKv([
          ['模型', String(modelObj.model || '—')],
          ['share', share + '（只读 byModel.share）'],
          ['单请求成本', modelObj.costPerRequest != null ? money(modelObj.costPerRequest) : '—']
        ]));
      } else {
        secModel.appendChild(xrayModelList(5));
      }
      if (cov.needCoverageLabel) {
        secModel.appendChild(util.el('div', 'td-msg',
          '模型归因来自日志覆盖窗口（覆盖内 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分时段') + '），非今日全量；share 只读 byModel.share。'));
      }
      body.appendChild(secModel);
    }

    if (scope.kind === 'today' || scope.kind === 'request') {
      var secLife = xraySection('LIFETIME 归因');
      secLife.appendChild(util.el('div', 'td-msg',
        '会话 / 项目归因：NOT WIRED（当前只有生命周期累计 displayCost，LIFETIME）。今日抽屉不列 Top3，也不与今日花费混算。'));
      body.appendChild(secLife);
    }

    if (scope.kind === 'model') {
      var secSess = xraySection('RELATED SESSIONS · LIFETIME');
      var sessions = util.arr(WB.data.sessions);
      var shown = 0;
      var list = util.el('div', 'td-rows');
      for (var si = 0; si < sessions.length && shown < 3; si++) {
        if (String(sessions[si].model || '') !== String(scope.model)) continue;
        (function (session) {
          var row = util.el('button', 'td-row');
          row.type = 'button';
          var main = util.el('div', 'td-row__main');
          main.appendChild(util.el('span', 'td-row__title', sanitizeSessionTitle(session.title || session.id, session.id)));
          var m = util.el('div', 'td-row__meta');
          m.appendChild(util.el('span', '', 'LIFETIME'));
          m.appendChild(util.el('span', '', '·'));
          m.appendChild(util.el('span', '', fmt.tokens(util.num(session.tokens, 0)) + ' tok'));
          main.appendChild(m);
          row.appendChild(main);
          row.appendChild(util.el('span', 'td-row__side', xrayDisplayCost(session) == null ? '—' : money(xrayDisplayCost(session))));
          row.addEventListener('click', function () { H.openSession(session.id); });
          list.appendChild(row);
          shown++;
        })(sessions[si]);
      }
      if (!shown) list.appendChild(util.el('div', 'td-empty', '该模型暂无会话累计成本（displayCost 缺失）'));
      secSess.appendChild(list);
      body.appendChild(secSess);
    }

    if (scope.kind === 'request') {
      var secAgg = xraySection('MODEL · ' + (cov.needCoverageLabel ? ('LOG COVERAGE' + (cov.hours > 0 ? ' ' + cov.hours + 'h' : '') + ' / 覆盖内') : 'TODAY'));
      var agg = null;
      var models = util.arr(oneapi.byModel);
      for (var mi = 0; mi < models.length; mi++) if (String(models[mi].model) === String((scope.item || {}).model)) { agg = models[mi]; break; }
      if (agg) {
        secAgg.appendChild(xrayKv([
          ['模型', String(agg.model || '—')],
          ['今日花费', money(agg.cost)],
          ['今日 Token', fmt.tokens(util.num(agg.tokens, 0))],
          ['今日请求', fmt.count(util.num(agg.requests, 0))],
          ['share', (agg.share != null ? (Number(agg.share) * 100).toFixed(1) + '%' : '—')]
        ]));
      } else {
        secAgg.appendChild(util.el('div', 'td-msg', '该模型今日汇总未接入'));
      }
      body.appendChild(secAgg);
    }

    var note2 = util.el('div', 'td-msg', '上下文明细 / 路由证据：NOT WIRED（本轮未接入，不伪造）。');
    body.appendChild(note2);

    footer.push({ label: '关闭' });
    WB.drawer.open({ title: title, subtitle: state + ' · 口径 ' + windowLabel, body: body, footer: footer, wide: true });
  };

  H.render = function (root) {
    if (!root) return;
    renderHealthBar();
    root.innerHTML = '';
    var feed = util.el('div', 'wb-feed');
    feed.appendChild(heroBand());
    feed.appendChild(usageCard());
    feed.appendChild(agentsSessionsCard());
    feed.appendChild(projectsCard());
    feed.appendChild(knowledgeCard());
    feed.appendChild(remindersCard());
    root.appendChild(feed);
    H.reminders = buildReminders();
    bindAnchors(root);
  };

  /* 锚点：平滑滚动 + 滚动高亮 */
  function bindAnchors(root) {
    var anchors = Array.prototype.slice.call(document.querySelectorAll('[data-anchor]'));
    var sections = anchors.map(function (a) {
      return document.getElementById(a.getAttribute('data-anchor'));
    });
    var reduce = false;
    try {
      reduce = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (err) { /* ignore */ }

    anchors.forEach(function (anchor, index) {
      anchor.addEventListener('click', function (event) {
        event.preventDefault();
        var target = sections[index];
        if (!target) return;
        if (H._lockAnchors) H._lockAnchors(700);
        try {
          target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
        } catch (err) {
          target.scrollIntoView();
        }
        setActive(index);
        try { global.history.replaceState(null, '', '#' + target.id); } catch (err2) { /* ignore */ }
      });
    });

    function setActive(index) {
      for (var i = 0; i < anchors.length; i++) {
        anchors[i].classList.toggle('is-active', i === index);
      }
    }

    var ticking = false;
    var lockUntil = 0;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      global.requestAnimationFrame(function () {
        ticking = false;
        if (Date.now() < lockUntil) return;
        var offset = 120;
        var current = 0;
        var doc = document.documentElement;
        var atBottom = (global.innerHeight + global.scrollY) >= (doc.scrollHeight - 4);
        if (atBottom) {
          /* 最后一段通常无法滚到顶部，触底时直接高亮最后一项 */
          setActive(sections.length - 1);
          return;
        }
        for (var i = 0; i < sections.length; i++) {
          var el = sections[i];
          if (!el) continue;
          if (el.getBoundingClientRect().top - offset <= 0) current = i;
        }
        setActive(current);
      });
    }
    global.addEventListener('scroll', onScroll, { passive: true });
    global.addEventListener('resize', onScroll);
    onScroll();
    H._lockAnchors = function (ms) { lockUntil = Date.now() + (ms || 0); };
  }

  /* ============================================================
     抽屉：会话详情
     ============================================================ */
  function findSession(id) {
    var sessions = util.arr(WB.data.sessions);
    for (var i = 0; i < sessions.length; i++) {
      if (sessions[i] && String(sessions[i].id) === String(id)) return sessions[i];
    }
    return null;
  }

  H.openSession = function (id, opts) {
    var session = findSession(id);
    opts = opts || {};
    var sidShort = xrayShortId(session && session.id);
    var safeTitle = sanitizeSessionTitle(opts.titleOverride || (session && (session.title || session.lastText || session.id)), sidShort);
    if (!session) {
      WB.toast('找不到该会话', 'warn');
      return;
    }
    var body = util.el('div', 'td-drawer');

    /* X-RAY：会话成本为生命周期累计，明确 LIFETIME；上下文/路由证据 NOT WIRED */
    var xr = util.el('div', 'td-drawer__section');
    xr.appendChild(util.el('div', 'td-drawer__label', 'X-RAY · 会话（LIFETIME）'));
    var xrCost = xrayDisplayCost(session);
    xr.appendChild(xrayKv([
      ['模型', safeSessionModel(session.model)],
      ['累计成本', xrayMoneySpan(xrCost, true)],
      ['成本依据', String(session.costBasis || (xrCost == null ? 'unknown' : 'direct'))],
      ['Token', fmt.tokens(util.num(session.tokens, 0))],
      ['更新', fmt.date(session.lastAt) + ' ' + fmt.time(session.lastAt)],
      ['口径', 'LIFETIME（生命周期累计，非今日）']
    ]));
    xr.appendChild(util.el('div', 'td-msg', '上下文明细 / 路由证据：NOT WIRED（本轮未接入，不伪造）。'));
    body.appendChild(xr);

    var stats = util.el('div', 'td-drawer__stats');
    var cells = [
      [fmt.count(util.num(session.turns, 0)), '轮次'],
      [fmt.tokens(util.num(session.tokens, 0)), 'Token'],
      [xrCost == null ? '—' : money(xrCost), '累计成本']
    ];
    for (var c = 0; c < cells.length; c++) {
      var stat = util.el('div', 'td-drawer__stat');
      stat.appendChild(util.el('b', '', cells[c][0]));
      stat.appendChild(util.el('span', '', cells[c][1]));
      stats.appendChild(stat);
    }
    body.appendChild(stats);

    var kvSection = util.el('div', 'td-drawer__section');
    kvSection.appendChild(util.el('div', 'td-drawer__label', '会话信息'));
    var kv = util.el('dl', 'td-kv');
    var pairs = [
      ['项目', safeSessionProject(session.project, session.id)],
      ['模型', safeSessionModel(session.model)],
      ['分支', util.displayText(session.branch, { fallback: '—', path: false })],
      ['开始', fmt.date(session.startAt) + ' ' + fmt.time(session.startAt)],
      ['最近', fmt.date(session.lastAt) + ' ' + fmt.time(session.lastAt) + '（' + rel(session.lastAt) + '）'],
      ['输入 / 输出', fmt.tokens(util.num(session.inputTokens, 0)) + ' / ' + fmt.tokens(util.num(session.outputTokens, 0))],
      ['工作目录', xrayShortPath(session.cwd)],
      ['文件', session.file ? ('transcript · ' + util.displayText(String(session.file).replace(/\\/g, '/').split('/').pop(), { fallback: '—' })) : '—']
    ];
    for (var p = 0; p < pairs.length; p++) {
      kv.appendChild(util.el('dt', '', pairs[p][0]));
      kv.appendChild(util.el('dd', '', String(pairs[p][1])));
    }
    kvSection.appendChild(kv);
    body.appendChild(kvSection);

    var recent = util.arr(session.recent).slice(-4);
    if (recent.length) {
      var msgSection = util.el('div', 'td-drawer__section');
      msgSection.appendChild(util.el('div', 'td-drawer__label', '最近消息'));
      for (var m = 0; m < recent.length; m++) {
        var msg = util.el('div', 'td-msg' + (recent[m].role === 'user' ? ' td-msg--user' : ''));
        msg.appendChild(util.el('div', 'td-msg__role', String(recent[m].role || '') + (recent[m].at ? ' · ' + fmt.time(recent[m].at) : '')));
        msg.appendChild(util.el('div', 'td-msg__text', String(recent[m].text || '')));
        msgSection.appendChild(msg);
      }
      body.appendChild(msgSection);
    }

    var footer = [
      { label: '复制会话 ID', run: function () { WB.copy(session.id); } }
    ];
    if (session.file) {
      footer.push({ label: '打开 transcript', run: function () { WB.openPath(session.file); } });
    }
    if (session.cwd) {
      footer.push({ label: '打开工作目录', run: function () { WB.openPath(session.cwd); } });
    }

    WB.drawer.open({
      title: safeTitle,
      subtitle: [safeSessionProject(session.project, session.id), safeSessionModel(session.model), rel(session.lastAt)].filter(Boolean).join(' · '),
      body: body,
      footer: footer,
      wide: false
    });
  };

  /* ============================================================
     抽屉：用量详情（30 天 / 渠道 / 用户 / 模型）
     ============================================================ */
  H.openUsage = function () {
    var oneapi = WB.data.oneapi || {};
    var summary = oneapi.summary || {};
    var cov = coverageOf(oneapi);
    var body = util.el('div', 'td-drawer');

    if (cov.truncated) {
      body.appendChild(util.el('div', 'td-banner', coverageBanner(cov)));
    }

    /* 今日 / 7 日 / 30 日 */
    var sectionA = util.el('div', 'td-drawer__section');
    sectionA.appendChild(util.el('div', 'td-drawer__label', '花费 · 今日 / 7 日 / 30 日'));
    var stats = util.el('div', 'td-drawer__stats');
    var windows = [
      ['今日', summary.today],
      ['7 日', summary.d7],
      ['30 日', summary.d30]
    ];
    for (var w = 0; w < windows.length; w++) {
      var s = windows[w][1] || {};
      var dim = (w === 1 && cov.sparse7) || (w === 2 && cov.sparse30);
      var stat = util.el('div', 'td-drawer__stat' + (dim ? ' is-dim' : ''));
      stat.appendChild(util.el('b', '', money(s.cost)));
      stat.appendChild(util.el('span', '', windows[w][0] + (dim ? ' · 数据不足' : ' · ' + fmt.tokens(util.num(s.tokens, 0)) + ' tok · ' + fmt.count(util.num(s.requests, 0)) + ' 次')));
      stats.appendChild(stat);
    }
    sectionA.appendChild(stats);
    body.appendChild(sectionA);

    /* 30 天趋势 */
    var series = seriesInCoverage(oneapi);
    var sectionB = util.el('div', 'td-drawer__section');
    sectionB.appendChild(util.el('div', 'td-drawer__label', cov.sparse30 ? '30 天趋势 · 数据不足' : '30 天花费趋势'));
    if (series.length < 2) {
      sectionB.appendChild(util.el('div', 'td-empty', cov.truncated
        ? ('日志仅覆盖 ' + (cov.hours > 0 ? cov.hours + 'h' : '部分时段') + '，7 / 30 天曲线不可用')
        : '暂无趋势数据'));
    } else {
      sectionB.appendChild(lineChart(series.map(function (s) {
        return { label: String(s.date || '').slice(5), value: util.num(s.cost, 0) };
      }), 130));
    }
    body.appendChild(sectionB);

    /* 渠道 */
    var channels = util.arr(oneapi.byChannel).slice().sort(function (a, b) {
      return util.num(b.cost, 0) - util.num(a.cost, 0);
    }).slice(0, 6);
    if (channels.length) {
      var sectionC = util.el('div', 'td-drawer__section');
      sectionC.appendChild(util.el('div', 'td-drawer__label', '渠道分布 · 按花费' + (cov.truncated ? '（覆盖内）' : '')));
      sectionC.appendChild(barList(channels, 'cost', 'name', util.num(channels[0] && channels[0].cost, 0)));
      body.appendChild(sectionC);
    }

    /* 用户 */
    var users = util.arr(oneapi.byUser).slice().sort(function (a, b) {
      return util.num(b.cost, 0) - util.num(a.cost, 0);
    }).slice(0, 6);
    if (users.length) {
      var sectionD = util.el('div', 'td-drawer__section');
      sectionD.appendChild(util.el('div', 'td-drawer__label', '用户分布 · 按花费' + (cov.truncated ? '（覆盖内）' : '')));
      sectionD.appendChild(barList(users, 'cost', 'user', util.num(users[0] && users[0].cost, 0), 'cyan'));
      body.appendChild(sectionD);
    }

    /* 模型明细 */
    var models = util.arr(oneapi.byModel).slice().sort(function (a, b) {
      return util.num(b.cost, 0) - util.num(a.cost, 0);
    }).slice(0, 8);
    if (models.length) {
      var sectionE = util.el('div', 'td-drawer__section');
      sectionE.appendChild(util.el('div', 'td-drawer__label', '模型明细' + (cov.truncated ? '（覆盖内）' : '')));
      var kv = util.el('dl', 'td-kv');
      for (var mi = 0; mi < models.length; mi++) {
        var model = models[mi] || {};
        kv.appendChild(util.el('dt', 'td-mono', String(model.model || '—')));
        kv.appendChild(util.el('dd', '', money(model.cost) + ' · ' + fmt.tokens(util.num(model.tokens, 0)) + ' tok · ' + util.num(model.requests, 0) + ' 次'));
      }
      sectionE.appendChild(kv);
      body.appendChild(sectionE);
    }

    var footer = [
      { label: '刷新数据', run: function () { global.location.reload(); } }
    ];
    if (oneapi.baseUrl) {
      footer.push({
        label: '打开 OneAPI 后台',
        primary: true,
        run: function () { WB.openExternal(oneapi.baseUrl, 'url'); }
      });
    }

    WB.drawer.open({
      title: '用量详情',
      subtitle: '数据来源 ' + String(oneapi.source || 'demo') + ' · 采集 ' + fmt.stamp(WB.data.generatedAt),
      body: body,
      footer: footer,
      wide: true
    });
  };

  /* ============================================================
     抽屉：设置
     ============================================================ */
  H.openSettings = function (section) {
    var oneapi = WB.data.oneapi || {};
    var config = WB.data.config || {};
    var body = util.el('div', 'td-drawer');

    if (section === 'alerts') {
      var alertSec = util.el('div', 'td-drawer__section');
      alertSec.appendChild(util.el('div', 'td-drawer__label', 'ALERTS · ops.alerts'));
      var ops = WB.data.ops || {};
      var alertsDoc = ops.alerts || null;
      var list = (alertsDoc && util.arr(alertsDoc.alerts)) || [];
      if (!alertsDoc) {
        alertSec.appendChild(util.el('div', 'td-msg', 'NOT WIRED · ops.alerts 未接入（T1 合并后生效）'));
      } else if (!list.length) {
        alertSec.appendChild(util.el('div', 'td-msg', '无告警'));
      } else {
        for (var ai = 0; ai < list.length; ai++) {
          var al = list[ai] || {};
          var row = util.el('div', 'td-msg');
          row.textContent = String(al.severity || 'info').toUpperCase() + ' · ' + String(al.title || al.id || '') +
            (al.detail ? ' — ' + String(al.detail) : '');
          alertSec.appendChild(row);
        }
      }
      body.appendChild(alertSec);
    }

    var sectionA = util.el('div', 'td-drawer__section');
    sectionA.appendChild(util.el('div', 'td-drawer__label', 'OneAPI 状态'));
    var kvA = util.el('dl', 'td-kv');
    var pairsA = [
      ['数据来源', String(oneapi.source || 'demo') + (oneapi.source === 'demo' ? '（示例）' : '（真实）')],
      ['已配置', oneapi.configured ? '是' : '否'],
      ['地址', oneapi.baseUrl || '未配置'],
      ['版本', oneapi.version || '—'],
      ['Token', oneapi.tokenMask || (config.tokenMask || '未提供（仅掩码）')],
      ['采集错误', oneapi.error || '无']
    ];
    for (var a = 0; a < pairsA.length; a++) {
      kvA.appendChild(util.el('dt', '', pairsA[a][0]));
      kvA.appendChild(util.el('dd', '', String(pairsA[a][1])));
    }
    sectionA.appendChild(kvA);
    body.appendChild(sectionA);

    var sectionB = util.el('div', 'td-drawer__section');
    sectionB.appendChild(util.el('div', 'td-drawer__label', '扫描范围'));
    var kvB = util.el('dl', 'td-kv');
    kvB.appendChild(util.el('dt', '', 'Claude 目录'));
    kvB.appendChild(util.el('dd', 'td-mono', String(config.claudeDir || '—')));
    kvB.appendChild(util.el('dt', '', '项目根'));
    kvB.appendChild(util.el('dd', 'td-mono', String(config.projectsRoot || '—')));
    kvB.appendChild(util.el('dt', '', '知识根'));
    var roots = util.arr(config.knowledgeRoots);
    var rootsDd = util.el('dd', 'td-mono td-pre', roots.length ? roots.join('\n') : '—');
    rootsDd.style.whiteSpace = 'pre-line';
    kvB.appendChild(rootsDd);
    sectionB.appendChild(kvB);
    body.appendChild(sectionB);

    var sectionC = util.el('div', 'td-drawer__section');
    sectionC.appendChild(util.el('div', 'td-drawer__label', '数据统计'));
    var stats = util.el('div', 'td-drawer__stats');
    var counts = [
      [util.arr(WB.data.sessions).length, '会话'],
      [util.arr(WB.data.projects).length, '项目'],
      [util.num(WB.data.knowledge && WB.data.knowledge.count, 0), '知识'],
    ];
    for (var c = 0; c < counts.length; c++) {
      var stat = util.el('div', 'td-drawer__stat');
      stat.appendChild(util.el('b', '', String(counts[c][0])));
      stat.appendChild(util.el('span', '', counts[c][1]));
      stats.appendChild(stat);
    }
    sectionC.appendChild(stats);
    sectionC.appendChild(util.el('div', 'td-drawer__label', '更新时间'));
    sectionC.appendChild(util.el('div', 'td-msg', '采集于 ' + fmt.date(WB.data.generatedAt) + ' ' + fmt.time(WB.data.generatedAt) +
      '。便签与今日页均读取 data/workbench-data.js，运行 scripts/collect.py 可重新生成。'));
    body.appendChild(sectionC);

    WB.drawer.open({
      title: '设置',
      subtitle: 'OneAPI · 扫描范围 · 数据来源',
      body: body,
      footer: [
        { label: '刷新数据', run: function () { global.location.reload(); } },
        {
          label: '复制数据路径',
          run: function () { WB.copy(String(global.location.pathname || '').replace(/[^/]*$/, 'data/workbench-data.js')); }
        }
      ],
      wide: true
    });
  };
})(window);
