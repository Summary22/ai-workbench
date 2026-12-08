/* ============================================================
   AI 工作台 · 项目视图
   项目卡片：分支、最近提交、脏文件数、Markdown 数、最后修改
   打开目录 / 复制路径
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>';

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

  /* ---------------- 卡片 ---------------- */
  function summaryCard(projects, config) {
    var dirtyTotal = 0;
    var mdTotal = 0;
    for (var i = 0; i < projects.length; i++) {
      dirtyTotal += num(projects[i] && projects[i].dirty);
      mdTotal += num(projects[i] && projects[i].mdCount);
    }
    var root = config && config.projectsRoot ? String(config.projectsRoot) : '';
    return '<section class="wb-card col-12">' +
      '<div class="wv-card-head"><div class="wb-section-title">项目扫描' +
      '<span class="wb-muted">' + projects.length + ' 个仓库</span></div>' +
      '<div class="wv-actions">' +
      '<span class="wb-badge">' + esc(dirtyTotal) + ' 个未提交改动</span>' +
      '<span class="wb-badge">' + esc(mdTotal) + ' 篇 Markdown</span>' +
      '</div></div>' +
      '<div class="wv-path-row"><div class="wv-path"><code>' + esc(root || 'projects_root 未配置') + '</code></div>' +
      '<div class="wv-actions">' +
      (root ? '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="' + esc(root) + '">复制根路径</button>' : '') +
      (root ? '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="path" data-path="' + esc(root) + '">打开根目录</button>' : '') +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="goto" data-view="settings">扫描设置</button>' +
      '</div></div>' +
      '<div class="wv-sub">识别 projects_root 下 1–2 层含 .git 的目录；git 命令超时 3s，失败不影响其他项目。</div>' +
      '</section>';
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

  function projectCard(project, index, root) {
    var name = project.name || String(project.path || '').split('/').pop() || ('项目 ' + (index + 1));
    var path = project.path || '';
    var shownPath = relPath(path, root) || path;
    var branch = project.branch || '—';
    var dirty = num(project.dirty);
    var mdCount = num(project.mdCount);
    var commit = project.lastCommit || '暂无提交信息';
    var commitAt = project.lastCommitAt || '';
    var modified = project.lastModified || commitAt;

    return '<article class="wb-card wv-project">' +
      '<div class="wv-project__head"><div class="wv-project__name" title="' + esc(path || name) + '">' + esc(name) + '</div>' +
      '<span class="wb-badge wb-badge--cyan">' + esc(branch) + '</span></div>' +
      '<div class="wv-project__path wv-mono" title="' + esc(path) + '">' + esc(shownPath || '路径未知') + '</div>' +
      '<div class="wv-project__commit"><span class="wb-dim">最近提交</span>' +
      '<span class="wv-project__commit-text" title="' + esc(commit) + '">' + esc(commit) + '</span>' +
      '<span class="wv-sub">' + esc(commitAt ? rel(commitAt) : '—') + '</span></div>' +
      '<div class="wv-project__stats">' +
      '<div class="wv-kv"><span class="wv-kv__k">脏文件</span><span class="wv-kv__v wb-badge wb-badge--' +
      (dirty > 0 ? 'amber' : 'green') + '">' + (dirty > 0 ? esc(dirty) + ' 个' : '干净') + '</span></div>' +
      '<div class="wv-kv"><span class="wv-kv__k">Markdown</span><span class="wv-kv__v wv-num">' + esc(mdCount) + ' 篇</span></div>' +
      '<div class="wv-kv"><span class="wv-kv__k">最后修改</span><span class="wv-kv__v" title="' + esc(modified || '') + '">' + esc(rel(modified)) + '</span></div>' +
      '</div>' +
      '<div class="wv-card-foot"><span class="wb-dim">' + esc(stamp(commitAt)) + '</span>' +
      '<span class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="path" data-path="' + esc(path) + '"' +
      (path ? '' : ' disabled') + '>打开目录</button>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="' + esc(path) + '"' +
      (path ? '' : ' disabled') + '>复制路径</button>' +
      '</span></div>' +
      '</article>';
  }

  /* ---------------- 事件 ---------------- */
  function bind(root) {
    if (root.__wvProjectsBound) return;
    root.__wvProjectsBound = true;
    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'projects') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'copy') {
        copyText(target.getAttribute('data-copy'));
      } else if (action === 'open-path') {
        openPath(target.getAttribute('data-path'), target.getAttribute('data-kind') || 'path');
      } else if (action === 'goto') {
        if (WB.navigate) WB.navigate(target.getAttribute('data-view') || 'projects');
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  function render(root) {
    var data = WB.data || {};
    var projects = arr(data.projects);
    var config = data.config || {};

    bind(root);
    var body = '';
    if (!projects.length) {
      body = '<div class="wb-empty"><div class="wb-empty__title">没有扫描到项目</div>' +
        '<div class="wb-empty__desc">在 config.json 设置 scan.projects_root 指向项目根目录，然后运行 python3 scripts/collect.py。</div>' +
        '<div class="wb-empty__actions">' +
        '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="python3 scripts/collect.py">复制采集命令</button>' +
        '<button type="button" class="wb-btn wb-btn--sm" data-action="goto" data-view="settings">查看扫描设置</button>' +
        '</div></div>';
    } else {
      body = '<div class="wv-project-grid">';
      for (var i = 0; i < projects.length; i++) {
        body += projectCard(projects[i] || {}, i, config.projectsRoot);
      }
      body += '</div>';
    }

    root.innerHTML = '<div class="view-grid">' +
      summaryCard(projects, config) +
      '<section class="wb-card col-12 wv-project-list">' + body + '</section>' +
      '</div>';
  }

  WB.registerView({
    id: 'projects',
    label: '项目',
    icon: ICON,
    render: render
  });
})();
