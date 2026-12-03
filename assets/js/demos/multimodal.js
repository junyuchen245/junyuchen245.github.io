/* Multi-modal similarity demo: live losses, loss landscapes and an affine registration race.
   Requires common.js (DemoKit) and simkit.js (SimKit); heavy work runs in multimodal-worker.js. */
(function () {
  'use strict';
  var root = document.getElementById('mmdemo');
  if (!root || !window.DemoKit || !window.SimKit) return;
  var K = window.DemoKit, SK = window.SimKit, SAMPLES = root.getAttribute('data-samples'), WORKER = root.getAttribute('data-worker');
  var $ = function (id) { return document.getElementById(id); };
  var H = 224, W = 192;
  var METRICS = [
    { id: 'mse', name: 'MSE', color: '#94a3b8' },
    { id: 'ncc', name: 'NCC (global)', color: '#64748b' },
    { id: 'lncc', name: 'Local NCC²', color: '#14b8a6' },
    { id: 'mi', name: 'MI', color: '#3b82f6' },
    { id: 'mattes', name: 'Mattes MI', color: '#8b5cf6' },
    { id: 'mind', name: 'MIND-SSC', color: '#f59e0b' },
    { id: 'cr', name: 'Correlation ratio', color: '#e11d48' }
  ];
  var PAIRS = {
    t2: { kind: 'brain', fixed: 't1', moving: 't2', fixedName: 'T1', movingName: 'T2' },
    pd: { kind: 'brain', fixed: 't1', moving: 'pd', fixedName: 'T1', movingName: 'PD' },
    pet: { kind: 'petct', fixed: 'ct', moving: 'pet', fixedName: 'CT', movingName: 'PET' },
    synth: { kind: 'brain', fixed: 't1', moving: null, fixedName: 'T1', movingName: 'f(T1)' }
  };
  var CURVES = {
    identity: [0, 0.25, 0.5, 0.75, 1], inverted: [1, 0.75, 0.5, 0.25, 0], vshape: [1, 0.5, 0, 0.5, 1],
    bump: [0, 0.71, 1, 0.71, 0], steps: [0.1, 0.9, 0.3, 0.7, 0.5]
  };
  var status = K.statusBar($('mm-status'), $('mm-status-text'), $('mm-progress'));
  var S = {
    man: null, cache: {}, pair: 't2', subject: 0, region: 'whole', view: 'fusion', p: { tx: 0, ty: 0, rot: 0, scale: 1 },
    fixed: null, moving: null, mask: null, curve: CURVES.inverted.slice(), hidden: {}, sweep: null, sweepJob: 0, raceJob: 0,
    race: null, raceStart: null, queued: false, ready: false
  };
  var swWorker = new Worker(WORKER), raceWorker = new Worker(WORKER);

  /* ------------------------------------------------------------------ data */
  function gray(id) {
    if (S.cache[id]) return Promise.resolve(S.cache[id]);
    return K.loadImageData(SAMPLES + '/' + id + '.png').then(function (im) {
      var g = new Float32Array(H * W);
      for (var i = 0; i < H * W; i++) g[i] = im.data[i * 4] / 255;
      S.cache[id] = g; return g;
    });
  }
  function sampleList() { return PAIRS[S.pair].kind === 'brain' ? S.man.brain : S.man.petct; }
  function load() {
    var pr = PAIRS[S.pair], rec = sampleList()[Math.min(S.subject, sampleList().length - 1)];
    status.set('Loading ' + rec.id + '…', 0.3);
    var ids = [rec.id + '_' + pr.fixed, rec.id + '_mask'].concat(pr.moving ? [rec.id + '_' + pr.moving] : []);
    return Promise.all(ids.map(gray)).then(function (g) {
      S.fixed = g[0]; S.mask = g[1]; S.moving = pr.moving ? g[2] : synth(g[0], g[1]);
      afterPairChange();
    });
  }
  function synth(t1, mask) {                        // moving = f(T1) inside the brain, f = piecewise linear through S.curve
    var o = new Float32Array(H * W), c = S.curve;
    for (var i = 0; i < H * W; i++) {
      if (mask[i] < 0.5) continue;
      var x = Math.max(0, Math.min(1, t1[i])) * 4, k = Math.min(3, Math.floor(x)), f = x - k;
      o[i] = c[k] + (c[k + 1] - c[k]) * f;
    }
    return o;
  }

  /* ------------------------------------------------------------------ pipeline */
  var L1 = null;                                     // half-resolution fixed / moving pyramids for the live losses
  function afterPairChange() {
    var masked = S.region === 'mask';
    var fp = SK.pyramid(S.fixed, H, W, 1), mp = SK.pyramid(S.moving, H, W, 1);
    L1 = { fixed: fp[1], moving: mp[1], scorer: new SK.Scorer(fp[1].img, fp[1].h, fp[1].w, masked ? { mask: SK.downMask(S.mask, H, W, 1) } : {}) };
    var msg = { type: 'pair', h: H, w: W, fixed: S.fixed, moving: S.moving, mask: S.mask, masked: masked };
    swWorker.postMessage(msg); raceWorker.postMessage(msg);
    labels(); runSweep(); resetRace(); schedule();
    status.set('Ready. Drag the sliders, or press “Register with every loss”.', 1, true);
    S.ready = true;
  }
  function labels() {
    var pr = PAIRS[S.pair];
    $('mm-cap-fixed').textContent = 'Fixed: ' + pr.fixedName;
    $('mm-cap-moving').textContent = 'Moving: ' + pr.movingName + ' (transformed)';
    $('mm-jh-x').textContent = pr.fixedName + ' intensity →';
    $('mm-jh-y').textContent = pr.movingName + ' intensity →';
    $('mm-synth').hidden = S.pair !== 'synth';
    $('mm-region-mask').textContent = pr.kind === 'brain' ? 'Inside the brain only' : 'Inside the body only';
    var rec = sampleList()[S.subject];
    $('mm-credit').textContent = pr.kind === 'brain' ? 'IXI ' + rec.subject + ', axial slice ' + rec.slice : 'autoPET study ' + rec.subject + ', coronal slice';
  }
  function schedule() {
    if (S.queued) return; S.queued = true;
    requestAnimationFrame(function () { S.queued = false; render(); });
  }
  function currentT() { return SK.fromParams(S.p, H, W); }

  function render() {
    if (!S.fixed) return;
    var T = currentT(), mov = SK.warpLevel(S.moving, H, W, T, 1);
    drawGray($('mm-fixed'), S.fixed, S.pair === 'pet' ? null : null);
    drawGray($('mm-moving'), mov, S.pair === 'pet' ? 0.5 : null);
    drawOverlay($('mm-overlay'), S.fixed, mov);
    drawJointHist($('mm-jh'), S.fixed, mov);
    var m1 = SK.warpLevel(L1.moving.img, L1.moving.h, L1.moving.w, T, 2), vals = {};
    METRICS.forEach(function (m) { vals[m.id] = L1.scorer.score(m.id, m1); });
    table(vals);
    drawSweeps();
  }

  /* ------------------------------------------------------------------ drawing */
  function drawGray(cv, g, gamma) {
    var rgb = new Float32Array(H * W * 3);
    for (var i = 0; i < H * W; i++) { var v = Math.max(0, Math.min(1, g[i])); if (gamma) v = Math.pow(v, gamma); rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = v * 255; }
    K.paint(cv, rgb);
  }
  function drawOverlay(cv, f, m) {
    var rgb = new Float32Array(H * W * 3), pet = S.pair === 'pet';
    if (S.view === 'checker') {
      var tile = 24;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
        var i = y * W + x, a = ((Math.floor(y / tile) + Math.floor(x / tile)) % 2) === 0;
        var v = a ? f[i] : (pet ? Math.sqrt(Math.max(0, m[i])) : m[i]); v = Math.max(0, Math.min(1, v)) * 255;
        rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = v;
      }
    } else {                                         // fixed in green, moving in magenta: grey where they agree
      for (var j = 0; j < H * W; j++) {
        var fv = Math.max(0, Math.min(1, f[j])), mv = Math.max(0, Math.min(1, pet ? Math.sqrt(Math.max(0, m[j])) : m[j]));
        rgb[j * 3] = mv * 255; rgb[j * 3 + 1] = fv * 255; rgb[j * 3 + 2] = mv * 255;
      }
    }
    K.paint(cv, rgb);
  }
  function drawJointHist(cv, f, m) {
    var bins = 64, Hh = new Float32Array(bins * bins), masked = S.region === 'mask', mx = 0;
    for (var i = 0; i < H * W; i++) {
      if (masked ? S.mask[i] < 0.5 : (f[i] <= 0.004 && m[i] <= 0.004)) continue;
      var a = Math.min(bins - 1, Math.max(0, Math.floor(f[i] * bins))), b = Math.min(bins - 1, Math.max(0, Math.floor(m[i] * bins)));
      Hh[(bins - 1 - b) * bins + a]++;
    }
    for (var k = 0; k < Hh.length; k++) { Hh[k] = Math.log(1 + Hh[k]); if (Hh[k] > mx) mx = Hh[k]; }
    var rgb = new Float32Array(bins * bins * 3);
    for (var q = 0; q < Hh.length; q++) { var c = Hh[q] > 0 ? K.lut(K.VIRIDIS, Hh[q] / mx) : [15, 23, 42]; rgb[q * 3] = c[0]; rgb[q * 3 + 1] = c[1]; rgb[q * 3 + 2] = c[2]; }
    K.paint(cv, rgb);
  }

  /* ------------------------------------------------------------------ metric table */
  function table(vals) {
    var tb = $('mm-table');
    if (!tb.children.length) {
      METRICS.forEach(function (m) {
        var tr = document.createElement('tr'); tr.id = 'mm-row-' + m.id; if (m.id === 'cr') tr.className = 'is-cr';
        tr.innerHTML = '<td><i class="mm-sw" style="background:' + m.color + '"></i>' + m.name + '</td><td class="num" data-k="v"></td>' +
          '<td class="mm-bar-cell"><span class="mm-bar"><span data-k="bar" style="background:' + m.color + '"></span></span></td>' +
          '<td data-k="opt"></td><td class="num" data-k="cap"></td>';
        tb.appendChild(tr);
      });
    }
    METRICS.forEach(function (m) {
      var tr = $('mm-row-' + m.id), v = vals[m.id];
      tr.querySelector('[data-k="v"]').textContent = v.toFixed(4);
      var rng = S.sweep && S.sweep.range && S.sweep.range[m.id], bar = tr.querySelector('[data-k="bar"]');
      bar.style.width = rng ? (100 * Math.max(0, Math.min(1, (rng[1] - v) / Math.max(1e-12, rng[1] - rng[0])))).toFixed(1) + '%' : '0%';
      var vd = S.sweep && S.sweep.verdict && S.sweep.verdict[m.id];
      tr.querySelector('[data-k="opt"]').innerHTML = !vd ? '<span class="pg-hint">…</span>' :
        (vd.ok ? '<span class="tf-ok">✓ at the true alignment</span>' : '<span class="tf-no">✗ off by ' + vd.off + '</span>');
      tr.querySelector('[data-k="cap"]').textContent = vd ? '±' + vd.cap + ' px' : '';
    });
  }

  /* ------------------------------------------------------------------ sweeps */
  function runSweep() {
    S.sweepJob++; S.sweep = { job: S.sweepJob, data: { tx: [], ty: [], rot: [] }, range: null, verdict: null, n: 0 };
    swWorker.postMessage({ type: 'sweep', job: S.sweepJob });
    $('mm-sweep-status').textContent = 'Computing loss landscapes…';
  }
  swWorker.onmessage = function (e) {
    var d = e.data; if (!S.sweep || d.job !== S.sweep.job) return;
    if (d.type === 'sweep') { (S.sweep.data[d.axis][d.i] = { x: d.x, v: d.values }); S.sweep.n++; if (S.sweep.n % 6 === 0) drawSweeps(); }
    if (d.type === 'sweepDone') { finishSweep(); schedule(); }
  };
  function finishSweep() {
    var sw = S.sweep, range = {}, verdict = {};
    METRICS.forEach(function (m) {
      var lo = Infinity, hi = -Infinity, ok = true, offs = [], caps = [];
      ['tx', 'ty', 'rot'].forEach(function (ax) {
        var pts = sw.data[ax].filter(Boolean), best = 0, z = 0;
        for (var i = 0; i < pts.length; i++) {
          var v = pts[i].v[m.id]; lo = Math.min(lo, v); hi = Math.max(hi, v);
          if (v < pts[best].v[m.id]) best = i; if (pts[i].x === 0) z = i;
        }
        if (Math.abs(pts[best].x) > 2) { ok = false; offs.push((ax === 'rot' ? '' : '') + pts[best].x + (ax === 'rot' ? '°' : ' px')); }
        if (ax !== 'rot') {                               // capture range: monotone decrease towards 0 from both sides
          var cap = 0;
          for (var k = 1; z - k >= 0 && z + k < pts.length; k++) {
            if (pts[z + k].v[m.id] >= pts[z + k - 1].v[m.id] - 1e-12 && pts[z - k].v[m.id] >= pts[z - k + 1].v[m.id] - 1e-12) cap = pts[z + k].x; else break;
          }
          caps.push(cap);
        }
      });
      range[m.id] = [lo, hi]; verdict[m.id] = { ok: ok, off: offs[0] || '', cap: Math.min.apply(null, caps) };
    });
    sw.range = range; sw.verdict = verdict;
    var good = METRICS.filter(function (m) { return verdict[m.id].ok; }).map(function (m) { return m.name; });
    $('mm-sweep-status').textContent = good.length === METRICS.length ? 'Every loss puts its optimum at the true alignment here.' :
      'Optimum at the true alignment: ' + good.join(', ') + '.';
  }
  function drawSweeps() {
    if (!S.sweep) return;
    [['tx', 'mm-sw-tx', 'Shift left – right (px)', S.p.tx], ['ty', 'mm-sw-ty', 'Shift up – down (px)', S.p.ty],
     ['rot', 'mm-sw-rot', 'Rotation (°)', S.p.rot]].forEach(function (a) { plot($(a[1]), S.sweep.data[a[0]], a[2], a[3]); });
  }
  function plot(cv, pts, label, cur) {
    var ctx = cv.getContext('2d'), w = cv.width, h = cv.height, pl = 30, pr = 8, pt = 10, pb = 26;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var fg = dark ? '#cbd5e1' : '#475569', grid = dark ? '#334155' : '#e2e8f0';
    ctx.clearRect(0, 0, w, h); ctx.font = '11px Inter, system-ui, sans-serif'; ctx.fillStyle = fg; ctx.strokeStyle = grid; ctx.lineWidth = 1;
    var X = function (x) { return pl + (x + 30) / 60 * (w - pl - pr); }, Y = function (v) { return pt + (1 - v) * (h - pt - pb); };
    ctx.beginPath(); for (var g = -30; g <= 30; g += 10) { ctx.moveTo(X(g), pt); ctx.lineTo(X(g), h - pb); } ctx.stroke();
    ctx.textAlign = 'center'; for (var t = -30; t <= 30; t += 10) ctx.fillText(String(t), X(t), h - pb + 13);
    ctx.fillText(label, (pl + w - pr) / 2, h - 2);
    ctx.save(); ctx.translate(10, (pt + h - pb) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('loss (normalized)', 0, 0); ctx.restore();
    ctx.setLineDash([4, 3]); ctx.strokeStyle = fg; ctx.beginPath(); ctx.moveTo(X(0), pt); ctx.lineTo(X(0), h - pb); ctx.stroke(); ctx.setLineDash([]);
    if (Math.abs(cur) <= 30) { ctx.strokeStyle = dark ? '#fbbf24' : '#b45309'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(X(cur), pt); ctx.lineTo(X(cur), h - pb); ctx.stroke(); }
    var list = []; for (var i = 0; i < pts.length; i++) if (pts[i]) list.push(pts[i]);
    if (list.length < 2) return;
    METRICS.forEach(function (m) {
      if (S.hidden[m.id]) return;
      var lo = Infinity, hi = -Infinity;
      list.forEach(function (q) { lo = Math.min(lo, q.v[m.id]); hi = Math.max(hi, q.v[m.id]); });
      ctx.strokeStyle = m.color; ctx.lineWidth = m.id === 'cr' ? 2.6 : 1.4; ctx.beginPath();
      list.forEach(function (q, k) { var y = Y((q.v[m.id] - lo) / Math.max(1e-12, hi - lo)); if (k) ctx.lineTo(X(q.x), y); else ctx.moveTo(X(q.x), y); });
      ctx.stroke();
    });
  }
  function legend() {
    var el = $('mm-legend');
    METRICS.forEach(function (m) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'mm-chip is-on'; b.setAttribute('aria-pressed', 'true');
      b.innerHTML = '<i class="mm-sw" style="background:' + m.color + '"></i>' + m.name;
      b.addEventListener('click', function () {
        S.hidden[m.id] = !S.hidden[m.id]; b.classList.toggle('is-on', !S.hidden[m.id]); b.setAttribute('aria-pressed', String(!S.hidden[m.id])); drawSweeps();
      });
      el.appendChild(b);
    });
  }

  /* ------------------------------------------------------------------ registration race */
  function resetRace() {
    S.raceJob++; raceWorker.postMessage({ type: 'stop' }); S.race = null;
    var grid = $('mm-race-grid');
    if (!grid.children.length) {
      METRICS.forEach(function (m) {
        var c = document.createElement('figure'); c.className = 'mm-card' + (m.id === 'cr' ? ' is-cr' : ''); c.id = 'mm-card-' + m.id;
        c.innerHTML = '<canvas width="' + W + '" height="' + H + '"></canvas><figcaption><span class="mm-card__name"><i class="mm-sw" style="background:' +
          m.color + '"></i>' + m.name + '</span><span class="mm-card__err" data-k="err">–</span><span class="mm-card__meta" data-k="meta"></span></figcaption>';
        grid.appendChild(c);
      });
    }
    METRICS.forEach(function (m) {
      var c = $('mm-card-' + m.id); c.classList.remove('is-ok', 'is-bad');
      c.querySelector('[data-k="err"]').textContent = '–'; c.querySelector('[data-k="meta"]').textContent = '';
      drawOverlay(c.querySelector('canvas'), S.fixed, S.moving);
    });
    $('mm-race-summary').textContent = '';
  }
  function startRace() {
    if (!S.ready) return;
    resetRace();
    var r = K.rng((Date.now() & 0xffffff) + 1), u = function (a) { return (r.next() * 2 - 1) * a; };
    var start = { tx: u(15), ty: u(15), rot: u(15), scale: 1 + u(0.08) };
    S.raceStart = start; S.raceJob++;
    S.race = { job: S.raceJob, res: {}, pending: {} };
    $('mm-race-start').textContent = 'Start: shift (' + start.tx.toFixed(1) + ', ' + start.ty.toFixed(1) + ') px, rotation ' + start.rot.toFixed(1) +
      '°, scale ' + start.scale.toFixed(3) + '.';
    raceWorker.postMessage({ type: 'race', job: S.raceJob, start: start, local: $('mm-local').checked });
    $('mm-race-go').disabled = true;
  }
  raceWorker.onmessage = function (e) {
    var d = e.data; if (!S.race || d.job !== S.race.job) return;
    if (d.type === 'race') {
      S.race.res[d.id] = d; S.race.pending[d.id] = d;
      if (!S.race.drawQueued) { S.race.drawQueued = true; requestAnimationFrame(drawRace); }
    }
    if (d.type === 'raceDone') { S.race.done = true; requestAnimationFrame(drawRace); $('mm-race-go').disabled = false; }
  };
  function drawRace() {
    if (!S.race) return; S.race.drawQueued = false;
    Object.keys(S.race.pending).forEach(function (id) {
      var d = S.race.pending[id], c = $('mm-card-' + id);
      drawOverlay(c.querySelector('canvas'), S.fixed, SK.warpLevel(S.moving, H, W, d.T, 1));
      c.querySelector('[data-k="err"]').textContent = d.err.toFixed(1) + ' px';
      var refine = $('mm-local').checked && (id === 'cr' || id === 'mi');
      c.querySelector('[data-k="meta"]').textContent = d.evals + ' evaluations' + (d.done ? '' : (d.level === 2 ? ' · coarse' : ' · fine' + (refine ? ' (local)' : '')));
      if (d.done) { c.classList.toggle('is-ok', d.err < 2); c.classList.toggle('is-bad', d.err >= 2); }
    });
    S.race.pending = {};
    if (S.race.done) {
      var ok = METRICS.filter(function (m) { return S.race.res[m.id] && S.race.res[m.id].err < 2; }).map(function (m) { return m.name; });
      $('mm-race-summary').textContent = ok.length ? 'Within 2 px of the true alignment: ' + ok.join(', ') + '.' : 'No loss got within 2 px this time.';
    }
  }

  /* ------------------------------------------------------------------ synthetic-contrast curve editor */
  var drag = -1;
  function drawCurve() {
    var cv = $('mm-curve'), ctx = cv.getContext('2d'), w = cv.width, h = cv.height, pad = 14, c = S.curve;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.clearRect(0, 0, w, h); ctx.strokeStyle = dark ? '#334155' : '#e2e8f0'; ctx.strokeRect(pad, pad, w - 2 * pad, h - 2 * pad);
    var P = function (k) { return [pad + k / 4 * (w - 2 * pad), h - pad - c[k] * (h - 2 * pad)]; };
    ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 2.5; ctx.beginPath();
    for (var k = 0; k < 5; k++) { var p = P(k); if (k) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); } ctx.stroke();
    for (var j = 0; j < 5; j++) { var q = P(j); ctx.fillStyle = '#fff'; ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1], 6, 0, 2 * Math.PI); ctx.fill(); ctx.stroke(); }
    ctx.fillStyle = dark ? '#cbd5e1' : '#475569'; ctx.font = '11px Inter, system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('T1 intensity →', w / 2, h - 1);
  }
  function curveEvent(ev, type) {
    var cv = $('mm-curve'), r = cv.getBoundingClientRect(), pad = 14;
    var x = (ev.clientX - r.left) * cv.width / r.width, y = (ev.clientY - r.top) * cv.height / r.height;
    var k = Math.round((x - pad) / (cv.width - 2 * pad) * 4);
    if (type === 'down') { if (k < 0 || k > 4) return; drag = k; cv.setPointerCapture(ev.pointerId); }
    if (drag < 0) return;
    S.curve[drag] = Math.max(0, Math.min(1, 1 - (y - pad) / (cv.height - 2 * pad)));
    S.moving = synth(S.fixed, S.mask); var mp = SK.pyramid(S.moving, H, W, 1); L1.moving = mp[1];
    drawCurve(); schedule();
    if (type === 'up') { drag = -1; afterPairChange(); }
  }

  /* ------------------------------------------------------------------ wiring */
  function seg(id, attr, fn) {
    var el = $(id);
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !el.contains(b)) return;
      Array.prototype.forEach.call(el.querySelectorAll('button'), function (x) { x.classList.toggle('is-active', x === b); });
      fn(b.getAttribute(attr));
    });
  }
  function slider(id, key, fmt) {
    var el = $(id), val = $(id + '-val');
    var upd = function () { S.p[key] = +el.value; val.textContent = fmt(+el.value); schedule(); };
    el.addEventListener('input', upd); upd();
  }
  function subjects() {
    var el = $('mm-subjects'); el.innerHTML = '';
    sampleList().forEach(function (rec, i) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pg-thumb' + (i === S.subject ? ' is-active' : '');
      var pr = PAIRS[S.pair]; b.innerHTML = '<img alt="Sample ' + (i + 1) + '" src="' + SAMPLES + '/' + rec.id + '_' + pr.fixed + '.png">';
      b.addEventListener('click', function () { S.subject = i; subjects(); load(); });
      el.appendChild(b);
    });
  }
  function init() {
    status.set('Loading samples…', 0.1);
    fetch(SAMPLES + '/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      S.man = man; legend(); subjects();
      seg('mm-pair', 'data-pair', function (v) { S.pair = v; S.subject = 0; subjects(); load(); });
      seg('mm-region', 'data-region', function (v) { S.region = v; afterPairChange(); });
      seg('mm-view', 'data-view', function (v) { S.view = v; schedule(); if (!S.race) resetRace(); });
      seg('mm-curve-presets', 'data-curve', function (v) { S.curve = CURVES[v].slice(); drawCurve(); S.moving = synth(S.fixed, S.mask); afterPairChange(); });
      slider('mm-tx', 'tx', function (v) { return v + ' px'; }); slider('mm-ty', 'ty', function (v) { return v + ' px'; });
      slider('mm-rot', 'rot', function (v) { return v + '°'; }); slider('mm-scale', 'scale', function (v) { return v.toFixed(2) + '×'; });
      $('mm-reset').addEventListener('click', function () {
        [['mm-tx', 0], ['mm-ty', 0], ['mm-rot', 0], ['mm-scale', 1]].forEach(function (a) { $(a[0]).value = a[1]; $(a[0]).dispatchEvent(new Event('input')); });
      });
      $('mm-race-go').addEventListener('click', startRace);
      $('mm-local').addEventListener('change', function () { if (!S.race || S.race.done) resetRace(); });
      var cv = $('mm-curve');
      cv.addEventListener('pointerdown', function (e) { curveEvent(e, 'down'); });
      cv.addEventListener('pointermove', function (e) { curveEvent(e, 'move'); });
      cv.addEventListener('pointerup', function (e) { curveEvent(e, 'up'); });
      drawCurve();
      new MutationObserver(function () { drawCurve(); drawSweeps(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return load();
    }).catch(function (err) { status.error(err.message || String(err)); });
  }
  init();
})();
