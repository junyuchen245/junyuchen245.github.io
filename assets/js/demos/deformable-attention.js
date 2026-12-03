/* Deformable cross-attention demo: where do the attention windows of a 2D DWin-TransMorph look?
   Requires ONNX Runtime Web, common.js (DemoKit), regkit.js (RegKit) and simkit.js (SimKit, for affine resampling). */
(function () {
  'use strict';
  var root = document.getElementById('dademo');
  if (!root || !window.DemoKit || !window.RegKit || !window.SimKit) return;
  var K = window.DemoKit, R = window.RegKit, SK = window.SimKit;
  var ASSETS = root.getAttribute('data-assets'), SAMPLES = root.getAttribute('data-samples');
  var $ = function (id) { return document.getElementById(id); };
  var H = 192, W = 160, N = H * W;
  var BLOCKS = {
    s1: { out: 'offsets_s1', stride: 4, grid: [48, 40], win: [6, 5], shift: [3, 2], label: 'Stage 1, block 2 (4-pixel tokens)' },
    s2: { out: 'offsets_s2', stride: 8, grid: [24, 20], win: [6, 5], shift: [3, 2], label: 'Stage 2, block 2 (8-pixel tokens)' }
  };
  var C_OFF = '#22d3ee', C_FLOW = '#f59e0b';
  var status = K.statusBar($('da-status'), $('da-status-text'), $('da-progress'));
  var S = {
    sess: null, imgs: [], segs: [], mov: 2, fix: 7, p: { tx: 6, ty: -4, rot: 4 }, block: 's1', head: 'mean', scale: 2,
    showOff: true, showFlow: true, showWin: false, arrows: 'window', res: null, res0: null, movImg: null, movSeg: null, hover: null, busy: false, pending: false
  };

  /* ---------------------------------------------------------------- data + model */
  function toGray(im) { var o = new Float32Array(N); for (var i = 0; i < N; i++) o[i] = im.data[i * 4] / 255; return o; }
  function toLab(im) { var o = new Uint8Array(N); for (var i = 0; i < N; i++) o[i] = im.data[i * 4]; return o; }
  function affineNearest(src, p) {                    // out(y) = src(T(y)), nearest neighbour (labels)
    var o = new Uint8Array(N), c0 = (H - 1) / 2, c1 = (W - 1) / 2, r = p.rot * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var dy = y - c0, dx = x - c1, sy = Math.round(cs * dy - sn * dx + c0 + p.ty), sx = Math.round(sn * dy + cs * dx + c1 + p.tx);
      o[y * W + x] = (sy >= 0 && sy < H && sx >= 0 && sx < W) ? src[sy * W + sx] : 0;
    }
    return o;
  }
  function loadModel() {
    status.set('Downloading the model (31 MB)…', 0.02);
    return K.fetchWithProgress(ASSETS + '/models/dca2d_fp16w.onnx', function (f) { status.set('Downloading the model (31 MB)… ' + Math.round(f * 100) + '%', f * 0.9); })
      .then(function (bytes) { status.set('Initializing…', 0.95); return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); });
  }
  function run(gain) {
    var mt = new ort.Tensor('float32', S.movImg, [1, 1, H, W]), ft = new ort.Tensor('float32', S.imgs[S.fix], [1, 1, H, W]);
    return S.sess.run({ moving: mt, fixed: ft, gain: new ort.Tensor('float32', new Float32Array([gain]), [1]) }).then(function (o) {
      var flow = o.flow.data, warped = R.warpBilinear(S.movImg, flow, H, W), wseg = R.warpNearest(S.movSeg, flow, H, W);
      return { flow: flow, off: { s1: o.offsets_s1.data, s2: o.offsets_s2.data }, warped: warped, dice: R.dice(wseg, S.segs[S.fix]) };
    });
  }
  function update() {
    if (!S.sess) return;
    if (S.busy) { S.pending = true; return; }
    S.busy = true; root.classList.add('is-busy');
    S.movImg = SK.warpAffine(S.imgs[S.mov], H, W, { tx: S.p.tx, ty: S.p.ty, rot: S.p.rot * Math.PI / 180 });
    S.movSeg = affineNearest(S.segs[S.mov], S.p);
    var t0 = performance.now();
    status.set('Registering…', 0.5);
    run(1).then(function (r) {
      S.res = r; S.dt = performance.now() - t0; draw();
      status.set('Registering again with the offsets set to zero…', 0.8);
      return run(0);
    }).then(function (r0) {
      S.res0 = r0; draw();
      status.set('Done in ' + Math.round(performance.now() - t0) + ' ms (two passes, on your device).', 1, true);
    }).catch(function (e) { status.error('Inference failed: ' + e.message); })
      .then(function () { S.busy = false; root.classList.remove('is-busy'); if (S.pending) { S.pending = false; update(); } });
  }

  /* ---------------------------------------------------------------- geometry */
  function blk() { return BLOCKS[S.block]; }
  function offsetAt(off, b, i, j) {                    // token (i, j) -> [dh, dw] in tokens (head mean or one head)
    var gh = b.grid[0], gw = b.grid[1], n = gh * gw, k = i * gw + j, dh = 0, dw = 0;
    if (S.head === 'mean') { for (var h = 0; h < 4; h++) { dh += off[(h * 2) * n + k]; dw += off[(h * 2 + 1) * n + k]; } return [dh / 4, dw / 4]; }
    var hh = +S.head; return [off[(hh * 2) * n + k], off[(hh * 2 + 1) * n + k]];
  }
  function flowAt(flow, b, i, j) {                     // mean displacement over the token's pixels
    var s = b.stride, dy = 0, dx = 0;
    for (var y = i * s; y < (i + 1) * s; y++) for (var x = j * s; x < (j + 1) * s; x++) { dy += flow[y * W + x]; dx += flow[N + y * W + x]; }
    return [dy / (s * s), dx / (s * s)];
  }
  function brainTok(b, i, j) {
    var s = b.stride, f = S.imgs[S.fix], c = 0;
    for (var y = i * s; y < (i + 1) * s; y++) for (var x = j * s; x < (j + 1) * s; x++) if (f[y * W + x] > 0.05) c++;
    return c > 0.5 * s * s;
  }
  function centre(b, i, j) { return [b.stride * i + (b.stride - 1) / 2, b.stride * j + (b.stride - 1) / 2]; }
  function windowTokens(b, i, j) {                     // tokens sharing a (cyclically shifted) window with token (i, j)
    var wh = b.win[0], ww = b.win[1], gh = b.grid[0], gw = b.grid[1];
    var a = Math.floor(((i - b.shift[0]) % gh + gh) % gh / wh), c = Math.floor(((j - b.shift[1]) % gw + gw) % gw / ww), out = [];
    for (var u = 0; u < wh; u++) for (var v = 0; v < ww; v++) out.push([(a * wh + u + b.shift[0]) % gh, (c * ww + v + b.shift[1]) % gw, u, v]);
    return out;
  }

  /* ---------------------------------------------------------------- drawing */
  var Z = 3;                                            // overlay canvases are drawn at 3x the image resolution
  var off1 = document.createElement('canvas'); off1.width = W; off1.height = H;
  function base(cv, rgb) {                              // paint the image, then switch to image-pixel coordinates
    K.paint(off1, rgb);
    var ctx = cv.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off1, 0, 0, cv.width, cv.height); ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    return ctx;
  }
  function fusion(cv, f, m) {
    var rgb = new Float32Array(N * 3);
    for (var i = 0; i < N; i++) { var a = Math.max(0, Math.min(1, f[i])) * 255, b = Math.max(0, Math.min(1, m[i])) * 255; rgb[i * 3] = b; rgb[i * 3 + 1] = a; rgb[i * 3 + 2] = b; }
    K.paint(cv, rgb);
  }
  function arrow(ctx, y0, x0, y1, x1, col, sc, lw) {
    var k = sc || 1, ty = y0 + (y1 - y0) * k, tx = x0 + (x1 - x0) * k, ang = Math.atan2(ty - y0, tx - x0), L = Math.hypot(ty - y0, tx - x0), hd = Math.min(2.2, 0.45 * L);
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = lw || 0.45;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(tx, ty); ctx.stroke();
    if (L > 0.8) { ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(tx - hd * Math.cos(ang - 0.5), ty - hd * Math.sin(ang - 0.5)); ctx.lineTo(tx - hd * Math.cos(ang + 0.5), ty - hd * Math.sin(ang + 0.5)); ctx.closePath(); ctx.fill(); }
  }
  function drawWindows(ctx, b) {
    var s = b.stride; ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 0.35; ctx.beginPath();
    for (var i = b.shift[0]; i < b.grid[0]; i += b.win[0]) { ctx.moveTo(0, i * s); ctx.lineTo(W, i * s); }
    for (var j = b.shift[1]; j < b.grid[1]; j += b.win[1]) { ctx.moveTo(j * s, 0); ctx.lineTo(j * s, H); }
    ctx.stroke();
  }
  function outline(ctx, b, tok, col, dash) {            // outer boundary of a set of tokens (handles cyclic wrap)
    var set = {}; tok.forEach(function (t) { set[t[0] + ',' + t[1]] = 1; });
    var s = b.stride; ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 0.5; if (dash) ctx.setLineDash(dash); ctx.beginPath();
    tok.forEach(function (t) {
      var y = t[0] * s, x = t[1] * s;
      if (!set[(t[0] - 1) + ',' + t[1]]) { ctx.moveTo(x, y); ctx.lineTo(x + s, y); }
      if (!set[(t[0] + 1) + ',' + t[1]]) { ctx.moveTo(x, y + s); ctx.lineTo(x + s, y + s); }
      if (!set[t[0] + ',' + (t[1] - 1)]) { ctx.moveTo(x, y); ctx.lineTo(x, y + s); }
      if (!set[t[0] + ',' + (t[1] + 1)]) { ctx.moveTo(x + s, y); ctx.lineTo(x + s, y + s); }
    });
    ctx.stroke(); ctx.restore();
  }
  function perimeter(b, tok) {                          // window tokens in order around the window border
    var wh = b.win[0], ww = b.win[1], at = {}, out = [];
    tok.forEach(function (t) { at[t[2] + ',' + t[3]] = t; });
    for (var v = 0; v < ww; v++) out.push(at['0,' + v]);
    for (var u = 1; u < wh; u++) out.push(at[u + ',' + (ww - 1)]);
    for (var v2 = ww - 2; v2 >= 0; v2--) out.push(at[(wh - 1) + ',' + v2]);
    for (var u2 = wh - 2; u2 > 0; u2--) out.push(at[u2 + ',0']);
    return out;
  }
  function poly(ctx, pts, col, dash) {
    ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 0.55; if (dash) ctx.setLineDash(dash);
    ctx.beginPath(); pts.forEach(function (p, k) { if (k) ctx.lineTo(p[1], p[0]); else ctx.moveTo(p[1], p[0]); }); ctx.closePath(); ctx.stroke(); ctx.restore();
  }
  function draw() {
    if (!S.res) return;
    var b = blk(), off = S.res.off[S.block], flow = S.res.flow, so = [], sf = [];
    var hv = S.hover || [Math.floor(b.grid[0] * 0.45), Math.floor(b.grid[1] * 0.5)], tok = windowTokens(b, hv[0], hv[1]);
    // fixed image: optional window grid, arrows (hovered window, or a sparse field), hovered window outline
    var ctx = base($('da-fixed'), K.grayRGB(S.imgs[S.fix]));
    if (S.showWin) drawWindows(ctx, b);
    for (var i = 0; i < b.grid[0]; i++) for (var j = 0; j < b.grid[1]; j++) {
      if (!brainTok(b, i, j)) continue;
      var o = offsetAt(off, b, i, j), u = flowAt(flow, b, i, j); so.push(o[0] * b.stride, o[1] * b.stride); sf.push(u[0], u[1]);
    }
    var list = S.arrows === 'window' ? tok : [];
    if (S.arrows === 'all') { var st = S.block === 's1' ? 3 : 2; for (var y = 0; y < b.grid[0]; y += st) for (var x = 0; x < b.grid[1]; x += st) if (brainTok(b, y, x)) list.push([y, x]); }
    var lw = S.arrows === 'window' ? 0.55 : 0.4;
    list.forEach(function (t) {
      var c = centre(b, t[0], t[1]), o = offsetAt(off, b, t[0], t[1]), u = flowAt(flow, b, t[0], t[1]);
      if (S.showFlow) arrow(ctx, c[0], c[1], c[0] + u[0], c[1] + u[1], C_FLOW, S.scale, lw);
      if (S.showOff) arrow(ctx, c[0], c[1], c[0] + o[0] * b.stride, c[1] + o[1] * b.stride, C_OFF, S.scale, lw);
    });
    outline(ctx, b, tok, 'rgba(255,255,255,0.9)');
    // moving image: the same window (dashed) and where its tokens sample (cyan) / correspond (amber)
    var ctxB = base($('da-moving'), K.grayRGB(S.movImg));
    outline(ctxB, b, tok, 'rgba(255,255,255,0.75)', [1.2, 1.2]);
    var per = perimeter(b, tok), pOff = [], pFlow = [];
    per.forEach(function (t) {
      if (!t) return; var c = centre(b, t[0], t[1]), o = offsetAt(off, b, t[0], t[1]), u = flowAt(flow, b, t[0], t[1]);
      pOff.push([c[0] + o[0] * b.stride, c[1] + o[1] * b.stride]); pFlow.push([c[0] + u[0], c[1] + u[1]]);
    });
    if (S.showFlow) poly(ctxB, pFlow, C_FLOW, [1.5, 1]);
    if (S.showOff) poly(ctxB, pOff, C_OFF);
    tok.forEach(function (t) {
      var c = centre(b, t[0], t[1]), o = offsetAt(off, b, t[0], t[1]);
      if (S.showOff) { ctxB.fillStyle = C_OFF; ctxB.beginPath(); ctxB.arc(c[1] + o[1] * b.stride, c[0] + o[0] * b.stride, 0.55, 0, 2 * Math.PI); ctxB.fill(); }
    });
    // registered (fusion) with and without offsets
    fusion($('da-reg'), S.imgs[S.fix], S.res.warped);
    $('da-cap-reg').innerHTML = 'Registered with the learned offsets &middot; Dice <strong>' + S.res.dice.toFixed(3) + '</strong>';
    if (S.res0) {
      fusion($('da-reg0'), S.imgs[S.fix], S.res0.warped);
      $('da-cap-reg0').innerHTML = 'Offsets set to zero &middot; Dice <strong>' + S.res0.dice.toFixed(3) + '</strong>';
    }
    // statistics for this pair, block and head
    var r = pearson(so, sf), mo = meanNorm(so), mf = meanNorm(sf), du = 0;
    if (S.res0) { var a = 0, bb = 0; for (var k = 0; k < N; k++) { if (S.imgs[S.fix][k] <= 0.05) continue; a += Math.hypot(S.res.flow[k] - S.res0.flow[k], S.res.flow[N + k] - S.res0.flow[N + k]); bb++; } du = a / Math.max(1, bb); }
    $('da-s-r').textContent = r.toFixed(2);
    $('da-s-ratio').textContent = (mo / Math.max(1e-6, mf)).toFixed(2) + '×';
    $('da-s-dice').textContent = S.res0 ? (S.res.dice - S.res0.dice >= 0 ? '+' : '') + (S.res.dice - S.res0.dice).toFixed(3) : '…';
    $('da-s-du').textContent = S.res0 ? du.toFixed(2) + ' px' : '…';
    var before = R.dice(S.movSeg, S.segs[S.fix]);
    $('da-cap-moving').innerHTML = 'Moving, misaligned &middot; Dice before registration ' + before.toFixed(3);
    var inRange = Math.abs(S.p.tx) <= 8 && Math.abs(S.p.ty) <= 8 && Math.abs(S.p.rot) <= 5;
    $('da-range').hidden = inRange;
  }
  function pearson(a, b) {
    var n = a.length, ma = 0, mb = 0; if (!n) return NaN;
    for (var i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    var sab = 0, saa = 0, sbb = 0;
    for (var k = 0; k < n; k++) { var x = a[k] - ma, y = b[k] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return sab / Math.sqrt(saa * sbb + 1e-12);
  }
  function meanNorm(v) { var s = 0; for (var i = 0; i < v.length; i += 2) s += Math.hypot(v[i], v[i + 1]); return s / Math.max(1, v.length / 2); }

  /* ---------------------------------------------------------------- wiring */
  function seg(id, attr, fn) {
    var el = $(id);
    el.addEventListener('click', function (e) {
      var bt = e.target.closest('button'); if (!bt || !el.contains(bt)) return;
      Array.prototype.forEach.call(el.querySelectorAll('button'), function (x) { x.classList.toggle('is-active', x === bt); });
      fn(bt.getAttribute(attr));
    });
  }
  function slider(id, key, unit) {
    var el = $(id), val = $(id + '-val');
    el.addEventListener('input', function () { S.p[key] = +el.value; val.textContent = el.value + unit; });
    el.addEventListener('change', update);
    el.value = S.p[key]; val.textContent = S.p[key] + unit;
  }
  function thumbs(id, which) {
    var el = $(id); el.innerHTML = '';
    S.imgs.forEach(function (g, k) {
      var bt = document.createElement('button'); bt.type = 'button'; bt.className = 'pg-thumb' + (S[which] === k ? ' is-active' : '');
      var cv = document.createElement('canvas'); cv.width = W; cv.height = H; K.paint(cv, K.grayRGB(g)); bt.appendChild(cv);
      bt.addEventListener('click', function () { S[which] = k; thumbs(id, which); update(); });
      el.appendChild(bt);
    });
  }
  function hover(e) {
    var cv = e.currentTarget, rc = cv.getBoundingClientRect(), b = blk();
    var y = (e.clientY - rc.top) * H / rc.height, x = (e.clientX - rc.left) * W / rc.width;
    var i = Math.max(0, Math.min(b.grid[0] - 1, Math.floor(y / b.stride))), j = Math.max(0, Math.min(b.grid[1] - 1, Math.floor(x / b.stride)));
    S.hover = [i, j]; draw();
  }
  function init() {
    if (!K.initOrt()) { status.error('ONNX Runtime Web did not load.'); return; }
    status.set('Loading samples…', 0.01);
    fetch(SAMPLES + '/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      return Promise.all(man.samples.map(function (s) { return Promise.all([K.loadImageData(SAMPLES + '/' + s.img), K.loadImageData(SAMPLES + '/' + s.seg)]); }));
    }).then(function (pairs) {
      S.imgs = pairs.map(function (p) { return toGray(p[0]); }); S.segs = pairs.map(function (p) { return toLab(p[1]); });
      thumbs('da-thumbs-mov', 'mov'); thumbs('da-thumbs-fix', 'fix');
      slider('da-tx', 'tx', ' px'); slider('da-ty', 'ty', ' px'); slider('da-rot', 'rot', '°');
      seg('da-block', 'data-block', function (v) { S.block = v; S.hover = null; draw(); });
      seg('da-head', 'data-head', function (v) { S.head = v; draw(); });
      seg('da-scale', 'data-scale', function (v) { S.scale = +v; draw(); });
      seg('da-arrows', 'data-arrows', function (v) { S.arrows = v; draw(); });
      $('da-show-off').addEventListener('change', function () { S.showOff = this.checked; draw(); });
      $('da-show-flow').addEventListener('change', function () { S.showFlow = this.checked; draw(); });
      $('da-show-win').addEventListener('change', function () { S.showWin = this.checked; draw(); });
      $('da-random').addEventListener('click', function () {
        var r = K.rng((Date.now() & 0xffffff) + 3), u = function (a) { return Math.round((r.next() * 2 - 1) * a); };
        S.p = { tx: u(8), ty: u(8), rot: u(5) };
        [['da-tx', 'tx', ' px'], ['da-ty', 'ty', ' px'], ['da-rot', 'rot', '°']].forEach(function (q) { $(q[0]).value = S.p[q[1]]; $(q[0] + '-val').textContent = S.p[q[1]] + q[2]; });
        update();
      });
      ['da-fixed', 'da-moving'].forEach(function (id) { $(id).addEventListener('mousemove', hover); $(id).addEventListener('click', hover); });
      return loadModel();
    }).then(function (sess) { S.sess = sess; update(); })
      .catch(function (e) { status.error(e.message || String(e)); });
  }
  init();
})();
