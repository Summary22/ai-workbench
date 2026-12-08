/* ============================================================
   AI 工作台 · 会话视图
   Agent 编队 / 会话表（过滤、token 相对进度）/ 右侧详情抽屉
   数据源：WB.data.agents、WB.data.sessions
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7.5 10 2.5 2.5-2.5 2.5"/><path d="M13 15h4"/>';

  var state = { scope: 'all', project: 'all' };
  var currentRows = [];
  var lastTrigger = null;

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

  function rel(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.rel) return WB.fmt.rel(value);
    return String(value);
  }

  function stamp(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.date && WB.fmt.time) return WB.fmt.date(value) + ' ' + WB.fmt.time(value);
    return String(value);
  }

  function clock(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.time) return WB.fmt.time(value);
    return String(value);
  }

  function sessionTokens(sess) {
    if (!sess) return 0;
    if (hasNum(sess.tokens)) return num(sess.tokens);
    return num(sess.inputTokens) + num(sess.outputTokens) +
      num(sess.cacheReadTokens) + num(sess.cacheCreateTokens);
  }

  function dayKey(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function isToday(value) {
    return dayKey(value) === dayKey(new Date());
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
    return '<div class="wb-empty"><div class="wb-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="wb-empty__desc">' + esc(desc) + '</div>' : '') +
      (actions ? '<div class="wb-empty__actions">' + actions + '</div>' : '') + '</div>';
  }

  /* ---------------- 过滤 ---------------- */
  function sortedSessions(sessions) {
    var list = sessions.slice();
    list.sort(function (a, b) {
      return String(b && b.lastAt || '').localeCompare(String(a && a.lastAt || ''));
    });
    return list;
  }

  function filteredSessions(sessions) {
    var out = [];
    for (var i = 0; i < sessions.length; i++) {
      var sess = sessions[i] || {};
      if (state.scope === 'active' && sess.active !== true) continue;
      if (state.scope === 'today' && !isToday(sess.lastAt)) continue;
      if (state.project !== 'all' && String(sess.project || '') !== state.project) continue;
      out.push(sess);
    }
    return out;
  }

  function projectOptions(sessions) {
    var seen = {};
    var list = [];
    for (var i = 0; i < sessions.length; i++) {
      var name = String(sessions[i] && sessions[i].project || '');
      if (name && !seen[name]) { seen[name] = true; list.push(name); }
    }
    list.sort();
    return list;
  }

  /* ---------------- Agent 编队 ---------------- */
  function agentCard(agents) {
    var busy = [];
    var idle = [];
    for (var i = 0; i < agents.length; i++) {
      var status = String(agents[i] && agents[i].status || '').toLowerCase();
      if (status === 'busy') busy.push(agents[i]);
      else idle.push(agents[i]);
    }

    function renderGroup(label, list, dotClass, badgeClass) {
      if (!list.length) return '';
      var html = '<div class="wv-agent-group"><div class="wv-group-label">' +
        '<span class="wb-dot ' + dotClass + '"></span>' + esc(label) +
        '<span class="wb-dim">' + list.length + '</span></div>' +
        '<div class="wv-agent-grid wv-agent-grid--wide">';
      for (var j = 0; j < list.length; j++) {
        var agent = list[j] || {};
        html += '<div class="wv-agent' + (label === '忙碌' ? ' wv-agent--busy' : '') + '">' +
          '<div class="wv-agent__top"><div class="wv-agent__name">' +
          '<span class="wb-dot ' + dotClass + '"></span>' + esc(agent.name || '未命名 Agent') + '</div>' +
          '<span class="wb-badge wb-badge--' + badgeClass + '">' + esc(agent.status || 'unknown') + '</span></div>' +
          '<div class="wv-agent__cwd" title="' + esc(agent.cwd || '') + '">' + esc(agent.cwd || 'cwd 未知') + '</div>' +
          '<div class="wv-agent__meta">' +
          (agent.pid ? '<span class="wv-mono">pid ' + esc(agent.pid) + '</span>' : '') +
          (agent.version ? '<span class="wv-mono">v' + esc(agent.version) + '</span>' : '') +
          (agent.kind ? '<span>' + esc(agent.kind) + '</span>' : '') +
          '</div>' +
          '<div class="wv-agent__meta wv-agent__meta--time">' +
          '<span title="' + esc(agent.startedAt || '') + '">启动 ' + esc(clock(agent.startedAt)) + '</span>' +
          '<span title="' + esc(agent.updatedAt || '') + '">更新 ' + esc(rel(agent.updatedAt)) + '</span>' +
          '</div></div>';
      }
      html += '</div></div>';
      return html;
    }

    var body;
    if (!agents.length) {
      body = emptyState('没有在线 Agent', '未在 ~/.claude/sessions 发现活着的进程。启动 Claude Code 后重新采集。');
    } else {
      body = renderGroup('忙碌', busy, 'wb-dot--lime', 'lime') +
        renderGroup('空闲', idle, 'wb-dot--green', 'muted') +
        '<div class="wv-card-foot"><span class="wb-dim">在线状态来自 ~/.claude/sessions/*.json，已用 pid 过滤退出进程。</span>' +
        '<span class="wb-dim">共 ' + agents.length + ' 个</span></div>';
    }

    return '<section class="wb-card col-12">' +
      '<div class="wv-card-head"><div class="wb-section-title">Agent 编队' +
      '<span class="wb-muted">' + agents.length + ' 个在线</span></div>' +
      '<span class="wb-badge">~/.claude/sessions</span></div>' + body + '</section>';
  }

  /* ---------------- 会话表 ---------------- */
  function toolbar(sessions, filtered) {
    var tabs = [
      { id: 'all', label: '全部' },
      { id: 'active', label: '活跃' },
      { id: 'today', label: '今天' }
    ];
    var html = '<div class="wv-card-head wv-toolbar"><div class="wv-toolbar__left">' +
      '<div class="wv-tabs" role="group" aria-label="会话过滤">';
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      var active = state.scope === t.id;
      html += '<button type="button" class="wv-tab' + (active ? ' is-active' : '') +
        '" data-action="scope" data-scope="' + t.id + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
        esc(t.label) + '</button>';
    }
    html += '</div>' +
      '<label class="wv-select"><span class="sr-only">按项目过滤</span>' +
      '<select data-action="project-filter">' +
      '<option value="all"' + (state.project === 'all' ? ' selected' : '') + '>全部项目</option>';
    var projects = projectOptions(sessions);
    for (var p = 0; p < projects.length; p++) {
      html += '<option value="' + esc(projects[p]) + '"' +
        (state.project === projects[p] ? ' selected' : '') + '>' + esc(projects[p]) + '</option>';
    }
    html += '</select></label></div>' +
      '<div class="wv-actions"><span class="wb-badge">' + filtered.length + ' / ' + sessions.length + ' 个会话</span>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="reset">重置过滤</button></div></div>';
    return html;
  }

  function sessionsCard(sessions, filtered) {
    var maxTokens = 0;
    var i;
    for (i = 0; i < sessions.length; i++) {
      var t = sessionTokens(sessions[i]);
      if (t > maxTokens) maxTokens = t;
    }

    var html = '<section class="wb-card col-12">' +
      '<div class="wv-card-head"><div class="wb-section-title">会话进度' +
      '<span class="wb-muted">按最后活动倒序</span></div>' +
      '<span class="wb-badge">~/.claude/projects</span></div>' +
      toolbar(sessions, filtered);

    if (!sessions.length) {
      html += emptyState('还没有会话记录', '运行 Claude Code 后，采集器会从 ~/.claude/projects 下的 JSONL 解析会话。');
      return html + '</section>';
    }
    if (!filtered.length) {
      html += emptyState('没有符合过滤条件的会话', '换一个范围或项目试试。',
        '<button type="button" class="wb-btn wb-btn--sm" data-action="reset">重置过滤</button>');
      return html + '</section>';
    }

    currentRows = [];
    html += '<div class="wv-table-wrap wv-table-wrap--sessions"><table class="wb-table wv-table wv-table--sessions">' +
      '<thead><tr><th>会话</th><th>项目</th><th class="is-right">轮次</th>' +
      '<th>Token</th><th>模型</th><th>最后活动</th><th>状态</th></tr></thead><tbody>';

    for (i = 0; i < filtered.length; i++) {
      var sess = filtered[i] || {};
      var key = sess.id ? String(sess.id) : 'row-' + i;
      currentRows.push({ key: key, sess: sess });
      var tokens = sessionTokens(sess);
      var width = maxTokens > 0 ? Math.max(tokens > 0 ? 2 : 0, Math.min(100, tokens / maxTokens * 100)) : 0;
      var pct = maxTokens > 0 ? Math.round(tokens / maxTokens * 100) : 0;
      var title = sess.title || '未命名会话';
      var breakdown = '输入 ' + compact(sess.inputTokens) + ' · 输出 ' + compact(sess.outputTokens) +
        ' · 缓存读 ' + compact(sess.cacheReadTokens) + ' · 缓存写 ' + compact(sess.cacheCreateTokens);
      html += '<tr class="wv-session-row" data-action="open-session" data-key="' + esc(key) + '" tabindex="0" role="button" aria-label="打开会话详情：' + esc(title) + '">' +
        '<td class="wv-cell-title"><div class="wv-session-title">' + esc(title) +
        (sess.partial ? '<span class="wb-badge wb-badge--amber" title="超大文件，仅统计末尾 20MB">部分</span>' : '') +
        '</div>' +
        (sess.lastText ? '<div class="wv-sub block wv-truncate wv-session-last">' + esc(sess.lastText) + '</div>' : '') + '</td>' +
        '<td><span class="wb-chip">' + esc(sess.project || '未知项目') + '</span></td>' +
        '<td class="is-right wv-num">' + esc(int(sess.turns)) + '</td>' +
        '<td class="wv-token-cell"><div class="wv-token-head"><span class="wv-num">' + esc(compact(tokens)) + '</span>' +
        '<span class="wb-dim" title="占最大会话 token 的 ' + pct + '%">' + pct + '%</span></div>' +
        '<div class="wv-token-split">入 ' + esc(compact(sess.inputTokens)) +
        ' · 出 ' + esc(compact(sess.outputTokens)) + '</div>' +
        '<div class="wv-token-split">缓存 ' + esc(compact(num(sess.cacheReadTokens) + num(sess.cacheCreateTokens))) + '</div>' +
        '<div class="wb-progress wb-progress--thin wv-token-bar" title="' + esc(breakdown) + '">' +
        '<div class="wb-progress__bar" style="width:' + width.toFixed(1) + '%"></div></div></td>' +
        '<td><span class="wv-truncate wv-cell-model" title="' + esc(sess.model || '') + '">' + esc(sess.model || '—') + '</span>' +
        (sess.branch ? '<span class="wv-sub block wv-mono">' + esc(sess.branch) + '</span>' : '') + '</td>' +
        '<td class="is-nowrap"><span title="' + esc(sess.lastAt || '') + '">' + esc(rel(sess.lastAt)) + '</span></td>' +
        '<td>' + (sess.active ? '<span class="wb-badge wb-badge--green"><span class="wb-dot wb-dot--green"></span>活跃</span>' : '<span class="wb-dim">—</span>') + '</td>' +
        '</tr>';
    }
    html += '</tbody></table></div>' +
      '<div class="wv-card-foot"><span class="wb-dim">点击任意行查看详情；Token 进度条相对当前列表最大值。</span></div>' +
      '</section>';
    return html;
  }

  /* ---------------- 详情抽屉 ---------------- */
  function drawerHtml(sess) {
    var title = sess.title || '未命名会话';
    var recent = arr(sess.recent).slice(0, 5);
    var messages = '';
    if (recent.length) {
      for (var i = 0; i < recent.length; i++) {
        var msg = recent[i] || {};
        var role = String(msg.role || '');
        var roleLabel = role === 'user' ? '用户' : (role === 'assistant' ? '助手' : (role || '消息'));
        messages += '<div class="wv-msg wv-msg--' + esc(role || 'other') + '">' +
          '<div class="wv-msg__role">' + esc(roleLabel) +
          (msg.at ? ' · ' + esc(clock(msg.at)) : '') + '</div>' +
          '<div class="wv-msg__text">' + esc(msg.text || '') + '</div></div>';
      }
    } else if (sess.lastText) {
      messages = '<div class="wv-msg wv-msg--' + esc(sess.lastRole || 'other') + '">' +
        '<div class="wv-msg__role">' + esc(sess.lastRole === 'user' ? '用户' : '最后消息') + '</div>' +
        '<div class="wv-msg__text">' + esc(sess.lastText) + '</div></div>';
      messages += '<div class="wv-mini-note">采集器未提供 recent 消息列表，仅显示最后一条消息。</div>';
    } else {
      messages = '<div class="wv-mini-empty">没有可显示的消息摘要</div>';
    }

    function field(label, value, mono) {
      return '<div class="wv-field"><div class="wv-field__label">' + esc(label) + '</div>' +
        '<div class="wv-field__value' + (mono ? ' wv-mono' : '') + '">' + esc(value) + '</div></div>';
    }

    var filePath = sess.file || '';
    return '<div class="wv-drawer__panel" role="dialog" aria-modal="true" aria-label="会话详情" tabindex="-1">' +
      '<div class="wv-drawer__head"><div>' +
      '<div class="wb-section-title">会话详情</div>' +
      '<h2 class="wv-drawer__title">' + esc(title) + '</h2>' +
      '<div class="wv-actions">' +
      '<span class="wb-chip">' + esc(sess.project || '未知项目') + '</span>' +
      (sess.active ? '<span class="wb-badge wb-badge--green">活跃</span>' : '') +
      (sess.model ? '<span class="wb-badge">' + esc(sess.model) + '</span>' : '') +
      '</div></div>' +
      '<button type="button" class="wv-drawer__close" data-action="close-drawer" aria-label="关闭详情">×</button></div>' +

      '<div class="wv-drawer__section"><div class="wv-group-label">最近消息 <span class="wb-dim">' + recent.length + '</span></div>' +
      '<div class="wv-msg-list">' + messages + '</div></div>' +

      '<div class="wv-drawer__section"><div class="wv-group-label">Token 四元组</div>' +
      '<div class="wv-meta-grid">' +
      field('输入', int(sess.inputTokens)) +
      field('输出', int(sess.outputTokens)) +
      field('缓存读', int(sess.cacheReadTokens)) +
      field('缓存写', int(sess.cacheCreateTokens)) +
      '</div>' +
      '<div class="wv-drawer__summary"><span class="wb-dim">合计</span>' +
      '<span class="wv-num">' + esc(compact(sessionTokens(sess))) + ' token</span>' +
      '<span class="wb-dim">花费</span><span class="wv-num">' + esc(fmtCost(sess.costUsd)) + '</span></div></div>' +

      '<div class="wv-drawer__section"><div class="wv-group-label">会话信息</div>' +
      '<div class="wv-meta-grid">' +
      field('轮次', int(sess.turns)) +
      field('分支', sess.branch || '—', true) +
      field('统计范围', sess.partial ? '末尾 20MB（部分）' : '完整 transcript', true) +
      field('开始时间', stamp(sess.startAt)) +
      field('最后活动', stamp(sess.lastAt)) +
      '</div></div>' +

      '<div class="wv-drawer__section"><div class="wv-group-label">位置</div>' +
      '<div class="wv-path-row"><div class="wv-path"><code>' + esc(sess.cwd || '—') + '</code></div>' +
      '<div class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="' + esc(sess.cwd || '') + '">复制 cwd</button>' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="path" data-path="' + esc(sess.cwd || '') + '">打开目录</button>' +
      '</div></div>' +
      '<div class="wv-path-row"><div class="wv-path"><code>' + esc(filePath || '—') + '</code></div>' +
      '<div class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="' + esc(filePath) + '">复制 transcript</button>' +
      (filePath ? '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="file" data-path="' + esc(filePath) + '">打开文件</button>' : '') +
      '</div></div>' +
      '<div class="wv-sub">transcript 为 ~/.claude/projects 下的会话 JSONL 路径。</div></div>' +

      '</div>';
  }

  function closeDrawer() {
    var overlay = document.getElementById('wv-drawer');
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    document.documentElement.classList.remove('wv-drawer-open');
    var trigger = lastTrigger;
    lastTrigger = null;
    if (trigger && trigger !== document.body && document.contains(trigger) && trigger.focus) {
      try { trigger.focus(); } catch (err) { /* ignore */ }
    }
  }

  function openDrawer(root, sess, trigger) {
    closeDrawer();
    lastTrigger = trigger || null;
    var host = root || document.getElementById('view-root') || document.body;
    var overlay = document.createElement('div');
    overlay.className = 'wv-drawer';
    overlay.id = 'wv-drawer';
    overlay.innerHTML = drawerHtml(sess);
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) closeDrawer();
    });
    host.appendChild(overlay);
    document.documentElement.classList.add('wv-drawer-open');
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    raf(function () { overlay.classList.add('is-open'); });
    var closeBtn = overlay.querySelector('[data-action="close-drawer"]');
    if (closeBtn && closeBtn.focus) {
      try { closeBtn.focus(); } catch (err) { /* ignore */ }
    }
  }

  function findSession(key) {
    for (var i = 0; i < currentRows.length; i++) {
      if (currentRows[i].key === String(key)) return currentRows[i].sess;
    }
    return null;
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('keydown', function (event) {
    if ((event.key === 'Escape' || event.key === 'Esc') && document.getElementById('wv-drawer')) {
      closeDrawer();
    }
  });

  document.addEventListener('wb:view', function () {
    closeDrawer();
  });

  function bind(root) {
    if (root.__wvSessionsBound) return;
    root.__wvSessionsBound = true;
    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'sessions') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'scope') {
        var scope = target.getAttribute('data-scope');
        if (scope !== 'all' && scope !== 'active' && scope !== 'today') return;
        state.scope = scope;
        closeDrawer();
        render(root);
      } else if (action === 'reset') {
        state.scope = 'all';
        state.project = 'all';
        closeDrawer();
        render(root);
      } else if (action === 'open-session') {
        var row = closest(event.target, '[data-key]');
        if (!row) return;
        var sess = findSession(row.getAttribute('data-key'));
        if (sess) openDrawer(root, sess, row);
      } else if (action === 'close-drawer') {
        closeDrawer();
      } else if (action === 'copy') {
        copyText(target.getAttribute('data-copy'));
      } else if (action === 'open-path') {
        openPath(target.getAttribute('data-path'), target.getAttribute('data-kind') || 'path');
      }
    });

    root.addEventListener('change', function (event) {
      var select = closest(event.target, '[data-action="project-filter"]');
      if (!select) return;
      state.project = select.value || 'all';
      closeDrawer();
      render(root);
    });

    root.addEventListener('keydown', function (event) {
      var row = closest(event.target, '[data-key]');
      if (!row || event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        var sess = findSession(row.getAttribute('data-key'));
        if (sess) openDrawer(root, sess, row);
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  function render(root) {
    var data = WB.data || {};
    var agents = arr(data.agents);
    var sessions = sortedSessions(arr(data.sessions));
    var filtered = filteredSessions(sessions);

    closeDrawer();
    bind(root);
    root.innerHTML = '<div class="view-grid">' +
      agentCard(agents) +
      sessionsCard(sessions, filtered) +
      '</div>';
  }

  WB.registerView({
    id: 'sessions',
    label: '会话',
    icon: ICON,
    render: render
  });
})();
