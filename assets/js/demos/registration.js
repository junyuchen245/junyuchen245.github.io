/* Registration Playground: in-browser deformable registration with ONNX Runtime Web.
 * Models: 2D HyperVFA-SPR (spatially varying regularization) and HyperVFA (spatially invariant),
 * trained with MIR (https://github.com/junyuchen245/MIR). See _pages/playground.html.
 */
(function () {
  'use strict';
  var root = document.getElementById('playground');
  if (!root || !window.DemoKit || !window.RegKit) return;
  var ASSETS = root.getAttribute('data-assets');
  var MODELS = {
    spr:   { file: 'models/hypervfa_spr_2d_fp16w.onnx',   meta: 'models/hypervfa_spr_2d.json' },
    plain: { file: 'models/hypervfa_plain_2d_fp16w.onnx', meta: 'models/hypervfa_plain_2d.json' }
  };
  var GRID_SPACING = 10;

  var $ = function (id) { return document.getElementById(id); };
  // Debug log: with ?debug in the URL, messages are also written into the page (useful for headless checks).
  var DEBUG = /[?&]debug/.test(location.search), debugEl = null;
  function log() {
    var msg = Array.prototype.map.call(arguments, function (a) { return (a && a.message) ? a.message : (typeof a === 'object' ? JSON.stringify(a) : String(a)); }).join(' ');
    msg = (performance.now() / 1000).toFixed(1) + 's ' + msg;
    console.log('[playground] ' + msg);
    if (DEBUG) {
      if (!debugEl) { debugEl = document.createElement('pre'); debugEl.id = 'pg-debug'; root.appendChild(debugEl); }
      debugEl.textContent += msg + '\n';
    }
  }
  window.addEventListener('error', function (e) { log('window.error:', e.message, e.filename, e.lineno); });
  window.addEventListener('unhandledrejection', function (e) { log('unhandledrejection:', e.reason && e.reason.message ? e.reason.message : e.reason); });
  var ui = {
    status: $('pg-status'), statusText: $('pg-status-text'), progress: $('pg-progress'),
    alpha: $('pg-alpha'), alphaRow: $('pg-alpha-row'), alphaVal: $('pg-alpha-val'),
    reg: $('pg-reg'), regVal: $('pg-reg-val'), grid: $('pg-grid'), before: $('pg-before'),
    thumbsMov: $('pg-thumbs-mov'), thumbsFix: $('pg-thumbs-fix'), swap: $('pg-swap'),
    cvMov: $('cv-mov'), cvFix: $('cv-fix'), cvRes: $('cv-res'), cvLam: $('cv-lam'), cvJac: $('cv-jac'),
    figLam: $('fig-lam'), capRes: $('cap-res'), modelHint: $('pg-model-hint'),
    stDice: $('st-dice'), stFold: $('st-fold'), stLam: $('st-lam'), stLamWrap: $('st-lam-wrap'), stTime: $('st-time')
  };

  var state = {
    H: 192, W: 160, samples: [], imgs: [], segs: [],
    mov: 0, fix: 1, kind: 'spr', view: 'warped', showGrid: true, before: false,
    sessions: {}, meta: {}, loading: {}, busy: false, pending: false, result: null, backend: 'wasm'
  };

  /* ------------------------------------------------------------------ utils */
  function setStatus(text, frac, done) {
    ui.statusText.textContent = text;
    if (typeof frac === 'number') ui.progress.style.width = Math.round(frac * 100) + '%';
    ui.status.classList.toggle('is-done', !!done);
    ui.status.classList.toggle('is-error', false);
  }
  function setError(text) {
    ui.statusText.textContent = text; ui.status.classList.add('is-error'); ui.status.classList.remove('is-done');
  }
  /* shared helpers (assets/js/demos/common.js) */
  var K = window.DemoKit, fetchWithProgress = K.fetchWithProgress, loadImageData = K.loadImageData,
      VIRIDIS = K.VIRIDIS, lut = K.lut, paint = K.paint, grayRGB = function (g) { return K.grayRGB(g); };
  var R = window.RegKit, diverging = R.diverging, hot = R.hot, warpBilinear = R.warpBilinear, warpNearest = R.warpNearest,
      jacobian = R.jacobian, dice = R.dice, makeGrid = R.makeGrid;   /* assets/js/demos/regkit.js */
  function toGray(imageData) {
    var n = imageData.width * imageData.height, out = new Float32Array(n), d = imageData.data;
    for (var i = 0; i < n; i++) out[i] = d[i * 4] / 255;
    return out;
  }
  function toLabels(imageData) {
    var n = imageData.width * imageData.height, out = new Uint8Array(n), d = imageData.data;
    for (var i = 0; i < n; i++) out[i] = d[i * 4];
    return out;
  }

  /* ---------------------------------------------------------------- drawing */
  function drawGray(canvas, g) { paint(canvas, grayRGB(g)); }


  /* ------------------------------------------------------------- rendering */
  function composite(a, b) {              // result view of image a against reference b
    var H = state.H, W = state.W, n = H * W, out = new Float32Array(n * 3), i, v;
    if (state.view === 'warped') return grayRGB(a);
    if (state.view === 'checker') {
      var T = 16;
      for (i = 0; i < n; i++) { var y = (i / W) | 0, x = i % W; v = (((y / T) | 0) + ((x / T) | 0)) % 2 ? a[i] : b[i]; v = Math.max(0, Math.min(1, v)) * 255; out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = v; }
      return out;
    }
    if (state.view === 'diff') {
      for (i = 0; i < n; i++) { var c = hot(Math.abs(a[i] - b[i]) * 2); out[i * 3] = c[0]; out[i * 3 + 1] = c[1]; out[i * 3 + 2] = c[2]; }
      return out;
    }
    for (i = 0; i < n; i++) { out[i * 3] = Math.min(1, a[i]) * 255; out[i * 3 + 1] = Math.min(1, b[i]) * 255; out[i * 3 + 2] = Math.min(1, a[i]) * 255; }
    return out;
  }
  function render() {
    var H = state.H, W = state.W, n = H * W, r = state.result;
    drawGray(ui.cvMov, state.imgs[state.mov]); drawGray(ui.cvFix, state.imgs[state.fix]);
    if (!r) return;
    var showBefore = state.before;
    var rgb = composite(showBefore ? state.imgs[state.mov] : r.warped, state.imgs[state.fix]);
    if (state.showGrid && !showBefore) {
      for (var i = 0; i < n; i++) { var g = r.grid[i]; if (g > 0.15) { var a = Math.min(1, g); rgb[i * 3] = rgb[i * 3] * (1 - a) + 0 * a; rgb[i * 3 + 1] = rgb[i * 3 + 1] * (1 - a) + 200 * a; rgb[i * 3 + 2] = rgb[i * 3 + 2] * (1 - a) + 255 * a; } }
    }
    paint(ui.cvRes, rgb);
    var viewName = { warped: 'image', checker: 'checkerboard with fixed', diff: 'absolute difference to fixed', overlay: 'overlay (magenta) on fixed (green)' }[state.view];
    ui.capRes.textContent = (showBefore ? 'Moving, before registration' : 'Moving, warped to fixed') + ' — ' + viewName;
    if (r.lam) {
      var lamRGB = new Float32Array(n * 3);
      for (var k = 0; k < n; k++) { var c = lut(VIRIDIS, r.lam[k]); lamRGB[k * 3] = c[0]; lamRGB[k * 3 + 1] = c[1]; lamRGB[k * 3 + 2] = c[2]; }
      paint(ui.cvLam, lamRGB);
    }
    var jacRGB = new Float32Array(n * 3);
    for (var m = 0; m < n; m++) { var cj = diverging(r.jac.det[m]); jacRGB[m * 3] = cj[0]; jacRGB[m * 3 + 1] = cj[1]; jacRGB[m * 3 + 2] = cj[2]; }
    paint(ui.cvJac, jacRGB);
    ui.stDice.innerHTML = r.diceBefore.toFixed(3) + ' <span class="pg-arrow">&rarr;</span> <strong>' + r.diceAfter.toFixed(3) + '</strong>';
    ui.stFold.textContent = r.jac.foldPct.toFixed(2) + ' %';
    ui.stLam.textContent = r.lam ? r.lamMean.toFixed(3) : '–';
    ui.stTime.textContent = Math.round(r.ms) + ' ms (' + state.backend + ')';
  }

  /* ----------------------------------------------------------- inference */
  function logmap(c, lo, hi) { return lo * Math.pow(hi / lo, c); }
  function fmt(x) { return x >= 1 ? x.toFixed(2) : x >= 0.01 ? x.toFixed(3) : x.toExponential(1); }
  function hyperValues() {
    var meta = state.meta[state.kind] || {};
    var hm = meta.hyper_map || {};
    var rr = hm.reg_range || [0.0005, 0.2], kr = hm.kappa_range || [0.03, 3];
    var k = +ui.alpha.value, g = +ui.reg.value;
    var reg = logmap(g, rr[0], rr[1]);
    var kappa = logmap(k, kr[0], kr[1]);
    ui.alphaVal.textContent = '= ' + fmt(kappa) + '  (\u03b1 = 1 + \u03ba\u00b7w = ' + (1 + kappa * reg).toFixed(4) + ')';
    ui.regVal.textContent = '= ' + fmt(reg);
    return state.kind === 'spr' ? [k, g] : [g];
  }
  function getSession(kind) {
    if (state.sessions[kind]) return Promise.resolve(state.sessions[kind]);
    if (state.loading[kind]) return state.loading[kind];
    var m = MODELS[kind];
    setStatus('Downloading ' + (kind === 'spr' ? 'spatially varying' : 'spatially invariant') + ' model…', 0);
    state.loading[kind] = Promise.all([
      fetchWithProgress(ASSETS + '/' + m.file, function (f) { setStatus('Downloading model… ' + Math.round(f * 100) + '%', f * 0.9); }),
      fetch(ASSETS + '/' + m.meta).then(function (r) { return r.ok ? r.json() : {}; })
    ]).then(function (res) {
      state.meta[kind] = res[1] || {};
      setStatus('Initializing model…', 0.95); log('model bytes', res[0].length, 'creating session');
      return ort.InferenceSession.create(res[0], { executionProviders: [state.backend], graphOptimizationLevel: 'all' });
    }).then(function (sess) {
      state.sessions[kind] = sess; delete state.loading[kind]; log('session ready', kind, 'threads', ort.env.wasm.numThreads);
      var meta = state.meta[kind];
      setStatus('Ready' + (meta.params ? ' · ' + (meta.params / 1e6).toFixed(1) + 'M parameters' : '') + ' · runs locally via WebAssembly', 1, true);
      return sess;
    }).catch(function (e) { delete state.loading[kind]; setError('Could not load the model: ' + e.message); throw e; });
    return state.loading[kind];
  }
  function run() {
    if (state.busy) { state.pending = true; log('run queued'); return; }
    state.busy = true; root.classList.add('is-busy');
    var H = state.H, W = state.W, kind = state.kind, hv = hyperValues();
    getSession(kind).then(function (sess) {
      var feeds = {
        moving: new ort.Tensor('float32', state.imgs[state.mov], [1, 1, H, W]),
        fixed: new ort.Tensor('float32', state.imgs[state.fix], [1, 1, H, W]),
        hyper: new ort.Tensor('float32', new Float32Array(hv), [1, hv.length])
      };
      var t0 = performance.now(); log('run start', kind, JSON.stringify(hv));
      return sess.run(feeds).then(function (out) {
        var ms = performance.now() - t0; log('run done in', Math.round(ms), 'ms');
        var flow = out.flow.data, lam = out.weights ? out.weights.data : null;
        var warped = warpBilinear(state.imgs[state.mov], flow, H, W);
        var wseg = warpNearest(state.segs[state.mov], flow, H, W);
        var lamMean = 0; if (lam) { for (var i = 0; i < lam.length; i++) lamMean += lam[i]; lamMean /= lam.length; }
        state.result = {
          flow: flow, lam: lam, lamMean: lamMean, warped: warped, ms: ms,
          grid: warpBilinear(state.gridImg, flow, H, W), jac: jacobian(flow, H, W),
          diceBefore: dice(state.segs[state.mov], state.segs[state.fix]), diceAfter: dice(wseg, state.segs[state.fix])
        };
        render();
      });
    }).catch(function (e) { log('inference failed', e); setError('Inference failed: ' + e.message); })
      .then(function () {
        state.busy = false; root.classList.remove('is-busy');
        if (state.pending) { state.pending = false; run(); }
      });
  }

  /* ------------------------------------------------------------------- UI */
  function buildThumbs(container, which) {
    container.innerHTML = '';
    state.samples.forEach(function (s, idx) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pg-thumb'; b.title = 'Subject ' + s.subject;
      b.setAttribute('aria-label', (which === 'mov' ? 'Moving' : 'Fixed') + ' image: subject ' + s.subject);
      var c = document.createElement('canvas'); c.width = state.W; c.height = state.H; drawGray(c, state.imgs[idx]);
      b.appendChild(c);
      b.addEventListener('click', function () { state[which] = idx; refreshThumbs(); state.result = null; render(); run(); });
      container.appendChild(b);
    });
  }
  function refreshThumbs() {
    [['thumbsMov', 'mov'], ['thumbsFix', 'fix']].forEach(function (p) {
      Array.prototype.forEach.call(ui[p[0]].children, function (el, i) { el.classList.toggle('is-active', i === state[p[1]]); });
    });
  }
  function setKind(kind) {
    state.kind = kind;
    Array.prototype.forEach.call(document.querySelectorAll('.pg-seg [data-model]'), function (b) { b.classList.toggle('is-active', b.getAttribute('data-model') === kind); });
    var spr = kind === 'spr';
    ui.alphaRow.style.display = spr ? '' : 'none'; ui.figLam.style.display = spr ? '' : 'none'; ui.stLamWrap.style.display = spr ? '' : 'none';
    ui.modelHint.textContent = spr ? 'Predicts a per-pixel regularization weight λ(x) together with the deformation.'
                                   : 'One global regularization weight for the whole image (the conventional setting).';
    state.result = null; render(); run();
  }
  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('.pg-seg [data-model]'), function (b) { b.addEventListener('click', function () { setKind(b.getAttribute('data-model')); }); });
    Array.prototype.forEach.call(document.querySelectorAll('#pg-view [data-view]'), function (b) {
      b.addEventListener('click', function () {
        state.view = b.getAttribute('data-view');
        Array.prototype.forEach.call(b.parentNode.children, function (x) { x.classList.toggle('is-active', x === b); });
        render();
      });
    });
    ui.alpha.addEventListener('input', function () { hyperValues(); run(); });
    ui.reg.addEventListener('input', function () { hyperValues(); run(); });
    ui.grid.addEventListener('change', function () { state.showGrid = ui.grid.checked; render(); });
    ui.before.addEventListener('change', function () { state.before = ui.before.checked; render(); });
    ui.swap.addEventListener('click', function () { var t = state.mov; state.mov = state.fix; state.fix = t; refreshThumbs(); state.result = null; render(); run(); });
  }

  /* ----------------------------------------------------------------- init */
  function init() {
    if (typeof ort === 'undefined') { setError('ONNX Runtime Web could not be loaded (network or script blocker).'); return; }
    K.initOrt();
    setStatus('Loading images…', 0.05);
    fetch(ASSETS + '/samples/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      state.H = man.size[0]; state.W = man.size[1]; state.samples = man.samples;
      state.gridImg = makeGrid(state.H, state.W, GRID_SPACING);
      return Promise.all(man.samples.map(function (s) {
        return Promise.all([loadImageData(ASSETS + '/samples/' + s.img), loadImageData(ASSETS + '/samples/' + s.seg)]);
      }));
    }).then(function (pairs) {
      state.imgs = pairs.map(function (p) { return toGray(p[0]); });
      state.segs = pairs.map(function (p) { return toLabels(p[1]); });
      buildThumbs(ui.thumbsMov, 'mov'); buildThumbs(ui.thumbsFix, 'fix'); refreshThumbs();
      bind(); hyperValues(); render();
      log('images loaded', state.imgs.length, state.H + 'x' + state.W);
      run();
    }).catch(function (e) { log('init failed', e); setError('Could not load demo images: ' + e.message); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
