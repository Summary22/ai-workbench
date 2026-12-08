/* ============================================================
   AI 工作台 · 设置视图
   OneAPI 配置状态（token 仅掩码）/ config.json 字段说明 /
   扫描范围 / 刷新说明 / 关于
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<path d="M4 6h7M15 6h5M4 12h2M10 12h10M4 18h9M17 18h3"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>';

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

  function int(value) {
    var n = Number(value);
    if (!isFinite(n)) return '—';
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function stamp(value) {
    if (!value) return '—';
    if (WB.fmt && WB.fmt.date && WB.fmt.time) return WB.fmt.date(value) + ' ' + WB.fmt.time(value);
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
    if (!url) { toast('URL 未配置', 'warn'); return; }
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

  /* ---------------- 掩码 ---------------- */
  function maskLast4(value) {
    var text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return '';
    if (text.indexOf('*') >= 0 || text.indexOf('•') >= 0) return text;
    if (text.length <= 4) return '****';
    return '****' + text.slice(-4);
  }

  function maskedToken(oneapi, config) {
    var sources = [
      oneapi && oneapi.tokenMasked,
      oneapi && oneapi.maskedToken,
      oneapi && oneapi.tokenMask,
      oneapi && oneapi.accessTokenMasked,
      oneapi && oneapi.tokenMask,
      config && config.tokenMask,
      config && config.tokenMasked,
      config && config.oneapiTokenMasked,
      oneapi && oneapi.accessToken,
      oneapi && oneapi.token,
      oneapi && oneapi.access_token
    ];
    for (var i = 0; i < sources.length; i++) {
      if (typeof sources[i] === 'string' && sources[i]) return maskLast4(sources[i]);
    }
    return '';
  }

  function isDemo(oneapi, config) {
    return !!(config && config.demo === true) || String(oneapi && oneapi.source || '') === 'demo';
  }

  function configured(oneapi, config) {
    return !!(oneapi && oneapi.configured) || !!(config && config.oneapiConfigured);
  }

  function sourceLabel(oneapi, isOn, demo) {
    if (demo) return '示例数据（demo）';
    var source = String(oneapi && oneapi.source || '');
    if (source === 'admin') return '管理员日志（admin）';
    if (source === 'self') return '个人日志（self）';
    if (source === 'demo') return '示例数据（demo）';
    return isOn ? '已连接' : '未配置';
  }

  /* ---------------- 片段 ---------------- */
  function statusCard(oneapi, config, data) {
    var demo = isDemo(oneapi, config);
    var isOn = configured(oneapi, config);
    var mask = maskedToken(oneapi, config);
    var baseUrl = oneapi && oneapi.baseUrl ? String(oneapi.baseUrl) : '';
    var error = oneapi && oneapi.error ? String(oneapi.error) : '';
    var badgeClass = demo ? 'amber' : (isOn ? 'green' : 'muted');

    var html = '<div class="wv-card-head"><div class="wb-section-title">OneAPI 配置' +
      '<span class="wb-muted">状态与本机配置</span></div>' +
      '<div class="wv-actions"><span class="wb-badge wb-badge--' + badgeClass + '">' +
      esc(sourceLabel(oneapi, isOn, demo)) + '</span>' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="usage">查看用量</button>' +
      (baseUrl ? '<button type="button" class="wb-btn wb-btn--sm" data-action="open-url" data-url="' + esc(baseUrl) + '">打开后台</button>' : '') +
      '</div></div>';

    if (error) {
      html += '<div class="wv-callout wv-callout--red">最近一次采集错误：' + esc(error) + '</div>';
    } else if (!isOn) {
      html += '<div class="wv-callout wv-callout--amber">尚未配置 OneAPI。用量视图会展示示例数据；Agent / 会话 / 项目 / 知识仍来自真实本机数据。</div>';
    } else if (demo) {
      html += '<div class="wv-callout wv-callout--amber">当前启用示例模式（source=demo）。页面会明确标注「示例数据」，配置真实地址与令牌后重新采集即可。</div>';
    }

    var rows = [
      { label: 'Base URL', value: baseUrl || '—', mono: true, action: baseUrl ? 'url' : '' },
      { label: '来源', value: sourceLabel(oneapi, isOn, demo) },
      { label: '访问令牌', value: mask || '—', mono: true, hint: mask ? '仅显示后 4 位' : '采集物不含明文 token' },
      { label: '风味 / 版本', value: [oneapi && oneapi.flavor, oneapi && oneapi.version].filter(Boolean).join(' · ') || '—' },
      { label: '最近采集', value: data && data.generatedAt ? stamp(data.generatedAt) : '数据未生成' },
      { label: 'Quota 换算', value: int(num(oneapi && oneapi.quotaPerUnit) || 500000) + ' quota = $1' }
    ];

    html += '<div class="wv-fields">';
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      html += '<div class="wv-field"><div class="wv-field__label">' + esc(row.label) + '</div>' +
        '<div class="wv-field__value' + (row.mono ? ' wv-mono' : '') + '">' +
        (row.action === 'url'
          ? '<button type="button" class="wv-link" data-action="open-url" data-url="' + esc(row.value) + '">' + esc(row.value) + '</button>'
          : esc(row.value)) +
        '</div>' +
        (row.hint ? '<div class="wv-field__hint">' + esc(row.hint) + '</div>' : '') +
        '</div>';
    }
    html += '</div>';

    html += '<div class="wv-card-foot"><span class="wb-dim">token 只保存在本机 config.json（0600），不会写入生成物、DOM 或 console；页面只显示掩码。</span>' +
      '<span class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="python3 scripts/collect.py">复制采集命令</button>' +
      '</span></div>';

    return '<section class="wb-card col-12">' + html + '</section>';
  }

  function configCard() {
    var fields = [
      ['oneapi.base_url', 'OneAPI 站点根地址，不含 /api；留空即未配置。'],
      ['oneapi.access_token', '系统访问令牌（控制台「设置」生成），不是 sk- 推理令牌。'],
      ['oneapi.flavor', 'auto / one-api / new-api，用于探测接口风味。'],
      ['scan.projects_root', '项目扫描根目录，识别 1–2 层含 .git 的目录。'],
      ['scan.knowledge_roots', '知识目录 glob 数组（memory / doc / research 等）。'],
      ['scan.claude_dir', 'Claude Code 数据目录，默认 ~/.claude。'],
      ['session.active_minutes', '最后活动多少分钟内视为活跃，默认 10。'],
      ['session.max_sessions', '最多采集会话数，默认 80。'],
      ['session.recent_messages', '详情抽屉展示的最近消息数，默认 5。'],
      ['demo', 'true 时强制使用示例数据，并在页面明确标注。']
    ];
    var html = '<div class="wv-card-head"><div class="wb-section-title">config.json 字段说明' +
      '<span class="wb-muted">本机 0600</span></div>' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="cp config.example.json config.json &amp;&amp; chmod 600 config.json">复制初始化命令</button></div>';
    html += '<div class="wv-table-wrap"><table class="wb-table wv-table wv-table--config"><thead><tr><th>字段</th><th>说明</th></tr></thead><tbody>';
    for (var i = 0; i < fields.length; i++) {
      html += '<tr><td><code class="wv-code-inline">' + esc(fields[i][0]) + '</code></td>' +
        '<td>' + esc(fields[i][1]) + '</td></tr>';
    }
    html += '</tbody></table></div>';
    html += '<div class="wv-cmd-list">' +
      '<div class="wv-cmd"><code>cp config.example.json config.json</code>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="cp config.example.json config.json">复制</button></div>' +
      '<div class="wv-cmd"><code>chmod 600 config.json</code>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="chmod 600 config.json">复制</button></div>' +
      '<div class="wv-cmd"><code>export ONEAPI_ACCESS_TOKEN=&lt;系统访问令牌&gt;</code>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="export ONEAPI_ACCESS_TOKEN=&lt;系统访问令牌&gt;">复制</button></div>' +
      '</div>' +
      '<div class="wv-sub">环境变量 <code>ONEAPI_BASE_URL</code>、<code>ONEAPI_ACCESS_TOKEN</code> 优先级高于 config.json。</div>';
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  function scanCard(config) {
    var projectsRoot = config && config.projectsRoot ? String(config.projectsRoot) : '';
    var claudeDir = config && config.claudeDir ? String(config.claudeDir) : '';
    var roots = arr(config && config.knowledgeRoots);

    var html = '<div class="wv-card-head"><div class="wb-section-title">扫描范围' +
      '<span class="wb-muted">本机目录</span></div>' +
      '<span class="wb-badge">只读</span></div>';

    function pathBlock(label, value) {
      return '<div class="wv-scan-item"><div class="wv-field__label">' + esc(label) + '</div>' +
        '<div class="wv-path-row"><div class="wv-path"><code>' + esc(value || '—') + '</code></div>' +
        '<div class="wv-actions">' +
        (value ? '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="' + esc(value) + '">复制</button>' : '') +
        (value ? '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="open-path" data-kind="path" data-path="' + esc(value) + '">打开</button>' : '') +
        '</div></div></div>';
    }

    html += pathBlock('项目根 projects_root', projectsRoot);
    html += pathBlock('Claude 目录 claude_dir', claudeDir);

    html += '<div class="wv-scan-item"><div class="wv-field__label">知识根 knowledge_roots' +
      '<span class="wb-dim"> ' + roots.length + ' 个</span></div>';
    if (!roots.length) {
      html += '<div class="wv-mini-empty">未配置知识根目录</div>';
    } else {
      html += '<div class="wv-scan-list">';
      for (var i = 0; i < roots.length; i++) {
        html += '<div class="wv-path-row"><div class="wv-path"><code>' + esc(roots[i]) + '</code></div>' +
          '<div class="wv-actions">' +
          '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="' + esc(roots[i]) + '">复制</button>' +
          '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="open-path" data-kind="path" data-path="' + esc(roots[i]) + '">打开</button>' +
          '</div></div>';
      }
      html += '</div>';
    }
    html += '</div>';

    html += '<div class="wv-sub">glob 含 <code>*</code> 或路径以 <code>~</code> 开头时，点击「打开」会复制路径，便于在 Finder 中前往。</div>';
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  function refreshCard(data) {
    var generated = data && data.generatedAt ? String(data.generatedAt) : '';
    var html = '<div class="wv-card-head"><div class="wb-section-title">数据刷新' +
      '<span class="wb-muted">Python 采集器</span></div>' +
      '<span class="wb-badge' + (generated ? '' : ' wb-badge--amber') + '">' +
      (generated ? '采集 ' + esc(stamp(generated)) : '数据未生成') + '</span></div>';
    html += '<ol class="wv-step-list">' +
      '<li class="wv-step"><span class="wv-step__num">1</span><div class="wv-step__body">在项目目录打开终端，运行：' +
      '<code>python3 scripts/collect.py</code></div></li>' +
      '<li class="wv-step"><span class="wv-step__num">2</span><div class="wv-step__body">采集器输出 <code>data/workbench-data.js</code>，包含 OneAPI 用量、Claude 会话、项目与知识索引。</div></li>' +
      '<li class="wv-step"><span class="wv-step__num">3</span><div class="wv-step__body">刷新本页（或重新双击「启动 AI 工作台.command」）即可看到最新数据。</div></li>' +
      '</ol>';
    html += '<div class="wv-cmd-list">' +
      '<div class="wv-cmd"><code>python3 scripts/collect.py</code>' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="python3 scripts/collect.py">复制命令</button></div>' +
      '</div>';
    html += '<div class="wv-card-foot"><span class="wb-dim">采集器对同一输入幂等；除 generatedAt 外重复运行结果一致。</span>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="reload">刷新页面</button></div>';
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  function aboutCard() {
    var items = [
      '版本 v1.0 · 本地静态工作台',
      '数据全部来自本机：OneAPI 用量、~/.claude 会话、项目 git、Markdown 索引。',
      '页面只读本地 data/workbench-data.js，不发起任何外部网络请求。',
      'token 只存本机 config.json（0600），不写入生成物，不上传，页面只显示掩码。',
      '图表为手写 SVG，无图表库、无外部 CDN；经典 script，双击 index.html 可用。'
    ];
    var html = '<div class="wv-card-head"><div class="wb-section-title">关于' +
      '<span class="wb-muted">AI 工作台</span></div><span class="wb-badge">离线</span></div>' +
      '<ul class="wv-about-list">';
    for (var i = 0; i < items.length; i++) {
      html += '<li><span class="wb-dot wb-dot--lime"></span><span>' + esc(items[i]) + '</span></li>';
    }
    html += '</ul>' +
      '<div class="wv-card-foot"><span class="wb-dim">本机数据，本机查看。</span></div>';
    return '<section class="wb-card col-6">' + html + '</section>';
  }

  /* ---------------- 事件 ---------------- */
  function bind(root) {
    if (root.__wvSettingsBound) return;
    root.__wvSettingsBound = true;
    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'settings') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'copy') {
        copyText(target.getAttribute('data-copy'), '已复制');
      } else if (action === 'open-url') {
        openUrl(target.getAttribute('data-url'));
      } else if (action === 'open-path') {
        openPath(target.getAttribute('data-path'), target.getAttribute('data-kind') || 'path');
      } else if (action === 'goto') {
        if (WB.navigate) WB.navigate(target.getAttribute('data-view') || 'settings');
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

    bind(root);
    root.innerHTML = '<div class="view-grid">' +
      statusCard(oneapi, config, data) +
      configCard() +
      scanCard(config) +
      refreshCard(data) +
      aboutCard() +
      '</div>';
  }

  WB.registerView({
    id: 'settings',
    label: '设置',
    icon: ICON,
    render: render
  });
})();
