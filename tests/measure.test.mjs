import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LM, THRESHOLDS, median, toPixels, validateMarks, tempo, formatRatio, torsoTiltDeg, torsoTiltChange,
  hipShiftPercent, hipShiftFromLandmarks, hipShiftRelativeToTarget, checkFrameDetection, checkMarkFrames,
  checkSwingShape, handPoint, checkViewFit, checkStance, checkAnkleDrift, analyzeScan, wristMotionFrac, estimateMarks,
} from '../public/js/measure.js';

// ---- synthetic landmark builder (pixel space, y down) ----
function pose(overrides = {}, vis = 0.95) {
  const p = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: vis }));
  const set = (i, x, y, v = vis) => { p[i] = { x, y, visibility: v }; };
  const o = {
    nose: [300, 100], ls: [320, 200], rs: [280, 200], lw: [310, 400], rw: [290, 400],
    lh: [315, 350], rh: [285, 350], la: [340, 600], ra: [260, 600], ...overrides,
  };
  set(LM.NOSE, ...o.nose); set(LM.LEFT_SHOULDER, ...o.ls); set(LM.RIGHT_SHOULDER, ...o.rs);
  set(LM.LEFT_WRIST, ...o.lw); set(LM.RIGHT_WRIST, ...o.rw); set(LM.LEFT_HIP, ...o.lh); set(LM.RIGHT_HIP, ...o.rh);
  set(LM.LEFT_ANKLE, ...o.la); set(LM.RIGHT_ANKLE, ...o.ra);
  return p;
}
const W = 640, H = 720;

test('tempo: marks 0, 0.90, 1.20 give 3:1', () => {
  const r = tempo({ takeaway: 0, top: 0.9, impact: 1.2 });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.backswing - 0.9) < 1e-9);
  assert.ok(Math.abs(r.downswing - 0.3) < 1e-9);
  assert.ok(Math.abs(r.ratio - 3) < 1e-9);
  assert.equal(formatRatio(r.ratio), '3.00:1');
  assert.equal(r.unit, 'video seconds');
});

test('tempo: changing a mark changes the ratio', () => {
  const a = tempo({ takeaway: 0, top: 0.9, impact: 1.2 }).ratio;
  const b = tempo({ takeaway: 0, top: 0.9, impact: 1.233 }).ratio; // impact one frame later
  assert.ok(b < a);
  assert.ok(Math.abs(b - 0.9 / 0.333) < 1e-6);
});

test('tempo guards: reversed, equal, missing and out-of-range marks', () => {
  assert.equal(tempo({ takeaway: 1.0, top: 0.5, impact: 1.2 }).ok, false);
  assert.equal(tempo({ takeaway: 0, top: 0.9, impact: 0.9 }).ok, false);
  assert.ok(Number.isNaN(tempo({ takeaway: 0, top: 0.9, impact: 0.9 }).ratio));
  assert.equal(tempo({ takeaway: 0, top: NaN, impact: 1 }).ok, false);
  assert.equal(validateMarks({ takeaway: 0, top: 0.9, impact: 5 }, 3).ok, false);
  assert.equal(validateMarks({ takeaway: -1, top: 0.9, impact: 1.2 }, 3).ok, false);
  assert.equal(validateMarks({ takeaway: 0, top: 0.9, impact: 1.2 }, 3).ok, true);
  const errs = validateMarks({ takeaway: 1, top: 0.5, impact: 0.2 }, 3).errors;
  assert.ok(errs.some((e) => /top mark must come after/.test(e)));
  assert.ok(errs.some((e) => /impact mark must come after/.test(e)));
});

test('torso tilt: vertical torso is 0 degrees, equal offsets are 45 degrees', () => {
  const upright = pose({ ls: [320, 200], rs: [280, 200], lh: [320, 400], rh: [280, 400] });
  assert.ok(Math.abs(torsoTiltDeg(upright)) < 1e-9);
  // shoulders 200 px to the right of and 200 px above the hips
  const bent = pose({ ls: [520, 200], rs: [480, 200], lh: [320, 400], rh: [280, 400] });
  assert.ok(Math.abs(torsoTiltDeg(bent) - 45) < 1e-9);
  // sign-independent: shoulders to the left gives the same angle
  const bentL = pose({ ls: [120, 200], rs: [80, 200], lh: [320, 400], rh: [280, 400] });
  assert.ok(Math.abs(torsoTiltDeg(bentL) - 45) < 1e-9);
  // hips above shoulders is unreliable
  assert.ok(Number.isNaN(torsoTiltDeg(pose({ ls: [300, 500], rs: [300, 500], lh: [300, 100], rh: [300, 100] }))));
});

test('torso tilt change uses medians and withholds when spread exceeds 10 degrees', () => {
  const mk = (dx) => pose({ ls: [300 + dx + 20, 200], rs: [300 + dx - 20, 200], lh: [320, 400], rh: [280, 400] });
  const r = torsoTiltChange([mk(200), mk(200), mk(200)], [mk(0), mk(0), mk(0)]);
  assert.ok(Math.abs(r.takeaway - 45) < 1e-9 && Math.abs(r.impact) < 1e-9 && Math.abs(r.change + 45) < 1e-9);
  assert.equal(r.reliable, true);
  const wide = torsoTiltChange([mk(200), mk(0), mk(200)], [mk(0), mk(0), mk(0)]); // 45, 0, 45 -> spread 45
  assert.equal(wide.reliable, false);
  assert.ok(wide.spread > THRESHOLDS.TILT_SPREAD_MAX_DEG);
  assert.ok(Math.abs(median([45, 0, 45]) - 45) < 1e-9);
});

test('hip shift: 20 px of shift with 200 px stance is 10%', () => {
  assert.ok(Math.abs(hipShiftPercent(20, 200) - 10) < 1e-9);
  assert.ok(Number.isNaN(hipShiftPercent(20, 0)));
  const a = pose({ lh: [310, 350], rh: [290, 350], la: [400, 600], ra: [200, 600] }); // stance 200
  const b = pose({ lh: [330, 350], rh: [310, 350] }); // hip midpoint 300 -> 320 = +20 px
  const r = hipShiftFromLandmarks(a, b);
  assert.equal(r.stancePx, 200);
  assert.equal(r.shiftPx, 20);
  assert.ok(Math.abs(r.percent - 10) < 1e-9);
  assert.equal(r.screenDirection, 'right');
  assert.equal(hipShiftRelativeToTarget('right', 'left'), 'away from the target');
  assert.equal(hipShiftRelativeToTarget('right', 'right'), 'toward the target');
  assert.ok(/unknown/.test(hipShiftRelativeToTarget('right', '')));
});

test('toPixels converts with the real width and height', () => {
  const px = toPixels([{ x: 0.5, y: 0.25, z: 0, visibility: 0.9 }], 1280, 720);
  assert.equal(px[0].x, 640);
  assert.equal(px[0].y, 180);
  assert.throws(() => toPixels([], 0, 720));
});

test('frame checks: no person, low visibility, tiny subject, out of frame, two people', () => {
  assert.equal(checkFrameDetection([], W, H).ok, false);
  const good = pose();
  assert.equal(checkFrameDetection([good], W, H).ok, true);
  const lowVis = pose(); lowVis[LM.LEFT_HIP].visibility = 0.59;
  const lv = checkFrameDetection([lowVis], W, H);
  assert.equal(lv.ok, false);
  assert.ok(lv.reasons.some((r) => /not reliable/.test(r)));
  const tiny = pose({ nose: [300, 500], la: [310, 600], ra: [290, 600] }); // 100 px tall in 720 = 14%
  assert.equal(checkFrameDetection([tiny], W, H).ok, false);
  // 20% of frame height (as in a phone portrait clip filmed from a few metres) passes with a warning
  const small = pose({ nose: [300, 450], ls: [310, 470], rs: [290, 470], lh: [310, 520], rh: [290, 520], la: [320, 594], ra: [280, 594] });
  const sm = checkFrameDetection([small], W, H);
  assert.equal(sm.ok, true);
  assert.ok(sm.warnings.some((w) => /small in the frame/.test(w)));
  assert.equal(checkFrameDetection([good], W, H).warnings.length, 0);
  const out = pose({ nose: [300, -5] });
  assert.ok(checkFrameDetection([out], W, H).reasons.some((r) => /outside the frame/.test(r)));
  const two = checkFrameDetection([good, pose({ nose: [100, 100], ls: [120, 200], rs: [80, 200], lh: [115, 350], rh: [85, 350], la: [140, 600], ra: [60, 600] })], W, H);
  assert.equal(two.ok, false);
  assert.ok(two.reasons.some((r) => /2 people/.test(r)));
  // a faint second detection does not count as a second person
  const faint = pose({}, 0.2);
  assert.equal(checkFrameDetection([good, faint], W, H).ok, true);
});

test('mark frames need the centre frame and at least one neighbour to track', () => {
  const good = pose();
  const ok = checkMarkFrames([{ offset: -0.033, poses: [] }, { offset: 0, poses: [good] }, { offset: 0.033, poses: [good] }], W, H);
  assert.equal(ok.ok, true);
  assert.equal(ok.neighborsOk, 1);
  const noNb = checkMarkFrames([{ offset: -0.033, poses: [] }, { offset: 0, poses: [good] }, { offset: 0.033, poses: [] }], W, H);
  assert.equal(noNb.ok, false);
  assert.ok(noNb.reasons.some((r) => /before and after/.test(r)));
  const noCentre = checkMarkFrames([{ offset: -0.033, poses: [good] }, { offset: 0, poses: [] }, { offset: 0.033, poses: [good] }], W, H);
  assert.equal(noCentre.ok, false);
});

test('swing shape: hands must rise toward the shoulders at the top and drop near impact', () => {
  const takeaway = pose({ lw: [310, 400], rw: [290, 400] });
  const top = pose({ lw: [250, 190], rw: [230, 190] });    // above shoulder height
  const impact = pose({ lw: [300, 380], rw: [300, 380] });
  assert.equal(checkSwingShape(takeaway, top, impact).ok, true);
  const noRise = checkSwingShape(takeaway, pose({ lw: [310, 395], rw: [290, 395] }), impact);
  assert.equal(noRise.ok, false);
  assert.ok(noRise.reasons.some((r) => /do not rise/.test(r)));
  const noDrop = checkSwingShape(takeaway, top, top);
  assert.equal(noDrop.ok, false);
  const still = checkSwingShape(takeaway, takeaway, takeaway);
  assert.equal(still.ok, false);
  // a hidden wrist near impact must not drag the hand point away from the visible one
  const hidden = pose({ lw: [100, 100], rw: [300, 380] }); hidden[LM.LEFT_WRIST].visibility = 0.1;
  assert.deepEqual(handPoint(hidden), { x: 300, y: 380 });
  assert.equal(checkSwingShape(takeaway, top, hidden).ok, true);
  assert.deepEqual(handPoint(pose({ lw: [310, 400], rw: [290, 400] })), { x: 300, y: 400 });
});

test('view fit: edge-on shoulders fit down-the-line, wide shoulders fit face-on', () => {
  const dtl = pose({ ls: [310, 200], rs: [290, 200] }); // 20 px apart, torso 150 px -> 0.13
  const faceon = pose({ ls: [380, 200], rs: [220, 200] }); // 160 px apart -> 1.07
  assert.equal(checkViewFit(dtl, 'dtl').ok, true);
  assert.equal(checkViewFit(dtl, 'faceon').ok, false);
  assert.equal(checkViewFit(faceon, 'faceon').ok, true);
  assert.equal(checkViewFit(faceon, 'dtl').ok, false);
});

test('stance and ankle drift checks', () => {
  assert.equal(checkStance(pose({ la: [340, 600], ra: [260, 600] }), W).ok, true); // 80 px of 640 = 12.5%
  assert.equal(checkStance(pose({ la: [305, 600], ra: [295, 600] }), W).ok, false);
  assert.equal(checkAnkleDrift(pose(), pose(), H).ok, true);
  assert.equal(checkAnkleDrift(pose(), pose({ la: [340, 680], ra: [260, 680] }), H).ok, false); // 80 px = 11%
});

test('scan: blank, still and moving clips; frame-timing variability', () => {
  const w = 48, h = 27;
  const flat = (v) => new Uint8Array(w * h).fill(v);
  const blank = analyzeScan(Array.from({ length: 10 }, (_, i) => ({ t: i / 30, lum: flat(0) })), { width: w, height: h });
  assert.equal(blank.blank, true);
  const noisy = (seed) => { const a = new Uint8Array(w * h); for (let i = 0; i < a.length; i++) a[i] = (i * 37 + seed) % 256; return a; };
  const still = analyzeScan(Array.from({ length: 10 }, (_, i) => ({ t: i / 30, lum: noisy(0) })), { width: w, height: h });
  assert.equal(still.blank, false);
  assert.equal(still.still, true);
  const moving = analyzeScan(Array.from({ length: 10 }, (_, i) => ({ t: i / 30, lum: noisy(i * 50) })), { width: w, height: h });
  assert.equal(moving.still, false);
  assert.ok(Math.abs(moving.fps - 30) < 0.5);
  assert.ok(moving.intervalCV < 0.01);
  const times = [0, 0.033, 0.066, 0.1, 0.3, 0.5, 0.7, 0.733, 0.766, 0.8];
  const varied = analyzeScan(times.map((t, i) => ({ t, lum: noisy(i * 50) })), { width: w, height: h });
  assert.ok(varied.intervalCV > THRESHOLDS.FRAME_INTERVAL_CV_MAX);
  assert.ok(varied.warnings.some((x) => /Frame timing varies/.test(x)));
  // seek-based scan (playback blocked): still/blank checks run, timing is reported as unknown
  const seeked = analyzeScan(Array.from({ length: 10 }, (_, i) => ({ t: i / 12, lum: noisy(i * 50) })), { width: w, height: h, timingKnown: false });
  assert.equal(seeked.still, false);
  assert.ok(Number.isNaN(seeked.intervalCV));
  assert.ok(seeked.warnings.some((x) => /could not be checked/.test(x)));
});

test('wrist motion across marks flags a still golfer', () => {
  const p = pose();
  assert.ok(wristMotionFrac(p, p, p, H) < THRESHOLDS.STILL_WRIST_MOTION_FRAC);
  assert.ok(wristMotionFrac(p, pose({ lw: [250, 190], rw: [230, 190] }), p, H) > THRESHOLDS.STILL_WRIST_MOTION_FRAC);
});

test('AI mark estimation finds takeaway, top and impact from a wrist path', () => {
  // address for 0.5 s, hands rise to y=150 at t=1.4, return to address at t=1.7
  const samples = [];
  for (let t = 0; t <= 2.5; t += 0.05) {
    let y = 400, x = 300;
    if (t > 0.5 && t <= 1.4) { y = 400 - ((t - 0.5) / 0.9) * 250; x = 300 - ((t - 0.5) / 0.9) * 80; }
    else if (t > 1.4 && t <= 1.7) { y = 150 + ((t - 1.4) / 0.3) * 250; x = 220 + ((t - 1.4) / 0.3) * 80; }
    else if (t > 1.7) { y = 400 - Math.min(1, (t - 1.7) / 0.4) * 200; x = 300 + Math.min(1, (t - 1.7) / 0.4) * 100; }
    samples.push({ t: Number(t.toFixed(3)), wrist: { x, y } });
  }
  const est = estimateMarks(samples, H);
  assert.equal(est.ok, true);
  assert.equal(est.source, 'ai');
  assert.ok(Math.abs(est.marks.takeaway - 0.5) <= 0.1, `takeaway ${est.marks.takeaway}`);
  assert.ok(Math.abs(est.marks.top - 1.4) <= 0.06, `top ${est.marks.top}`);
  assert.ok(Math.abs(est.marks.impact - 1.7) <= 0.1, `impact ${est.marks.impact}`);
  assert.equal(estimateMarks(samples.map((s) => ({ t: s.t, wrist: { x: 300, y: 400 } })), H).ok, false);
});

test('AI mark estimation takes the first peak as the top when the finish is higher, and the lowest hands after it as impact', () => {
  // address 0.5 s at y=1200 (small golfer: rise is only 13% of a 1920 px frame), top y=950 at 1.0,
  // hands lowest y=1210 at 1.3 (impact), then a high finish y=850 from 1.6 on.
  const samples = [];
  for (let t = 0; t <= 2.2; t += 0.033) {
    let y = 1200;
    if (t > 0.5 && t <= 1.0) y = 1200 - ((t - 0.5) / 0.5) * 250;
    else if (t > 1.0 && t <= 1.3) y = 950 + ((t - 1.0) / 0.3) * 260;
    else if (t > 1.3) y = 1210 - Math.min(1, (t - 1.3) / 0.3) * 360;
    samples.push({ t: Number(t.toFixed(3)), wrist: { x: 500, y } });
  }
  const est = estimateMarks(samples, 1920);
  assert.equal(est.ok, true, est.reasons.join(' '));
  assert.ok(Math.abs(est.marks.takeaway - 0.5) <= 0.07, `takeaway ${est.marks.takeaway}`);
  assert.ok(Math.abs(est.marks.top - 1.0) <= 0.04, `top ${est.marks.top}`);
  assert.ok(Math.abs(est.marks.impact - 1.3) <= 0.04, `impact ${est.marks.impact}`);
  // a clip cut off while the hands are still rising cannot be estimated
  const cut = samples.filter((s) => s.t <= 0.9);
  assert.equal(estimateMarks(cut, 1920).ok, false);
});
