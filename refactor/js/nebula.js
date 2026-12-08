/* ============================================================
   AI 工作台 · AI 星云舱（canvas 视觉模块）


   window.WBNebula = {
     init(canvas, options),   // options: {reducedMotion, quality, surface, interactive, labels}
     update(data),            // WB_DATA（oneapi / agents / projects）
     pause(), resume(), destroy(),
     stats()                  // 可选调试用：{fps, frameMs, particles, drawn}

   labels 选项（初始化时生效）：
     labels: false                     → 关闭全部 canvas 文本（Agent 名 + 模型名/悬浮信息）
     labels: {agents:false}            → 只关 Agent 名（轨道与光点保留）
     labels: {models:false}            → 只关模型名与模型悬浮信息（星团保留）
     省略 / true                       → 全部开启（默认）
   }

   纯 2D canvas，无外部库/字体/网络；只读传入 data，不碰 config/cookie。
   ============================================================ */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Helvetica Neue", Arial, sans-serif';
  var FONT_MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

  var PALETTE = {
    lime: [255, 46, 136],
    cyan: [0, 240, 255],
    amber: [255, 200, 87],
    violet: [186, 148, 255]
  };
  var MODEL_KEYS = ['lime', 'cyan', 'amber', 'violet'];
  var CLUSTER_ANCHORS = [
    [0.655, 0.295],
    [0.875, 0.44],
    [0.695, 0.705],
    [0.885, 0.775]
  ];
  var QUALITY = { low: 180, medium: 210, high: 240 };

  /* ---------- 小工具 ---------- */

  function clamp(v, min, max) { return v < min ? min : (v > max ? max : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutCubic(t) { var u = 1 - t; return 1 - u * u * u; }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function now() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }
  function rgba(rgb, a) {
    return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + a + ')';
  }
  function rng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  function shortName(name) {
    var text = String(name == null ? '' : name).trim();
    if (!text) { return '?'; }
    text = text.replace(/^agent[-_ ]?/i, '');
    return text.length > 8 ? text.slice(0, 8) : text;
  }
  function truncate(text, max) {
    text = String(text == null ? '' : text);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  /* ---------- 发光贴图（一次性生成，避免每帧 shadowBlur） ---------- */

  var SPRITES = {};

  function buildSprite(rgb) {
    var size = 64;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var g = canvas.getContext('2d');
    var r = size / 2;
    var grad = g.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, rgba(rgb, 1));
    grad.addColorStop(0.18, rgba(rgb, 0.85));
    grad.addColorStop(0.42, rgba(rgb, 0.30));
    grad.addColorStop(0.72, rgba(rgb, 0.07));
    grad.addColorStop(1, rgba(rgb, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return canvas;
  }

  function sprite(key) {
    if (!SPRITES[key]) {
      SPRITES[key] = buildSprite(PALETTE[key] || PALETTE.lime);
    }
    return SPRITES[key];
  }

  /* ---------- 状态 ---------- */

  var state = null;

  function emptyState() {
    return {
      canvas: null,
      ctx: null,
      surface: null,
      opts: { reducedMotion: false, quality: 'medium', interactive: true,
              labels: { agents: true, models: true } },
      cssW: 0,
      cssH: 0,
      dpr: 1,
      bg: null,
      parts: [],
      agents: [],
      clusters: [],
      labels: [],
      sparks: [],
      rings: [],
      burst: null,
      orb: { x: 0, y: 0, r: 40, rx: 0, ry: 0, intensity: 0, dim: 1, angle: -0.22 },
      data: null,
      view: null,
      mouse: { x: -9999, y: -9999, inside: false, down: false },
      tooltip: null,
      parallax: { x: 0, y: 0 },
      time: 0,
      lastTs: 0,
      raf: 0,
      running: false,
      destroyed: false,
      userPaused: false,
      hidden: false,
      blurred: false,
      qualityScale: 1,
      fpsEma: 60,
      costEma: 0,
      frames: 0,
      drawnParts: 0,
      listeners: []
    };
  }

  /* ---------- 粒子星系 ---------- */

  function buildParticles(count) {
    var r = rng(20261201);
    var list = [];
    var arms = 3;
    for (var i = 0; i < count; i++) {
      var radius = Math.pow(r(), 0.55);           // 0..1，向心聚集
      var arm = Math.floor(r() * arms);
      var spread = (r() - 0.5) * 0.62;
      var angle = (arm / arms) * TAU + radius * 3.25 + spread;
      var colorPick = r();
      var colorKey = colorPick < 0.66 ? 'lime' : (colorPick < 0.90 ? 'cyan' : 'amber');
      var depth = 0.55 + r() * 0.85;
      var size = 1.0 + Math.pow(r(), 2.1) * 3.4;
      list.push({
        radius: radius,
        angle: angle,
        depth: depth,
        size: size,
        alpha: 0.20 + r() * 0.62,
        twinkle: r() * TAU,
        colorKey: colorKey,
        speed: (0.014 + (1 - radius) * 0.055) * (0.72 + r() * 0.7),
        ox: 0,
        oy: 0,
        x: 0,
        y: 0
      });
    }
    return list;
  }

  /* ---------- 背景（缓存到离屏 canvas） ---------- */

  function buildBackground(w, h, dpr) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * dpr));
    c.height = Math.max(1, Math.round(h * dpr));
    var g = c.getContext('2d');
    g.scale(dpr, dpr);

    g.fillStyle = '#05070a';
    g.fillRect(0, 0, w, h);

    var patch = g.createRadialGradient(w * 0.20, h * 0.56, 0, w * 0.20, h * 0.56, w * 0.62);
    patch.addColorStop(0, 'rgba(22,56,68,0.55)');
    patch.addColorStop(0.55, 'rgba(12,30,42,0.28)');
    patch.addColorStop(1, 'rgba(5,7,10,0)');
    g.fillStyle = patch;
    g.fillRect(0, 0, w, h);

    var amber = g.createRadialGradient(w * 0.86, h * 0.72, 0, w * 0.86, h * 0.72, w * 0.46);
    amber.addColorStop(0, 'rgba(58,42,20,0.32)');
    amber.addColorStop(1, 'rgba(5,7,10,0)');
    g.fillStyle = amber;
    g.fillRect(0, 0, w, h);

    var violet = g.createRadialGradient(w * 0.74, h * 0.16, 0, w * 0.74, h * 0.16, w * 0.40);
    violet.addColorStop(0, 'rgba(34,26,62,0.30)');
    violet.addColorStop(1, 'rgba(5,7,10,0)');
    g.fillStyle = violet;
    g.fillRect(0, 0, w, h);

    var vignette = g.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.20,
                                          w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.55)');
    g.fillStyle = vignette;
    g.fillRect(0, 0, w, h);

    return c;
  }

  function parseLabels(value) {
    // false = 两类都关；{agents:false} / {models:false} 单独关；其余保持开启
    var labels = { agents: true, models: true };
    if (value === false) {
      labels.agents = false;
      labels.models = false;
    } else if (value && typeof value === 'object') {
      if (value.agents === false) { labels.agents = false; }
      if (value.models === false) { labels.models = false; }
    }
    return labels;
  }

  /* ---------- 数据归一（只读传入 data） ---------- */

  function normalize(data) {
    var view = {
      hasData: false,
      requests: 0,
      cost: 0,
      tokens: 0,
      agents: [],
      models: []
    };
    if (!data || typeof data !== 'object') { return view; }

    var oa = (data.oneapi && typeof data.oneapi === 'object') ? data.oneapi : {};
    var summary = (oa.summary && typeof oa.summary === 'object') ? oa.summary : {};
    var today = (summary.today && typeof summary.today === 'object') ? summary.today : {};
    view.requests = num(today.requests);
    view.cost = num(today.cost);
    view.tokens = num(today.tokens);
    view.hasData = view.requests > 0 || view.cost > 0;

    var agents = Array.isArray(data.agents) ? data.agents : [];
    for (var i = 0; i < agents.length && view.agents.length < 6; i++) {
      var a = agents[i];
      if (!a || typeof a !== 'object') { continue; }
      var status = String(a.status || '').toLowerCase();
      if (status === 'offline') { continue; }
      view.agents.push({
        name: shortName(a.name),
        busy: status === 'busy'
      });
    }

    var models = Array.isArray(oa.byModel) ? oa.byModel.slice(0) : [];
    models.sort(function (x, y) { return num(y && y.cost) - num(x && x.cost); });
    var maxCost = 0;
    for (var m = 0; m < models.length && m < 4; m++) {
      maxCost = Math.max(maxCost, num(models[m] && models[m].cost));
    }
    for (var k = 0; k < models.length && k < 4; k++) {
      var item = models[k] || {};
      var cost = num(item.cost);
      view.models.push({
        model: truncate(item.model || 'unknown', 18),
        cost: cost,
        share: num(item.share),
        weight: maxCost > 0 ? Math.sqrt(cost / maxCost) : 0
      });
    }
    return view;
  }

  /* ---------- 角色重建 ---------- */

  function rebuildAgents(view) {
    var list = [];
    var count = view.agents.length;
    for (var i = 0; i < count; i++) {
      list.push({
        name: view.agents[i].name,
        busy: view.agents[i].busy,
        base: (i / Math.max(1, count)) * TAU + 0.55,
        speed: view.agents[i].busy ? 0.46 : 0.17,
        colorKey: view.agents[i].busy ? 'cyan' : 'lime',
        x: 0,
        y: 0
      });
    }
    state.agents = list;
  }

  function rebuildClusters(view) {
    var list = [];
    var r = rng(77123);
    for (var i = 0; i < view.models.length; i++) {
      var model = view.models[i];
      var stars = [];
      var starCount = 7 + Math.floor(r() * 5);
      for (var s = 0; s < starCount; s++) {
        stars.push({
          ang: r() * TAU,
          speed: (0.045 + r() * 0.085) * (r() < 0.5 ? -1 : 1),
          rr: 0.55 + r() * 0.9,
          size: 0.9 + r() * 2.0,
          alpha: 0.35 + r() * 0.5
        });
      }
      list.push({
        model: model.model,
        cost: model.cost,
        weight: model.weight,
        colorKey: MODEL_KEYS[i % MODEL_KEYS.length],
        anchor: CLUSTER_ANCHORS[i % CLUSTER_ANCHORS.length],
        stars: stars,
        cx: 0,
        cy: 0,
        r: 0
      });
    }
    state.clusters = list;
  }

  /* ---------- 尺寸 ---------- */

  function measure() {
    var canvas = state.canvas;
    var w = canvas.clientWidth || canvas.offsetWidth || 0;
    var h = canvas.clientHeight || canvas.offsetHeight || 0;
    if (!w || !h) {
      var rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
    }
    state.cssW = Math.max(1, Math.round(w));
    state.cssH = Math.max(1, Math.round(h));
    state.dpr = Math.min(global.devicePixelRatio || 1, 2);
  }

  function resize() {
    if (!state || state.destroyed) { return; }
    measure();
    var w = state.cssW;
    var h = state.cssH;
    var dpr = state.dpr;
    state.canvas.width = Math.max(1, Math.round(w * dpr));
    state.canvas.height = Math.max(1, Math.round(h * dpr));
    state.bg = buildBackground(w, h, dpr);

    var orb = state.orb;
    orb.r = Math.max(30, Math.min(w, h) * 0.112);
    orb.x = w * 0.235;
    orb.y = h * 0.535;
    orb.rx = orb.r * 3.05;
    orb.ry = orb.r * 1.92;

    if (state.opts.reducedMotion || !state.running) {
      renderStatic();          // 暂停/静态模式下 resize 后也保留一帧内容
    } else {
      syncLoop();
    }
  }

  /* ---------- 事件 ---------- */

  function addListener(target, type, fn, opts) {
    if (!target || !target.addEventListener) { return; }
    target.addEventListener(type, fn, opts || false);
    state.listeners.push([target, type, fn, opts || false]);
  }

  function pointerPos(event) {
    var rect = state.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
  }

  function bindEvents() {
    var surface = state.surface;

    addListener(surface, 'pointermove', function (event) {
      if (!state.opts.interactive || state.opts.reducedMotion) { return; }
      var p = pointerPos(event);
      state.mouse.x = p.x;
      state.mouse.y = p.y;
      state.mouse.inside = p.x >= 0 && p.y >= 0 && p.x <= state.cssW && p.y <= state.cssH;
    }, { passive: true });

    addListener(surface, 'pointerleave', function () {
      state.mouse.inside = false;
      state.mouse.down = false;
    }, { passive: true });

    addListener(surface, 'pointerdown', function (event) {
      if (!state.opts.interactive || state.opts.reducedMotion) { return; }
      var p = pointerPos(event);
      state.mouse.x = p.x;
      state.mouse.y = p.y;
      state.mouse.inside = true;
      state.mouse.down = true;
      spawnSparks(p.x, p.y, 16, ['lime', 'cyan', 'amber']);
      if (state.running && !state.opts.reducedMotion) { /* 主循环会绘制 */ }
    }, { passive: true });

    addListener(surface, 'pointerup', function () {
      state.mouse.down = false;
    }, { passive: true });

    addListener(global, 'blur', function () {
      state.blurred = true;
      syncLoop();
    }, false);

    addListener(global, 'focus', function () {
      state.blurred = false;
      syncLoop();
    }, false);

    addListener(document, 'visibilitychange', function () {
      state.hidden = !!document.hidden;
      syncLoop();
    }, false);
  }

  function unbindEvents() {
    for (var i = 0; i < state.listeners.length; i++) {
      var item = state.listeners[i];
      try { item[0].removeEventListener(item[1], item[2], item[3]); } catch (err) { /* noop */ }
    }
    state.listeners = [];
  }

  /* ---------- 循环控制 ---------- */

  function shouldRun() {
    return !state.destroyed && !state.userPaused && !state.hidden && !state.blurred && !state.opts.reducedMotion;
  }

  function syncLoop() {
    if (!state || state.destroyed) { return; }
    if (shouldRun()) {
      startLoop();
    } else {
      stopLoop();
    }
  }

  function startLoop() {
    if (state.running) { return; }
    state.running = true;
    state.lastTs = 0;
    state.raf = global.requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (!state.running) { return; }
    state.running = false;
    if (state.raf) {
      global.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  function tick(ts) {
    if (!state || !state.running) { return; }
    var dt = state.lastTs ? (ts - state.lastTs) / 1000 : 1 / 60;
    state.lastTs = ts;
    dt = clamp(dt, 0, 0.05);

    var renderStart = now();
    step(dt);
    drawScene(dt);
    var cost = now() - renderStart;
    state.costEma = state.costEma ? state.costEma * 0.9 + cost * 0.1 : cost;
    state.fpsEma = state.fpsEma ? state.fpsEma * 0.92 + (1 / Math.max(dt, 0.001)) * 0.08 : 60;
    state.frames += 1;
    if (state.frames % 60 === 0) { adaptQuality(); }

    state.raf = global.requestAnimationFrame(tick);
  }

  function adaptQuality() {
    if (state.opts.quality === 'low' || state.opts.quality === 'high') { return; }
    if (state.costEma > 8 && state.qualityScale > 0.62) {
      state.qualityScale = Math.max(0.62, state.qualityScale - 0.08);
    } else if (state.costEma < 4 && state.qualityScale < 1) {
      state.qualityScale = Math.min(1, state.qualityScale + 0.04);
    }
  }

  /* ---------- 场景更新 ---------- */

  function step(dt) {
    state.time += dt;

    // 鼠标视差
    if (state.mouse.inside) {
      var px = (state.mouse.x / state.cssW - 0.5) * 2;
      var py = (state.mouse.y / state.cssH - 0.5) * 2;
      state.parallax.x = lerp(state.parallax.x, -px * 7, 0.06);
      state.parallax.y = lerp(state.parallax.y, -py * 5, 0.06);
    } else {
      state.parallax.x = lerp(state.parallax.x, 0, 0.02);
      state.parallax.y = lerp(state.parallax.y, 0, 0.02);
    }

    // 粒子：旋转 + 鼠标吸引/排斥（位移弹簧）
    var parts = state.parts;
    var count = Math.floor(parts.length * state.qualityScale);
    state.drawnParts = count;
    var mx = state.mouse.x;
    var my = state.mouse.y;
    var active = state.opts.interactive && state.mouse.inside;
    var force = state.mouse.down ? -1 : 1;      // 按下=排斥，悬停=吸引
    var radius = state.mouse.down ? 96 : 150;
    var r2 = radius * radius;

    for (var i = 0; i < count; i++) {
      var p = parts[i];
      p.angle += p.speed * dt * 0.32;
      var a = p.angle;
      var cos = Math.cos(a);
      var sin = Math.sin(a);
      var depthShift = p.depth;
      var x = state.cssW * 0.455 + cos * p.radius * Math.min(state.cssW, state.cssH) * 0.70 +
              state.parallax.x * depthShift;
      var y = state.cssH * 0.50 + sin * p.radius * Math.min(state.cssW, state.cssH) * 0.50 +
              state.parallax.y * depthShift;

      if (active) {
        var dx = mx - x;
        var dy = my - y;
        var d2 = dx * dx + dy * dy;
        if (d2 > 0.01 && d2 < r2) {
          var f = (1 - d2 / r2) * 1.15 * force;
          var d = Math.sqrt(d2);
          p.ox += (dx / d) * f;
          p.oy += (dy / d) * f;
        }
      }
      p.ox *= 0.90;
      p.oy *= 0.90;
      p.x = x + p.ox;
      p.y = y + p.oy;
    }

    // 火花
    var sparks = state.sparks;
    for (var s = sparks.length - 1; s >= 0; s--) {
      var sp = sparks[s];
      sp.life -= dt;
      if (sp.life <= 0) { sparks.splice(s, 1); continue; }
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vx *= (1 - 2.4 * dt);
      sp.vy *= (1 - 2.4 * dt);
    }

    // 呼吸环
    var rings = state.rings;
    var orb = state.orb;
    if (state.orb.intensity > 0 && state.rings.length < 4) {
      state.ringClock = (state.ringClock || 0) + dt;
      if (state.ringClock > 1.7) {
        state.ringClock = 0;
        rings.push({ t: 0, dur: 3.2 });
      }
    }
    for (var rr = rings.length - 1; rr >= 0; rr--) {
      rings[rr].t += dt;
      if (rings[rr].t > rings[rr].dur) { rings.splice(rr, 1); }
    }

    // 数据更新 burst
    if (state.burst) {
      state.burst.t += dt;
      if (state.burst.t > state.burst.dur) { state.burst = null; }
    }

    // Agent 轨道
    var agents = state.agents;
    for (var g = 0; g < agents.length; g++) {
      var ag = agents[g];
      var ang = ag.base + state.time * ag.speed;
      var ex = Math.cos(ang) * orb.rx * 0.92;
      var ey = Math.sin(ang) * orb.ry * 0.92;
      var rot = orb.angle;
      ag.x = orb.x + ex * Math.cos(rot) - ey * Math.sin(rot);
      ag.y = orb.y + ex * Math.sin(rot) + ey * Math.cos(rot);
    }

    // 模型星座 hover（labels.models=false 时不画任何 canvas 文本）
    state.tooltip = null;
    if (active && state.opts.labels.models) {
      for (var c = 0; c < state.clusters.length; c++) {
        var cl = state.clusters[c];
        var ddx = mx - cl.cx;
        var ddy = my - cl.cy;
        if (ddx * ddx + ddy * ddy <= (cl.r + 18) * (cl.r + 18)) {
          state.tooltip = {
            x: cl.cx,
            y: cl.cy - cl.r - 18,
            title: cl.model,
            sub: '$' + cl.cost.toFixed(2)
          };
          break;
        }
      }
    }

    // orb 强度（今日请求/花费）
    var v = state.view;
    if (v) {
      var req = v.requests;
      var cost = v.cost;
      var raw = 0.36 +
        Math.log(1 + req) / Math.log(1 + 220) * 0.44 +
        clamp(cost / 20, 0, 1) * 0.20;
      state.orb.intensity = v.hasData ? clamp(raw, 0, 1) : 0;
      state.orb.dim = v.hasData ? 1 : 0.24;
    }
  }

  /* ---------- 绘制 ---------- */

  function drawSprite(ctx, key, x, y, size, alpha) {
    if (alpha <= 0.01 || size <= 0.2) { return; }
    ctx.globalAlpha = alpha;
    var spr = sprite(key);
    ctx.drawImage(spr, x - size / 2, y - size / 2, size, size);
    ctx.globalAlpha = 1;
  }

  function drawScene(dt) {
    var ctx = state.ctx;
    var w = state.cssW;
    var h = state.cssH;
    if (!ctx || !w || !h) { return; }

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    if (state.bg) { ctx.drawImage(state.bg, 0, 0, w, h); }

    ctx.globalCompositeOperation = 'lighter';
    drawGalaxy(ctx);
    drawClusters(ctx);
    drawAgents(ctx);
    drawOrb(ctx);
    drawParticles(ctx);
    drawBurst(ctx);

    ctx.globalCompositeOperation = 'source-over';
    drawTexts(ctx);
    ctx.globalAlpha = 1;
  }

  var linkStrong = [];   // 复用缓冲：[x1,y1,x2,y2,...]，避免每帧分配
  var linkSoft = [];

  function drawGalaxy(ctx) {
    var parts = state.parts;
    var count = Math.floor(parts.length * state.qualityScale);
    var t = state.time;
    for (var i = 0; i < count; i++) {
      var p = parts[i];
      var behind = Math.sin(p.angle) < 0 ? 0.72 : 1;
      var twinkle = 0.78 + 0.22 * Math.sin(t * 0.9 + p.twinkle);
      drawSprite(ctx, p.colorKey, p.x, p.y, p.size * 2.6 * (0.8 + p.depth * 0.3),
                 p.alpha * behind * twinkle);
    }
    if (state.qualityScale >= 0.78) {
      drawLinks(ctx, count);
    }
  }

  function drawLinks(ctx, count) {
    var parts = state.parts;
    var linkMax2 = 46 * 46;
    var strong2 = 32 * 32;
    var pairs = 0;
    linkStrong.length = 0;
    linkSoft.length = 0;

    for (var i = 0; i < count; i++) {
      var a = parts[i];
      var ax = a.x;
      var ay = a.y;
      for (var j = i + 1; j < count; j++) {
        var b = parts[j];
        var dx = ax - b.x;
        var dy = ay - b.y;
        var d2 = dx * dx + dy * dy;
        if (d2 > linkMax2) { continue; }
        var target = d2 < strong2 ? linkStrong : linkSoft;
        target.push(ax, ay, b.x, b.y);
        pairs += 1;
        if (pairs > 300) { break; }
      }
      if (pairs > 300) { break; }
    }

    drawLinkPath(ctx, linkSoft, 'rgba(120,190,255,0.055)', 1);
    drawLinkPath(ctx, linkStrong, 'rgba(160,235,255,0.13)', 1);
  }

  function drawLinkPath(ctx, flat, color, width) {
    if (!flat.length) { return; }
    ctx.beginPath();
    for (var i = 0; i < flat.length; i += 4) {
      ctx.moveTo(flat[i], flat[i + 1]);
      ctx.lineTo(flat[i + 2], flat[i + 3]);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function drawClusters(ctx) {
    var w = state.cssW;
    var h = state.cssH;
    var t = state.time;
    for (var i = 0; i < state.clusters.length; i++) {
      var cl = state.clusters[i];
      cl.cx = cl.anchor[0] * w;
      cl.cy = cl.anchor[1] * h;
      cl.r = 11 + cl.weight * 20;

      // 星团核
      drawSprite(ctx, cl.colorKey, cl.cx, cl.cy, cl.r * 2.9, 0.17);

      var stars = cl.stars;
      for (var s = 0; s < stars.length; s++) {
        var st = stars[s];
        var ang = st.ang + t * st.speed;
        var sx = cl.cx + Math.cos(ang) * st.rr * cl.r;
        var sy = cl.cy + Math.sin(ang) * st.rr * cl.r * 0.78;
        drawSprite(ctx, cl.colorKey, sx, sy, st.size * 2.2, st.alpha * 0.75);
      }
    }
  }

  function drawAgents(ctx) {
    var orb = state.orb;
    var agents = state.agents;

    // 轨道参考线
    if (agents.length) {
      ctx.save();
      ctx.translate(orb.x, orb.y);
      ctx.rotate(orb.angle);
      ctx.beginPath();
      if (ctx.ellipse) {
        ctx.ellipse(0, 0, orb.rx * 0.92, orb.ry * 0.92, 0, 0, TAU);
      } else {
        ctx.arc(0, 0, orb.rx * 0.92, 0, TAU);
      }
      ctx.strokeStyle = 'rgba(120,200,255,0.06)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    for (var i = 0; i < agents.length; i++) {
      var ag = agents[i];
      ctx.beginPath();
      ctx.moveTo(orb.x, orb.y);
      ctx.lineTo(ag.x, ag.y);
      ctx.strokeStyle = ag.busy ? 'rgba(0,240,255,0.10)' : 'rgba(255,46,136,0.07)';
      ctx.lineWidth = 1;
      ctx.stroke();

      var pulse = ag.busy ? 1 + Math.sin(state.time * 4.2 + i) * 0.22 : 1;
      drawSprite(ctx, ag.colorKey, ag.x, ag.y, 16 * pulse, 0.9);

      if (ag.busy) {
        ctx.beginPath();
        ctx.arc(ag.x, ag.y, 6 + Math.sin(state.time * 4.2 + i) * 2, 0, TAU);
        ctx.strokeStyle = 'rgba(0,240,255,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

  function drawOrb(ctx) {
    var orb = state.orb;
    var t = state.time;
    var intensity = orb.intensity;
    var dim = orb.dim;
    var breathe = 1 + Math.sin(t * 1.35) * 0.03;
    var R = orb.r * (0.84 + 0.20 * intensity) * breathe;

    // 外晕
    var halo = ctx.createRadialGradient(orb.x, orb.y, R * 0.25, orb.x, orb.y, R * 2.9);
    halo.addColorStop(0, rgba(PALETTE.lime, 0.18 * intensity * dim));
    halo.addColorStop(0.40, rgba(PALETTE.cyan, 0.07 * intensity * dim));
    halo.addColorStop(0.72, rgba(PALETTE.lime, 0.02 * intensity * dim));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, R * 2.9, 0, TAU);
    ctx.fill();

    // 冷色边光
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, R * 1.03, 0, TAU);
    ctx.strokeStyle = rgba(PALETTE.cyan, 0.16 * intensity * dim);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 呼吸环（无数据时不画，避免残留圈）
    var rings = state.rings;
    if (intensity > 0) {
      for (var i = 0; i < rings.length; i++) {
        var rg = rings[i];
        var p = rg.t / rg.dur;
        var rr = R * (1.02 + p * 1.55);
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, rr, 0, TAU);
        ctx.strokeStyle = rgba(PALETTE.lime, (1 - p) * (1 - p) * 0.18 * dim);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // 中层
    var mid = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, R * 1.16);
    mid.addColorStop(0, rgba(PALETTE.lime, 0.46 * dim));
    mid.addColorStop(0.55, rgba(PALETTE.lime, 0.13 * dim));
    mid.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mid;
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, R * 1.16, 0, TAU);
    ctx.fill();

    // 高光核
    var core = ctx.createRadialGradient(orb.x, orb.y - R * 0.12, 0, orb.x, orb.y, R * 0.66);
    core.addColorStop(0, rgba([248, 255, 222], 0.95 * dim));
    core.addColorStop(0.30, rgba([226, 255, 150], 0.80 * dim));
    core.addColorStop(0.62, rgba(PALETTE.lime, 0.42 * dim));
    core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, R * 0.68, 0, TAU);
    ctx.fill();
  }

  function drawParticles(ctx) {
    var sparks = state.sparks;
    for (var i = 0; i < sparks.length; i++) {
      var sp = sparks[i];
      var a = clamp(sp.life / sp.maxLife, 0, 1);
      drawSprite(ctx, sp.colorKey, sp.x, sp.y, sp.size * 4.2, a * 0.85);
    }
  }

  function drawBurst(ctx) {
    var burst = state.burst;
    if (!burst) { return; }
    var p = clamp(burst.t / burst.dur, 0, 1);
    var e = easeOutCubic(p);
    var radius = state.orb.r * (0.9 + e * 3.2);
    ctx.beginPath();
    ctx.arc(burst.x, burst.y, radius, 0, TAU);
    ctx.strokeStyle = rgba(PALETTE.cyan, (1 - p) * (1 - p) * 0.55);
    ctx.lineWidth = 1.6 * (1 - p) + 0.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(burst.x, burst.y, radius * 0.62, 0, TAU);
    ctx.strokeStyle = rgba(PALETTE.lime, (1 - p) * (1 - p) * 0.34);
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  function drawTexts(ctx) {
    var labels = state.labels;
    labels.length = 0;

    // Agent 短名（labels.agents=false 时只留轨道/光点，不画名字）
    var agents = state.agents;
    if (state.opts.labels.agents) {
      for (var i = 0; i < agents.length; i++) {
        labels.push({
          text: agents[i].name,
          x: agents[i].x,
          y: agents[i].y - 11,
          alpha: agents[i].busy ? 0.72 : 0.5,
          size: 10,
          mono: false
        });
      }
    }

    // 模型短名（悬停时提亮）；窄尺寸下只保留 tooltip，避免与内容重叠
    var clusters = state.clusters;
    if (state.opts.labels.models && state.cssW >= 560) {
      for (var c = 0; c < clusters.length; c++) {
        var cl = clusters[c];
        var hot = state.tooltip && state.tooltip.title === cl.model;
        labels.push({
          text: truncate(cl.model, 14),
          x: cl.cx,
          y: cl.cy + cl.r + 14,
          alpha: hot ? 0.8 : 0.26,
          size: 9,
          mono: false
        });
      }
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var l = 0; l < labels.length; l++) {
      var lb = labels[l];
      ctx.font = (lb.mono ? FONT_MONO : FONT);
      ctx.font = (lb.size || 10) + 'px ' + (lb.mono ? FONT_MONO : FONT);
      ctx.fillStyle = 'rgba(233,238,247,' + lb.alpha + ')';
      ctx.fillText(lb.text, lb.x, lb.y);
    }

    if (state.tooltip) {
      drawTooltip(ctx, state.tooltip);
    }
  }

  function drawTooltip(ctx, tip) {
    var padX = 9;
    var padY = 6;
    ctx.font = '11px ' + FONT;
    var titleW = ctx.measureText(tip.title).width;
    ctx.font = '10px ' + FONT_MONO;
    var subW = ctx.measureText(tip.sub).width;
    var w = Math.max(titleW, subW) + padX * 2;
    var h = 40;
    var x = clamp(tip.x - w / 2, 4, state.cssW - w - 4);
    var y = clamp(tip.y - h, 4, state.cssH - h - 4);

    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(6,10,16,0.88)';
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, 8);
    } else {
      ctx.rect(x, y, w, h);
    }
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '11px ' + FONT;
    ctx.fillStyle = 'rgba(233,238,247,0.92)';
    ctx.fillText(tip.title, x + padX, y + 14);
    ctx.font = '10px ' + FONT_MONO;
    ctx.fillStyle = 'rgba(255,46,136,0.9)';
    ctx.fillText(tip.sub, x + padX, y + 29);
  }

  /* ---------- 特效生成 ---------- */

  function spawnSparks(x, y, count, colorKeys) {
    var keys = colorKeys && colorKeys.length ? colorKeys : ['lime'];
    for (var i = 0; i < count; i++) {
      var ang = Math.random() * TAU;
      var speed = 36 + Math.random() * 150;
      var life = 0.55 + Math.random() * 0.8;
      state.sparks.push({
        x: x,
        y: y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        life: life,
        maxLife: life,
        size: 0.7 + Math.random() * 1.7,
        colorKey: keys[Math.floor(Math.random() * keys.length)]
      });
    }
  }

  function triggerBurst() {
    var orb = state.orb;
    state.burst = { t: 0, dur: 1.5, x: orb.x, y: orb.y };
    spawnSparks(orb.x, orb.y, 26, ['lime', 'cyan', 'amber']);
  }

  /* ---------- 静态帧（reduced-motion） ---------- */

  function renderStatic() {
    if (!state || state.destroyed) { return; }
    state.time = 7.5;
    state.mouse.inside = false;
    state.mouse.down = false;
    state.parallax.x = 0;
    state.parallax.y = 0;
    step(0);
    // 静态模式下补两圈固定呼吸环，避免画面过素
    if (state.view && state.view.hasData && !state.rings.length) {
      state.rings = [{ t: 0.85, dur: 3.2 }, { t: 1.9, dur: 3.2 }];
    }
    state.tooltip = null;
    drawScene(0);
  }

  /* ---------- 公共 API ---------- */

  function init(canvas, options) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new Error('WBNebula.init 需要 <canvas>');
    }
    if (state && !state.destroyed) { destroy(); }

    state = emptyState();
    state.canvas = canvas;
    state.ctx = canvas.getContext('2d');
    if (!state.ctx) { throw new Error('WBNebula: 无法获取 2d context'); }

    var opts = options || {};
    var mediaReduced = false;
    try {
      mediaReduced = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (err) { mediaReduced = false; }

    var quality = opts.quality in QUALITY ? opts.quality : 'medium';
    state.opts = {
      reducedMotion: opts.reducedMotion === true || (opts.reducedMotion !== false && mediaReduced),
      quality: quality,
      interactive: opts.interactive !== false,
      labels: parseLabels(opts.labels)
    };
    state.surface = opts.surface || canvas.parentElement || canvas;

    state.parts = buildParticles(QUALITY[quality]);

    if (canvas.setAttribute) {
      canvas.setAttribute('aria-hidden', 'true');
      canvas.classList.add('is-ready');
    }

    measure();
    resize();

    if (global.ResizeObserver) {
      state.observer = new global.ResizeObserver(function () { resize(); });
      state.observer.observe(canvas);
    } else {
      addListener(global, 'resize', resize, false);
    }

    bindEvents();

    if (!state.opts.reducedMotion) {
      syncLoop();
    }
    return api;
  }

  function update(data) {
    if (!state || state.destroyed) { return api; }
    state.data = data;
    state.view = normalize(data);
    rebuildAgents(state.view);
    rebuildClusters(state.view);

    if (!state.opts.reducedMotion) {
      triggerBurst();
    } else {
      renderStatic();
    }
    return api;
  }

  function pause() {
    if (!state || state.destroyed) { return api; }
    state.userPaused = true;
    syncLoop();
    return api;
  }

  function resume() {
    if (!state || state.destroyed) { return api; }
    state.userPaused = false;
    syncLoop();
    return api;
  }

  function destroy() {
    if (!state || state.destroyed) { return; }
    state.destroyed = true;
    stopLoop();
    unbindEvents();
    if (state.canvas && state.canvas.classList) {
      state.canvas.classList.remove('is-ready');
    }
    if (state.observer) {
      try { state.observer.disconnect(); } catch (err) { /* noop */ }
      state.observer = null;
    }
    if (state.ctx && state.canvas) {
      try {
        state.ctx.setTransform(1, 0, 0, 1, 0, 0);
        state.ctx.clearRect(0, 0, state.canvas.width, state.canvas.height);
      } catch (err) { /* noop */ }
    }
    state = emptyState();
    state.destroyed = true;
  }

  function stats() {
    if (!state || state.destroyed) { return null; }
    return {
      running: state.running,
      reducedMotion: state.opts.reducedMotion,
      fps: Math.round(state.fpsEma * 10) / 10,
      frameMs: Math.round(state.costEma * 100) / 100,
      particles: state.parts.length,
      drawn: state.drawnParts || state.parts.length,
      quality: Math.round(state.qualityScale * 100) / 100,
      labels: { agents: state.opts.labels.agents, models: state.opts.labels.models },
      agents: state.agents.length,
      clusters: state.clusters.length,
      hasData: !!(state.view && state.view.hasData)
    };
  }

  var api = {
    init: init,
    update: update,
    pause: pause,
    resume: resume,
    destroy: destroy,
    stats: stats
  };

  global.WBNebula = api;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : this);
