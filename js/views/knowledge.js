/* ============================================================
   AI 工作台 · 知识视图
   搜索（标题 / 摘要 / 路径）、标签过滤、Markdown 列表、
   快速笔记（localStorage wb:notes，自动保存，字数统计）
   ============================================================ */
(function () {
  'use strict';

  var WB = window.WB;
  if (!WB || typeof WB.registerView !== 'function') return;

  var ICON = '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/>';

  var NOTE_KEY = 'notes';
  var state = { query: '', tag: 'all' };
  var saveTimer = null;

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

  function bytes(value) {
    if (WB.fmt && WB.fmt.bytes) return WB.fmt.bytes(value);
    return String(value);
  }

  function clock() {
    var now = new Date();
    return (now.getHours() < 10 ? '0' : '') + now.getHours() + ':' +
      (now.getMinutes() < 10 ? '0' : '') + now.getMinutes();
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
    if (WB.openExternal) { WB.openExternal(path, kind || 'file'); return; }
    toast('当前环境无法打开本地文件', 'warn');
  }

  function emptyState(title, desc, actions) {
    return '<div class="wb-empty"><div class="wb-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="wb-empty__desc">' + esc(desc) + '</div>' : '') +
      (actions ? '<div class="wb-empty__actions">' + actions + '</div>' : '') + '</div>';
  }

  function loadNotes() {
    if (WB.store && typeof WB.store.get === 'function') {
      var value = WB.store.get(NOTE_KEY, '');
      if (typeof value === 'string') return value;
      if (value === null || value === undefined) return '';
      return String(value);
    }
    try {
      var raw = window.localStorage.getItem('wb:' + NOTE_KEY);
      if (!raw) return '';
      if (raw.charAt(0) === '"') return JSON.parse(raw);
      return raw;
    } catch (err) {
      return '';
    }
  }

  function saveNotes(value) {
    if (WB.store && typeof WB.store.set === 'function') {
      WB.store.set(NOTE_KEY, value);
      return true;
    }
    try {
      window.localStorage.setItem('wb:' + NOTE_KEY, JSON.stringify(value));
      return true;
    } catch (err) {
      return false;
    }
  }

  /* ---------------- 数据 ---------------- */
  function sortedItems(knowledge) {
    var items = arr(knowledge && knowledge.items).slice();
    items.sort(function (a, b) {
      return String(b && b.mtime || '').localeCompare(String(a && a.mtime || ''));
    });
    return items;
  }

  function tagList(knowledge, items) {
    var provided = arr(knowledge && knowledge.tags);
    var out = [];
    var seen = {};
    var i;
    if (provided.length) {
      for (i = 0; i < provided.length; i++) {
        var tag = provided[i];
        var name = typeof tag === 'string' ? tag : String(tag && tag.name || '');
        if (!name || seen[name]) continue;
        seen[name] = true;
        out.push({ name: name, count: typeof tag === 'object' ? num(tag.count) : 0 });
      }
      return out;
    }
    for (i = 0; i < items.length; i++) {
      var tags = arr(items[i] && items[i].tags);
      for (var j = 0; j < tags.length; j++) {
        var t = String(tags[j] || '');
        if (!t) continue;
        if (!seen[t]) { seen[t] = { name: t, count: 0 }; out.push(seen[t]); }
        seen[t].count++;
      }
    }
    out.sort(function (a, b) { return b.count - a.count; });
    return out;
  }

  function matches(item, query, tag) {
    if (tag !== 'all' && arr(item && item.tags).indexOf(tag) < 0) return false;
    if (!query) return true;
    var haystack = [
      item.title, item.excerpt, item.rel, item.path, arr(item.tags).join(' ')
    ].join(' ').toLowerCase();
    return haystack.indexOf(query) >= 0;
  }

  /* ---------------- 片段 ---------------- */
  function chipsHtml(tags) {
    var html = '<button type="button" class="wv-chip-btn' + (state.tag === 'all' ? ' is-active' : '') +
      '" data-action="tag" data-tag="all">全部</button>';
    for (var i = 0; i < tags.length; i++) {
      var tag = tags[i];
      html += '<button type="button" class="wv-chip-btn' + (state.tag === tag.name ? ' is-active' : '') +
        '" data-action="tag" data-tag="' + esc(tag.name) + '">' + esc(tag.name) +
        (tag.count ? '<span class="wv-chip-btn__count">' + esc(tag.count) + '</span>' : '') + '</button>';
    }
    return html;
  }

  function itemHtml(item) {
    var title = item.title || String(item.rel || item.path || '').split('/').pop() || '未命名文档';
    var path = item.path || '';
    var tags = arr(item.tags);
    var tagHtml = '';
    for (var i = 0; i < tags.length; i++) {
      tagHtml += '<span class="wb-badge">' + esc(tags[i]) + '</span>';
    }
    return '<div class="wv-doc">' +
      '<div class="wv-doc__main">' +
      '<div class="wv-doc__title">' + esc(title) + '</div>' +
      '<div class="wv-doc__rel wv-mono" title="' + esc(path) + '">' + esc(item.rel || path) + '</div>' +
      (item.excerpt ? '<div class="wv-doc__excerpt">' + esc(item.excerpt) + '</div>' : '<div class="wv-doc__excerpt wb-dim">无摘要</div>') +
      (tagHtml ? '<div class="wv-chips wv-doc__tags">' + tagHtml + '</div>' : '') +
      '</div>' +
      '<div class="wv-doc__side">' +
      '<span>' + esc(bytes(item.size)) + '</span>' +
      '<span title="' + esc(item.mtime || '') + '">' + esc(rel(item.mtime)) + '</span>' +
      '<span class="wv-actions">' +
      '<button type="button" class="wb-btn wb-btn--sm" data-action="open-path" data-kind="file" data-path="' + esc(path) + '"' +
      (path ? '' : ' disabled') + '>打开</button>' +
      '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="copy" data-copy="' + esc(path) + '"' +
      (path ? '' : ' disabled') + ' title="复制完整路径">复制</button>' +
      '</span></div></div>';
  }

  function listHtml(items, total) {
    var query = state.query.trim().toLowerCase();
    var filtered = [];
    for (var i = 0; i < items.length; i++) {
      if (matches(items[i] || {}, query, state.tag)) filtered.push(items[i]);
    }
    var head = '<div class="wv-card-head"><div class="wb-section-title">知识库' +
      '<span class="wb-muted">' + filtered.length + ' / ' + total + ' 篇</span></div>' +
      '<div class="wv-actions">' +
      '<span class="wb-badge">Markdown</span>' +
      ((query || state.tag !== 'all') ? '<button type="button" class="wb-btn wb-btn--sm wb-btn--ghost" data-action="clear-filters">清除筛选</button>' : '') +
      '</div></div>';

    if (!total) {
      return head + emptyState('还没有知识条目', '采集器会索引 memory / doc / research 等目录下的 Markdown。',
        '<button type="button" class="wb-btn wb-btn--sm" data-action="copy" data-copy="python3 scripts/collect.py">复制采集命令</button>');
    }
    if (!filtered.length) {
      return head + emptyState('没有匹配的知识', '换一个关键词或标签试试。',
        '<button type="button" class="wb-btn wb-btn--sm" data-action="clear-filters">清除筛选</button>');
    }
    var html = head + '<div class="wv-doc-list">';
    for (var j = 0; j < filtered.length; j++) html += itemHtml(filtered[j] || {});
    html += '</div>';
    return html;
  }

  function notesHtml(note) {
    var lines = note ? note.split(/\n/).length : 0;
    var chars = note ? note.length : 0;
    return '<div class="wv-card-head"><div class="wb-section-title">快速笔记' +
      '<span class="wb-muted">本机保存</span></div>' +
      '<span class="wb-badge">wb:notes</span></div>' +
      '<div class="wv-note">' +
      '<textarea id="wv-kn-note" data-action="note" spellcheck="false" placeholder="随手记下想法、链接或待办…&#10;&#10;输入后自动保存到本机浏览器 localStorage。">' + esc(note) + '</textarea>' +
      '<div class="wv-note__foot"><span id="wv-kn-count">' + esc(chars) + ' 字 · ' + esc(lines) + ' 行</span>' +
      '<span id="wv-kn-save" class="wb-dim">自动保存</span></div>' +
      '</div>';
  }

  /* ---------------- 局部刷新 ---------------- */
  function currentItems() {
    var data = WB.data || {};
    return sortedItems(data.knowledge || {});
  }

  function refreshChips(root) {
    var host = root.querySelector('#wv-kn-chips');
    if (!host) return;
    var data = WB.data || {};
    var items = currentItems();
    host.innerHTML = chipsHtml(tagList(data.knowledge || {}, items));
  }

  function refreshList(root) {
    var host = root.querySelector('#wv-kn-list');
    if (!host) return;
    var data = WB.data || {};
    var items = currentItems();
    var total = data.knowledge && num(data.knowledge.count) ? num(data.knowledge.count) : items.length;
    host.innerHTML = listHtml(items, total);
  }

  function updateCount() {
    var area = document.getElementById('wv-kn-note');
    var count = document.getElementById('wv-kn-count');
    if (!area || !count) return;
    var value = area.value || '';
    count.textContent = value.length + ' 字 · ' + (value ? value.split(/\n/).length : 0) + ' 行';
  }

  function flashSaved(ok) {
    var el = document.getElementById('wv-kn-save');
    if (!el) return;
    el.textContent = ok ? '已保存 ' + clock() : '保存失败（localStorage 不可用）';
    el.className = ok ? 'wb-dim' : 'wv-save-error';
  }

  function scheduleSave(value) {
    if (saveTimer) clearTimeout(saveTimer);
    var status = document.getElementById('wv-kn-save');
    if (status) { status.textContent = '保存中…'; status.className = 'wb-dim'; }
    saveTimer = setTimeout(function () {
      saveTimer = null;
      flashSaved(saveNotes(value));
    }, 450);
  }

  /* ---------------- 事件 ---------------- */
  function bind(root) {
    if (root.__wvKnowledgeBound) return;
    root.__wvKnowledgeBound = true;

    root.addEventListener('click', function (event) {
      if (WB.currentView && WB.currentView !== 'knowledge') return;
      var target = closest(event.target, '[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'tag') {
        state.tag = target.getAttribute('data-tag') || 'all';
        refreshChips(root);
        refreshList(root);
      } else if (action === 'clear-filters') {
        state.query = '';
        state.tag = 'all';
        var input = root.querySelector('#wv-kn-search');
        if (input) input.value = '';
        refreshChips(root);
        refreshList(root);
      } else if (action === 'copy') {
        copyText(target.getAttribute('data-copy'));
      } else if (action === 'open-path') {
        openPath(target.getAttribute('data-path'), target.getAttribute('data-kind') || 'file');
      } else if (action === 'goto') {
        if (WB.navigate) WB.navigate(target.getAttribute('data-view') || 'knowledge');
      }
    });

    root.addEventListener('input', function (event) {
      var target = event.target;
      if (!target) return;
      if (target.id === 'wv-kn-search') {
        state.query = target.value || '';
        if (state.query) state.tag = state.tag || 'all';
        refreshList(root);
      } else if (target.id === 'wv-kn-note') {
        updateCount();
        scheduleSave(target.value || '');
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  function render(root) {
    var data = WB.data || {};
    var knowledge = data.knowledge || {};
    var items = sortedItems(knowledge);
    var tags = tagList(knowledge, items);
    var total = num(knowledge.count) || items.length;
    var note = loadNotes();

    bind(root);
    if (state.tag !== 'all') {
      var exists = false;
      for (var i = 0; i < tags.length; i++) if (tags[i].name === state.tag) exists = true;
      if (!exists) state.tag = 'all';
    }

    root.innerHTML = '<div class="view-grid">' +
      '<section class="wb-card col-12 wv-kn-toolbar">' +
      '<div class="wv-card-head"><div class="wb-section-title">知识' +
      '<span class="wb-muted">' + total + ' 篇 · ' + tags.length + ' 个标签</span></div>' +
      '<span class="wb-badge">本地 Markdown</span></div>' +
      '<div class="wv-kn-filter">' +
      '<div class="wv-search">' +
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.4-3.4"></path></svg>' +
      '<input id="wv-kn-search" type="search" placeholder="搜索标题、摘要或路径…" autocomplete="off" value="' + esc(state.query) + '">' +
      '</div>' +
      '<div class="wv-chips" id="wv-kn-chips">' + chipsHtml(tags) + '</div>' +
      '</div></section>' +
      '<section class="wb-card col-8"><div id="wv-kn-list">' + listHtml(items, total) + '</div></section>' +
      '<section class="wb-card col-4">' + notesHtml(note) + '</section>' +
      '</div>';
  }

  WB.registerView({
    id: 'knowledge',
    label: '知识',
    icon: ICON,
    render: render
  });
})();
