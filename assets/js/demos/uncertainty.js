/* Registration -> segmentation uncertainty demo (Chen et al., ISBI 2024). Requires ONNX Runtime Web, common.js, regkit.js.
   Each MC-dropout sample is one forward pass with a different seed; maps and correlations follow the released
   inference code (TransMorph_Uncert/infer_TransMorph_SegUncertBayes.py). */
(function () {
  'use strict';
  var root = document.getElementById('uqdemo');
  if (!root || !window.DemoKit || !window.RegKit) return;
  var K = window.DemoKit, R = window.RegKit, ASSETS = root.getAttribute('data-assets');
  var $ = function (id) { return document.getElementById(id); };
  var H = 128, W = 128, N = H * W, C = 4;
  var LABEL_RGB = [null, [59, 130, 246], [34, 197, 94], [239, 68, 68]];          // RV, myocardium, LV
  var MAPS = [
    { id: 'trans', name: 'Transformation', kind: 'reg' }, { id: 'appea', name: 'Appearance', kind: 'reg' },
    { id: 'epi', name: 'Epistemic', kind: 'seg' }, { id: 'alc', name: 'Aleatoric', kind: 'seg' }, { id: 'both', name: 'Epistemic + aleatoric', kind: 'seg' }
  ];
  var status = K.statusBar($('uq-status'), $('uq-status-text'), $('uq-progress'));
  var S = { sess: null, man: null, sample: 0, dir: 'ed2es', K: 12, base: {}, img: { mov: null, fix: null }, seg: { mov: null, fix: null },
            tool: 'none', target: 'mov', brush: 8, job: 0, acc: null, painting: false };

  /* ---------------------------------------------------------------- data */
  function gray(im) { var o = new Float32Array(N); for (var i = 0; i < N; i++) o[i] = im.data[i * 4] / 255; return o; }
  function labels(im) { var o = new Uint8Array(N); for (var i = 0; i < N; i++) o[i] = im.data[i * 4]; return o; }
  function onehot(seg) { var o = new Float32Array(C * N); for (var i = 0; i < N; i++) o[seg[i] * N + i] = 1; return o; }
  function loadSample(k) {
    var rec = S.man.samples[k], f = function (n) { return K.loadImageData(ASSETS + '/samples/' + rec.id + '_' + n + '.png'); };
    return Promise.all([f('ed'), f('es'), f('ed_seg'), f('es_seg')]).then(function (a) {
      S.base = { ed: gray(a[0]), es: gray(a[1]), edSeg: labels(a[2]), esSeg: labels(a[3]) };
      resetImages(); $('uq-credit').textContent = 'ACDC ' + rec.patient + ', short-axis slice ' + rec.slice + '.';
    });
  }
  function resetImages() {
    var b = S.base, fwd = S.dir === 'ed2es';
    S.img.mov = Float32Array.from(fwd ? b.ed : b.es); S.img.fix = Float32Array.from(fwd ? b.es : b.ed);
    S.seg.mov = fwd ? b.edSeg : b.esSeg; S.seg.fix = fwd ? b.esSeg : b.edSeg;
    $('uq-cap-mov').textContent = 'Moving: ' + (fwd ? 'end-diastole' : 'end-systole') + ' (its labels are propagated)';
    $('uq-cap-fix').textContent = 'Fixed: ' + (fwd ? 'end-systole' : 'end-diastole') + ' with the true labels';
  }

  /* ---------------------------------------------------------------- Monte Carlo */
  function runMC() {
    if (!S.sess) return;
    var job = ++S.job, Kt = S.K, mov = S.img.mov, fix = S.img.fix, moh = onehot(S.seg.mov), foh = onehot(S.seg.fix);
    S.acc = { n: 0, p: new Float32Array(C * N), mag: new Float32Array(N), mag2: new Float32Array(N), err: new Float32Array(N),
              sig: new Float32Array(C * N), flow: new Float32Array(2 * N), moh: moh, foh: foh, t0: performance.now() };
    var mt = new ort.Tensor('float32', mov, [1, 1, H, W]), ft = new ort.Tensor('float32', fix, [1, 1, H, W]);
    drawInputs();
    var step = function (k) {
      if (job !== S.job) return;
      if (k >= Kt) { status.set(Kt + ' samples in ' + Math.round(performance.now() - S.acc.t0) + ' ms, all on your device.', 1, true); return; }
      status.set('Dropout sample ' + (k + 1) + ' of ' + Kt + '…', (k + 1) / Kt);
      var seed = new ort.Tensor('float32', new Float32Array([k * 7.31 + S.sample * 101 + 1]), [1]);
      S.sess.run({ moving: mt, fixed: ft, seed: seed }).then(function (o) {
        if (job !== S.job) return;
        accumulate(o.flow.data, o.nlogvar.data); render();
        setTimeout(function () { step(k + 1); }, 0);
      }).catch(function (e) { status.error('Inference failed: ' + e.message); });
    };
    step(0);
  }
  function accumulate(flow, s) {
    var A = S.acc, mov = S.img.mov, fix = S.img.fix, w = R.warpBilinear(mov, flow, H, W);
    for (var c = 0; c < C; c++) {
      var pc = R.warpBilinear(A.moh.subarray(c * N, (c + 1) * N), flow, H, W);
      for (var i = 0; i < N; i++) { A.p[c * N + i] += pc[i]; A.sig[c * N + i] += Math.exp(-Math.max(-5, Math.min(5, s[c * N + i]))); }
    }
    for (var j = 0; j < N; j++) {
      var m = Math.hypot(flow[j], flow[N + j]); A.mag[j] += m; A.mag2[j] += m * m;
      var e = w[j] - fix[j]; A.err[j] += e * e; A.flow[j] += flow[j]; A.flow[N + j] += flow[N + j];
    }
    A.n++;
  }
  function maps() {
    var A = S.acc, n = A.n, o = { trans: new Float32Array(N), appea: new Float32Array(N), epi: new Float32Array(C * N), alc: new Float32Array(C * N) };
    for (var i = 0; i < N; i++) {
      var mu = A.mag[i] / n; o.trans[i] = n > 1 ? Math.max(0, (A.mag2[i] - n * mu * mu) / (n - 1)) : 0;   // torch.var (unbiased)
      o.appea[i] = A.err[i] / n;
    }
    for (var k = 0; k < C * N; k++) {
      var p = A.p[k] / n; o.epi[k] = -(p * Math.log(p + 1e-6) + (1 - p) * Math.log(1 - p + 1e-6)); o.alc[k] = A.sig[k] / n;
    }
    var mf = new Float32Array(2 * N); for (var q = 0; q < 2 * N; q++) mf[q] = A.flow[q] / n;
    o.pred = new Float32Array(C * N);                                          // labels warped with the mean flow
    for (var c = 0; c < C; c++) o.pred.set(R.warpBilinear(A.moh.subarray(c * N, (c + 1) * N), mf, H, W), c * N);
    o.errc = new Float32Array(C * N); for (var t = 0; t < C * N; t++) o.errc[t] = Math.abs(A.foh[t] - o.pred[t]);
    o.mf = mf; return o;
  }
  function pearson(a, b) {
    var n = a.length, ma = 0, mb = 0; for (var i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    var sab = 0, saa = 0, sbb = 0; for (var k = 0; k < n; k++) { var x = a[k] - ma, y = b[k] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return (saa > 0 && sbb > 0) ? sab / Math.sqrt(saa * sbb) : NaN;
  }
  function corr(o) {                                                            // mean over RV, myocardium, LV
    var out = {};
    MAPS.forEach(function (m) {
      var rs = [];
      for (var c = 1; c < C; c++) {
        var e = o.errc.subarray(c * N, (c + 1) * N), u;
        if (m.id === 'trans') u = o.trans; else if (m.id === 'appea') u = o.appea;
        else if (m.id === 'epi') u = o.epi.subarray(c * N, (c + 1) * N); else if (m.id === 'alc') u = o.alc.subarray(c * N, (c + 1) * N);
        else { u = new Float32Array(N); for (var i = 0; i < N; i++) u[i] = o.epi[c * N + i] + o.alc[c * N + i]; }
        var r = pearson(u, e); if (!isNaN(r)) rs.push(r);
      }
      out[m.id] = rs.length ? rs.reduce(function (s, v) { return s + v; }, 0) / rs.length : NaN;
    });
    return out;
  }

  /* ---------------------------------------------------------------- drawing */
  function contourRGB(img, seg, alpha) {
    var rgb = K.grayRGB(img);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var i = y * W + x, l = seg[i]; if (!l) continue;
      var edge = (x === 0 || seg[i - 1] !== l) || (x === W - 1 || seg[i + 1] !== l) || (y === 0 || seg[i - W] !== l) || (y === H - 1 || seg[i + W] !== l);
      var col = LABEL_RGB[l], a = edge ? 1 : (alpha || 0);
      if (a) { rgb[i * 3] = rgb[i * 3] * (1 - a) + col[0] * a; rgb[i * 3 + 1] = rgb[i * 3 + 1] * (1 - a) + col[1] * a; rgb[i * 3 + 2] = rgb[i * 3 + 2] * (1 - a) + col[2] * a; }
    }
    return rgb;
  }
  function drawInputs() {
    K.paint($('uq-mov'), contourRGB(S.img.mov, S.seg.mov, 0));
    K.paint($('uq-fix'), contourRGB(S.img.fix, S.seg.fix, 0));
  }
  function heat(cv, v) {
    var s = Float32Array.from(v).sort(), lo = s[Math.floor(0.01 * (s.length - 1))], hi = s[Math.floor(0.995 * (s.length - 1))], rgb = new Float32Array(N * 3);
    var span = Math.max(1e-12, hi - lo);
    for (var i = 0; i < N; i++) { var c = R.hot((v[i] - lo) / span); rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2]; }
    K.paint(cv, rgb);
  }
  function sumFg(v) { var o = new Float32Array(N); for (var c = 1; c < C; c++) for (var i = 0; i < N; i++) o[i] += v[c * N + i]; return o; }
  function render() {
    if (!S.acc || !S.acc.n) return;
    var o = maps(), pred = new Uint8Array(N);
    for (var i = 0; i < N; i++) { var best = 0, bv = -1; for (var c = 0; c < C; c++) if (o.pred[c * N + i] > bv) { bv = o.pred[c * N + i]; best = c; } pred[i] = best; }
    K.paint($('uq-reg'), contourRGB(S.img.fix, pred, 0));
    heat($('uq-err'), sumFg(o.errc));
    heat($('uq-trans'), o.trans); heat($('uq-appea'), o.appea); heat($('uq-epi'), sumFg(o.epi)); heat($('uq-alc'), sumFg(o.alc));
    var r = corr(o);
    MAPS.forEach(function (m) {
      var v = r[m.id], bar = $('uq-bar-' + m.id), val = $('uq-r-' + m.id);
      bar.style.width = isNaN(v) ? '0%' : (Math.max(0, v) * 100).toFixed(1) + '%'; val.textContent = isNaN(v) ? (m.id === 'trans' && S.acc.n < 2 ? 'needs 2+ samples' : '–') : v.toFixed(2);
    });
    var d0 = R.dice(S.seg.mov, S.seg.fix), d1 = R.dice(pred, S.seg.fix);
    $('uq-cap-reg').innerHTML = 'Propagated labels (mean of ' + S.acc.n + ' samples) &middot; Dice ' + d0.toFixed(3) + ' &rarr; <strong>' + d1.toFixed(3) + '</strong>';
  }
  function bars() {
    var el = $('uq-bars');
    MAPS.forEach(function (m) {
      var row = document.createElement('div'); row.className = 'uq-row uq-row--' + m.kind;
      row.innerHTML = '<span class="uq-row__name">' + m.name + '<small>' + (m.kind === 'reg' ? 'registration' : 'segmentation') + '</small></span>' +
        '<span class="uq-row__track"><span class="uq-row__bar" id="uq-bar-' + m.id + '"></span></span><span class="uq-row__val" id="uq-r-' + m.id + '">–</span>';
      el.appendChild(row);
    });
  }

  /* ---------------------------------------------------------------- corruption brush */
  function paintAt(cv, ev) {
    var rc = cv.getBoundingClientRect(), cy = (ev.clientY - rc.top) * H / rc.height, cx = (ev.clientX - rc.left) * W / rc.width;
    var img = S.img[S.target], r = S.brush, rng = K.rng((Date.now() & 0xffff) + Math.round(cx * 31 + cy));
    var src = Float32Array.from(img);
    for (var y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++)
      for (var x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
        if ((y - cy) * (y - cy) + (x - cx) * (x - cx) > r * r) continue;
        var i = y * W + x;
        if (S.tool === 'noise') img[i] = Math.max(0, Math.min(1, src[i] + 0.25 * rng.gauss()));
        else if (S.tool === 'erase') img[i] = 0;
        else if (S.tool === 'blur') {
          var s = 0, n = 0;
          for (var dy = -3; dy <= 3; dy++) for (var dx = -3; dx <= 3; dx++) { var yy = y + dy, xx = x + dx; if (yy >= 0 && yy < H && xx >= 0 && xx < W) { s += src[yy * W + xx]; n++; } }
          img[i] = s / n;
        }
      }
    drawInputs();
  }
  function brushEvents(cv, which) {
    cv.addEventListener('pointerdown', function (e) {
      if (S.tool === 'none') return; S.target = which; S.painting = true; cv.setPointerCapture(e.pointerId); S.job++; paintAt(cv, e);
    });
    cv.addEventListener('pointermove', function (e) { if (S.painting && S.target === which) paintAt(cv, e); });
    cv.addEventListener('pointerup', function () { if (S.painting) { S.painting = false; runMC(); } });
  }

  /* ---------------------------------------------------------------- wiring */
  function seg(id, attr, fn) {
    var el = $(id);
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !el.contains(b)) return;
      Array.prototype.forEach.call(el.querySelectorAll('button'), function (x) { x.classList.toggle('is-active', x === b); });
      fn(b.getAttribute(attr));
    });
  }
  function thumbs() {
    var el = $('uq-thumbs'); el.innerHTML = '';
    S.man.samples.forEach(function (rec, k) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pg-thumb' + (k === S.sample ? ' is-active' : '');
      b.innerHTML = '<img alt="Sample ' + (k + 1) + '" src="' + ASSETS + '/samples/' + rec.id + '_ed.png">';
      b.addEventListener('click', function () { S.sample = k; thumbs(); loadSample(k).then(runMC); });
      el.appendChild(b);
    });
  }
  function init() {
    if (!K.initOrt()) { status.error('ONNX Runtime Web did not load.'); return; }
    bars();
    fetch(ASSETS + '/samples/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      S.man = man; thumbs();
      seg('uq-dir', 'data-dir', function (v) { S.dir = v; resetImages(); runMC(); });
      seg('uq-tool', 'data-tool', function (v) { S.tool = v; root.classList.toggle('is-painting', v !== 'none'); });
      var ks = $('uq-k'); ks.addEventListener('input', function () { $('uq-k-val').textContent = ks.value; });
      ks.addEventListener('change', function () { S.K = +ks.value; runMC(); }); $('uq-k-val').textContent = ks.value; S.K = +ks.value;
      var bs = $('uq-brush'); bs.addEventListener('input', function () { S.brush = +bs.value; $('uq-brush-val').textContent = bs.value + ' px'; }); $('uq-brush-val').textContent = bs.value + ' px';
      $('uq-clear').addEventListener('click', function () { resetImages(); runMC(); });
      brushEvents($('uq-mov'), 'mov'); brushEvents($('uq-fix'), 'fix');
      return loadSample(0);
    }).then(function () {
      status.set('Downloading the model (7.5 MB)…', 0.05);
      return K.fetchWithProgress(ASSETS + '/models/unc2d_fp16w.onnx', function (f) { status.set('Downloading the model (7.5 MB)… ' + Math.round(f * 100) + '%', f * 0.9); });
    }).then(function (bytes) { return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); })
      .then(function (sess) { S.sess = sess; runMC(); })
      .catch(function (e) { status.error(e.message || String(e)); });
  }
  init();
})();
