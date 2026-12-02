/* MIR model arena: two MIR registration models side by side. Requires common.js and regkit.js. */
(function () {
  'use strict';
  var root = document.getElementById('ardemo');
  if (!root || !window.DemoKit || !window.RegKit) return;
  var K = window.DemoKit, R = window.RegKit, ASSETS = root.getAttribute('data-assets'), SAMPLES = root.getAttribute('data-samples');
  var $ = function (id) { return document.getElementById(id); };
  var status = K.statusBar($('ar-status'), $('ar-status-text'), $('ar-progress'));
  var NAMES = { vfa: 'VFA', tm: 'TransMorph', vxm: 'VoxelMorph' }, TF = { disp: 'Displacement', svf: 'SVF' };
  var S = { H: 192, W: 160, imgs: [], segs: [], mov: 0, fix: 1, view: 'warped', index: null, sessions: {}, loading: {},
            sides: { A: { model: 'tm', tf: 'disp', res: null, busy: false, pending: false }, B: { model: 'tm', tf: 'svf', res: null, busy: false, pending: false } } };
  var cols = {};
  Array.prototype.forEach.call(document.querySelectorAll('.ar-col'), function (el) {
    var q = function (r) { return el.querySelector('[data-role="' + r + '"]'); };
    cols[el.getAttribute('data-side')] = { el: el, model: q('model'), tf: q('tf'), warp: q('warp'), jac: q('jac'), cap: q('cap'),
                                           dice: q('dice'), fold: q('fold'), time: q('time'), code: q('code'), note: q('note') };
  });

  /* ---------------------------------------------------------------- code panel */
  function code(model, tf) {
    var svf = tf === 'svf';
    if (model === 'vfa') return 'import MIR.models.configs_VFA as configs_VFA\nfrom MIR.models import VFA\n\ncfg = configs_VFA.get_VFA_default_config()\ncfg.img_size = (192, 160)\nmodel = VFA(cfg, device=\'cuda\'' + (svf ? ', SVF=True' : '') + ')\nflow = model((moving, fixed))';
    if (model === 'tm') return 'import MIR.models.configs_TransMorph as configs_TM\nfrom MIR.models import TransMorph2D\n\ncfg = configs_TM.get_2DTransMorphSmall_config()\ncfg.img_size = (192, 160)\nmodel = TransMorph2D(cfg, SVF=' + (svf ? 'True' : 'False') + ')\nflow = model((moving, fixed))';
    return 'from MIR.models import VxmDense' + (svf ? '\nfrom MIR.models.registration_utils import VecInt' : '') +
           '\n\nmodel = VxmDense(cfg)   # cfg.img_size = (192, 160), U-Net features\n' +
           (svf ? 'flow = VecInt((192, 160), 7)(model((moving, fixed)))   # integrate the velocity' : 'flow = model((moving, fixed))');
  }

  /* ---------------------------------------------------------------- inference */
  function key(side) { return side.model + '_' + side.tf; }
  function session(k) {
    if (S.sessions[k]) return Promise.resolve(S.sessions[k]);
    if (S.loading[k]) return S.loading[k];
    var label = NAMES[k.split('_')[0]] + ' · ' + TF[k.split('_')[1]];
    status.set('Downloading ' + label + '…', 0.05);
    S.loading[k] = K.fetchWithProgress(ASSETS + '/models/' + k + '_fp16w.onnx', function (f) { status.set('Downloading ' + label + '… ' + Math.round(f * 100) + '%', 0.05 + 0.9 * f); })
      .then(function (bytes) { return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); })
      .then(function (s) { S.sessions[k] = s; delete S.loading[k]; status.set('Ready · models run locally via WebAssembly', 1, true); return s; })
      .catch(function (e) { delete S.loading[k]; status.error('Could not load ' + label + ': ' + e.message); throw e; });
    return S.loading[k];
  }
  function run(name) {
    var side = S.sides[name], c = cols[name];
    if (side.busy) { side.pending = true; return; }
    side.busy = true; c.el.classList.add('is-busy');
    var H = S.H, W = S.W, k = key(side);
    session(k).then(function (sess) {
      var t0 = performance.now();
      return sess.run({ moving: new ort.Tensor('float32', S.imgs[S.mov], [1, 1, H, W]), fixed: new ort.Tensor('float32', S.imgs[S.fix], [1, 1, H, W]) })
        .then(function (out) {
          var ms = performance.now() - t0, flow = out.flow.data;
          var st = R.jacobianStencils(flow, H, W), jf = R.jacobian(flow, H, W);
          side.res = { k: k, flow: flow, ms: ms, st: st, fwd: jf, warped: R.warpBilinear(S.imgs[S.mov], flow, H, W),
                       grid: R.warpBilinear(S.gridImg, flow, H, W), dice: R.dice(R.warpNearest(S.segs[S.mov], flow, H, W), S.segs[S.fix]) };
          render(name);
        });
    }).catch(function (e) { console.error(e); })
      .then(function () { side.busy = false; c.el.classList.remove('is-busy'); if (side.pending) { side.pending = false; run(name); } });
  }

  /* ---------------------------------------------------------------- rendering */
  function composite(a, b) {
    var H = S.H, W = S.W, n = H * W, out, i, v;
    if (S.view === 'checker') {
      out = new Float32Array(3 * n);
      for (i = 0; i < n; i++) { var y = (i / W) | 0, x = i % W; v = ((((y / 16) | 0) + ((x / 16) | 0)) % 2 ? a[i] : b[i]); v = Math.max(0, Math.min(1, v)) * 255; out[3 * i] = out[3 * i + 1] = out[3 * i + 2] = v; }
      return out;
    }
    if (S.view === 'diff') {
      out = new Float32Array(3 * n);
      for (i = 0; i < n; i++) { var c = R.hot(Math.abs(a[i] - b[i]) * 2); out[3 * i] = c[0]; out[3 * i + 1] = c[1]; out[3 * i + 2] = c[2]; }
      return out;
    }
    return K.grayRGB(a);
  }
  function render(name) {
    var side = S.sides[name], c = cols[name], r = side.res;
    Array.prototype.forEach.call(c.model.children, function (b) { b.classList.toggle('is-active', b.getAttribute('data-model') === side.model); });
    Array.prototype.forEach.call(c.tf.children, function (b) { b.classList.toggle('is-active', b.getAttribute('data-tf') === side.tf); });
    c.code.textContent = code(side.model, side.tf);
    c.note.hidden = side.model !== 'tm';
    c.note.textContent = 'TransMorph2D is part of the upcoming MIR release; the 3D TransMorph is available now.';
    if (!r || r.k !== key(side)) return;
    var before = S.view === 'before', rgb = composite(before ? S.imgs[S.mov] : r.warped, S.imgs[S.fix]);
    if ($('ar-grid').checked && !before) R.overlayGrid(rgb, r.grid);
    K.paint(c.warp, rgb);
    var H = S.H, W = S.W, n = H * W, j = new Float32Array(3 * n);
    for (var i = 0; i < n; i++) { var col = R.diverging(r.fwd.det[i]); j[3 * i] = col[0]; j[3 * i + 1] = col[1]; j[3 * i + 2] = col[2]; }
    K.paint(c.jac, j);
    c.cap.textContent = before ? 'Moving, before registration' : ({ warped: 'Moving, warped to fixed', checker: 'Checkerboard with fixed', diff: 'Difference to fixed' })[S.view];
    c.dice.textContent = r.dice.toFixed(3);
    c.fold.textContent = r.fwd.foldPct.toFixed(2) + ' %';
    c.fold.parentNode.classList.toggle('tf-bad', r.fwd.foldPct > 0.05);
    c.time.textContent = Math.round(r.ms) + ' ms';
    highlightTable();
  }
  function table() {
    var tb = document.querySelector('#ar-table tbody'); tb.innerHTML = '';
    var best = Math.max.apply(null, S.index.models.map(function (m) { return m.val.dice; }));
    S.index.models.forEach(function (m) {
      var tr = document.createElement('tr'); tr.setAttribute('data-key', m.key);
      if (m.val.dice === best) tr.classList.add('is-best');
      tr.innerHTML = '<td>' + NAMES[m.model] + '</td><td>' + TF[m.tf] + '</td><td class="num">' + (m.params / 1e6).toFixed(2) + 'M</td><td class="num">' +
                     (m.bytes / 1e6).toFixed(1) + ' MB</td><td class="num">' + m.val.dice.toFixed(3) + '</td><td class="num">' + m.val.fold_pct.toFixed(2) + ' %</td>';
      tb.appendChild(tr);
    });
  }
  function highlightTable() {
    Array.prototype.forEach.call(document.querySelectorAll('#ar-table tbody tr'), function (tr) {
      var k = tr.getAttribute('data-key'), tags = [];
      ['A', 'B'].forEach(function (s) { if (key(S.sides[s]) === k) tags.push(s); });
      tr.classList.toggle('is-picked', tags.length > 0);
      tr.firstChild.innerHTML = NAMES[k.split('_')[0]] + (tags.length ? ' <span class="badge">' + tags.join(' ') + '</span>' : '');
    });
  }

  /* ---------------------------------------------------------------- UI */
  function thumbs(container, which) {
    S.imgs.forEach(function (img, idx) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pg-thumb'; b.setAttribute('aria-label', (which === 'mov' ? 'Moving' : 'Fixed') + ' image ' + (idx + 1));
      var cv = document.createElement('canvas'); cv.width = S.W; cv.height = S.H; K.paint(cv, K.grayRGB(img)); b.appendChild(cv);
      b.addEventListener('click', function () { S[which] = idx; markThumbs(); runBoth(); });
      container.appendChild(b);
    });
  }
  function markThumbs() {
    [['ar-thumbs-mov', 'mov'], ['ar-thumbs-fix', 'fix']].forEach(function (p) {
      Array.prototype.forEach.call($(p[0]).children, function (el, i) { el.classList.toggle('is-active', i === S[p[1]]); });
    });
  }
  function runBoth() { run('A'); run('B'); }
  function bind() {
    Object.keys(cols).forEach(function (name) {
      var c = cols[name];
      c.model.addEventListener('click', function (e) { var m = e.target.closest('[data-model]'); if (!m) return; S.sides[name].model = m.getAttribute('data-model'); render(name); run(name); });
      c.tf.addEventListener('click', function (e) { var t = e.target.closest('[data-tf]'); if (!t) return; S.sides[name].tf = t.getAttribute('data-tf'); render(name); run(name); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#ar-view [data-view]'), function (b) {
      b.addEventListener('click', function () {
        S.view = b.getAttribute('data-view');
        Array.prototype.forEach.call(b.parentNode.children, function (x) { x.classList.toggle('is-active', x === b); });
        render('A'); render('B');
      });
    });
    $('ar-grid').addEventListener('change', function () { render('A'); render('B'); });
  }
  function init() {
    if (!K.initOrt()) { status.error('ONNX Runtime Web could not be loaded (network or script blocker).'); return; }
    status.set('Loading images…', 0.03);
    Promise.all([fetch(SAMPLES + '/manifest.json').then(function (r) { return r.json(); }), fetch(ASSETS + '/models/index.json').then(function (r) { return r.json(); })])
      .then(function (res) {
        var man = res[0]; S.index = res[1]; S.H = man.size[0]; S.W = man.size[1];
        return Promise.all(man.samples.map(function (s) { return Promise.all([K.loadImageData(SAMPLES + '/' + s.img), K.loadImageData(SAMPLES + '/' + s.seg)]); }));
      }).then(function (pairs) {
        var n = S.H * S.W;
        pairs.forEach(function (p) {
          var g = new Float32Array(n), l = new Uint8Array(n);
          for (var i = 0; i < n; i++) { g[i] = p[0].data[4 * i] / 255; l[i] = p[1].data[4 * i]; }
          S.imgs.push(g); S.segs.push(l);
        });
        S.gridImg = R.makeGrid(S.H, S.W, 10);
        thumbs($('ar-thumbs-mov'), 'mov'); thumbs($('ar-thumbs-fix'), 'fix'); markThumbs(); table(); bind();
        render('A'); render('B'); runBoth();
      }).catch(function (e) { console.error(e); status.error('Could not load demo data: ' + e.message); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
