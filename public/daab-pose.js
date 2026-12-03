/* DA'AB motion analyzer (daab-pose.js v11)
   MoveNet (TensorFlow.js) runs on the device only; no video or image is stored or uploaded.
   Covers the 53-exercise registry (ids starting with g or k): 49 exercises are verified by camera,
   4 stay manual because a body-pose model cannot see them: g1 (ankle circles), g32 / g33 (finger grip / pinch),
   k54 (quad set: pressing the knee into a cushion).
   API used by index.html: start(video, canvas, id, opts) -> Promise<boolean>, stop(), setCounting(bool), resetRep(),
   supports(id), align(id). Add #posedebug to the URL to see the live value and thresholds on the camera. */
(function () {
  'use strict';
  var BASE = (function () { try { var s = document.currentScript && document.currentScript.src; return s ? s.replace(/[^\/]*$/, '') : ''; } catch (e) { return ''; } })();
  var SIDE = { L: { sh: 5, el: 7, wr: 9, hip: 11, kn: 13, an: 15 }, R: { sh: 6, el: 8, wr: 10, hip: 12, kn: 14, an: 16 } };
  var BONES = [[5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [3, 4]];
  var MIN_SCORE = 0.3;

  /* ---------- helpers ---------- */
  function isEn() { try { return document.documentElement.getAttribute('lang') === 'en' || localStorage.getItem('daab-lang') === 'en'; } catch (e) { return false; } }
  function T(p) { return isEn() ? p[1] : p[0]; }
  function dist(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  function ang(a, b, c) {
    var v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    var m = Math.sqrt(v1x * v1x + v1y * v1y) * Math.sqrt(v2x * v2x + v2y * v2y);
    if (!m) return 0;
    var c0 = (v1x * v2x + v1y * v2y) / m; c0 = Math.max(-1, Math.min(1, c0));
    return Math.acos(c0) * 180 / Math.PI;
  }
  function ok(k, i) { return !!(k && k[i] && k[i].score >= MIN_SCORE); }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.floor(s.length / 2)]; }

  /* ---------- features: value grows with effort ---------- */
  function sideFeat(need, fn) { return { sided: true, need: need, f: fn }; }
  var F = {
    kneeExt: sideFeat(['hip', 'kn', 'an'], function (k, b, s) { return ang(k[s.hip], k[s.kn], k[s.an]); }),
    kneeFlex: sideFeat(['hip', 'kn', 'an'], function (k, b, s) { return 180 - ang(k[s.hip], k[s.kn], k[s.an]); }),
    elbowFlex: sideFeat(['sh', 'el', 'wr'], function (k, b, s) { return 180 - ang(k[s.sh], k[s.el], k[s.wr]); }),
    wristUp: sideFeat(['sh', 'wr'], function (k, b, s) { return (k[s.sh].y - k[s.wr].y) / b.S; }),
    kneeUp: sideFeat(['hip', 'kn'], function (k, b, s) { return ((k[s.hip].y - k[s.kn].y) - (b.k[s.hip].y - b.k[s.kn].y)) / b.S; }),
    ankleUp: sideFeat(['an'], function (k, b, s) { return (b.k[s.an].y - k[s.an].y) / b.S; }),
    dispAnkle: sideFeat(['an'], function (k, b, s) { return dist(k[s.an], b.k[s.an]) / b.S; }),
    dispKnee: sideFeat(['kn'], function (k, b, s) { return dist(k[s.kn], b.k[s.kn]) / b.S; }),
    dispWrist: sideFeat(['wr'], function (k, b, s) { return dist(k[s.wr], b.k[s.wr]) / b.S; }),
    hipRise: { need: [11, 12], f: function (k, b) { return (mid(b.k[11], b.k[12]).y - mid(k[11], k[12]).y) / b.S; } },
    hipDrop: { need: [11, 12], f: function (k, b) { return (mid(k[11], k[12]).y - mid(b.k[11], b.k[12]).y) / b.S; } },
    lean: { need: [5, 6, 11, 12], f: function (k, b) { return Math.abs(lean(k) - lean(b.k)); } },
    rot: { need: [5, 6], f: function (k, b) { return 1 - dist(k[5], k[6]) / dist(b.k[5], b.k[6]); } },
    tilt: { need: [3, 4], f: function (k, b) { return Math.abs(tilt(k) - tilt(b.k)); } },
    fold: { need: [5, 6, 11, 12], f: function (k, b) {
      var sl = dist(mid(k[5], k[6]), mid(k[11], k[12]));
      var v = (1 - sl / b.Storso) / 0.25;
      if (ok(k, 13) && ok(k, 14) && b.k[13] && b.k[14]) {
        var cur = ang(mid(k[5], k[6]), mid(k[11], k[12]), mid(k[13], k[14]));
        var base = ang(mid(b.k[5], b.k[6]), mid(b.k[11], b.k[12]), mid(b.k[13], b.k[14]));
        v = Math.max(v, (base - cur) / 40);
      }
      return v;
    } },
    kneeSpread: { need: [13, 14], f: function (k, b) { return dist(k[13], k[14]) / b.S - dist(b.k[13], b.k[14]) / b.S; } },
    tandem: { need: [15, 16], f: function (k, b) { return Math.abs(k[15].y - k[16].y) / b.S; } },
    steady: { need: [11, 12, 15, 16], f: function (k, b, s, ctx) { return ctx.steady; } }
  };
  function lean(k) { var h = mid(k[11], k[12]), s = mid(k[5], k[6]); return Math.atan2(s.x - h.x, h.y - s.y) * 180 / Math.PI; }
  function tilt(k) { return Math.atan2(k[4].y - k[3].y, k[4].x - k[3].x) * 180 / Math.PI; }

  /* ---------- cues ---------- */
  var CUE = {
    kneeExt: ['↑ مدّ ركبتك حتى تستقيم', '↑ Straighten your knee'],
    kneeFlex: ['↑ اثنِ ركبتك أكثر', '↑ Bend your knee more'],
    elbowFlex: ['↑ اثنِ كوعيك', '↑ Bend your elbows'],
    wristUp: ['↑ ارفع ذراعيك', '↑ Raise your arms'],
    kneeUp: ['↑ ارفع ركبتك', '↑ Lift your knee'],
    ankleUp: ['↑ ارفع كعبيك', '↑ Raise your heels'],
    dispAnkle: ['↑ حرّك ساقك أكثر', '↑ Move your leg more'],
    dispKnee: ['↑ حرّك ركبتك أكثر', '↑ Move your knee more'],
    dispWrist: ['↑ حرّك ذراعك أكثر', '↑ Move your arm more'],
    hipRise: ['↑ ارفع حوضك', '↑ Lift your hips'],
    hipDrop: ['↓ انزل بركبتيك أكثر', '↓ Go lower with your knees'],
    lean: ['↔ أمل جذعك إلى الجانب', '↔ Lean your trunk sideways'],
    rot: ['↻ أدر جذعك', '↻ Rotate your trunk'],
    tilt: ['↔ أمل رأسك نحو الكتف', '↔ Tilt your head toward your shoulder'],
    fold: ['↓ انحنِ للأمام من الورك', '↓ Lean forward from the hips'],
    kneeSpread: ['↔ دع ركبتيك تنفتحان', '↔ Let your knees open'],
    tandem: ['ضع قدماً أمام الأخرى على خط واحد', 'Put one foot in front of the other in a line'],
    steady: ['ثبّت وقفتك ولا تتحرك', 'Stand steady and keep still']
  };

  /* ---------- exercise configuration (registry ids) ---------- */
  var C = {
    g2: { f: 'kneeExt', s: 'any', hi: 155, lo: 125, hold: 2 },
    g3: { f: 'kneeUp', s: 'any', hi: 0.30, lo: 0.10, hold: 1 },
    g4: { f: 'ankleUp', s: 'both', hi: 0.06, lo: 0.02, hold: 2 },
    g5: { f: 'fold', hi: 1, lo: 0.4, hold: 20 },
    g6: { f: 'dispAnkle', s: 'any', hi: 0.45, lo: 0.2, hold: 20 },
    g7: { f: 'rot', hi: 0.25, lo: 0.1, hold: 10 },
    g8: { f: 'lean', hi: 15, lo: 6, hold: 15 },
    g9: { f: 'rot', hi: 0.06, lo: 0.02, hold: 5, cue: ['↑ اسحب كتفيك للخلف وضمّ لوحي الكتف', '↑ Pull your shoulders back and squeeze your shoulder blades'] },
    g10: { f: 'tilt', hi: 15, lo: 6, hold: 20 },
    g11: { f: 'hipRise', hi: 0.22, lo: 0.08, hold: 1 },
    g12: { f: 'dispKnee', s: 'any', hi: 0.6, lo: 0.25, hold: 20, cue: ['↑ اسحب ركبتك نحو صدرك', '↑ Pull your knee toward your chest'] },
    g13: { f: 'dispKnee', s: 'both', hi: 0.6, lo: 0.25, hold: 20, cue: ['↑ اسحب ركبتيك نحو صدرك', '↑ Pull both knees toward your chest'] },
    g14: { f: 'dispAnkle', s: 'any', hi: 0.6, lo: 0.25, hold: 2, cue: ['↑ ارفع ساقك المفرودة', '↑ Raise your straight leg'] },
    g15: { f: 'dispAnkle', s: 'any', hi: 0.7, lo: 0.3, hold: 20, cue: ['↑ ارفع ساقك واسحبها نحوك', '↑ Raise your leg and draw it toward you'] },
    g16: { f: 'dispKnee', s: 'both', hi: 0.45, lo: 0.15, hold: 15, cue: ['↔ أنزل ركبتيك معاً إلى جانب', '↔ Lower both knees to one side'] },
    g17: { f: 'kneeSpread', hi: 0.25, lo: 0.08, hold: 30 },
    g18: { f: 'kneeFlex', s: 'any', hi: 50, lo: 20, hold: 0, min: 2, cue: ['↑ اسحب كعبك نحو الأرداف ببطء', '↑ Slide your heel toward your hips slowly'] },
    g19: { f: 'dispAnkle', s: 'any', hi: 0.5, lo: 0.2, hold: 1, cue: ['↔ حرّك ساقك جانباً', '↔ Slide your leg to the side'] },
    g20: { f: 'dispKnee', s: 'any', hi: 0.3, lo: 0.12, hold: 1, cue: ['↑ ارفع ركبتك العلوية', '↑ Lift your top knee'] },
    g21: { f: 'dispAnkle', s: 'any', hi: 0.5, lo: 0.2, hold: 2, cue: ['↑ ارفع ساقك العلوية', '↑ Raise your top leg'] },
    g22: { f: 'dispAnkle', s: 'any', hi: 0.6, lo: 0.25, hold: 0, min: 0.3, cue: ['↔ حرّك ساقك للأمام ثم للخلف', '↔ Swing your leg forward and back'] },
    g23: { f: 'kneeFlex', s: 'any', hi: 90, lo: 40, hold: 20, cue: ['↑ اثنِ ركبتك واسحب كعبك نحو الأرداف', '↑ Bend your knee and draw your heel toward your hips'] },
    g24: { f: 'dispWrist', s: 'any', hi: 0.8, lo: 0.3, hold: 2, cue: ['↔ افتح ذراعك للخلف', '↔ Open your arm backward'] },
    g25: { f: 'hipRise', hi: 0.15, lo: 0.05, hold: 10 },
    g26: { f: 'dispAnkle', s: 'any', hi: 0.5, lo: 0.2, hold: 0, min: 0.3, cue: ['↔ أرجح ساقك للخلف وللأمام', '↔ Swing your leg back and forward'] },
    g27: { f: 'dispAnkle', s: 'any', hi: 0.5, lo: 0.2, hold: 20, cue: ['↑ مدّ ساقاً للخلف مع تثبيت الكعب', '↑ Step one leg back, heel flat'] },
    g28: { f: 'elbowFlex', s: 'any', hi: 40, lo: 15, hold: 0, min: 2 },
    g29: { f: 'wristUp', s: 'both', hi: 0.8, lo: 0.2, hold: 2 },
    g30: { f: 'lean', hi: 12, lo: 5, hold: 2 },
    g31: { f: 'dispWrist', s: 'both', hi: 0.3, lo: 0.1, hold: 2, cue: ['↑ ارفع العصا للخلف بعيداً عن جسمك', '↑ Lift the cane back, away from your body'] },
    g34: { f: 'tilt', hi: 15, lo: 6, hold: 20 },
    g35: { f: 'kneeUp', s: 'any', hi: 0.35, lo: 0.12, hold: 0, min: 0.4, cue: ['↑ ارفع ركبتك واصعد على الدرجة', '↑ Lift your knee and step up'] },
    g37: { f: 'steady', hi: 0.8, lo: 0.4, hold: 15 },
    g39: { mode: 'steps', thr: 0.12 },
    g40: { f: 'hipDrop', hi: 0.25, lo: 0.1, hold: 0, min: 0.5, cue: ['↓ انزل بالقرفصاء لالتقاط اللعبة', '↓ Squat down to pick up the toy'] },
    g42: { f: 'dispAnkle', s: 'any', hi: 0.6, lo: 0.25, hold: 0, min: 0.3, cue: ['↑ أرجح ساقك للأمام لركل الكرة', '↑ Swing your leg forward to kick the ball'] },
    k43: { f: 'ankleUp', s: 'any', hi: 0.18, lo: 0.06, hold: 5, cue: ['↑ ارفع قدماً واحدة وحافظ على توازنك', '↑ Lift one foot and keep your balance'] },
    k44: { mode: 'steps', thr: 0.1 },
    k45: { f: 'fold', hi: 1, lo: 0.4, hold: 10 },
    k46: { f: 'hipDrop', hi: 0.45, lo: 0.15, hold: 10 },
    k47: { f: 'hipRise', hi: 0.15, lo: 0.05, hold: 2 },
    k48: { f: 'ankleUp', s: 'both', hi: 0.2, lo: 0.08, hold: 0, min: 0.2, cue: ['↑ اقفز فوق الخط بقدميك معاً', '↑ Jump over the line with both feet'] },
    k49: { f: 'hipDrop', hi: 0.25, lo: 0.08, hold: 10, cue: ['↓ انزل إلى وضع نصف الركوع', '↓ Lower into half-kneeling'] },
    k50: { f: 'ankleUp', s: 'both', hi: 0.06, lo: 0.02, hold: 2 },
    k51: { f: 'hipRise', hi: 0.35, lo: 0.12, hold: 0, cue: ['↑ قف دون الاعتماد على يديك', '↑ Stand up without using your hands'] },
    k52: { f: 'hipDrop', hi: 0.2, lo: 0.08, hold: 1 },
    k53: { f: 'dispAnkle', s: 'any', hi: 0.45, lo: 0.2, hold: 2, cue: ['↔ حرّك ساقك إلى الجانب', '↔ Move your leg out to the side'] },
    k55: { mode: 'steps', thr: 0.1 },
    k56: { f: 'tandem', hi: 0.10, lo: 0.04, hold: 10 }
  };
  var LYING = { g11: 1, g12: 1, g13: 1, g14: 1, g15: 1, g16: 1, g17: 1, g18: 1, g19: 1, g20: 1, g21: 1, g22: 1, g23: 1, g24: 1, g25: 1, k47: 1 };

  /* ---------- need groups -> required keypoints ---------- */
  function needIdx(cfg) {
    if (cfg.mode === 'steps') return { all: [5, 6, 11, 12, 15, 16] };
    var f = F[cfg.f];
    if (!f.sided) return { all: f.need };
    return { sided: f.need, both: cfg.s === 'both', one: cfg.s === 'L' || cfg.s === 'R' ? cfg.s : null };
  }
  function haveNeed(k, cfg) {
    var n = needIdx(cfg), i, s, good;
    if (n.all) { for (i = 0; i < n.all.length; i++) if (!ok(k, n.all[i])) return false; return true; }
    function side(sd) { for (var j = 0; j < n.sided.length; j++) if (!ok(k, SIDE[sd][n.sided[j]])) return false; return true; }
    if (n.one) return side(n.one);
    return n.both ? side('L') && side('R') : (side('L') || side('R'));
  }
  function alignMsg(id) {
    var cfg = C[id], f = cfg && cfg.mode !== 'steps' ? F[cfg.f] : null, extra = LYING[id] ? [' · ضع الهاتف على الأرض بجانبك', ' · put the phone on the floor beside you'] : ['', ''];
    var kind = 'body';
    if (f && f.sided) {
      if (f.need.indexOf('an') > -1 || f.need.indexOf('kn') > -1) kind = 'leg';
      else if (f.need.indexOf('wr') > -1) kind = 'arm';
    }
    if (kind === 'leg') return { fb: T(['أظهر الساق والقدم في الكاميرا — انتظر ✓', 'Show your leg and foot to the camera — wait for ✓']), hint: T(['عدّل وضع الساق', 'Adjust your leg position']) + T(extra), sp: T(['أظهر ساقك للكاميرا', 'Show your leg to the camera']) };
    if (kind === 'arm') return { fb: T(['أظهر الذراع والكوع للكاميرا — انتظر ✓', 'Show your arm and elbow to the camera — wait for ✓']), hint: T(['عدّل وضع الذراع', 'Adjust your arm position']), sp: T(['أظهر ذراعك للكاميرا', 'Show your arm to the camera']) };
    return { fb: T(['أظهر جسمك كاملًا — انتظر ✓', 'Show your whole body — wait for ✓']), hint: T(['اقترب أو ابتعد حتى يظهر الجسم كاملًا', 'Move closer or back until your whole body is visible']) + T(extra), sp: T(['أظهر جسمك كاملًا أمام الكاميرا', 'Show your whole body in front of the camera']) };
  }

  /* ---------- value of the feature ---------- */
  function featureValue(cfg, k, b, ctx) {
    var f = F[cfg.f], vals = [], sd, v;
    if (!f.sided) {
      for (var i = 0; i < f.need.length; i++) if (!ok(k, f.need[i])) return null;
      v = f.f(k, b, null, ctx); return isFinite(v) ? v : null;
    }
    var sides = cfg.s === 'L' ? ['L'] : cfg.s === 'R' ? ['R'] : ['L', 'R'];
    for (var si = 0; si < sides.length; si++) {
      sd = SIDE[sides[si]];
      var good = true;
      for (var j = 0; j < f.need.length; j++) if (!ok(k, sd[f.need[j]])) { good = false; break; }
      if (!good) { if (cfg.s === 'both') return null; continue; }
      v = f.f(k, b, sd, ctx); if (isFinite(v)) vals.push(v); else if (cfg.s === 'both') return null;
    }
    if (!vals.length) return null;
    return cfg.s === 'both' ? Math.min.apply(null, vals) : Math.max.apply(null, vals);
  }

  /* ---------- baseline from recent still frames ---------- */
  function snapshot(hist) {
    var out = [], i, j;
    for (i = 0; i < 17; i++) {
      var xs = [], ys = [], ss = [];
      for (j = 0; j < hist.length; j++) { if (hist[j][i]) { xs.push(hist[j][i].x); ys.push(hist[j][i].y); ss.push(hist[j][i].score); } }
      out.push(xs.length ? { x: median(xs), y: median(ys), score: median(ss) } : { x: 0, y: 0, score: 0 });
    }
    var S, Storso = 0;
    if (out[5].score >= MIN_SCORE && out[6].score >= MIN_SCORE && out[11].score >= MIN_SCORE && out[12].score >= MIN_SCORE) {
      Storso = dist(mid(out[5], out[6]), mid(out[11], out[12])); S = Storso;
    } else if (out[5].score >= MIN_SCORE && out[6].score >= MIN_SCORE) { S = dist(out[5], out[6]) * 1.4; Storso = S; }
    else S = 100;
    return { k: out, S: Math.max(S, 20), Storso: Math.max(Storso, 20) };
  }

  /* ---------- rep state machine (pure: testable) ---------- */
  function makeState() { return { phase: 0, peak: 0, tStart: 0, tHigh: 0, counted: false, above: 0 }; }
  function step(st, cfg, v, t, out) {
    var lo = cfg.lo, hi = cfg.hi, mid2 = lo + (hi - lo) * 0.5, hold = cfg.hold || 0, minDur = (cfg.min != null ? cfg.min : 0.6) * 1000;
    if (st.phase === 0) {
      if (v <= lo) { st.tStart = 0; st.above = 0; return; }
      if (!st.tStart) st.tStart = t;
      if (v >= hi) { st.above++; if (st.above >= 2) { st.phase = 1; st.tHigh = t; st.peak = v; st.counted = false; } return; }
      st.above = 0;
      if (v >= mid2) { st.phase = 2; st.peak = v; }
      return;
    }
    if (st.phase === 2) {
      if (v >= hi) { st.phase = 1; st.tHigh = t; st.peak = Math.max(st.peak, v); st.counted = false; return; }
      if (v <= lo) { st.phase = 0; st.tStart = 0; st.above = 0; out.reject = 'incomplete'; }
      return;
    }
    st.peak = Math.max(st.peak, v);
    var held = (t - st.tHigh) / 1000;
    if (!st.counted && held >= hold) {
      st.counted = true;
      if (t - st.tStart >= minDur) out.rep = true; else out.reject = 'fast';
    }
    out.held = held; out.hold = hold;
    if (v <= lo) {
      if (!st.counted) out.reject = 'short';
      st.phase = 0; st.tStart = 0; st.above = 0; st.counted = false;
    }
  }

  /* ---------- runtime ---------- */
  var token = 0, running = false, counting = false, detP = null, cur = null, debug = false;
  try { debug = /posedebug/.test(location.href); } catch (e) { }

  function loadScript(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('load ' + src)); }; document.head.appendChild(s); });
  }
  function getDetector() {
    if (detP) return detP;
    detP = (async function () {
      if (!window.tf) await loadScript(BASE + 'vendor/tfjs/tf.min.js');
      if (!window.poseDetection) await loadScript(BASE + 'vendor/tfjs/pose-detection.min.js');
      await tf.ready();
      var cfg = { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING };
      try {
        /* local copy of MoveNet SinglePose Lightning v4 -> works offline */
        return await poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, { modelType: cfg.modelType, modelUrl: BASE + 'models/movenet/movenet-lightning.json' });
      } catch (e) {
        /* fallback: download from TF Hub */
        return poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, cfg);
      }
    })();
    detP.catch(function () { detP = null; });
    return detP;
  }

  function newRun(video, canvas, id, opts) {
    return { video: video, canvas: canvas, id: id, cfg: C[id], opts: opts || {}, sk: null, hist: [], base: null, st: makeState(),
      lastFb: 0, lastRep: 0, steps: { sign: 0, last: 0 }, sway: [], busy: false, value: null };
  }
  function smooth(run, kps) {
    var out = [], prev = run.sk;
    for (var i = 0; i < 17; i++) {
      var p = kps[i] || { x: 0, y: 0, score: 0 };
      if (prev && prev[i] && prev[i].score >= MIN_SCORE && p.score >= MIN_SCORE) out.push({ x: prev[i].x * 0.4 + p.x * 0.6, y: prev[i].y * 0.4 + p.y * 0.6, score: p.score });
      else out.push({ x: p.x, y: p.y, score: p.score });
    }
    run.sk = out; return out;
  }
  function inFrame(run, k) {
    var w = run.video.videoWidth || 640, h = run.video.videoHeight || 480, m = 0.02, need = [], i;
    var n = needIdx(run.cfg);
    if (n.all) need = n.all; else { var sides = n.one ? [n.one] : ['L', 'R']; for (i = 0; i < sides.length; i++) for (var j = 0; j < n.sided.length; j++) need.push(SIDE[sides[i]][n.sided[j]]); }
    for (i = 0; i < need.length; i++) { var p = k[need[i]]; if (p && p.score >= MIN_SCORE && (p.x < -w * m || p.x > w * (1 + m) || p.y < -h * m || p.y > h * (1 + m))) return false; }
    return true;
  }
  function pushHist(run, k) { run.hist.push(k); if (run.hist.length > 12) run.hist.shift(); }
  function steadiness(run, k, S) {
    var h = (ok(k, 11) && ok(k, 12)) ? mid(k[11], k[12]) : null; if (!h) return 0;
    run.sway.push(h); if (run.sway.length > 15) run.sway.shift();
    if (run.sway.length < 8) return 0;
    var xs = run.sway.map(function (p) { return p.x; }), ys = run.sway.map(function (p) { return p.y; });
    var d = Math.max(Math.max.apply(null, xs) - Math.min.apply(null, xs), Math.max.apply(null, ys) - Math.min.apply(null, ys)) / S;
    return Math.max(0, Math.min(1, 1 - d / 0.12));
  }

  function fb(run, text, level, alignReady, force) {
    var now = performance.now();
    if (!force && now - run.lastFb < 250) return;
    run.lastFb = now;
    if (run.opts.onFeedback) run.opts.onFeedback({ text: text, level: level, alignReady: !!alignReady });
  }

  function handle(run, pose) {
    var cfg = run.cfg, now = performance.now();
    var k = pose && pose.keypoints ? smooth(run, pose.keypoints) : null;
    if (!k) { draw(run, null); fb(run, T(['أظهر جسمك كاملًا أمام الكاميرا', 'Show your whole body in front of the camera']), 'bad', false); return; }
    var have = haveNeed(k, cfg) && inFrame(run, k);
    draw(run, k);
    if (!have) {
      var a = alignMsg(run.id);
      fb(run, counting ? T(['عدّل وضعك أمام الكاميرا', 'Adjust your position in front of the camera']) : a.fb, 'bad', false);
      return;
    }
    if (!counting) {
      pushHist(run, k);
      fb(run, T(['✓ الوضع جيد', '✓ Position looks good']), 'good', run.hist.length >= 6);
      return;
    }
    if (!run.base) run.base = snapshot(run.hist.length ? run.hist : [k]);
    var b = run.base;
    /* walking: count alternating steps */
    if (cfg.mode === 'steps') {
      var d = (k[15].y - k[16].y) / b.S, s = run.steps, sg = d > cfg.thr ? 1 : d < -cfg.thr ? -1 : 0;
      run.value = d;
      if (sg !== 0 && s.sign !== 0 && sg !== s.sign && now - s.last > 350) { s.last = now; run.opts.onRep && run.opts.onRep(0.2, true); fb(run, T(['أحسنت، خطوة صحيحة', 'Well done, a correct step']), 'good', true, true); }
      if (sg !== 0) s.sign = sg;
      if (now - s.last > 5000 && now - run.lastFb > 4000) fb(run, T(['امشِ ببطء: تُحسب كل خطوة', 'Walk slowly: every step is counted']), 'good', true);
      return;
    }
    var ctx = { steady: cfg.f === 'steady' ? steadiness(run, k, b.S) : 0 };
    var v = featureValue(cfg, k, b, ctx);
    run.value = v;
    if (v == null) return;
    var out = {};
    step(run.st, cfg, v, now, out);
    if (out.rep) { run.opts.onRep && run.opts.onRep(0.2, true); fb(run, T(['✓ ممتاز — ارجع ببطء', '✓ Excellent — return slowly']), 'good', true, true); return; }
    if (out.reject) {
      var msg = out.reject === 'fast' ? T(['لم تُحسب — أبطئ، حركة هادئة وثابتة', 'Not counted — slow down, a calm steady movement'])
        : out.reject === 'short' ? T(['لم تُحسب — ثبّت لمدة أطول', 'Not counted — hold for longer'])
          : T(['لم تُحسب — أكمل الحركة حتى يصير أخضر', 'Not counted — complete the movement until it turns green']);
      run.opts.onReject && run.opts.onReject(msg); return;
    }
    if (run.st.phase === 1 && !run.st.counted && cfg.hold > 0) fb(run, T(['ثبّت… ', 'Hold… ']) + Math.min(Math.floor(out.held), cfg.hold) + '/' + cfg.hold + T([' ث', ' s']), 'good', true);
    else if (run.st.phase === 1) fb(run, T(['✓ ممتاز — ارجع ببطء', '✓ Excellent — return slowly']), 'good', true);
    else fb(run, T(cfg.cue || CUE[cfg.f]), 'good', true);
  }

  function draw(run, k) {
    var c = run.canvas; if (!c) return;
    var w = run.video.videoWidth || 640, h = run.video.videoHeight || 480;
    if (c.width !== w) c.width = w; if (c.height !== h) c.height = h;
    var g = c.getContext('2d'); g.clearRect(0, 0, w, h);
    if (!k) return;
    var reached = run.st.phase === 1;
    g.lineWidth = Math.max(3, w / 160); g.lineCap = 'round';
    g.strokeStyle = reached ? '#2ecc71' : 'rgba(245,242,234,.85)';
    BONES.forEach(function (e) { var a = k[e[0]], b = k[e[1]]; if (a.score >= MIN_SCORE && b.score >= MIN_SCORE) { g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); } });
    g.fillStyle = '#E07A3F';
    for (var i = 0; i < 17; i++) if (k[i].score >= MIN_SCORE) { g.beginPath(); g.arc(k[i].x, k[i].y, Math.max(3, w / 140), 0, 6.3); g.fill(); }
    if (debug && run.value != null) {
      g.save(); g.setTransform(-1, 0, 0, 1, w, 0); g.fillStyle = '#fff'; g.font = Math.round(w / 28) + 'px monospace';
      g.fillText(run.id + ' v=' + run.value.toFixed(2) + ' lo=' + (run.cfg.lo != null ? run.cfg.lo : '-') + ' hi=' + (run.cfg.hi != null ? run.cfg.hi : '-') + ' ph=' + run.st.phase, 10, h - 14); g.restore();
    }
  }

  function loop(run, det, tok) {
    if (tok !== token || !running) return;
    var v = run.video;
    if (v && v.readyState >= 2 && !run.busy) {
      run.busy = true;
      det.estimatePoses(v, { maxPoses: 1, flipHorizontal: false }).then(function (ps) { run.busy = false; if (tok === token && running) handle(run, ps && ps[0]); }).catch(function () { run.busy = false; });
    }
    setTimeout(function () { loop(run, det, tok); }, 50);
  }

  var api = {
    supports: function (id) { return !!C[id]; },
    modeOf: function (id) { return C[id] ? 'camera' : 'manual'; },
    align: function (id) { return C[id] ? alignMsg(id) : null; },
    start: function (video, canvas, id, opts) {
      if (!C[id]) return Promise.resolve(false);
      var tok = ++token;
      running = false; counting = false;
      return getDetector().then(function (det) {
        if (tok !== token) return true; /* superseded by a newer start(): the model itself loaded fine */
        cur = newRun(video, canvas, id, opts);
        if (canvas) canvas.hidden = false;
        running = true; loop(cur, det, tok);
        return true;
      }).catch(function () { return false; });
    },
    stop: function () {
      token++; running = false; counting = false;
      if (cur && cur.canvas) { try { cur.canvas.getContext('2d').clearRect(0, 0, cur.canvas.width, cur.canvas.height); cur.canvas.hidden = true; } catch (e) { } }
      cur = null;
    },
    setCounting: function (on) {
      counting = !!on;
      if (cur) { if (on) { cur.base = null; cur.st = makeState(); cur.steps = { sign: 0, last: 0 }; } else { cur.st = makeState(); cur.base = null; } }
    },
    resetRep: function () { if (cur) { cur.st = makeState(); cur.base = null; cur.hist = []; cur.steps = { sign: 0, last: 0 }; } },
    _t: { C: C, F: F, makeState: makeState, step: step, featureValue: featureValue, snapshot: snapshot, haveNeed: haveNeed, alignMsg: alignMsg }
  };
  window.DaabPose = api;
})();
