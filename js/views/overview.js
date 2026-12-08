/* ============================================================
   AI 工作台 · 总览视图
   OneAPI 今日 KPI + 7 日 sparkline / Agent 在线 / 最近会话 /
   项目 / 知识 / 快捷入口 / 数据状态
   经典脚本，依赖 window.WB（SPEC §5），无外部资源。
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>';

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
    var scaled;
    if (abs >= 1e9) { scaled = n / 1e9; return trim1(scaled) + 'B'; }
    if (abs >= 1e6) { scaled = n / 1e6; return trim1(scaled) + 'M'; }
    if (abs >= 1000) { scaled = n / 1000; return trim1(scaled) + 'k'; }
    return int(n);
  }

  function trim1(n) {
    var rounded = Math.round(n * 10) / 10;
    return String(rounded);
  }

  function fmtCost(value) {
    if (!hasNum(value)) return '—';
    var n = Number(value);
    if (n === 0) return '$0';
    if (Math.abs(n) < 0.01) return '$' + n.toFixed(4);
    return '$' + fixed(n, 2);
  }

  function costOf(row, oneapi) {
    if (!row || typeof row !== 'object') return '—';
    if (hasNum(row.cost)) return fmtCost(row.cost);
    if (hasNum(row.quota) && hasNum(oneapi && oneapi.quotaPerUnit)) {
      return fmtCost(num(row.quota) / num(oneapi.quotaPerUnit));
    }
    return '—';
  }

  function pct(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return '0%';
    var p = n * 100;
    if (p >= 10) return String(Math.round(p)) + '%';
    return String(Math.round(p * 10) / 10) + '%';
  }

  function shortDay(value) {
    var s = String(value === null || value === undefined ? '' : value);
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return m[2] + '.' + m[3];
    return s || '—';
  }

  function fmtTime(value) {
    if (!value) return '—';
    if (WB.fmt && typeof WB.fmt.rel === 'function') return WB.fmt.rel(value);
    return String(value);
  }

  function fmtStamp(value) {
    if (!value) return '—';
    if (WB.fmt && typeof WB.fmt.date === 'function') {
      return WB.fmt.date(value) + ' ' + WB.fmt.time(value);
    }
    return String(value);
  }

  function sessionTokens(sess) {
    if (!sess) return 0;
    if (hasNum(sess.tokens)) return num(sess.tokens);
    return num(sess.inputTokens) + num(sess.outputTokens) +
      num(sess.cacheReadTokens) + num(sess.cacheCreateTokens);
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
    if (!url) { toast('链接未配置', 'warn'); return; }
    if (WB.openExternal) { WB.openExternal(url, 'url'); return; }
    try { window.open(url, '_blank', 'noopener'); } catch (err) { toast('无法打开链接', 'error'); }
  }

  function openPath(path, kind) {
    path = String(path === null || path === undefined ? '' : path);
    if (!path) { toast('路径未配置', 'warn'); return; }
    if (path.charAt(0) === '~' || path.indexOf('*') >= 0) {
      copyText(path, '路径已复制，可在 Finder 中前往');
      return;
    }
    if (WB.openExternal) { WB.openExternal(path, kind || 'path'); return; }
    toast('当前环境无法打开本地路径', 'warn');
  }

  function emptyState(title, desc, actions) {
    return '<div class="wb-empty">' +
      '<div class="wb-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="wb-empty__desc">' + esc(desc) + '</div>' : '') +
      (actions ? '<div class="wb-empty__actions">' + actions + '</div>' : '') +
      '</div>';
  }

  function isDemo(oneapi, config) {
    return !!(config && (config.demo === true)) ||
      String(oneapi && oneapi.source || '') === 'demo';
  }

  function sourceLabel(oneapi, configured, demo) {
    if (demo) return '示例数据';
    var source = String(oneapi && oneapi.source || '');
    if (source === 'admin') return '管理员日志';
    if (source === 'self') return '个人日志';
    if (source === 'demo') return '示例数据';
    if (configured) return '已连接';
    return '未配置';
  }

  /* ---------------- sparkline ---------------- */
  function sparkline(points, label, valueKey) {
    if (!points.length) {
      return '<div class="wv-spark-empty">暂无近 7 日逐日数据</div>';
    }
    var w = 260;
    var h = 62;
    var pad = 5;
    var values = [];
    var i;
    for (i = 0; i < points.length; i++) values.push(num(points[i] && points[i][valueKey]));
    var max = Math.max.apply(null, values);
    if (max <= 0) max = 1;
    var n = points.length;
    var top = pad;
    var bottom = h - pad - 8;
    var left = pad;
    var right = w - pad;
    var span = right - left;
    function xAt(idx) {
      if (n === 1) return (left + right) / 2;
      return left + span * (idx / (n - 1));
    }
    function yAt(v) {
      var ratio = v / max;
      return bottom - (bottom - top) * ratio;
    }
    var coords = [];
    for (i = 0; i < n; i++) coords.push([xAt(i), yAt(values[i])]);
    var line = '';
    for (i = 0; i < coords.length; i++) {
      line += (i === 0 ? 'M' : 'L') + coords[i][0].toFixed(1) + ' ' + coords[i][1].toFixed(1);
    }
    var area = line + 'L' + coords[coords.length - 1][0].toFixed(1) + ' ' + bottom.toFixed(1) +
      'L' + coords[0][0].toFixed(1) + ' ' + bottom.toFixed(1) + 'Z';

    var hits = '';
    var hitW = n > 1 ? Math.max(span / (n - 1), 6) : span;
    for (i = 0; i < coords.length; i++) {
      var point = points[i] || {};
      var tip = shortDay(point.date) + ' · ' + int(values[i]) + ' ' + (valueKey === 'tokens' ? 'Token' : '请求');
      hits += '<rect class="wv-spark__hit" x="' + (coords[i][0] - hitW / 2).toFixed(1) +
        '" y="0" width="' + hitW.toFixed(1) + '" height="' + h + '"><title>' +
        esc(tip) + '</title></rect>';
    }

    return '<svg class="wv-spark" viewBox="0 0 ' + w + ' ' + h +
      '" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' +
      '<defs><linearGradient id="wv-spark-fill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#c8ff3d" stop-opacity=".26"></stop>' +
      '<stop offset="100%" stop-color="#c8ff3d" stop-opacity="0"></stop>' +
      '</linearGradient></defs>' +
      '<line class="wv-spark__grid" x1="' + left + '" y1="' + (top + (bottom - top) / 2).toFixed(1) + '" x2="' + right + '" y2="' + (top + (bottom - top) / 2).toFixed(1) + '"></line>' +
      '<line class="wv-spark__grid" x1="' + left + '" y1="' + bottom.toFixed(1) + '" x2="' + right + '" y2="' + bottom.toFixed(1) + '"></line>' +
      '<path d="' + area + '" fill="url(#wv-spark-fill)"></path>' +
      '<path class="wv-spark__line" d="' + line + '"></path>' +
      hits +
      '</svg>' +
      '<div class="wv-spark-meta"><span>' + esc(shortDay(points[0] && points[0].date)) + '</span>' +
      '<span>近 7 日</span>' +
      '<span>' + esc(shortDay(points[points.length - 1] && points[points.length - 1].date)) + '</span></div>';
  }

  /* ---------------- 卡片 ---------------- */
  function oneapiCard(oneapi, config) {
    var demo = isDemo(oneapi, config);
    var configured = !!(oneapi && oneapi.configured) || !!(config && config.oneapiConfigured);
    var today = (oneapi && oneapi.summary && oneapi.summary.today) || null;
    var series = arr(oneapi && oneapi.series).slice();
    series.sort(function (a, b) {
      return String(a && a.date || '').localeCompare(String(b && b.date || ''));
    });
    var last7 = series.slice(-7);
    var tokenSum = 0;
    var requestSum = 0;
    var i;
    for (i = 0; i < last7.length; i++) {
      tokenSum += num(last7[i] && last7[i].tokens);
      requestSum += num(last7[i] && last7[i].requests);
    }
    var sparkKey = tokenSum > 0 || requestSum === 0 ? 'tokens' : 'requests';
    var sparkLabel = sparkKey === 'tokens' ? '近 7 日 Token 趋势' : '近 7 日请求趋势';

    var badges = '';
    if (demo) badges += '<span class="wb-badge wb-badge--amber">示例数据</span>';
    else if (!configured) badges += '<span class="wb-badge wb-badge--muted">未配置</span>';
    else badges += '<span class="wb-badge">' + esc(sourceLabel(oneapi, configured, demo)) + '</span>';

    var actions = '';
    if (demo || !configured) {
      actions += '<button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="settings">去配置</button>';
    }
    if (configured && oneapi && oneapi.baseUrl) {
      actions += '<button type="button" class="wb-btn wb-btn--sm" data-action="open-url" data-url="' +
        esc(oneapi.baseUrl) + '">打开后台</button>';
    }

    var metrics = '';
    if (today) {
      metrics = '<div class="wv-kpi-grid wv-kpi-grid--3">' +
        '<div class="wv-stat"><div class="wb-kpi__value wb-kpi__value--lime">' + esc(fmtCost(today.cost)) + '</div><div class="wb-kpi__label">今日花费</div></div>' +
        '<div class="wv-stat"><div class="wb-kpi__value">' + esc(compact(today.tokens)) + '</div><div class="wb-kpi__label">今日 Token</div></div>' +
        '<div class="wv-stat"><div class="wb-kpi__value">' + esc(int(today.requests)) + '</div><div class="wb-kpi__label">今日请求</div></div>' +
        '</div>';
    } else {
      metrics = '<div class="wv-inline-empty">今日用量尚未采集' +
        (demo ? '（当前为示例数据，请先配置 OneAPI）' : '') + '</div>';
    }

    var spark = '<div class="wv-spark-wrap"><div class="wv-spark-head"><span class="wb-muted">' +
      esc(sparkLabel) + '</span><span class="wv-num wb-dim">' + esc(compact(sparkKey === 'tokens' ? tokenSum : requestSum)) +
      ' ' + (sparkKey === 'tokens' ? 'Token' : '请求') + '</span></div>' +
      sparkline(last7, sparkLabel, sparkKey) + '</div>';

    // 底部补一条模型 Top 3，填满 hero 卡并与右侧 Agent 卡对齐
    var models = arr(oneapi && oneapi.byModel).slice(0, 3);
    var modelBars = '';
    if (models.length) {
      var modelMax = 0;
      var mi;
      for (mi = 0; mi < models.length; mi++) {
        modelMax = Math.max(modelMax, num(models[mi] && models[mi].tokens));
      }
      modelBars += '<div class="wv-bars wv-bars--hero"><div class="wv-group-label">' +
        '<span class="wb-dot wb-dot--lime"></span>模型 Top 3</div>';
      for (mi = 0; mi < models.length; mi++) {
        var mm = models[mi] || {};
        var mw = modelMax > 0 ? Math.max(2, Math.min(100, num(mm.tokens) / modelMax * 100)) : 0;
        modelBars += '<div class="wv-bar-row">' +
          '<div class="wv-bar-head"><span class="wv-truncate">' + esc(mm.model || '未知模型') + '</span>' +
          '<span class="wb-dim">' + esc(compact(mm.tokens)) + '</span></div>' +
          '<div class="wv-bar-track"><div class="wv-bar-fill" style="width:' + mw.toFixed(1) + '%"></div></div>' +
          '</div>';
      }
      modelBars += '</div>';
    }

    return '<section class="wb-card wb-card--hero col-8">' +
      '<div class="wv-card-head"><div class="wb-section-title">OneAPI 今日' +
      '<span class="wb-muted">' + (oneapi && oneapi.systemName ? esc(oneapi.systemName) : '用量概览') + '</span></div>' +
      '<div class="wv-actions">' + badges + actions + '</div></div>' +
      metrics + spark + modelBars + '</section>';
  }

  function agentCard(agents) {
    var busy = [];
    var idle = [];
    var i;
    for (i = 0; i < agents.length; i++) {
      var status = String(agents[i] && agents[i].status || '').toLowerCase();
      if (status === 'busy') busy.push(agents[i]);
      else idle.push(agents[i]);
    }
    function group(label, list, cls) {
      var html = '<div class="wv-agent-group"><div class="wv-group-label">' +
        '<span class="wb-dot ' + cls + '"></span>' + esc(label) +
        '<span class="wb-dim">' + list.length + '</span></div>';
      if (!list.length) {
        html += '<div class="wv-mini-empty">暂无</div>';
      } else {
        html += '<div class="wv-agent-grid">';
        for (var j = 0; j < list.length; j++) {
          var agent = list[j] || {};
          html += '<div class="wv-agent' + (label === '忙碌' ? ' wv-agent--busy' : '') + '">' +
            '<div class="wv-agent__name"><span class="wb-dot ' + cls + '"></span>' +
            esc(agent.name || '未命名 Agent') + '</div>' +
            '<div class="wv-agent__cwd" title="' + esc(agent.cwd || '') + '">' +
            esc(agent.cwd || 'cwd 未知') + '</div>' +
            '<div class="wv-agent__meta">' +
            '<span>' + esc(agent.updatedAt ? '更新 ' + fmtTime(agent.updatedAt) : '—') + '</span>' +
            '</div></div>';
        }
        html += '</div>';
      }
      html += '</div>';
      return html;
    }

    var body;
    if (!agents.length) {
      body = emptyState('没有在线 Agent', '未在 ~/.claude/sessions 发现活动会话。启动 Claude Code 后重新采集即可。');
    } else {
      body = group('忙碌', busy, 'wb-dot--lime') + group('空闲', idle, 'wb-dot--green');
    }

    return '<section class="wb-card col-4">' +
      '<div class="wv-card-head"><div class="wb-section-title">Agent 在线' +
      '<span class="wb-muted">' + agents.length + ' 个</span></div>' +
      '<span class="wb-badge">~/.claude</span></div>' + body + '</section>';
  }

  function sessionsCard(sessions) {
    var list = sessions.slice();
    list.sort(function (a, b) {
      return String(b && b.lastAt || '').localeCompare(String(a && a.lastAt || ''));
    });
    list = list.slice(0, 5);

    var html = '<div class="wv-card-head"><div class="wb-section-title">最近会话' +
      '<span class="wb-muted">' + sessions.length + ' 个</span></div>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="goto" data-view="sessions">全部会话</button></div>';

    if (!list.length) {
      html += emptyState('还没有会话记录', '运行 Claude Code 后，会话数据会从 ~/.claude/projects 解析出来。');
    } else {
      html += '<div class="wv-feed">';
      for (var i = 0; i < list.length; i++) {
        var sess = list[i] || {};
        html += '<button type="button" class="wv-feed__item" data-action="goto" data-view="sessions">' +
          '<span class="wv-feed__main">' +
          '<span class="wv-feed__title">' + esc(sess.title || sess.id || '未命名会话') + '</span>' +
          '<span class="wv-feed__meta">' +
          '<span class="wb-chip">' + esc(sess.project || '未知项目') + '</span>' +
          '<span>' + esc(int(sess.turns)) + ' 轮</span>' +
          '<span>' + esc(compact(sessionTokens(sess))) + ' token</span>' +
          (sess.model ? '<span class="wv-truncate">' + esc(sess.model) + '</span>' : '') +
          '</span></span>' +
          '<span class="wv-feed__side">' +
          (sess.active ? '<span class="wb-badge wb-badge--green">活跃</span>' : '') +
          '<span class="wv-time" title="' + esc(sess.lastAt || '') + '">' + esc(fmtTime(sess.lastAt)) + '</span>' +
          '</span></button>';
      }
      html += '</div>';
    }
    return '<section class="wb-card col-7">' + html + '</section>';
  }

  function relPath(path, root) {
    var p = String(path || '');
    var r = String(root || '').replace(/\/+$/, '');
    if (!r) return p;
    if (p.indexOf(r + '/') === 0) return p.slice(r.length + 1);
    if (r.indexOf('~/') === 0) {
      var marker = '/' + r.slice(2);
      var at = p.indexOf(marker + '/');
      if (at >= 0) return p.slice(at + marker.length + 1);
    }
    return p;
  }

  function projectsCard(projects, root) {
    var list = projects.slice(0, 4);
    var html = '<div class="wv-card-head"><div class="wb-section-title">项目' +
      '<span class="wb-muted">' + projects.length + ' 个</span></div>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="goto" data-view="projects">全部项目</button></div>';
    if (!list.length) {
      html += emptyState('没有扫描到项目', '在 config.json 设置 scan.projects_root 后重新运行采集脚本。');
    } else {
      html += '<div class="wv-feed">';
      for (var i = 0; i < list.length; i++) {
        var project = list[i] || {};
        var dirty = num(project.dirty);
        var path = relPath(project.path, root);
        html += '<div class="wv-feed__item wv-feed__item--static">' +
          '<span class="wv-feed__main">' +
          '<span class="wv-feed__title">' + esc(project.name || project.path || '未命名项目') + '</span>' +
          '<span class="wv-feed__meta">' +
          '<span class="wb-badge wb-badge--cyan">' + esc(project.branch || '—') + '</span>' +
          '<span class="wv-truncate" title="' + esc(project.lastCommit || '') + '">' + esc(project.lastCommit || '暂无提交') + '</span>' +
          '</span>' +
          '<span class="wv-feed__meta wv-sub-path wv-mono" title="' + esc(project.path || '') + '">' +
          esc(path || '路径未知') + '</span>' +
          '</span>' +
          '<span class="wv-feed__side">' +
          '<span class="wb-badge wb-badge--' + (dirty > 0 ? 'amber' : 'green') + '">' +
          (dirty > 0 ? dirty + ' 个改动' : '干净') + '</span>' +
          '<span class="wv-time">' + esc(fmtTime(project.lastModified || project.lastCommitAt)) + '</span>' +
          '</span></div>';
      }
      html += '</div>';
    }
    return '<section class="wb-card col-5">' + html + '</section>';
  }

  function knowledgeCard(knowledge) {
    var items = arr(knowledge && knowledge.items).slice();
    items.sort(function (a, b) {
      return String(b && b.mtime || '').localeCompare(String(a && a.mtime || ''));
    });
    var list = items.slice(0, 5);
    var count = knowledge && hasNum(knowledge.count) ? num(knowledge.count) : items.length;

    var html = '<div class="wv-card-head"><div class="wb-section-title">最近知识' +
      '<span class="wb-muted">' + count + ' 篇</span></div>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="goto" data-view="knowledge">全部知识</button></div>';
    if (!list.length) {
      html += emptyState('还没有知识条目', '采集器会索引 memory / doc / research 等目录下的 Markdown。');
    } else {
      html += '<div class="wv-feed">';
      for (var i = 0; i < list.length; i++) {
        var item = list[i] || {};
        var title = item.title || String(item.rel || item.path || '').split('/').pop() || '未命名文档';
        html += '<div class="wv-feed__item wv-feed__item--static">' +
          '<span class="wv-feed__main">' +
          '<span class="wv-feed__title">' + esc(title) + '</span>' +
          '<span class="wv-feed__meta">' +
          '<span class="wv-truncate wv-mono">' + esc(item.rel || item.path || '') + '</span>' +
          '</span></span>' +
          '<span class="wv-feed__side">' +
          '<span class="wv-time">' + esc(fmtTime(item.mtime)) + '</span>' +
          '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="file" data-path="' +
          esc(item.path || '') + '">打开</button>' +
          '</span></div>';
      }
      html += '</div>';
    }
    return '<section class="wb-card col-7">' + html + '</section>';
  }

  function quickCard(config, oneapi, knowledge) {
    var claudeDir = config && config.claudeDir ? String(config.claudeDir) : '';
    var projectsRoot = config && config.projectsRoot ? String(config.projectsRoot) : '';
    var roots = arr(config && config.knowledgeRoots);
    var baseUrl = oneapi && oneapi.baseUrl ? String(oneapi.baseUrl) : '';

    var tiles = [
      {
        label: 'OneAPI 后台',
        desc: baseUrl || '未配置 base URL',
        action: baseUrl ? 'open-url' : 'goto',
        view: 'settings',
        attr: baseUrl ? ' data-url="' + esc(baseUrl) + '"' : '',
        disabled: false
      },
      {
        label: 'Claude 目录',
        desc: claudeDir || '未配置',
        action: 'open-path',
        attr: ' data-kind="path" data-path="' + esc(claudeDir) + '"',
        disabled: !claudeDir
      },
      {
        label: '项目根',
        desc: projectsRoot || '未配置',
        action: 'open-path',
        attr: ' data-kind="path" data-path="' + esc(projectsRoot) + '"',
        disabled: !projectsRoot
      },
      {
        label: '知识根',
        desc: roots.length ? roots.length + ' 个根目录' : '未配置',
        action: 'open-path',
        attr: ' data-kind="path" data-path="' + esc(roots[0] || '') + '"',
        disabled: !roots.length
      }
    ];

    var html = '<div class="wv-card-head"><div class="wb-section-title">快捷入口</div>' +
      '<span class="wb-badge">本机</span></div><div class="wv-quick-grid">';
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      html += '<button type="button" class="wv-quick' + (t.disabled ? ' is-disabled' : '') + '"' +
        (t.disabled ? ' disabled' : '') + ' data-action="' + t.action + '"' +
        (t.view ? ' data-view="' + esc(t.view) + '"' : '') + t.attr + '>' +
        '<span class="wv-quick__label">' + esc(t.label) + '</span>' +
        '<span class="wv-quick__desc" title="' + esc(t.desc) + '">' + esc(t.desc) + '</span>' +
        '</button>';
    }
    html += '</div>';
    return '<section class="wb-card col-5">' + html + '</section>';
  }

  function statusCard(data, oneapi, config) {
    var demo = isDemo(oneapi, config);
    var configured = !!(oneapi && oneapi.configured) || !!(config && config.oneapiConfigured);
    var generated = data && data.generatedAt ? String(data.generatedAt) : '';
    var error = oneapi && oneapi.error ? String(oneapi.error) : '';
    var scans = arr(config && config.knowledgeRoots);
    var rawSource = String(oneapi && oneapi.source || '');
    var sourceTag = demo ? '示例数据（demo）' :
      (configured ? 'live · ' + (rawSource === 'admin' ? 'admin' : (rawSource || 'self')) : '未配置');

    var html = '<div class="wv-card-head"><div class="wb-section-title">数据状态</div>' +
      '<div class="wv-actions">' +
      '<span class="wb-badge wb-badge--' + (demo ? 'amber' : (configured ? 'green' : 'muted')) + '">' +
      esc(sourceTag) + '</span>' +
      '<span class="wb-badge' + (generated ? '' : ' wb-badge--amber') + '">' +
      (generated ? '采集 ' + esc(fmtStamp(generated)) : '数据未生成') + '</span>' +
      '</div></div>';

    if (error) {
      html += '<div class="wv-callout wv-callout--red">OneAPI 采集失败：' + esc(error) + '</div>';
    } else if (!generated) {
      html += '<div class="wv-callout wv-callout--amber">未找到 data/workbench-data.js，请运行 <code>python3 scripts/collect.py</code> 后刷新页面。</div>';
    } else {
      html += '<div class="wv-status-line"><span class="wb-dim">数据来自本机采集器，页面只读。</span>' +
        (oneapi && oneapi.baseUrl ? '<span class="wb-dim">' + esc(oneapi.baseUrl) + '</span>' : '') + '</div>';
    }

    html += '<div class="wv-status-meta">' +
      '<span><span class="wb-dim">项目根</span> <code>' + esc(config && config.projectsRoot || '—') + '</code></span>' +
      '<span><span class="wb-dim">Claude</span> <code>' + esc(config && config.claudeDir || '—') + '</code></span>' +
      '<span><span class="wb-dim">知识根</span> <code>' + esc(scans.length ? scans.join(' · ') : '—') + '</code></span>' +
      '</div>';

    html += '<div class="wv-card-foot">' +
      '<span class="wb-dim">数据全部保存在本机，token 不会出现在页面或生成物中。</span>' +
      '<span class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="python3 scripts/collect.py">复制刷新命令</button>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="reload">刷新页面</button>' +
      '</span></div>';

    return '<section class="wb-card col-12">' + html + '</section>';
  }

  /* ---------------- 事件 ---------------- */
  function bind(root) {
    if (root.__wvOverviewBound) return;
    root.__wvOverviewBound = true;
    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'overview') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'goto') {
        if (WB.navigate) WB.navigate(target.getAttribute('data-view') || 'overview');
      } else if (action === 'open-url') {
        openUrl(target.getAttribute('data-url'));
      } else if (action === 'open-path') {
        openPath(target.getAttribute('data-path'), target.getAttribute('data-kind') || 'path');
      } else if (action === 'copy') {
        copyText(target.getAttribute('data-copy'));
      } else if (action === 'reload') {
        try { window.location.reload(); } catch (err) { /* ignore */ }
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  function render(root) {
    var data = WB.data || {};
    var config = data.config || {};
    var oneapi = data.oneapi || {};
    var knowledge = data.knowledge || {};

    bind(root);
    root.innerHTML = '<div class="view-grid">' +
      oneapiCard(oneapi, config) +
      agentCard(arr(data.agents)) +
      sessionsCard(arr(data.sessions)) +
      projectsCard(arr(data.projects), config.projectsRoot) +
      knowledgeCard(knowledge) +
      quickCard(config, oneapi, knowledge) +
      statusCard(data, oneapi, config) +
      '</div>';
  }

  WB.registerView({
    id: 'overview',
    label: '总览',
    icon: ICON,
    render: render
  });
})();
