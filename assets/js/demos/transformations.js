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
    dfold: $('tf-s-dfold'), dinv: $('tf-s-dinv'), sfold: $('tf-s-sfold'), sinv: $('tf-s-sinv')
  };
  var status = K.statusBar($('tf-status'), $('tf-status-text'), $('tf-progress'));
  var S = { H: 192, W: 160, img: null, base: null, gridImg: null, v: null, view: 'image', queued: false, inverse: true };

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
    var H = S.H, W = S.W, n = H * W, rgb = new Float32Array(3 * n), showMissed = ui.missed.checked;
    for (var i = 0; i < n; i++) {
      var y = (i / W) | 0, x = i % W, c;
      if (y === 0 || x === 0 || y === H - 1 || x === W - 1) c = [255, 255, 255];
      else if (st.central[i] <= 0) c = [120, 0, 120];
      else if (showMissed && st.minOneSided[i] <= 0) c = [255, 220, 0];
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
  function fmtFold(st) { return st.foldCentral.toFixed(2) + ' % / ' + st.foldDigital.toFixed(2) + ' %'; }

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
