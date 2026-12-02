/* Fuzzy-clustering SPECT segmentation demo (Chen et al., Medical Physics 2021). Requires common.js (DemoKit). */
(function () {
  'use strict';
  var root = document.getElementById('fcmdemo');
  if (!root || !window.DemoKit) return;
  var K = window.DemoKit, ASSETS = root.getAttribute('data-assets');
  var $ = function (id) { return document.getElementById(id); };
  var ui = {
    counts: $('fs-counts'), countsVal: $('fs-counts-val'), reroll: $('fs-reroll'),
    beta: $('fs-beta'), betaVal: $('fs-beta-val'), alpha: $('fs-alpha'), alphaVal: $('fs-alpha-val'),
    thumbs: $('fs-thumbs'), clean: $('fs-clean'), capIn: $('fs-cap-in'), capMem: $('fs-cap-mem'), iter: $('fs-iter'),
    cvIn: $('fs-in'), cvGt: $('fs-gt'), cvCnn: $('fs-cnn'), cvRfcm: $('fs-rfcm'), cvMem: $('fs-memb'),
    boneCnn: $('st-bone-cnn'), boneRfcm: $('st-bone-rfcm'), lesCnn: $('st-les-cnn'), lesRfcm: $('st-les-rfcm'),
    cnnTime: $('st-cnn-time'), rfcmTime: $('st-rfcm-time')
  };
  var status = K.statusBar($('fs-status'), $('fs-status-text'), $('fs-progress'));
  var DEBUG = /[?&]debug/.test(location.search);
  function log(m) { console.log('[fcm-demo] ' + m); }

  // soft tissue, bone, lesion (paper palette); outside body
  var COL = [[59, 47, 107], [253, 231, 37], [33, 166, 133]], OUT = [11, 11, 20];
  var S = { H: 128, W: 128, samples: [], lam: [], label: [], ct: [], mask: [], cur: 0, seed: 1, view: 'labels', mem: 'all',
            x: null, session: null, meta: null, busy: false, pending: false, rfcmToken: 0, cnn: null, rfcm: null };

  /* ------------------------------------------------------------ hyperparameters */
  function counts() { return 5 * Math.pow(300 / 5, +ui.counts.value); }
  function codes() { return [+ui.beta.value, +ui.alpha.value]; }
  function hm() { return (S.meta && S.meta.hyper_map) || { beta_max: 0.01, alpha_max: 0.2 }; }
  function updateLabels() {
    ui.countsVal.textContent = '= ' + Math.round(counts());
    ui.betaVal.textContent = '= ' + (codes()[0] * hm().beta_max).toFixed(4);
    var a = codes()[1] * hm().alpha_max;
    ui.alphaVal.textContent = a === 0 ? '= 0 (unsupervised)' : '= ' + a.toFixed(3);
  }

  /* ------------------------------------------------------------ image pipeline (matches train_fcm.make_input) */
  function makeInput() {
    var lam = S.lam[S.cur], c = counts(), r = K.rng(S.seed * 7919 + S.cur), n = new Float32Array(lam.length);
    for (var i = 0; i < lam.length; i++) n[i] = r.poisson(lam[i] * c) / c;
    var q = Math.max(K.quantile(n, 0.999), 1e-6);
    for (var j = 0; j < n.length; j++) n[j] = Math.min(1, n[j] / q);
    S.x = n;
  }

  /* ------------------------------------------------------------ helpers */
  function orderByMean(u, x, mask, C, N) {          // sort membership channels by cluster mean intensity
    var v = [];
    for (var k = 0; k < C; k++) {
      var num = 0, den = 0;
      for (var i = 0; i < N; i++) if (mask[i]) { var m = u[k * N + i] * u[k * N + i]; num += m * x[i]; den += m; }
      v.push({ k: k, v: den > 0 ? num / den : 0 });
    }
    v.sort(function (a, b) { return a.v - b.v; });
    var out = new Float32Array(C * N);
    v.forEach(function (o, r) { out.set(u.subarray(o.k * N, (o.k + 1) * N), r * N); });
    return out;
  }
  function labels(u, mask, C, N) {                   // 0 outside, 1..C = argmax + 1
    var lab = new Uint8Array(N);
    for (var i = 0; i < N; i++) {
      if (!mask[i]) continue;
      var best = 0, bv = -1;
      for (var k = 0; k < C; k++) if (u[k * N + i] > bv) { bv = u[k * N + i]; best = k; }
      lab[i] = best + 1;
    }
    return lab;
  }
  function dice(a, b, cls) {
    var A = 0, B = 0, I = 0;
    for (var i = 0; i < a.length; i++) { var pa = a[i] === cls, pb = b[i] === cls; if (pa) A++; if (pb) B++; if (pa && pb) I++; }
    return A + B ? 2 * I / (A + B) : NaN;
  }

  /* ------------------------------------------------------------ classical RFCM (matches train_fcm.classical_rfcm) */
  function rfcmInit(x, mask, N) {
    var inside = []; for (var i = 0; i < N; i++) if (mask[i]) inside.push(x[i]);
    var v = [K.quantile(inside, 0.5), K.quantile(inside, 0.97), K.quantile(inside, 0.997)], u = new Float32Array(3 * N);
    for (var j = 0; j < N; j++) if (mask[j]) u[j] = u[N + j] = u[2 * N + j] = 1 / 3;
    return { u: u, v: v };
  }
  function rfcmStep(st, x, mask, beta, H, W) {
    var N = H * W, u = st.u, v = st.v, m = new Float32Array(3 * N), k, i;
    for (i = 0; i < 3 * N; i++) m[i] = u[i] * u[i];
    var nu = new Float32Array(3 * N);
    for (var y = 0; y < H; y++) for (var xx = 0; xx < W; xx++) {
      i = y * W + xx; if (!mask[i]) continue;
      var ns = [0, 0, 0];
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        if (!dy && !dx) continue;
        var yy = y + dy, xq = xx + dx; if (yy < 0 || yy >= H || xq < 0 || xq >= W) continue;
        var l = yy * W + xq; if (!mask[l]) continue;
        ns[0] += m[l]; ns[1] += m[N + l]; ns[2] += m[2 * N + l];
      }
      var tot = ns[0] + ns[1] + ns[2], w = [0, 0, 0], sw = 0;
      for (k = 0; k < 3; k++) { var d = (x[i] - v[k]) * (x[i] - v[k]) + 2 * beta * (tot - ns[k]); w[k] = 1 / Math.max(d, 1e-10); sw += w[k]; }
      for (k = 0; k < 3; k++) nu[k * N + i] = w[k] / sw;
    }
    for (k = 0; k < 3; k++) {
      var num = 0, den = 0;
      for (i = 0; i < N; i++) if (mask[i]) { var mm = nu[k * N + i] * nu[k * N + i]; num += mm * x[i]; den += mm; }
      v[k] = den > 0 ? num / den : v[k];
    }
    st.u = nu;
  }
  function runRfcm() {
    var token = ++S.rfcmToken, H = S.H, W = S.W, N = H * W, x = S.x, mask = S.mask[S.cur];
    var beta = codes()[0] * hm().beta_max, st = rfcmInit(x, mask, N), it = 0, ITERS = 60, t0 = performance.now(), work = 0;
    (function frame() {
      if (token !== S.rfcmToken) return;                           // superseded by a newer request
      var t1 = performance.now();
      for (var s = 0; s < 6 && it < ITERS; s++, it++) rfcmStep(st, x, mask, beta, H, W);
      work += performance.now() - t1;
      S.rfcm = labels(orderByMean(st.u, x, mask, 3, N), mask, 3, N);
      ui.iter.textContent = it < ITERS ? 'iteration ' + it + ' / ' + ITERS : ITERS + ' iterations';
      render();
      if (it < ITERS) requestAnimationFrame(frame);
      else ui.rfcmTime.textContent = Math.round(work) + ' ms compute, ' + ITERS + ' iterations';
    })();
  }

  /* ------------------------------------------------------------ ConvNet */
  function getSession() {
    if (S.session) return Promise.resolve(S.session);
    status.set('Downloading model…', 0.1);
    return Promise.all([
      K.fetchWithProgress(ASSETS + '/models/fcmnet_fp16w.onnx', function (f) { status.set('Downloading model… ' + Math.round(f * 100) + '%', 0.1 + 0.8 * f); }),
      fetch(ASSETS + '/models/fcmnet.json').then(function (r) { return r.ok ? r.json() : {}; })
    ]).then(function (res) {
      S.meta = res[1]; updateLabels(); status.set('Initializing model…', 0.95);
      return ort.InferenceSession.create(res[0], { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    }).then(function (sess) {
      S.session = sess;
      status.set('Ready · ' + ((S.meta.params || 0) / 1e6).toFixed(2) + 'M parameters · runs locally via WebAssembly', 1, true);
      return sess;
    });
  }
  function runCnn() {
    if (S.busy) { S.pending = true; return Promise.resolve(); }
    S.busy = true;
    var H = S.H, W = S.W, N = H * W, mask = S.mask[S.cur], x = S.x, inp = new Float32Array(2 * N);
    for (var i = 0; i < N; i++) { inp[i] = x[i] * mask[i]; inp[N + i] = mask[i]; }
    return getSession().then(function (sess) {
      var t0 = performance.now();
      return sess.run({ input: new ort.Tensor('float32', inp, [1, 2, H, W]), code: new ort.Tensor('float32', new Float32Array(codes()), [1, 2]) })
        .then(function (out) {
          var ms = performance.now() - t0, u = orderByMean(out.memberships.data, x, mask, 3, N);
          S.cnn = { u: u, lab: labels(u, mask, 3, N) };
          ui.cnnTime.textContent = Math.round(ms) + ' ms, 1 forward pass';
          if (DEBUG) log('cnn ' + Math.round(ms) + ' ms');
          render();
        });
    }).catch(function (e) { console.error(e); status.error('Inference failed: ' + e.message); })
      .then(function () { S.busy = false; if (S.pending) { S.pending = false; runCnn(); } });
  }

  /* ------------------------------------------------------------ rendering */
  function segRGB(lab, mask) {
    var N = lab.length, o = new Float32Array(3 * N), base = null;
    if (S.view === 'spect') base = S.x; else if (S.view === 'ct') base = S.ct[S.cur];
    for (var i = 0; i < N; i++) {
      var c;
      if (S.view === 'labels') c = mask[i] ? COL[lab[i] - 1] : OUT;
      else {
        var g = Math.min(1, base[i] * (S.view === 'spect' ? 1.6 : 1)) * 255; c = [g, g, g];
        if (lab[i] >= 2) { var t = COL[lab[i] - 1]; c = [0.3 * g + 0.7 * t[0], 0.3 * g + 0.7 * t[1], 0.3 * g + 0.7 * t[2]]; }
      }
      o[3 * i] = c[0]; o[3 * i + 1] = c[1]; o[3 * i + 2] = c[2];
    }
    return o;
  }
  function memRGB(u, mask) {
    var N = mask.length, o = new Float32Array(3 * N);
    for (var i = 0; i < N; i++) {
      var c = OUT;
      if (mask[i]) {
        if (S.mem === 'all') c = [0, 1, 2].reduce(function (acc, k) { var w = u[k * N + i]; return [acc[0] + w * COL[k][0], acc[1] + w * COL[k][1], acc[2] + w * COL[k][2]]; }, [0, 0, 0]);
        else c = K.lut(K.VIRIDIS, u[(+S.mem) * N + i]);
      }
      o[3 * i] = c[0]; o[3 * i + 1] = c[1]; o[3 * i + 2] = c[2];
    }
    return o;
  }
  function render() {
    var mask = S.mask[S.cur], gt = S.label[S.cur];
    if (ui.clean.checked) { var lam = S.lam[S.cur], mx = 0; for (var i = 0; i < lam.length; i++) mx = Math.max(mx, lam[i]); K.paint(ui.cvIn, K.grayRGB(lam, 1 / (mx * 0.65))); ui.capIn.textContent = 'Noise-free activity (not the input)'; }
    else { K.paint(ui.cvIn, K.grayRGB(S.x, 1.6)); ui.capIn.textContent = 'Simulated SPECT (input), ' + Math.round(counts()) + ' counts / bone pixel'; }
    K.paint(ui.cvGt, segRGB(gt, mask));
    if (S.cnn) {
      K.paint(ui.cvCnn, segRGB(S.cnn.lab, mask)); K.paint(ui.cvMem, memRGB(S.cnn.u, mask));
      ui.boneCnn.textContent = dice(S.cnn.lab, gt, 2).toFixed(3); ui.lesCnn.textContent = dice(S.cnn.lab, gt, 3).toFixed(3);
    }
    ui.capMem.textContent = 'ConvNet fuzzy memberships' + (S.mem === 'all' ? ' (colours mixed by membership)' : ' of ' + (S.mem === '1' ? 'bone' : 'lesion'));
    if (S.rfcm) {
      K.paint(ui.cvRfcm, segRGB(S.rfcm, mask));
      ui.boneRfcm.textContent = dice(S.rfcm, gt, 2).toFixed(3); ui.lesRfcm.textContent = dice(S.rfcm, gt, 3).toFixed(3);
    }
  }
  function refresh(what) {                       // what: 'noise' (new input), 'beta' (both), 'alpha' (cnn only)
    updateLabels();
    if (what === 'noise') makeInput();
    render(); runCnn();
    if (what !== 'alpha') runRfcm();
  }

  /* ------------------------------------------------------------ UI */
  function buildThumbs() {
    S.samples.forEach(function (s, idx) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pg-thumb'; b.title = 'Test slice ' + (idx + 1);
      b.setAttribute('aria-label', 'Slice ' + (idx + 1));
      var c = document.createElement('canvas'); c.width = S.W; c.height = S.H;
      K.paint(c, K.grayRGB(S.lam[idx], 1 / 2.5)); b.appendChild(c);        // mean normal bone = 1 -> 40% grey, lesions saturate
      b.addEventListener('click', function () { S.cur = idx; markThumbs(); S.cnn = null; S.rfcm = null; refresh('noise'); });
      ui.thumbs.appendChild(b);
    });
    markThumbs();
  }
  function markThumbs() { Array.prototype.forEach.call(ui.thumbs.children, function (el, i) { el.classList.toggle('is-active', i === S.cur); }); }
  function bindSeg(id, attr, key) {
    Array.prototype.forEach.call(document.querySelectorAll('#' + id + ' [data-' + attr + ']'), function (b) {
      b.addEventListener('click', function () {
        S[key] = b.getAttribute('data-' + attr);
        Array.prototype.forEach.call(b.parentNode.children, function (x) { x.classList.toggle('is-active', x === b); });
        render();
      });
    });
  }
  function bind() {
    ui.counts.addEventListener('input', function () { refresh('noise'); });
    ui.reroll.addEventListener('click', function () { S.seed++; refresh('noise'); });
    ui.beta.addEventListener('input', function () { refresh('beta'); });
    ui.alpha.addEventListener('input', function () { refresh('alpha'); });
    ui.clean.addEventListener('change', render);
    bindSeg('fs-view', 'view', 'view'); bindSeg('fs-mem', 'mem', 'mem');
  }

  function init() {
    if (!K.initOrt()) { status.error('ONNX Runtime Web could not be loaded (network or script blocker).'); return; }
    status.set('Loading images…', 0.05);
    fetch(ASSETS + '/samples/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      S.H = man.size[0]; S.W = man.size[1]; S.samples = man.samples;
      return Promise.all(man.samples.map(function (s) {
        return Promise.all([K.loadImageData(ASSETS + '/samples/' + s.lam), K.loadImageData(ASSETS + '/samples/' + s.label), K.loadImageData(ASSETS + '/samples/' + s.ct)]);
      }));
    }).then(function (imgs) {
      imgs.forEach(function (t, idx) {
        var n = S.H * S.W, lam = new Float32Array(n), lab = new Uint8Array(n), ct = new Float32Array(n), mask = new Uint8Array(n), lmax = S.samples[idx].lmax;
        for (var i = 0; i < n; i++) {
          lam[i] = (t[0].data[4 * i] * 256 + t[0].data[4 * i + 1]) / 65535 * lmax;
          lab[i] = t[1].data[4 * i]; ct[i] = t[2].data[4 * i] / 255; mask[i] = lab[i] > 0 ? 1 : 0;
        }
        S.lam.push(lam); S.label.push(lab); S.ct.push(ct); S.mask.push(mask);
      });
      buildThumbs(); bind(); refresh('noise'); log('images loaded ' + S.lam.length);
    }).catch(function (e) { console.error(e); status.error('Could not load demo data: ' + e.message); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
