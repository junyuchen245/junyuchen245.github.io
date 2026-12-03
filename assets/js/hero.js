/* Home page header: a faint registration grid that deforms slowly behind the title.
   The displacement is a sum of a few wide Gaussian bumps drifting on Lissajous paths
   (plus a gentle magnifying bump under the pointer), kept small enough that the grid
   never folds. Static for prefers-reduced-motion; paused while off-screen or hidden. */
(function () {
  var header = document.querySelector('.home__header');
  var canvas = header && header.querySelector('.home__hero-canvas');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d');
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var SPACING = 26, STEP = 9;
  var W = 0, H = 0, dpr = 1, color = '#002d72', dark = false;
  var bumps = [
    { ax: 0.32, ay: 0.38, fx: 0.031, fy: 0.047, px: 0.0, py: 1.3, s: 0.22, a: 0.50, th: 0.6 },
    { ax: 0.28, ay: 0.30, fx: 0.043, fy: 0.029, px: 2.1, py: 0.4, s: 0.18, a: 0.42, th: 2.4 },
    { ax: 0.36, ay: 0.34, fx: 0.023, fy: 0.037, px: 4.0, py: 2.6, s: 0.26, a: 0.46, th: 4.1 },
    { ax: 0.22, ay: 0.40, fx: 0.053, fy: 0.019, px: 1.2, py: 5.0, s: 0.16, a: 0.36, th: 5.3 }
  ];
  var pointer = { x: 0, y: 0, tx: 0, ty: 0, amp: 0, target: 0 };

  function readTheme() {
    dark = root.getAttribute('data-theme') === 'dark';
    var c = getComputedStyle(root).getPropertyValue('--accent').trim();
    color = c || (dark ? '#8ab4f8' : '#002d72');
  }

  function resize() {
    var r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // displacement (in CSS px) at (x, y) and time t (seconds)
  function field(x, y, t, out) {
    var ux = 0, uy = 0, L = Math.min(W, 520);
    for (var i = 0; i < bumps.length; i++) {
      var b = bumps[i];
      var cx = W * (0.62 + b.ax * Math.sin(b.fx * t * 6.283 + b.px));
      var cy = H * (0.5 + b.ay * Math.sin(b.fy * t * 6.283 + b.py));
      var sg = b.s * L, dx = x - cx, dy = y - cy;
      var g = Math.exp(-(dx * dx + dy * dy) / (2 * sg * sg));
      var th = b.th + 0.35 * t * (i % 2 ? 0.09 : -0.07);
      var amp = b.a * SPACING * g;
      ux += amp * Math.cos(th); uy += amp * Math.sin(th);
    }
    if (pointer.amp > 0.01) {
      var px = x - pointer.x, py = y - pointer.y, ps = 70;
      var gp = Math.exp(-(px * px + py * py) / (2 * ps * ps)) * pointer.amp * 0.22;
      ux += px * gp; uy += py * gp;
    }
    out[0] = ux; out[1] = uy;
  }

  var u = [0, 0];
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.globalAlpha = dark ? 0.42 : 0.30;
    var x0 = (W % SPACING) / 2, y0 = (H % SPACING) / 2, x, y;
    ctx.beginPath();
    for (x = x0 - SPACING; x <= W + SPACING; x += SPACING) {          // vertical lines
      for (y = -SPACING; y <= H + SPACING; y += STEP) {
        field(x, y, t, u);
        if (y === -SPACING) ctx.moveTo(x + u[0], y + u[1]); else ctx.lineTo(x + u[0], y + u[1]);
      }
    }
    for (y = y0 - SPACING; y <= H + SPACING; y += SPACING) {          // horizontal lines
      for (x = -SPACING; x <= W + SPACING; x += STEP) {
        field(x, y, t, u);
        if (x === -SPACING) ctx.moveTo(x + u[0], y + u[1]); else ctx.lineTo(x + u[0], y + u[1]);
      }
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  readTheme(); resize();
  var T0 = 8;                                                       // start mid-motion
  if (reduce) { draw(T0); }

  var running = false, visible = true, last = 0, t = T0, rafId = 0;
  function frame(now) {
    rafId = 0;
    if (!running) return;
    if (now - last >= 33) {                                          // ~30 fps is plenty
      var dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now; t += dt;
      pointer.x += (pointer.tx - pointer.x) * 0.15; pointer.y += (pointer.ty - pointer.y) * 0.15;
      pointer.amp += (pointer.target - pointer.amp) * 0.06;
      draw(t);
    }
    rafId = requestAnimationFrame(frame);
  }
  function update() {
    var should = !reduce && visible && !document.hidden;
    if (should && !running) { running = true; last = 0; if (!rafId) rafId = requestAnimationFrame(frame); }
    else if (!should) running = false;
  }

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (es) { visible = es[0].isIntersecting; update(); }).observe(header);
  }
  document.addEventListener('visibilitychange', update);

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { resize(); if (!running) draw(t); }, 120);
  });

  new MutationObserver(function () { readTheme(); if (!running) draw(t); })
    .observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  if (!reduce) {
    header.addEventListener('pointermove', function (e) {
      var r = canvas.getBoundingClientRect();
      pointer.tx = e.clientX - r.left; pointer.ty = e.clientY - r.top;
      if (pointer.target === 0) { pointer.x = pointer.tx; pointer.y = pointer.ty; }
      pointer.target = 1;
    });
    header.addEventListener('pointerleave', function () { pointer.target = 0; });
  }

  update();
})();
