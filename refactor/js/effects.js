/* ============================================================
   AI 工作台 · 动效引擎（effects.js）
   数字 count-up / SVG 绘入 / 卡片 spotlight / 网格视差 /
   页面隐藏时暂停环境动画
   只写 transform/opacity 相关 CSS 变量，无 canvas、无外部依赖。
   ============================================================ */
(function (global) {
  'use strict';

  var document = global.document;
  var FX = global.WBfx = global.WBfx || {};
  var reduceQuery = null;

  try {
    reduceQuery = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
  } catch (err) { reduceQuery = null; }

  function reduced() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  FX.reduced = reduced;

  /* ---------------- 格式化（与 WB.fmt / sticky 保持一致） ---------------- */
  function fmtMoney(n) {
    n = Number(n) || 0;
    if (n === 0) return '¥0';
    if (n < 0.01) return '¥' + n.toFixed(4);
    if (n >= 1000) return '¥' + n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    return '¥' + n.toFixed(2);
  }

  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(Math.round(n));
    if (n < 1e6) return (Math.round(n / 100) / 10) + 'k';
    return (Math.round(n / 1e4) / 100) + 'M';
  }

  function fmtCount(n) {
    n = Number(n) || 0;
    if (Math.abs(n) < 10000) return String(Math.round(n));
    if (Math.abs(n) < 1e8) {
      var wan = n / 10000;
      return (wan >= 100 ? Math.round(wan) : Math.round(wan * 10) / 10) + ' 万';
    }
    return Math.round(n / 1e7) / 10 + ' 亿';
  }

  var FORMATS = {
    money: fmtMoney,
    tokens: fmtTokens,
    count: fmtCount,
    pct: function (n) { return Math.round(n) + '%'; },
    'pct-signed': function (n) { return (n >= 0 ? '+' : '') + Math.round(n) + '%'; },
    plain: function (n) { return String(Math.round(n)); }
  };

  FX.format = function (kind, value) {
    var fn = FORMATS[kind] || FORMATS.plain;
    return fn(Number(value) || 0);
  };

  /* ---------------- 数字 count-up ---------------- */
  function countUp(el, to, kind, duration) {
    if (!el) return;
    var fmt = FORMATS[kind] || FORMATS.plain;
    var target = Number(to);
    if (!isFinite(target)) target = 0;

    if (reduced()) {
      el.textContent = fmt(target);
      return;
    }

    var from = 0;
    var dur = duration || 600;
    var start = 0;
    var done = false;

    function tick(now) {
      if (!start) start = now;
      var t = Math.min(1, (now - start) / dur);
      var eased = 1 - Math.pow(1 - t, 3);
      el.textContent = fmt(from + (target - from) * eased);
      if (t < 1) {
        global.requestAnimationFrame(tick);
      } else if (!done) {
        done = true;
        el.textContent = fmt(target);
        el.classList.add('is-flash');
        global.setTimeout(function () { el.classList.remove('is-flash'); }, 600);
        if (el.getAttribute('data-fx-scramble') === '1') {
          global.setTimeout(function () { FX.scramble(el, fmt(target), 380); }, 60);
        }
      }
    }

    global.requestAnimationFrame(tick);
  }

  FX.countUp = countUp;

  /* ---------------- 扫描根节点 ---------------- */
  function scanCharts(root) {
    var lines = root.querySelectorAll ? root.querySelectorAll('.td-chart__line') : [];
    for (var i = 0; i < lines.length; i++) {
      var path = lines[i];
      if (path.getAttribute('data-fx-drawn') === '1') continue;
      path.setAttribute('data-fx-drawn', '1');
      var len = 0;
      try {
        len = Math.ceil(path.getTotalLength());
      } catch (err) {
        len = 1200;
      }
      if (!len) len = 1200;
      path.style.setProperty('--len', String(len));
      if (reduced()) path.style.strokeDashoffset = '0';
    }
  }

  FX.scan = function (root) {
    root = root || document;
    if (!root.querySelectorAll) return;

    scanCharts(root);

    var nums = root.querySelectorAll('[data-count-to]');
    for (var i = 0; i < nums.length; i++) {
      var el = nums[i];
      if (el.getAttribute('data-fx-counted') === '1') continue;
      el.setAttribute('data-fx-counted', '1');
      countUp(el, el.getAttribute('data-count-to'), el.getAttribute('data-count-fmt') || 'plain', 600);
    }
  };

  FX.flash = function (el) {
    if (!el || reduced()) return;
    el.classList.remove('is-flash');
    /* 强制重排以重启动画 */
    void el.offsetWidth;
    el.classList.add('is-flash');
    global.setTimeout(function () { el.classList.remove('is-flash'); }, 650);
  };

  /* ---------------- Scramble / Decrypted 一次 ---------------- */
  var CIPHER = 'ABCDEF0123456789#$%&*+-<>/';
  FX.scramble = function (el, finalText, duration) {
    if (!el) return;
    var finalStr = String(finalText === undefined || finalText === null ? el.textContent : finalText);
    if (reduced()) { el.textContent = finalStr; return; }
    var ms = duration || 420;
    var started = 0;
    var len = finalStr.length;
    function frame(now) {
      if (!started) started = now;
      var t = Math.min(1, (now - started) / ms);
      var resolved = Math.floor(t * len);
      var out = '';
      for (var i = 0; i < len; i++) {
        var ch = finalStr.charAt(i);
        if (i < resolved || ch === ' ' || ch === '·' || ch === '/' || ch === '%' || ch === '¥' || ch === '$') out += ch;
        else out += CIPHER.charAt(Math.floor(Math.random() * CIPHER.length));
      }
      el.textContent = out;
      if (t < 1) global.requestAnimationFrame(frame);
      else el.textContent = finalStr;
    }
    global.requestAnimationFrame(frame);
  };

  /* ---------------- 指针交互：spotlight + 网格视差 ---------------- */
  var pointerFine = false;
  try {
    pointerFine = !!(global.matchMedia && global.matchMedia('(pointer: fine)').matches);
  } catch (err) { pointerFine = false; }

  var frame = null;
  var lastX = 0;
  var lastY = 0;
  var tilted = null;

  function resetTilt() {
    if (!tilted) return;
    tilted.style.setProperty('--rx', '0deg');
    tilted.style.setProperty('--ry', '0deg');
    tilted = null;
  }

  function onPointerMove(event) {
    if (!pointerFine || reduced()) return;
    lastX = event.clientX;
    lastY = event.clientY;

    var target = event.target;
    var card = target && target.closest ? target.closest('.td-card') : null;
    var sticky = target && target.closest ? target.closest('.wb-sticky') : null;
    if (frame) return;

    frame = global.requestAnimationFrame(function () {
      frame = null;

      if (card) {
        var rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', Math.round(lastX - rect.left) + 'px');
        card.style.setProperty('--my', Math.round(lastY - rect.top) + 'px');
        var cnx = (lastX - rect.left) / Math.max(1, rect.width) - 0.5;
        var cny = (lastY - rect.top) / Math.max(1, rect.height) - 0.5;
        card.style.setProperty('--rx', (cny * -1.6).toFixed(2) + 'deg');
        card.style.setProperty('--ry', (cnx * 2).toFixed(2) + 'deg');
      }

      /* 便签：聚光 + 轻微 3D tilt */
      if (sticky) {
        var srect = sticky.getBoundingClientRect();
        sticky.style.setProperty('--mx', Math.round(lastX - srect.left) + 'px');
        sticky.style.setProperty('--my', Math.round(lastY - srect.top) + 'px');
        var nx = (lastX - srect.left) / Math.max(1, srect.width) - 0.5;
        var ny = (lastY - srect.top) / Math.max(1, srect.height) - 0.5;
        sticky.style.setProperty('--rx', (ny * -4).toFixed(2) + 'deg');
        sticky.style.setProperty('--ry', (nx * 5).toFixed(2) + 'deg');
        tilted = sticky;
      } else {
        resetTilt();
      }

      if (glowEl && sparkEnabled()) {
        glowEl.style.setProperty('--cx', lastX + 'px');
        glowEl.style.setProperty('--cy', lastY + 'px');
        document.body.classList.add('wb-pointer-fx');
      }

      var grid = document.querySelector('.wb-grid');
      if (grid) {
        var gx = (lastX / (global.innerWidth || 1)) - 0.5;
        var gy = (lastY / (global.innerHeight || 1)) - 0.5;
        grid.style.setProperty('--gx', (gx * 10).toFixed(1) + 'px');
        grid.style.setProperty('--gy', (gy * 8).toFixed(1) + 'px');
      }
    });
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', resetTilt);

  /* ---------------- 页面隐藏暂停环境动画 ---------------- */
  document.addEventListener('visibilitychange', function () {
    document.body.classList.toggle('is-idle', document.hidden);
    if (FX.nebula) {
      if (document.hidden) {
        if (FX.nebula.pause) { try { FX.nebula.pause(); } catch (err) { /* ignore */ } }
      } else if (FX.nebula.resume) {
        try { FX.nebula.resume(); } catch (err) { /* ignore */ }
      }
    }
  });

  /* ---------------- ClickSpark / SplashCursor（可关） ---------------- */
  var sparkState = true;
  try {
    var savedSpark = global.localStorage.getItem('wb:spark');
    if (savedSpark === '0') sparkState = false;
  } catch (err) { /* ignore */ }

  function sparkEnabled() { return sparkState && !reduced(); }

  FX.sparkEnabled = sparkEnabled;

  FX.setSpark = function (on) {
    sparkState = !!on;
    try { global.localStorage.setItem('wb:spark', sparkState ? '1' : '0'); } catch (err) { /* ignore */ }
    if (glowEl) glowEl.style.display = sparkState ? '' : 'none';
    if (!sparkState) document.body.classList.remove('wb-pointer-fx');
    return sparkState;
  };

  var glowEl = null;

  function ensureGlow() {
    if (glowEl) return;
    glowEl = document.createElement('div');
    glowEl.className = 'wb-cursor-glow';
    glowEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(glowEl);
    if (!sparkState) glowEl.style.display = 'none';
  }

  function clickSpark(x, y) {
    if (!sparkEnabled()) return;
    var host = document.createElement('div');
    host.className = 'wb-spark';
    host.setAttribute('aria-hidden', 'true');
    var count = 6;
    for (var i = 0; i < count; i++) {
      var dot = document.createElement('i');
      var angle = (Math.PI * 2 * i) / count + Math.random() * .4;
      var dist = 18 + Math.random() * 16;
      dot.style.setProperty('--dx', (Math.cos(angle) * dist).toFixed(1) + 'px');
      dot.style.setProperty('--dy', (Math.sin(angle) * dist).toFixed(1) + 'px');
      dot.style.background = i % 2 ? '#00F0FF' : '#FF2E88';
      host.appendChild(dot);
    }
    host.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    document.body.appendChild(host);
    global.setTimeout(function () {
      if (host.parentNode) host.parentNode.removeChild(host);
    }, 700);
  }

  if (pointerFine) {
    ensureGlow();
    document.addEventListener('pointerdown', function (event) {
      clickSpark(event.clientX, event.clientY);
    }, { passive: true });
    document.addEventListener('pointerleave', function () {
      document.body.classList.remove('wb-pointer-fx');
    });
  }

  /* ---------------- Nebula 背景（c0 交付前优雅降级） ---------------- */
  FX.nebula = null;

  FX.initNebula = function (canvas, data, surface) {
    if (!canvas) return false;
    if (!global.WBNebula || typeof global.WBNebula.init !== 'function') {
      canvas.classList.add('is-empty');
      return false;
    }
    try {
      if (FX.nebula && FX.nebula.destroy) { try { FX.nebula.destroy(); } catch (e1) { /* ignore */ } }
      global.WBNebula.init(canvas, {
        reducedMotion: reduced(),
        quality: 'auto',
        surface: surface || canvas.parentElement || document.body,
        /* 便签/全页已有 Agent 点阵：canvas 只保留轨道与光点，不重复绘制 Agent 名 */
        labels: { agents: false }
      });
      if (data && global.WBNebula.update) global.WBNebula.update(data);
      canvas.classList.remove('is-empty');
      document.body.classList.add('has-nebula');
      FX.nebula = global.WBNebula;
      return true;
    } catch (err) {
      canvas.classList.add('is-empty');
      return false;
    }
  };

  global.addEventListener('pagehide', function () {
    if (FX.nebula && FX.nebula.destroy) {
      try { FX.nebula.destroy(); } catch (err) { /* ignore */ }
      FX.nebula = null;
    }
  });

  /* ---------------- 时钟 / 启动 ---------------- */
  function boot() {
    FX.scan(document);
    if (reduceQuery && reduceQuery.addEventListener) {
      reduceQuery.addEventListener('change', function () {
        if (reduced()) {
          var nums = document.querySelectorAll('[data-count-to]');
          for (var i = 0; i < nums.length; i++) {
            nums[i].textContent = FX.format(nums[i].getAttribute('data-count-fmt'), nums[i].getAttribute('data-count-to'));
          }
          var grid = document.querySelector('.wb-grid');
          if (grid) { grid.style.setProperty('--gx', '0px'); grid.style.setProperty('--gy', '0px'); }
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* WB 命名空间别名（index.html 中 core 先于 effects 加载） */
  if (global.WB) global.WB.fx = FX;
})(window);
