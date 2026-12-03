/* Registration helpers shared by the registration demos (/demos/). Exposes window.RegKit.
 * Fields are Float32Array [2, H, W] in pixels: channel 0 along rows (y), channel 1 along columns (x),
 * with the MIR convention warped(y, x) = src(y + u0, x + u1) (bilinear, zero padding, like SpatialTransformer). */
(function () {
  'use strict';

  function warpBilinear(src, flow, H, W) {
    var out = new Float32Array(H * W), n = H * W;
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var i = y * W + x, sy = y + flow[i], sx = x + flow[n + i];
      var y0 = Math.floor(sy), x0 = Math.floor(sx), fy = sy - y0, fx = sx - x0, v = 0;
      for (var dy = 0; dy < 2; dy++) for (var dx = 0; dx < 2; dx++) {
        var yy = y0 + dy, xx = x0 + dx;
        if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
        v += src[yy * W + xx] * (dy ? fy : 1 - fy) * (dx ? fx : 1 - fx);
      }
      out[i] = v;
    }
    return out;
  }

  function warpNearest(src, flow, H, W) {
    var out = new Uint8Array(H * W), n = H * W;
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var i = y * W + x, yy = Math.round(y + flow[i]), xx = Math.round(x + flow[n + i]);
      out[i] = (yy < 0 || yy >= H || xx < 0 || xx >= W) ? 0 : src[yy * W + xx];
    }
    return out;
  }

  /* Vector-field warp: field(x + flow(x)), both channels (used for composition and scaling and squaring). */
  function warpField(field, flow, H, W) {
    var n = H * W, out = new Float32Array(2 * n);
    out.set(warpBilinear(field.subarray(0, n), flow, H, W), 0);
    out.set(warpBilinear(field.subarray(n, 2 * n), flow, H, W), n);
    return out;
  }

  /* u o v displacement composition: (id + u) after (id + v) = v + u(x + v(x)). */
  function compose(u, v, H, W) {
    var w = warpField(u, v, H, W);
    for (var i = 0; i < w.length; i++) w[i] += v[i];
    return w;
  }

  /* exp(v) by scaling and squaring with nsteps (MIR VecInt): u = v / 2^n; repeat n: u = u + u(x + u(x)). */
  function expSVF(v, H, W, nsteps) {
    var s = 1 / Math.pow(2, nsteps), u = new Float32Array(v.length);
    for (var i = 0; i < v.length; i++) u[i] = v[i] * s;
    for (var k = 0; k < nsteps; k++) {
      var w = warpField(u, u, H, W);
      for (var j = 0; j < u.length; j++) u[j] += w[j];
    }
    return u;
  }

  /* Forward-difference |J| on (H-1)x(W-1), padded to HxW. Returns {det, foldPct}. */
  function jacobian(flow, H, W) {
    var det = new Float32Array(H * W), n = H * W, folds = 0, count = 0;
    for (var y = 0; y < H - 1; y++) for (var x = 0; x < W - 1; x++) {
      var i = y * W + x;
      var j11 = flow[i + W] - flow[i] + 1, j12 = flow[i + 1] - flow[i];
      var j21 = flow[n + i + W] - flow[n + i], j22 = flow[n + i + 1] - flow[n + i] + 1;
      var d = j11 * j22 - j12 * j21; det[i] = d; count++; if (d <= 0) folds++;
    }
    for (var yy = 0; yy < H; yy++) det[yy * W + W - 1] = det[yy * W + W - 2];
    for (var xx = 0; xx < W; xx++) det[(H - 1) * W + xx] = det[(H - 2) * W + xx];
    return { det: det, foldPct: 100 * folds / count };
  }

  /* Central-difference |J| and the 2D digital-diffeomorphism check (Liu, Chen et al., IJCV 2024): a pixel is
   * digitally diffeomorphic only if all four one-sided stencils (+y+x, +y-x, -y+x, -y-x) give |J| > 0.
   * Interior pixels only. Returns {central, minOneSided, foldCentral, foldDigital, missed} (percent of interior). */
  function jacobianStencils(flow, H, W) {
    var n = H * W, central = new Float32Array(n), minOne = new Float32Array(n), cC = 0, cD = 0, cM = 0, cnt = 0;
    function d(c, i, axis, dir) {          // derivative of the deformation (id + flow) component c along axis
      var step = axis === 0 ? W : 1, base = flow[c * n + i];
      var id = (c === axis) ? 1 : 0;
      if (dir > 0) return flow[c * n + i + step] - base + id;
      if (dir < 0) return base - flow[c * n + i - step] + id;
      return (flow[c * n + i + step] - flow[c * n + i - step]) / 2 + id;
    }
    for (var y = 1; y < H - 1; y++) for (var x = 1; x < W - 1; x++) {
      var i = y * W + x; cnt++;
      var jc = d(0, i, 0, 0) * d(1, i, 1, 0) - d(0, i, 1, 0) * d(1, i, 0, 0);
      var m = Infinity;
      for (var sy = -1; sy <= 1; sy += 2) for (var sx = -1; sx <= 1; sx += 2) {
        var j = d(0, i, 0, sy) * d(1, i, 1, sx) - d(0, i, 1, sx) * d(1, i, 0, sy);
        if (j < m) m = j;
      }
      central[i] = jc; minOne[i] = m;
      if (jc <= 0) cC++;
      if (m <= 0) { cD++; if (jc > 0) cM++; }
    }
    return { central: central, minOneSided: minOne, foldCentral: 100 * cC / cnt, foldDigital: 100 * cD / cnt, missed: 100 * cM / cnt };
  }

  /* All finite-difference |J| at one interior pixel (y, x): central and the four one-sided stencils keyed by
   * (sy, sx) in {+1, -1}^2, i.e. the triangles (p, p + sx * x-step, p + sy * y-step). */
  function pixelStencils(flow, H, W, y, x) {
    var n = H * W, i = y * W + x;
    function d(c, axis, dir) {
      var step = axis === 0 ? W : 1, base = flow[c * n + i], id = (c === axis) ? 1 : 0;
      if (dir > 0) return flow[c * n + i + step] - base + id;
      if (dir < 0) return base - flow[c * n + i - step] + id;
      return (flow[c * n + i + step] - flow[c * n + i - step]) / 2 + id;
    }
    var out = { central: d(0, 0, 0) * d(1, 1, 0) - d(0, 1, 0) * d(1, 0, 0), oneSided: [] };
    [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(function (s) {
      out.oneSided.push({ sy: s[0], sx: s[1], J: d(0, 0, s[0]) * d(1, 1, s[1]) - d(0, 1, s[1]) * d(1, 0, s[0]) });
    });
    return out;
  }

  /* Mean Dice over the labels present in b (0 = background, ignored). */
  function dice(a, b) {
    var sumA = {}, sumB = {}, inter = {}, l;
    for (var i = 0; i < a.length; i++) {
      if (b[i]) { sumB[b[i]] = (sumB[b[i]] || 0) + 1; }
      if (a[i]) { sumA[a[i]] = (sumA[a[i]] || 0) + 1; if (a[i] === b[i]) inter[a[i]] = (inter[a[i]] || 0) + 1; }
    }
    var vals = [];
    for (l in sumB) { var den = (sumA[l] || 0) + sumB[l]; if (den > 0) vals.push(2 * (inter[l] || 0) / den); }
    return vals.length ? vals.reduce(function (s, v) { return s + v; }, 0) / vals.length : NaN;
  }

  function makeGrid(H, W, spacing) {
    var g = new Float32Array(H * W);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (y % spacing === 0 || x % spacing === 0) g[y * W + x] = 1;
    return g;
  }

  /* |J| colour: log2 scale, 0.5 blue, 1 white, 2 red; <= 0 dark magenta. */
  function diverging(j) {
    if (j <= 0) return [120, 0, 120];
    var t = Math.max(-1, Math.min(1, Math.log(j) / Math.LN2));
    if (t < 0) { t = -t; return [255 - t * (255 - 33), 255 - t * (255 - 102), 255 - t * (255 - 172)]; }
    return [255 - t * (255 - 178), 255 - t * (255 - 24), 255 - t * (255 - 43)];
  }
  function hot(t) { t = Math.max(0, Math.min(1, t)); return [Math.min(255, t * 3 * 255), Math.min(255, Math.max(0, t * 3 - 1) * 255), Math.min(255, Math.max(0, t * 3 - 2) * 255)]; }

  /* Overlay a (warped) grid in cyan onto an rgb buffer. */
  function overlayGrid(rgb, grid) {
    for (var i = 0; i < grid.length; i++) {
      var g = grid[i];
      if (g > 0.15) { var a = Math.min(1, g); rgb[i * 3] *= (1 - a); rgb[i * 3 + 1] = rgb[i * 3 + 1] * (1 - a) + 200 * a; rgb[i * 3 + 2] = rgb[i * 3 + 2] * (1 - a) + 255 * a; }
    }
    return rgb;
  }

  window.RegKit = { warpBilinear: warpBilinear, warpNearest: warpNearest, warpField: warpField, compose: compose, expSVF: expSVF,
                    jacobian: jacobian, jacobianStencils: jacobianStencils, pixelStencils: pixelStencils, dice: dice, makeGrid: makeGrid,
                    diverging: diverging, hot: hot, overlayGrid: overlayGrid };
})();
