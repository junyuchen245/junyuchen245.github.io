/* SimKit: image similarity measures for multi-modal registration, ported from MIR (github.com/junyuchen245/MIR,
   MIR/image_similarity) so that the numbers match the PyTorch losses (checked by a parity test against MIR):
     mse, nccLocal (= MIR NCC_vxm: squared local NCC, 9x9 window), nccGlobal (Pearson, not squared),
     mi (= MIR MutualInformation: Gaussian Parzen window, 32 bins), mattes (= MIR MattesMutualInformation:
     cubic B-spline / linear Parzen windows), cr (= MIR CorrRatio: Gaussian Parzen window, symmetric),
     mind (2D analogue of MIR MIND_loss: MIND-SSC descriptors, radius 2, dilation 2, L2).
   Every function returns a LOSS (lower is better), exactly like the MIR modules. Images are Float32Array in [0, 1],
   row-major [h, w]. Also: affine resampling and 2x downsampling helpers. Works in pages, workers and Node. */
(function (root) {
  'use strict';

  function mse(a, b) {
    let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
    return s / a.length;
  }

  function nccGlobal(a, b) {
    const n = a.length; let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n; let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return -sab / Math.sqrt(saa * sbb + 1e-12);
  }

  // box sums with zero padding (as F.conv2d with a ones filter and padding win//2)
  function boxSum(x, h, w, r) {
    const W1 = w + 1, I = new Float64Array((h + 1) * W1);
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let xx = 0; xx < w; xx++) { row += x[y * w + xx]; I[(y + 1) * W1 + xx + 1] = I[y * W1 + xx + 1] + row; }
    }
    const out = new Float64Array(h * w);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let xx = 0; xx < w; xx++) {
        const x0 = Math.max(0, xx - r), x1 = Math.min(w, xx + r + 1);
        out[y * w + xx] = I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0];
      }
    }
    return out;
  }

  function nccLocal(a, b, h, w, win, mask) {
    win = win || 9; const r = win >> 1, ws = win * win, n = a.length;
    const a2 = new Float64Array(n), b2 = new Float64Array(n), ab = new Float64Array(n);
    for (let i = 0; i < n; i++) { a2[i] = a[i] * a[i]; b2[i] = b[i] * b[i]; ab[i] = a[i] * b[i]; }
    const Is = boxSum(a, h, w, r), Js = boxSum(b, h, w, r), I2 = boxSum(a2, h, w, r), J2 = boxSum(b2, h, w, r), IJ = boxSum(ab, h, w, r);
    let s = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      const uI = Is[i] / ws, uJ = Js[i] / ws;
      const cross = IJ[i] - uJ * Is[i] - uI * Js[i] + uI * uJ * ws;
      const Iv = I2[i] - 2 * uI * Is[i] + uI * uI * ws, Jv = J2[i] - 2 * uJ * Js[i] + uJ * uJ * ws;
      s += cross * cross / (Iv * Jv + 1e-5); cnt++;
    }
    return -s / Math.max(1, cnt);
  }

  // Parzen weights with a kernel of limited support (in bins); returns {lo: Int16Array, w: Float32Array(n*K)}
  function parzen(x, bins, K, kern, normalise, clampLo, clampHi) {
    const n = x.length, w = new Float32Array(n * K), lo = new Int16Array(n), sp = 1 / (bins - 1);
    const half = (K - 1) >> 1;
    for (let i = 0; i < n; i++) {
      let v = x[i]; if (clampLo !== undefined) v = Math.min(clampHi, Math.max(clampLo, v));
      const u = v / sp, c = Math.round(u); let l = c - half; lo[i] = l; let s = 0;
      for (let k = 0; k < K; k++) {
        const b = l + k; let val = 0;
        if (b >= 0 && b < bins) val = kern(u - b);
        w[i * K + k] = val; s += val;
      }
      if (normalise && s > 0) for (let k = 0; k < K; k++) w[i * K + k] /= s;
    }
    return { lo, w, K };
  }

  function jointHist(A, B, bins, n) {
    const P = new Float64Array(bins * bins), pa = new Float64Array(bins), pb = new Float64Array(bins);
    for (let i = 0; i < n; i++) {
      const la = A.lo[i], lb = B.lo[i];
      for (let p = 0; p < A.K; p++) {
        const wa = A.w[i * A.K + p]; if (wa === 0) continue; const ia = la + p; pa[ia] += wa;
        const row = ia * bins;
        for (let q = 0; q < B.K; q++) { const wb = B.w[i * B.K + q]; if (wb !== 0) P[row + lb + q] += wa * wb; }
      }
      for (let q = 0; q < B.K; q++) { const wb = B.w[i * B.K + q]; if (wb !== 0) pb[lb + q] += wb; }
    }
    return { P, pa, pb };
  }

  function mi(a, b, bins) {
    bins = bins || 32; const n = a.length;
    const kern = (d) => Math.exp(-0.5 * d * d);                       // sigma = 1 bin, preterm = 1 / (2 sigma^2)
    const A = parzen(a, bins, 15, kern, true, 0, 1), B = parzen(b, bins, 15, kern, true, 0, 1);
    const { P, pa, pb } = jointHist(A, B, bins, n); let s = 0;
    for (let i = 0; i < bins; i++) for (let j = 0; j < bins; j++) {
      const pab = P[i * bins + j] / n, papb = (pa[i] / n) * (pb[j] / n) + 1e-6;
      s += pab * Math.log(pab / papb + 1e-6);
    }
    return -s;
  }

  function mattes(a, b, bins) {
    bins = bins || 32; const n = a.length, eps = 1e-6;
    const bs = (d) => { const u = Math.abs(d); return u < 1 ? (4 - 6 * u * u + 3 * u * u * u) / 6 : (u < 2 ? Math.pow(2 - u, 3) / 6 : 0); };
    const lin = (d) => Math.max(0, 1 - Math.abs(d));
    const A = parzen(a, bins, 5, bs, false, 0, 1), B = parzen(b, bins, 3, lin, false, 0, 1);
    const { P, pa, pb } = jointHist(A, B, bins, n); let s = 0;
    for (let i = 0; i < bins; i++) for (let j = 0; j < bins; j++) {
      const pxy = P[i * bins + j] / (n + eps), pxpy = (pa[i] / n) * (pb[j] / n) + eps;
      s += pxy * Math.log((pxy + eps) / pxpy);
    }
    return -s;
  }

  // eta^2(X | Y): variance of X explained by the (Parzen-)binned intensities of Y, as MIR CorrRatio.correlation_ratio
  function crOneWay(X, Y, bins) {
    const n = X.length, kern = (d) => Math.exp(-d * d);              // exp(-diff^2 / sigma^2), sigma = 1 bin
    const B = parzen(Y, bins, 13, kern, false);                        // MIR does not clamp here
    const cnt = new Float64Array(bins), sx = new Float64Array(bins); let mean = 0;
    for (let i = 0; i < n; i++) {
      const x = X[i]; mean += x; const l = B.lo[i];
      for (let k = 0; k < B.K; k++) { const wv = B.w[i * B.K + k]; if (wv !== 0) { cnt[l + k] += wv; sx[l + k] += wv * x; } }
    }
    mean /= n; let between = 0, tot = 0, v = 0;
    for (let b = 0; b < bins; b++) { const mb = sx[b] / (cnt[b] + 1e-5); between += cnt[b] * (mb - mean) * (mb - mean); tot += cnt[b]; }
    between /= (tot + 1e-5);
    for (let i = 0; i < n; i++) { const d = X[i] - mean; v += d * d; } v /= (n - 1);   // torch.var is unbiased
    return between / (v + 1e-5) / 3;
  }
  function cr(a, b, bins) { bins = bins || 32; return -(crOneWay(a, b, bins) + crOneWay(b, a, bins)) / 2; }

  // 2D MIND-SSC: 4-neighbourhood {(0,1),(1,0),(1,2),(2,1)} around (1,1), pairs at squared distance 2 (4 channels)
  const MIND_PAIRS = [[[1, 0], [0, 1]], [[1, 2], [0, 1]], [[2, 1], [1, 0]], [[2, 1], [1, 2]]];
  function mindDescriptor(img, h, w, radius, dil) {
    radius = radius === undefined ? 2 : radius; dil = dil === undefined ? 2 : dil;
    const n = h * w, C = MIND_PAIRS.length, ssd = new Float64Array(C * n), k = 2 * radius + 1;
    const at = (y, x) => img[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    const d2 = new Float64Array(n);
    for (let c = 0; c < C; c++) {
      const [p, q] = MIND_PAIRS[c];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = at(y + dil * (p[0] - 1), x + dil * (p[1] - 1)) - at(y + dil * (q[0] - 1), x + dil * (q[1] - 1));
        d2[y * w + x] = v * v;
      }
      // replication-padded box mean (avg_pool with stride 1 after ReplicationPad(radius))
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let s = 0;
        for (let dy = -radius; dy <= radius; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -radius; dx <= radius; dx++) s += d2[yy * w + Math.min(w - 1, Math.max(0, x + dx))];
        }
        ssd[c * n + y * w + x] = s / (k * k);
      }
    }
    const varr = new Float64Array(n); let vmean = 0;
    for (let i = 0; i < n; i++) {
      let mn = Infinity; for (let c = 0; c < C; c++) mn = Math.min(mn, ssd[c * n + i]);
      let s = 0; for (let c = 0; c < C; c++) { ssd[c * n + i] -= mn; s += ssd[c * n + i]; }
      varr[i] = s / C; vmean += varr[i];
    }
    vmean /= n; const lo = vmean * 0.001, hi = vmean * 1000;
    const out = new Float32Array(C * n);
    for (let i = 0; i < n; i++) {
      const vv = Math.min(hi, Math.max(lo, varr[i]));
      for (let c = 0; c < C; c++) out[c * n + i] = Math.exp(-ssd[c * n + i] / vv);
    }
    return out;
  }
  function mind(a, b, h, w, descA, mask) {
    const da = descA || mindDescriptor(a, h, w), db = mindDescriptor(b, h, w), n = h * w, C = da.length / n;
    let s = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      for (let c = 0; c < C; c++) { const d = da[c * n + i] - db[c * n + i]; s += d * d; }
      cnt += C;
    }
    return s / Math.max(1, cnt);
  }


  // ---- local (patch-based) versions, as MIR localMutualInformation (2D) and LocalCorrRatio (2D transcription) ----
  function padCentered(x, h, w, p) {      // zero-pad to multiples of p, padding split as (r // 2, r - r // 2)
    const hr = ((-h % p) + p) % p, wr = ((-w % p) + p) % p, H = h + hr, W = w + wr, top = hr >> 1, left = wr >> 1;
    const o = new Float32Array(H * W);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) o[(y + top) * W + xx + left] = x[y * w + xx];
    return { img: o, H, W, top, left };
  }
  function roll(x, h, w, s) {             // torch.roll(x, shifts=(-s, -s)): out[i, j] = x[(i + s) % h, (j + s) % w]
    const o = new Float32Array(h * w);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) o[y * w + xx] = x[((y + s) % h) * w + ((xx + s) % w)];
    return o;
  }
  function patchList(P, p) {               // pixel indices of each p x p patch (row-major patch order)
    const out = [];
    for (let py = 0; py < P.H / p; py++) for (let px = 0; px < P.W / p; px++) {
      const idx = new Int32Array(p * p); let k = 0;
      for (let y = 0; y < p; y++) for (let x = 0; x < p; x++) idx[k++] = (py * p + y) * P.W + px * p + x;
      out.push(idx);
    }
    return out;
  }
  function miLocal(a, b, h, w, p, maskFrac) {
    p = p || 5; const A = padCentered(a, h, w, p), B = padCentered(b, h, w, p), bins = 32, n = p * p;
    const kern = (d) => Math.exp(-0.5 * d * d);
    let s = 0, cnt = 0;
    for (const idx of patchList(A, p)) {
      if (maskFrac && maskFrac(idx, A) < 0.5) continue;
      const xa = gather(A.img, idx), xb = gather(B.img, idx);
      const Wa = parzen(xa, bins, 15, kern, true, 0, 1), Wb = parzen(xb, bins, 15, kern, true, 0, 1);
      const { P: J, pa, pb } = jointHist(Wa, Wb, bins, n); let m = 0;
      for (let i = 0; i < bins; i++) { if (pa[i] === 0) continue; for (let j = 0; j < bins; j++) {
        const pab = J[i * bins + j] / n; if (pab === 0) continue;
        m += pab * Math.log(pab / ((pa[i] / n) * (pb[j] / n) + 1e-6) + 1e-6); } }
      s += m; cnt++;
    }
    return -s / Math.max(1, cnt);
  }
  function crPatchMean(X, Y, h, w, win, maskFrac) {   // mean over patches of eta^2(X | Y) / 3
    const A = padCentered(X, h, w, win), B = padCentered(Y, h, w, win), bins = 32, kern = (d) => Math.exp(-d * d);
    let s = 0, cnt = 0; const cntB = new Float64Array(bins), sx = new Float64Array(bins);
    for (const idx of patchList(A, win)) {
      if (maskFrac && maskFrac(idx, A) < 0.5) continue;
      const x = gather(A.img, idx), y = gather(B.img, idx), n = x.length, Wy = parzen(y, bins, 13, kern, false);
      cntB.fill(0); sx.fill(0); let mean = 0;
      for (let i = 0; i < n; i++) { mean += x[i]; const l = Wy.lo[i];
        for (let k = 0; k < Wy.K; k++) { const wv = Wy.w[i * Wy.K + k]; if (wv !== 0) { cntB[l + k] += wv; sx[l + k] += wv * x[i]; } } }
      mean /= n; let between = 0, tot = 0, v = 0;
      for (let q = 0; q < bins; q++) { const mb = sx[q] / (cntB[q] + 1e-5); between += cntB[q] * (mb - mean) * (mb - mean); tot += cntB[q]; }
      between /= tot; for (let i = 0; i < n; i++) { const d = x[i] - mean; v += d * d; } v /= (n - 1);
      s += between / (v + 1e-5) / 3; cnt++;
    }
    return s / Math.max(1, cnt);
  }
  function crLocal(a, b, h, w, win, maskImg) {
    win = win || 9; const sh = win >> 1;
    const mf = maskImg ? ((M) => (idx, P) => { let c = 0; for (const i of idx) c += M[i]; return c / idx.length; }) : null;
    const m0 = maskImg ? padCentered(maskImg, h, w, win).img : null, ar = roll(a, h, w, sh), br = roll(b, h, w, sh);
    const m1 = maskImg ? padCentered(roll(maskImg, h, w, sh), h, w, win).img : null;
    const c0 = crPatchMean(a, b, h, w, win, m0 && mf(m0)) + crPatchMean(b, a, h, w, win, m0 && mf(m0));
    const c1 = crPatchMean(ar, br, h, w, win, m1 && mf(m1)) + crPatchMean(br, ar, h, w, win, m1 && mf(m1));
    return -c0 / 4 - c1 / 4;
  }

  const METRICS = [
    { id: 'mse', name: 'MSE', fn: (a, b) => mse(a, b) },
    { id: 'ncc', name: 'NCC (global)', fn: (a, b) => nccGlobal(a, b) },
    { id: 'lncc', name: 'Local NCC²', fn: (a, b, h, w) => nccLocal(a, b, h, w, 9) },
    { id: 'mi', name: 'MI', fn: (a, b) => mi(a, b, 32) },
    { id: 'mattes', name: 'Mattes MI', fn: (a, b) => mattes(a, b, 32) },
    { id: 'mind', name: 'MIND-SSC', fn: (a, b, h, w, ctx) => mind(a, b, h, w, ctx && ctx.mindFixed) },
    { id: 'cr', name: 'Correlation ratio', fn: (a, b) => cr(a, b, 32) },
  ];

  // out(y) = src(T(y)), T(y) = s R (y - c) + c + t, pixel units (rows, cols); bilinear, zeros outside
  function warpAffine(src, h, w, p, out) {
    out = out || new Float32Array(h * w);
    const c0 = (h - 1) / 2, c1 = (w - 1) / 2, cs = Math.cos(p.rot || 0) * (p.scale || 1), sn = Math.sin(p.rot || 0) * (p.scale || 1);
    const t0 = p.ty || 0, t1 = p.tx || 0;
    for (let y = 0; y < h; y++) {
      const dy = y - c0;
      for (let x = 0; x < w; x++) {
        const dx = x - c1;
        const sy = cs * dy - sn * dx + c0 + t0, sx = sn * dy + cs * dx + c1 + t1;
        const y0 = Math.floor(sy), x0 = Math.floor(sx), fy = sy - y0, fx = sx - x0;
        let v = 0;
        if (y0 >= -1 && y0 < h && x0 >= -1 && x0 < w) {
          const g = (yy, xx) => (yy >= 0 && yy < h && xx >= 0 && xx < w) ? src[yy * w + xx] : 0;
          v = (1 - fy) * ((1 - fx) * g(y0, x0) + fx * g(y0, x0 + 1)) + fy * ((1 - fx) * g(y0 + 1, x0) + fx * g(y0 + 1, x0 + 1));
        }
        out[y * w + x] = v;
      }
    }
    return out;
  }

  function down2(src, h, w) {
    const H = h >> 1, W = w >> 1, out = new Float32Array(H * W);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
      out[y * W + x] = 0.25 * (src[2 * y * w + 2 * x] + src[2 * y * w + 2 * x + 1] + src[(2 * y + 1) * w + 2 * x] + src[(2 * y + 1) * w + 2 * x + 1]);
    return out;
  }

  // joint histogram (counts, hard binning) for display
  function histogram2d(a, b, bins) {
    const Hh = new Float32Array(bins * bins);
    for (let i = 0; i < a.length; i++) {
      const ia = Math.min(bins - 1, Math.max(0, Math.floor(a[i] * bins))), ib = Math.min(bins - 1, Math.max(0, Math.floor(b[i] * bins)));
      Hh[ia * bins + ib]++;
    }
    return Hh;
  }


  // ---------------------------------------------------------------------------------------------------------------
  // Affine transforms as {L: [a, b, c, d], t: [t0, t1]} acting on full-resolution pixel coordinates (row, col):
  // T(y) = L y + t. fromParams: rotation (deg) and isotropic scale about the image centre, then translation (px).
  function fromParams(p, h, w) {
    const r = (p.rot || 0) * Math.PI / 180, s = p.scale || 1, cs = Math.cos(r) * s, sn = Math.sin(r) * s;
    const c0 = (h - 1) / 2, c1 = (w - 1) / 2;
    const L = [cs, -sn, sn, cs];
    return { L, t: [c0 - (L[0] * c0 + L[1] * c1) + (p.ty || 0), c1 - (L[2] * c0 + L[3] * c1) + (p.tx || 0)] };
  }
  function compose(A, B) {        // (A o B)(y) = A(B(y))
    const [a, b, c, d] = A.L, [e, f, g, k] = B.L;
    return { L: [a * e + b * g, a * f + b * k, c * e + d * g, c * f + d * k],
             t: [a * B.t[0] + b * B.t[1] + A.t[0], c * B.t[0] + d * B.t[1] + A.t[1]] };
  }
  function invert(A) {
    const [a, b, c, d] = A.L, det = a * d - b * c, L = [d / det, -b / det, -c / det, a / det];
    return { L, t: [-(L[0] * A.t[0] + L[1] * A.t[1]), -(L[2] * A.t[0] + L[3] * A.t[1])] };
  }
  // warp an image stored at pyramid factor f (1 = full res) with a full-resolution transform: out(y) = src(T(y))
  function warpLevel(src, h, w, A, f, out) {
    out = out || new Float32Array(h * w); const o = (f - 1) / 2, [a, b, c, d] = A.L;
    for (let y = 0; y < h; y++) {
      const Y = f * y + o;
      for (let x = 0; x < w; x++) {
        const X = f * x + o;
        const sy = ((a * Y + b * X + A.t[0]) - o) / f, sx = ((c * Y + d * X + A.t[1]) - o) / f;
        const y0 = Math.floor(sy), x0 = Math.floor(sx), fy = sy - y0, fx = sx - x0; let v = 0;
        if (y0 >= -1 && y0 < h && x0 >= -1 && x0 < w) {
          const v00 = (y0 >= 0 && x0 >= 0) ? src[y0 * w + x0] : 0, v01 = (y0 >= 0 && x0 + 1 < w) ? src[y0 * w + x0 + 1] : 0;
          const v10 = (y0 + 1 < h && x0 >= 0) ? src[(y0 + 1) * w + x0] : 0, v11 = (y0 + 1 < h && x0 + 1 < w) ? src[(y0 + 1) * w + x0 + 1] : 0;
          v = (1 - fy) * ((1 - fx) * v00 + fx * v01) + fy * ((1 - fx) * v10 + fx * v11);
        }
        out[y * w + x] = v;
      }
    }
    return out;
  }
  // mean displacement error (px) of the residual transform R over the mask (full resolution, every 2nd pixel)
  function residualError(R, mask, h, w) {
    let s = 0, n = 0; const [a, b, c, d] = R.L;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      if (mask && mask[y * w + x] < 0.5) continue;
      const dy = a * y + b * x + R.t[0] - y, dx = c * y + d * x + R.t[1] - x; s += Math.hypot(dy, dx); n++;
    }
    return s / Math.max(1, n);
  }

  // Scorer: caches everything that depends only on the fixed image (at one pyramid level).
  function Scorer(fixed, h, w, opts) {
    opts = opts || {}; this.h = h; this.w = w; this.fixed = fixed; this.masked = !!opts.mask;
    this.mask = opts.mask || null; this._mind = null; this._idx = null;
    if (this.mask) {
      const idx = []; for (let i = 0; i < h * w; i++) if (this.mask[i]) idx.push(i);
      this._idx = Int32Array.from(idx); this._fixSub = gather(fixed, this._idx);
    }
  }
  function gather(x, idx) { const o = new Float32Array(idx.length); for (let i = 0; i < idx.length; i++) o[i] = x[idx[i]]; return o; }
  Scorer.prototype.score = function (id, mov) {
    const h = this.h, w = this.w, f = this.fixed;
    if (id === 'lncc') return nccLocal(f, mov, h, w, 9, this.mask);
    if (id === 'mind') { if (!this._mind) this._mind = mindDescriptor(f, h, w); return mind(f, mov, h, w, this._mind, this.mask); }
    if (id === 'lcr') return crLocal(f, mov, h, w, 9, this.mask ? Float32Array.from(this.mask) : null);
    if (id === 'lmi') {
      const mp = this.mask ? padCentered(Float32Array.from(this.mask), h, w, 5).img : null;
      return miLocal(f, mov, h, w, 5, mp ? (idx) => { let c = 0; for (const i of idx) c += mp[i]; return c / idx.length; } : null);
    }
    const a = this.masked ? this._fixSub : f, b = this.masked ? gather(mov, this._idx) : mov;
    switch (id) {
      case 'mse': return mse(a, b);
      case 'ncc': return nccGlobal(a, b);
      case 'mi': return mi(a, b, 32);
      case 'mattes': return mattes(a, b, 32);
      case 'cr': return cr(a, b, 32);
    }
    throw new Error('unknown metric ' + id);
  };

  // Pyramid: level 0 = full res (only used for display), levels 1 and 2 = 2x and 4x box-downsampled.
  function pyramid(img, h, w, levels) {
    const out = [{ img, h, w, f: 1 }]; let cur = img, ch = h, cw = w;
    for (let l = 1; l <= levels; l++) { cur = down2(cur, ch, cw); ch >>= 1; cw >>= 1; out.push({ img: cur, h: ch, w: cw, f: 1 << l }); }
    return out;
  }
  function downMask(m, h, w, levels) {   // fraction >= 0.5 after repeated 2x averaging
    let cur = m, ch = h, cw = w;
    for (let l = 0; l < levels; l++) { cur = down2(cur, ch, cw); ch >>= 1; cw >>= 1; }
    const o = new Uint8Array(cur.length); for (let i = 0; i < cur.length; i++) o[i] = cur[i] >= 0.5 ? 1 : 0; return o;
  }

  // Coordinate pattern search over (tx, ty, rot, scale) on a 2-level pyramid (4x then 2x), minimising one loss of
  // warp(moving, start o T(params)) against the fixed image. Step-wise so pages can animate it:
  //   const opt = new AffineSearch(ctx, metricId, start); while (!opt.done) opt.step();   // opt.params, opt.T
  // ctx = {h, w, fixPyr, movPyr, scorers: [null, Scorer@level1, Scorer@level2]}; start = full-res transform applied
  // to the moving image before the search (the misalignment); the result transform is start o T(params).
  function AffineSearch(ctx, id, start, opts) {
    opts = opts || {};
    this.ctx = ctx; this.id = id; this.refineId = opts.refineId || id;   // refineId: loss used at the finer level
    this.start = start; this.params = { tx: 0, ty: 0, rot: 0, scale: 1 };
    this.steps = { tx: 8, ty: 8, rot: 8, scale: 0.08 }; this.minStep = { tx: 0.25, ty: 0.25, rot: 0.25, scale: 0.0025 };
    this.level = 2; this.evals = 0; this.maxEvals = opts.maxEvals || 600; this.done = false; this.history = [];
    this.buf = null; this.cur = this._f(this.params);
  }
  AffineSearch.prototype.transform = function (p) { return compose(this.start, fromParams(p, this.ctx.h, this.ctx.w)); };
  AffineSearch.prototype._f = function (p) {
    const L = this.ctx.movPyr[this.level], sc = this.ctx.scorers[this.level];
    this.buf = warpLevel(L.img, L.h, L.w, this.transform(p), L.f, this.buf && this.buf.length === L.h * L.w ? this.buf : null);
    this.evals++; return sc.score(this.level === 1 ? this.refineId : this.id, this.buf);
  };
  AffineSearch.prototype.step = function () {
    if (this.done) return;
    let best = this.cur, bestP = null;
    for (const k of ['tx', 'ty', 'rot', 'scale']) {
      for (const sg of [1, -1]) {
        const p = Object.assign({}, this.params); p[k] += sg * this.steps[k];
        if (k === 'scale' && (p.scale < 0.7 || p.scale > 1.4)) continue;
        const v = this._f(p); if (v < best - 1e-12) { best = v; bestP = p; }
      }
    }
    if (bestP) { this.params = bestP; this.cur = best; }
    else {
      let small = true;
      for (const k in this.steps) { this.steps[k] /= 2; if (this.steps[k] >= this.minStep[k]) small = false; }
      if (small) {
        if (this.level === 2) {           // refine at half resolution with moderate steps
          this.level = 1; this.steps = { tx: 2, ty: 2, rot: 2, scale: 0.02 }; this.cur = this._f(this.params);
        } else this.done = true;
      }
    }
    if (this.evals >= this.maxEvals) this.done = true;
    this.history.push(Object.assign({ level: this.level, loss: this.cur }, this.params));
  };
  AffineSearch.prototype.result = function () { return this.transform(this.params); };

  const api = { mse, nccGlobal, nccLocal, mi, mattes, cr, crOneWay, mind, mindDescriptor, METRICS, warpAffine, down2, histogram2d,
                fromParams, compose, invert, warpLevel, residualError, Scorer, pyramid, downMask, AffineSearch, crLocal, miLocal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SimKit = api;
})(typeof self !== 'undefined' ? self : this);
