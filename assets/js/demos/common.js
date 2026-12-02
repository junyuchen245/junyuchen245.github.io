/* Shared helpers for the in-browser demos (/demos/). Exposes window.DemoKit. */
(function () {
  'use strict';
  var ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';

  function initOrt() {
    if (typeof ort === 'undefined') return false;
    ort.env.wasm.wasmPaths = ORT_CDN;
    ort.env.wasm.numThreads = (self.crossOriginIsolated && navigator.hardwareConcurrency > 1) ? Math.min(4, navigator.hardwareConcurrency) : 1;
    return true;
  }

  /* Status bar: {el, text, fill} elements; returns {set(text, frac, done), error(text)} */
  function statusBar(el, textEl, fillEl) {
    return {
      set: function (text, frac, done) {
        textEl.textContent = text;
        if (typeof frac === 'number') fillEl.style.width = Math.round(frac * 100) + '%';
        el.classList.toggle('is-done', !!done); el.classList.remove('is-error');
      },
      error: function (text) { textEl.textContent = text; el.classList.add('is-error'); el.classList.remove('is-done'); }
    };
  }

  function fetchWithProgress(url, onProgress) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      var total = +res.headers.get('Content-Length') || 0;
      if (!res.body || !total) return res.arrayBuffer().then(function (b) { return new Uint8Array(b); });
      var reader = res.body.getReader(), chunks = [], got = 0;
      return (function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(got), off = 0;
            chunks.forEach(function (c) { out.set(c, off); off += c.length; });
            return out;
          }
          chunks.push(r.value); got += r.value.length; if (onProgress) onProgress(got / total);
          return pump();
        });
      })();
    });
  }

  function loadImageData(url) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = function () {
        var c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        var ctx = c.getContext('2d'); ctx.drawImage(im, 0, 0);
        resolve(ctx.getImageData(0, 0, im.width, im.height));
      };
      im.onerror = function () { reject(new Error('Could not load ' + url)); };
      im.src = url;
    });
  }

  function paint(canvas, rgb) {
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(canvas.width, canvas.height), d = img.data, n = canvas.width * canvas.height;
    for (var i = 0; i < n; i++) { d[i * 4] = rgb[i * 3]; d[i * 4 + 1] = rgb[i * 3 + 1]; d[i * 4 + 2] = rgb[i * 3 + 2]; d[i * 4 + 3] = 255; }
    ctx.putImageData(img, 0, 0);
  }

  function grayRGB(g, scale) {
    var n = g.length, o = new Float32Array(n * 3), s = scale || 1;
    for (var i = 0; i < n; i++) { var v = Math.max(0, Math.min(1, g[i] * s)) * 255; o[i * 3] = o[i * 3 + 1] = o[i * 3 + 2] = v; }
    return o;
  }

  var VIRIDIS = [[68,1,84],[71,24,106],[72,40,120],[69,55,129],[64,70,136],[58,84,140],[52,97,141],[46,109,142],[41,121,142],[36,133,142],[32,144,141],[30,156,137],[34,168,132],[47,180,124],[68,191,112],[94,201,98],[122,209,81],[155,217,60],[189,223,38],[223,227,24],[253,231,37]];
  function lut(table, t) {
    t = Math.max(0, Math.min(1, t)) * (table.length - 1);
    var i = Math.floor(t), f = t - i, a = table[i], b = table[Math.min(i + 1, table.length - 1)];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  /* Small seeded RNG (mulberry32) and samplers */
  function rng(seed) {
    var a = seed >>> 0;
    var next = function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    var gauss = function () { var u = 0, v = 0; while (u === 0) u = next(); while (v === 0) v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    var poisson = function (lam) {
      if (lam <= 0) return 0;
      if (lam < 30) { var L = Math.exp(-lam), k = 0, p = 1; do { k++; p *= next(); } while (p > L); return k - 1; }
      return Math.max(0, Math.round(lam + Math.sqrt(lam) * gauss()));
    };
    return { next: next, gauss: gauss, poisson: poisson };
  }

  /* torch.quantile-compatible (linear interpolation) */
  function quantile(arr, q) {
    var s = Float32Array.from(arr).sort(), pos = q * (s.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  window.DemoKit = { initOrt: initOrt, statusBar: statusBar, fetchWithProgress: fetchWithProgress, loadImageData: loadImageData,
                     paint: paint, grayRGB: grayRGB, VIRIDIS: VIRIDIS, lut: lut, rng: rng, quantile: quantile };
})();
