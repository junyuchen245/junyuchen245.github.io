/* Web worker for the multi-modal similarity demo: loss landscapes (1D sweeps) and the affine registration race.
   Messages in:  {type:'pair', h, w, fixed, moving, mask, masked}   (Float32Array, full resolution)
                 {type:'sweep', job}  {type:'race', job, start:{tx,ty,rot,scale}, local:bool}  {type:'stop'}
   Messages out: {type:'sweep', job, axis, i, x, values:{id: loss}} ... {type:'sweepDone', job}
                 {type:'race', job, id, T, err, evals, level, done} ... {type:'raceDone', job} */
importScripts('simkit.js' + (self.location.search || ''));   // same build version as the page
var K = self.SimKit, P = null, job = 0;
var IDS = ['mse', 'ncc', 'lncc', 'mi', 'mattes', 'mind', 'cr'];
var AXES = { tx: range(-30, 30, 2), ty: range(-30, 30, 2), rot: range(-30, 30, 2) };

function range(a, b, s) { var o = []; for (var v = a; v <= b + 1e-9; v += s) o.push(v); return o; }

function setup(m) {
  var fixPyr = K.pyramid(m.fixed, m.h, m.w, 2), movPyr = K.pyramid(m.moving, m.h, m.w, 2), scorers = [null];
  for (var l = 1; l <= 2; l++) {
    scorers.push(new K.Scorer(fixPyr[l].img, fixPyr[l].h, fixPyr[l].w, m.masked ? { mask: K.downMask(m.mask, m.h, m.w, l) } : {}));
  }
  return { h: m.h, w: m.w, fixPyr: fixPyr, movPyr: movPyr, scorers: scorers, mask: m.mask };
}

function sweep(my) {
  var L = P.movPyr[1], sc = P.scorers[1], tasks = [];
  ['tx', 'ty', 'rot'].forEach(function (ax) { AXES[ax].forEach(function (x, i) { tasks.push([ax, i, x]); }); });
  var k = 0, buf = null;
  (function chunk() {
    if (my !== job) return;
    var t0 = Date.now();
    while (k < tasks.length && Date.now() - t0 < 40) {
      var t = tasks[k++], p = { tx: 0, ty: 0, rot: 0, scale: 1 }; p[t[0]] = t[2];
      buf = K.warpLevel(L.img, L.h, L.w, K.fromParams(p, P.h, P.w), L.f, buf);
      var values = {};
      for (var j = 0; j < IDS.length; j++) values[IDS[j]] = sc.score(IDS[j], buf);
      postMessage({ type: 'sweep', job: my, axis: t[0], i: t[1], x: t[2], values: values });
    }
    if (k < tasks.length) setTimeout(chunk, 0); else postMessage({ type: 'sweepDone', job: my });
  })();
}

function race(my, m) {
  var start = K.fromParams(m.start, P.h, P.w), opts = [];
  IDS.forEach(function (id) {
    var refine = m.local && id === 'cr' ? 'lcr' : (m.local && id === 'mi' ? 'lmi' : id);
    opts.push({ id: id, o: new K.AffineSearch(P, id, start, { refineId: refine }) });
  });
  var e0 = K.residualError(start, P.mask, P.h, P.w);
  opts.forEach(function (q) { postMessage({ type: 'race', job: my, id: q.id, T: start, err: e0, evals: 0, level: 2, done: false }); });
  (function chunk() {
    if (my !== job) return;
    var t0 = Date.now(), left = 0;
    while (Date.now() - t0 < 50) {
      left = 0;
      for (var j = 0; j < opts.length; j++) {
        var q = opts[j]; if (q.o.done) continue;
        q.o.step(); left++;
        var T = q.o.result();
        postMessage({ type: 'race', job: my, id: q.id, T: T, err: K.residualError(T, P.mask, P.h, P.w), evals: q.o.evals,
                      level: q.o.level, done: q.o.done });
      }
      if (!left) break;
    }
    if (left) setTimeout(chunk, 0); else postMessage({ type: 'raceDone', job: my });
  })();
}

onmessage = function (e) {
  var m = e.data;
  if (m.type === 'pair') { job++; P = setup(m); return; }
  if (m.type === 'stop') { job++; return; }
  if (!P) return;
  job = m.job;
  if (m.type === 'sweep') sweep(m.job);
  else if (m.type === 'race') race(m.job, m);
};
