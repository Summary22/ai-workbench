/* AI 工作台 · WebGL HUD 背景
   透视网格地面 + 地平线光带 + 数据流 + 等离子云 + 扫描线/噪点。
   无外部依赖；WebGL 不可用时静默退出，保留 CSS/nebula 背景。 */
(function (global) {
  'use strict';

  var VERT = [
    'attribute vec2 a;',
    'void main(){ gl_Position = vec4(a, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = [
    'precision highp float;',
    'uniform vec2 u_res;',
    'uniform float u_time;',
    'uniform vec2 u_mouse;',
    '',
    'float hash(vec2 p){',
    '  p = fract(p * vec2(123.34, 456.21));',
    '  p += dot(p, p + 45.32);',
    '  return fract(p.x * p.y);',
    '}',
    'float noise(vec2 p){',
    '  vec2 i = floor(p), f = fract(p);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash(i), hash(i + vec2(1.0,0.0)), f.x),',
    '             mix(hash(i + vec2(0.0,1.0)), hash(i + vec2(1.0,1.0)), f.x), f.y);',
    '}',
    'float fbm(vec2 p){',
    '  float v = 0.0, a = 0.5;',
    '  for(int i = 0; i < 4; i++){ v += a * noise(p); p *= 2.03; a *= 0.5; }',
    '  return v;',
    '}',
    '',
    'void main(){',
    '  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;',
    '  uv += (u_mouse - 0.5) * 0.06;',
    '  vec3 col = vec3(0.002, 0.010, 0.026);',
    '',
    '  /* 左侧能量球冷光 */',
    '  float d = length(uv - vec2(-0.30, 0.02));',
    '  col += vec3(0.015, 0.16, 0.36) * exp(-d * 3.1);',
    '',
    '  /* 透视网格地面 */',
    '  float horizon = -0.02;',
    '  if (uv.y < horizon) {',
    '    float depth = horizon - uv.y;',
    '    float z = 0.085 / max(depth, 0.001);',
    '    float gx = abs(fract(uv.x * z * 2.0 + 0.5) - 0.5);',
    '    float gz = abs(fract(z * 0.85 - u_time * 0.32) - 0.5);',
    '    float line = smoothstep(0.030, 0.0, gx) + smoothstep(0.030, 0.0, gz);',
    '    float fade = smoothstep(0.0, 0.22, depth) * smoothstep(1.25, 0.0, length(uv));',
    '    col += vec3(0.04, 0.62, 1.00) * line * fade * 1.35;',
    '  }',
    '',
    '  /* 地平线光带 */',
    '  col += vec3(0.10, 0.62, 1.0) * smoothstep(0.006, 0.0, abs(uv.y - horizon)) * 0.85;',
    '',
    '  /* 上方等离子云 */',
    '  float n = fbm(uv * 2.35 + vec2(u_time * 0.020, -u_time * 0.014));',
    '  col += vec3(0.020, 0.130, 0.330) * smoothstep(0.42, 0.96, n) * smoothstep(0.95, 0.10, uv.y);',
    '',
    '  /* 纵向数据流 */',
    '  float colId = floor(uv.x * 9.0);',
    '  float sx = fract(uv.x * 9.0);',
    '  float sy = fract(uv.y * 2.0 - u_time * 0.55 + hash(vec2(colId, 3.0)));',
    '  float stream = smoothstep(0.985, 1.0, sx) * smoothstep(0.92, 0.15, sy);',
    '  col += vec3(0.12, 0.78, 1.0) * stream * 0.34;',
    '',
    '  /* 扫描线 + 噪点 + 暗角 */',
    '  col += 0.010 * sin(uv.y * 900.0 + u_time * 9.0);',
    '  col += hash(gl_FragCoord.xy + u_time) * 0.022;',
    '  col *= 1.0 - 0.55 * length(uv * vec2(0.9, 1.0));',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  var state = { gl: null, canvas: null, program: null, raf: 0, time: 0, last: 0, paused: false, reduced: false, mouse: [0.5, 0.5], dpr: 1 };

  function resize() {
    if (!state.canvas || !state.gl) return;
    var rect = state.canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var w = Math.max(1, Math.floor(rect.width * dpr));
    var h = Math.max(1, Math.floor(rect.height * dpr));
    if (state.canvas.width !== w || state.canvas.height !== h) {
      state.canvas.width = w;
      state.canvas.height = h;
      state.gl.viewport(0, 0, w, h);
    }
    state.dpr = dpr;
    draw(state.time);
  }

  function draw(t) {
    var gl = state.gl;
    if (!gl || !state.program) return;
    var locRes = gl.getUniformLocation(state.program, 'u_res');
    var locTime = gl.getUniformLocation(state.program, 'u_time');
    var locMouse = gl.getUniformLocation(state.program, 'u_mouse');
    gl.uniform2f(locRes, state.canvas.width, state.canvas.height);
    gl.uniform1f(locTime, t);
    gl.uniform2f(locMouse, state.mouse[0], state.mouse[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function frame(ts) {
    state.raf = 0;
    if (state.paused || state.reduced) return;
    if (!state.last) state.last = ts;
    var dt = Math.min(0.05, (ts - state.last) / 1000);
    state.last = ts;
    state.time += dt;
    draw(state.time);
    state.raf = requestAnimationFrame(frame);
  }

  function start() {
    if (state.reduced || state.paused || state.raf) return;
    state.last = 0;
    state.raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  function init(canvas, options) {
    options = options || {};
    if (!canvas) return false;
    state.canvas = canvas;
    state.reduced = !!options.reducedMotion;
    try {
      var gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
      if (!gl) return false;
      var vs = compile(gl, gl.VERTEX_SHADER, VERT);
      var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      gl.useProgram(prog);
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, 'a');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      state.gl = gl;
      state.program = prog;
      resize();
      if (state.reduced) {
        draw(0);
      } else {
        start();
      }
      canvas.classList.add('is-ready');
      document.body.classList.add('has-gl');
      return true;
    } catch (err) {
      return false;
    }
  }

  function setPaused(p) {
    state.paused = !!p;
    if (state.paused) stop(); else start();
  }

  function destroy() {
    stop();
    state.gl = null;
    state.program = null;
  }

  function bind() {
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', function () { setPaused(document.hidden); });
    window.addEventListener('blur', function () { setPaused(true); });
    window.addEventListener('focus', function () { setPaused(false); });
    var host = state.canvas && state.canvas.parentElement;
    if (host) {
      host.addEventListener('pointermove', function (ev) {
        var r = host.getBoundingClientRect();
        state.mouse = [(ev.clientX - r.left) / Math.max(1, r.width), (ev.clientY - r.top) / Math.max(1, r.height)];
      }, { passive: true });
    }
    window.addEventListener('beforeunload', destroy);
  }

  global.WBGL = { init: init, pause: setPaused, destroy: destroy, bind: bind };
})(window);
