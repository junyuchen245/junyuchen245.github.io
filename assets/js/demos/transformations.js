/* Transformation-model explorer: displacement vs. SVF (scaling and squaring). Requires common.js and regkit.js. */
(function () {
  'use strict';
  var root = document.getElementById('tfdemo');
  if (!root || !window.DemoKit || !window.RegKit) return;
  var K = window.DemoKit, R = window.RegKit, SAMPLES = root.getAttribute('data-samples');
  var $ = function (id) { return document.getElementById(id); };
  var ui = {
    brush: $('tf-brush'), brushVal: $('tf-brush-val'), gain: $('tf-gain'), gainVal: $('tf-gain-val'), steps: $('tf-steps'), stepsVal: $('tf-steps-val'),
    capSteps: $('tf-cap-steps'), grid: $('tf-grid'), missed: $('tf-missed'),
    cvV: $('tf-v'), cvD: $('tf-disp'), cvS: $('tf-svf'), cvJD: $('tf-jdisp'), cvJS: $('tf-jsvf'),
    dfold: $('tf-s-dfold'), dinv: $('tf-s-dinv'), sfold: $('tf-s-sfold'), sinv: $('tf-s-sinv'),
    lensCap: $('tf-lens-cap'), legendMissed: $('tf-legend-missed'), missedRow: $('tf-missed-row'),
    insp: $('tf-insp'), inspTitle: $('tf-insp-title'), inspTable: document.querySelector('#tf-insp-table tbody'), inspVerdict: $('tf-insp-verdict'),
    cdc: $('tf-c-dc'), cdd: $('tf-c-dd'), csc: $('tf-c-sc'), csd: $('tf-c-sd')
  };
  var status = K.statusBar($('tf-status'), $('tf-status-text'), $('tf-progress'));
  var S = { H: 192, W: 160, img: null, base: null, gridImg: null, v: null, view: 'image', queued: false, inverse: true,
            lens: 'digital', last: null, inspect: null };

  /* ---------------------------------------------------------------- field editing */
  function addBump(cy, cx, vy, vx, sigma) {           // Gaussian bump of vector (vy, vx) centred at (cy, cx)
    var H = S.H, W = S.W, n = H * W, r = Math.ceil(3 * sigma), s2 = 2 * sigma * sigma;
    for (var y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++)
      for (var x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
        var g = Math.exp(-((y - cy) * (y - cy) + (x - cx) * (x - cx)) / s2), i = y * W + x;
        S.v[i] += vy * g; S.v[n + i] += vx * g;
      }
  }
  function preset(name) {
    var H = S.H, W = S.W, n = H * W, cy = H * 0.5, cx = W * 0.5, i, y, x;
    S.v = new Float32Array(2 * n);
    if (name === 'push') addBump(cy, cx, 0, -34, 12);
    else if (name === 'pinch') {                       // pull tissue inwards towards the centre
      for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
        var dy = y - cy, dx = x - cx, g = Math.exp(-(dy * dy + dx * dx) / (2 * 18 * 18)); i = y * W + x;
        S.v[i] = -2.5 * dy * g; S.v[n + i] = -2.5 * dx * g;
      }
    } else if (name === 'swirl') {
      for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
        var ey = y - cy, ex = x - cx, h = Math.exp(-(ey * ey + ex * ex) / (2 * 22 * 22)); i = y * W + x;
        S.v[i] = 3.0 * ex * h; S.v[n + i] = -3.0 * ey * h;
      }
    } else if (name === 'checker') {                   // alternates sign every pixel: folds everywhere, invisible to central differences
      var half = 20, a = 0.7;
      for (y = Math.round(cy - half); y < Math.round(cy + half); y++) for (x = Math.round(cx - half); x < Math.round(cx + half); x++) {
        i = y * W + x; S.v[i] = a * (y % 2 ? 1 : -1); S.v[n + i] = a * (x % 2 ? 1 : -1);
      }
    } else if (name === 'random') {
      var r = K.rng((Date.now() & 0xffff) + 7);
      for (var k = 0; k < 7; k++) addBump(20 + r.next() * (H - 40), 20 + r.next() * (W - 40), (r.next() - 0.5) * 36, (r.next() - 0.5) * 36, 6 + r.next() * 10);
    }
    schedule(true);
  }

  /* ---------------------------------------------------------------- drawing */
  function fieldScaled() {
    var g = +ui.gain.value, out = new Float32Array(S.v.length);
    for (var i = 0; i < out.length; i++) out[i] = S.v[i] * g;
    return out;
  }
  function background(flow, noGrid) {
    var H = S.H, W = S.W, warped = flow ? R.warpBilinear(S.base, flow, H, W) : S.base, rgb = K.grayRGB(warped);
    if (ui.grid.checked && !noGrid) R.overlayGrid(rgb, flow ? R.warpBilinear(S.gridImg, flow, H, W) : S.gridImg);
    return rgb;
  }
  function jacRGB(st) {
    var H = S.H, W = S.W, n = H * W, rgb = new Float32Array(3 * n), showMissed = ui.missed.checked, central = S.lens === 'central';
    for (var i = 0; i < n; i++) {
      var y = (i / W) | 0, x = i % W, c;
      if (y === 0 || x === 0 || y === H - 1 || x === W - 1) c = [255, 255, 255];
      else if (central) c = st.central[i] <= 0 ? [120, 0, 120] : R.diverging(st.central[i]);
      else if (st.minOneSided[i] <= 0) c = (showMissed && st.central[i] > 0) ? [255, 220, 0] : [120, 0, 120];
      else c = R.diverging(st.minOneSided[i]);
      rgb[3 * i] = c[0]; rgb[3 * i + 1] = c[1]; rgb[3 * i + 2] = c[2];
    }
    return rgb;
  }
  function drawArrows(canvas, v) {                     // quiver overlay on the velocity canvas
    var ctx = canvas.getContext('2d'), H = S.H, W = S.W, n = H * W, step = 10;
    ctx.strokeStyle = 'rgba(255,140,0,1)'; ctx.fillStyle = 'rgba(255,140,0,1)'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    for (var y = step / 2; y < H; y += step) for (var x = step / 2; x < W; x += step) {
      var i = (y | 0) * W + (x | 0), vy = -v[i], vx = -v[n + i], m = Math.hypot(vy, vx);   // tissue moves by -v
      if (m < 0.4) continue;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + vx, y + vy); ctx.stroke();
      var a = Math.atan2(vy, vx), hs = Math.min(4, 1.5 + m * 0.25);
      ctx.beginPath(); ctx.moveTo(x + vx, y + vy);
      ctx.lineTo(x + vx - hs * Math.cos(a - 0.5), y + vy - hs * Math.sin(a - 0.5));
      ctx.lineTo(x + vx - hs * Math.cos(a + 0.5), y + vy - hs * Math.sin(a + 0.5)); ctx.closePath(); ctx.fill();
    }
  }
  function meanResidual(c) {
    var H = S.H, W = S.W, n = H * W, e = 0, k = 0, m = 10;
    for (var y = m; y < H - m; y++) for (var x = m; x < W - m; x++) { var i = y * W + x; e += Math.hypot(c[i], c[n + i]); k++; }
    return e / k;
  }
  function fmtFold(st) { return st.foldDigital.toFixed(2) + ' % (' + st.foldCentral.toFixed(2) + ' %)'; }

  function render(withInverse) {
    var H = S.H, W = S.W, steps = +ui.steps.value, v = fieldScaled();
    ui.brushVal.textContent = '= ' + ui.brush.value + ' px'; ui.gainVal.textContent = (+ui.gain.value).toFixed(2);
    ui.stepsVal.textContent = '= ' + steps + ' (2^' + steps + ' = ' + Math.pow(2, steps) + ' compositions)';
    ui.capSteps.textContent = steps + ' squaring step' + (steps === 1 ? '' : 's');
    var u = R.expSVF(v, H, W, steps), stD = R.jacobianStencils(v, H, W), stS = R.jacobianStencils(u, H, W);
    K.paint(ui.cvV, background(null, true)); drawArrows(ui.cvV, v);
    K.paint(ui.cvD, background(v)); K.paint(ui.cvS, background(u));
    K.paint(ui.cvJD, jacRGB(stD)); K.paint(ui.cvJS, jacRGB(stS));
    ui.dfold.textContent = fmtFold(stD); ui.sfold.textContent = fmtFold(stS);
    ui.dfold.parentNode.classList.toggle('tf-bad', stD.foldDigital > 0); ui.sfold.parentNode.classList.toggle('tf-bad', stS.foldDigital > 0);
    ui.cdc.textContent = stD.foldCentral.toFixed(2) + ' %'; ui.cdd.textContent = stD.foldDigital.toFixed(2) + ' %' + (stD.missed > 0 ? ' (' + stD.missed.toFixed(2) + ' % missed)' : '');
    ui.csc.textContent = stS.foldCentral.toFixed(2) + ' %'; ui.csd.textContent = stS.foldDigital.toFixed(2) + ' %' + (stS.missed > 0 ? ' (' + stS.missed.toFixed(2) + ' % missed)' : '');
    ui.cdd.classList.toggle('tf-alert', stD.missed > 0); ui.csd.classList.toggle('tf-alert', stS.missed > 0);
    S.last = { v: v, u: u, stD: stD, stS: stS };
    drawInspector();
    if (withInverse) {
      var neg = new Float32Array(v.length); for (var i = 0; i < v.length; i++) neg[i] = -v[i];
      ui.dinv.textContent = meanResidual(R.compose(neg, v, H, W)).toFixed(3) + ' px';
      ui.sinv.textContent = meanResidual(R.compose(R.expSVF(neg, H, W, steps), u, H, W)).toFixed(3) + ' px';
    }
  }
  function schedule(withInverse) {
    S.inverse = S.inverse || withInverse;
    if (S.queued) return;
    S.queued = true;
    requestAnimationFrame(function () { S.queued = false; var inv = S.inverse; S.inverse = false; render(inv); });
  }

  /* ---------------------------------------------------------------- digital-diffeomorphism inspector */
  function pickPixel(st) {     // a fold central differences miss where they look most convincing (central |J| closest to 1), else the most folded pixel
    var H = S.H, W = S.W, best = -1, bv = Infinity, bestAny = -1, bvAny = Infinity;
    for (var y = 3; y < H - 3; y++) for (var x = 3; x < W - 3; x++) {
      var i = y * W + x, m = st.minOneSided[i];
      if (m < bvAny) { bvAny = m; bestAny = i; }
      var c = st.central[i];
      if (c > 0 && m <= 0) { var score = Math.abs(Math.log(c)) + 1e-6 * ((y - H / 2) * (y - H / 2) + (x - W / 2) * (x - W / 2)); if (score < bv) { bv = score; best = i; } }
    }
    var i2 = best >= 0 ? best : bestAny;
    return { y: (i2 / W) | 0, x: i2 % W, missed: best >= 0 };
  }
  function drawInspector() {
    if (!S.last) return;
    var H = S.H, W = S.W, n = H * W, auto = !S.inspect, which = auto ? 'disp' : S.inspect.which;
    var flow = which === 'disp' ? S.last.v : S.last.u, st = which === 'disp' ? S.last.stD : S.last.stS;
    var p = auto ? pickPixel(st) : S.inspect, Y = p.y, X = p.x, ps = R.pixelStencils(flow, H, W, Y, X);
    var cv = ui.insp, ctx = cv.getContext('2d'), Wc = cv.width, r = 2, sc = Wc / (2 * r + 2.2), c0 = Wc / 2;
    var cu0 = 0, cu1 = 0, cnt = 0;                                                         // centre the view on the mean displacement of the window
    for (var yy = Y - r; yy <= Y + r; yy++) for (var xx = X - r; xx <= X + r; xx++) { var ii = yy * W + xx; cu0 += flow[ii]; cu1 += flow[n + ii]; cnt++; }
    cu0 /= cnt; cu1 /= cnt;
    function idPt(y, x) { return [c0 + (x - X) * sc, c0 + (y - Y) * sc]; }
    function defPt(y, x) { var i = y * W + x; return [c0 + (x + flow[n + i] - X - cu1) * sc, c0 + (y + flow[i] - Y - cu0) * sc]; }
    ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, Wc, Wc);
    var y, x;
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.setLineDash([3, 4]); ctx.lineWidth = 1;          // undeformed pixel lattice
    for (y = Y - r; y <= Y + r; y++) { ctx.beginPath(); var a = idPt(y, X - r), b = idPt(y, X + r); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
    for (x = X - r; x <= X + r; x++) { ctx.beginPath(); var a2 = idPt(Y - r, x), b2 = idPt(Y + r, x); ctx.moveTo(a2[0], a2[1]); ctx.lineTo(b2[0], b2[1]); ctx.stroke(); }
    ctx.setLineDash([]);
    ps.oneSided.forEach(function (t) {                                                                 // the four triangles of the criterion
      var c = defPt(Y, X), h = defPt(Y, X + t.sx), v = defPt(Y + t.sy, X);
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(h[0], h[1]); ctx.lineTo(v[0], v[1]); ctx.closePath();
      ctx.fillStyle = t.J > 0 ? 'rgba(22,163,74,0.45)' : 'rgba(220,38,38,0.6)'; ctx.fill();
      ctx.strokeStyle = t.J > 0 ? 'rgba(74,222,128,0.9)' : 'rgba(248,113,113,1)'; ctx.lineWidth = 1.5; ctx.stroke();
    });
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6;                                                  // deformed lattice
    for (y = Y - r; y <= Y + r; y++) for (x = X - r; x <= X + r; x++) {
      var q = defPt(y, x);
      if (x < X + r) { var q2 = defPt(y, x + 1); ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(q2[0], q2[1]); ctx.stroke(); }
      if (y < Y + r) { var q3 = defPt(y + 1, x); ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(q3[0], q3[1]); ctx.stroke(); }
    }
    var dm = [defPt(Y, X - 1), defPt(Y - 1, X), defPt(Y, X + 1), defPt(Y + 1, X)];                   // central-difference diamond
    ctx.beginPath(); ctx.moveTo(dm[0][0], dm[0][1]); for (var k = 1; k < 4; k++) ctx.lineTo(dm[k][0], dm[k][1]); ctx.closePath();
    ctx.strokeStyle = '#f59e0b'; ctx.setLineDash([6, 4]); ctx.lineWidth = 2.2; ctx.stroke(); ctx.setLineDash([]);
    for (y = Y - r; y <= Y + r; y++) for (x = X - r; x <= X + r; x++) {
      var d = defPt(y, x), centre = (y === Y && x === X);
      ctx.beginPath(); ctx.arc(d[0], d[1], centre ? 6 : 3.2, 0, 2 * Math.PI);
      ctx.fillStyle = centre ? '#ffffff' : '#38bdf8'; ctx.fill();
      if (centre) { ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2; ctx.stroke(); }
    }
    var name = which === 'disp' ? 'displacement' : 'SVF';
    ui.inspTitle.innerHTML = 'Pixel (' + Y + ', ' + X + ') of the <strong>' + name + '</strong> &middot; ' +
      (auto ? (p.missed ? 'auto-selected: a fold that central differences miss' : 'auto-selected: the most compressed pixel') : 'hovered');
    var fj = function (J) { return Math.abs(J) < 0.01 && J !== 0 ? J.toExponential(1) : J.toFixed(3); };
    var dir = { '1,1': 'right + down', '1,-1': 'left + down', '-1,1': 'right + up', '-1,-1': 'left + up' };
    var ok = function (J) { return J > 0 ? '<span class="tf-ok">&#10003; kept</span>' : '<span class="tf-no">&#10007; flipped</span>'; };
    var rows = '<tr class="tf-dd__central"><td>Central difference (diamond)</td><td class="num">' + fj(ps.central) + '</td><td>' +
               (ps.central > 0 ? '<span class="tf-ok">&#10003; looks fine</span>' : '<span class="tf-no">&#10007; folded</span>') + '</td></tr>';
    ps.oneSided.forEach(function (t) { rows += '<tr><td>One-sided triangle, ' + dir[t.sy + ',' + t.sx] + '</td><td class="num">' + fj(t.J) + '</td><td>' + ok(t.J) + '</td></tr>'; });
    ui.inspTable.innerHTML = rows;
    var flipped = ps.oneSided.filter(function (t) { return t.J <= 0; }).length;
    var verdict, cls;
    if (ps.central > 0 && flipped) { verdict = 'Central differences call this pixel healthy (|J| = ' + fj(ps.central) + '), yet ' + flipped + ' of its 4 triangles ' + (flipped === 1 ? 'is' : 'are') + ' flipped: the transformation folds here.'; cls = 'is-missed'; }
    else if (flipped) { verdict = 'Folded by both measures (' + flipped + ' of 4 triangles flipped).'; cls = 'is-folded'; }
    else { verdict = 'Folding-free at this pixel by both measures: all four triangles keep their orientation.'; cls = 'is-ok'; }
    ui.inspVerdict.textContent = verdict; ui.inspVerdict.className = 'tf-dd__verdict ' + cls;
  }
  function bindInspect(canvas, which) {
    function at(e) {
      var rc = canvas.getBoundingClientRect();
      var y = Math.round((e.clientY - rc.top) / rc.height * S.H - 0.5), x = Math.round((e.clientX - rc.left) / rc.width * S.W - 0.5);
      S.inspect = { which: which, y: Math.max(2, Math.min(S.H - 3, y)), x: Math.max(2, Math.min(S.W - 3, x)) }; drawInspector();
    }
    canvas.addEventListener('pointermove', at); canvas.addEventListener('pointerdown', at);
    canvas.addEventListener('pointerleave', function () { S.inspect = null; drawInspector(); });
  }

  /* ---------------------------------------------------------------- pointer input */
  function bindDraw(canvas) {
    var last = null;
    function pos(e) {
      var r = canvas.getBoundingClientRect();
      return { y: (e.clientY - r.top) / r.height * S.H, x: (e.clientX - r.left) / r.width * S.W };
    }
    canvas.addEventListener('pointerdown', function (e) { canvas.setPointerCapture(e.pointerId); last = pos(e); e.preventDefault(); });
    canvas.addEventListener('pointermove', function (e) {
      if (!last) return;
      var p = pos(e), dy = p.y - last.y, dx = p.x - last.x;
      if (dy * dy + dx * dx < 0.25) return;
      var g = Math.max(+ui.gain.value, 0.05);
      addBump(p.y, p.x, -dy / g, -dx / g, +ui.brush.value);   // content follows the cursor: u(p) points back to where it came from
      last = p; schedule(false);
    });
    var end = function () { if (last) { last = null; schedule(true); } };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  }

  function bind() {
    [ui.cvV, ui.cvD, ui.cvS].forEach(bindDraw);
    Array.prototype.forEach.call(document.querySelectorAll('#tf-presets [data-preset]'), function (b) {
      b.addEventListener('click', function () { preset(b.getAttribute('data-preset')); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#tf-view [data-view]'), function (b) {
      b.addEventListener('click', function () {
        S.view = b.getAttribute('data-view'); S.base = S.view === 'grid' ? new Float32Array(S.H * S.W).fill(0.12) : S.img;
        Array.prototype.forEach.call(b.parentNode.children, function (x) { x.classList.toggle('is-active', x === b); });
        schedule(false);
      });
    });
    ui.gain.addEventListener('input', function () { schedule(true); });
    ui.steps.addEventListener('input', function () { schedule(true); });
    ui.brush.addEventListener('input', function () { ui.brushVal.textContent = '= ' + ui.brush.value + ' px'; });
    ui.grid.addEventListener('change', function () { schedule(false); });
    Array.prototype.forEach.call(document.querySelectorAll('#tf-lens [data-lens]'), function (b) {
      b.addEventListener('click', function () {
        S.lens = b.getAttribute('data-lens');
        Array.prototype.forEach.call(b.parentNode.children, function (x) { x.classList.toggle('is-active', x === b); });
        var dig = S.lens === 'digital';
        ui.lensCap.textContent = dig ? 'digital-diffeomorphism check (smallest of the four one-sided |J|)' : 'central difference';
        ui.legendMissed.hidden = !dig; ui.missedRow.hidden = !dig;
        schedule(false);
      });
    });
    bindInspect(ui.cvJD, 'disp'); bindInspect(ui.cvJS, 'svf');
    ui.missed.addEventListener('change', function () { schedule(false); });
  }

  function init() {
    status.set('Loading image…', 0.3);
    fetch(SAMPLES + '/manifest.json').then(function (r) { return r.json(); }).then(function (man) {
      S.H = man.size[0]; S.W = man.size[1];
      return K.loadImageData(SAMPLES + '/' + man.samples[0].img);
    }).then(function (im) {
      var n = S.H * S.W; S.img = new Float32Array(n);
      for (var i = 0; i < n; i++) S.img[i] = im.data[4 * i] / 255;
      S.base = S.img; S.gridImg = R.makeGrid(S.H, S.W, 8);
      bind(); preset('push');
      status.set('Ready · drag on any image · everything runs in your browser', 1, true);
    }).catch(function (e) { console.error(e); status.error('Could not load the image: ' + e.message); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
