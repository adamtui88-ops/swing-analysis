// Swing Lab measurement module. Pure functions, no DOM, no MediaPipe.
// Everything here is unit-tested in tests/measure.test.mjs.
//
// Coordinate convention: pixel coordinates, x to the right, y DOWN (image space).

// MediaPipe Pose Landmarker indices (33-point BlazePose topology).
export const LM = {
  NOSE: 0,
  LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13, RIGHT_ELBOW: 14,
  LEFT_WRIST: 15, RIGHT_WRIST: 16,
  LEFT_HIP: 23, RIGHT_HIP: 24,
  LEFT_KNEE: 25, RIGHT_KNEE: 26,
  LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
};

// Quality-check thresholds. These gate whether we trust a result; they never
// change the arithmetic of a measurement. Each is explained in README.md.
export const THRESHOLDS = {
  VISIBILITY_MIN: 0.60,          // required visibility for nose, shoulders, hips, ankles
  NEIGHBOR_OFFSET_S: 0.033,      // frames decoded either side of each mark (about one frame at 30 fps)
  MIN_SUBJECT_HEIGHT_FRAC: 0.18, // nose-to-ankle span must be >= 18% of frame height ("tiny subject")
  SMALL_SUBJECT_WARN_FRAC: 0.30, // below 30% we warn: tracking still works but fine detail is lost
  SECOND_PERSON_VIS: 0.60,       // a second pose this visible means "multiple people"
  SECOND_PERSON_HEIGHT_FRAC: 0.25,
  HANDS_UP_TORSO_FRAC: 0.25,     // at the top, wrist midpoint must be within 25% of torso length of shoulder height or higher
  HANDS_RAISED_MIN_FRAC: 0.15,   // and at least 15% of torso length higher than at takeaway
  HANDS_DOWN_FRAC: 0.60,         // near impact, wrist midpoint within 60% of torso length of hip height
  TILT_SPREAD_MAX_DEG: 10,       // withhold the posture tip if neighbor estimates span more than this
  DTL_SHOULDER_RATIO_MAX: 0.55,  // shoulder x-separation / torso length: down-the-line looks "edge on"
  FACE_ON_SHOULDER_RATIO_MIN: 0.75,
  STANCE_MIN_FRAC_OF_WIDTH: 0.08, // face-on: ankle separation must be >= 8% of frame width
  ANKLE_DRIFT_MAX_FRAC: 0.05,    // ankle midpoint drift takeaway->impact as fraction of frame height
  STILL_CLIP_MAX_DIFF: 1.5,      // mean abs luminance change (0-255) between samples ~0.5 s apart
  STILL_WRIST_MOTION_FRAC: 0.03, // wrist midpoint motion across marks as fraction of frame height
  BLANK_CLIP_MAX_STD: 4.0,       // luminance standard deviation (0-255) across sampled frames
  BORDER_MOTION_MAX: 12.0,       // mean abs luminance diff in the frame border between takeaway and impact
  FRAME_INTERVAL_CV_MAX: 0.35,   // coefficient of variation of presented-frame intervals
  MIN_CLIP_SECONDS: 0.5,
  MAX_CLIP_SECONDS: 60,
};

export const KEY_LANDMARKS = [
  LM.NOSE, LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP, LM.LEFT_ANKLE, LM.RIGHT_ANKLE,
];

// ---------- basic helpers ----------

export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function mean(values) {
  const v = values.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

export function stddev(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return NaN;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

/** Convert MediaPipe normalized landmarks (0..1) to pixels for a width x height frame. */
export function toPixels(normalized, width, height) {
  if (!(width > 0) || !(height > 0)) throw new Error('toPixels needs a positive width and height');
  return normalized.map((p) => ({
    x: p.x * width,
    y: p.y * height,
    z: p.z,
    visibility: p.visibility ?? 0,
    presence: p.presence,
  }));
}

export function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ---------- marks and tempo ----------

/**
 * Validate the three user marks (seconds, video time).
 * Returns { ok, errors[] }.
 */
export function validateMarks(marks, duration = Infinity) {
  const errors = [];
  const names = ['takeaway', 'top', 'impact'];
  for (const n of names) {
    const v = marks?.[n];
    if (!Number.isFinite(v)) errors.push(`The ${n} mark is not set.`);
    else if (v < 0 || v > duration) errors.push(`The ${n} mark (${v.toFixed(3)} s) is outside the clip (0 to ${Number.isFinite(duration) ? duration.toFixed(3) : '?'} s).`);
  }
  if (errors.length) return { ok: false, errors };
  if (!(marks.takeaway < marks.top)) errors.push('The top mark must come after the takeaway mark.');
  if (!(marks.top < marks.impact)) errors.push('The impact mark must come after the top mark.');
  return { ok: errors.length === 0, errors };
}

/**
 * Tempo from video timestamps.
 * backswing = top - takeaway; downswing = impact - top; ratio = backswing / downswing.
 * Guards zero and reversed intervals. All values are VIDEO times (file timestamps).
 */
export function tempo(marks) {
  const v = validateMarks(marks);
  if (!v.ok) return { ok: false, errors: v.errors, backswing: NaN, downswing: NaN, ratio: NaN };
  const backswing = marks.top - marks.takeaway;
  const downswing = marks.impact - marks.top;
  const errors = [];
  if (!(backswing > 0)) errors.push('Backswing time must be greater than zero.');
  if (!(downswing > 0)) errors.push('Downswing time must be greater than zero.');
  const ratio = backswing > 0 && downswing > 0 ? backswing / downswing : NaN;
  return { ok: errors.length === 0, errors, backswing, downswing, ratio, unit: 'video seconds' };
}

export function formatRatio(ratio) {
  return Number.isFinite(ratio) ? `${ratio.toFixed(2)}:1` : 'n/a';
}

// ---------- down-the-line: torso tilt from vertical ----------

/**
 * Torso tilt from vertical, in degrees, from pixel landmarks (y down).
 * atan2(abs(shoulderMidX - hipMidX), hipMidY - shoulderMidY).
 * 0 deg = shoulders directly above hips (upright). 45 deg = equal horizontal and vertical offsets.
 * Returns NaN if the hips are not below the shoulders (upside down / unreliable).
 */
export function torsoTiltDeg(px) {
  const s = midpoint(px[LM.LEFT_SHOULDER], px[LM.RIGHT_SHOULDER]);
  const h = midpoint(px[LM.LEFT_HIP], px[LM.RIGHT_HIP]);
  const dy = h.y - s.y;
  const dx = Math.abs(s.x - h.x);
  if (!(dy > 0)) return NaN;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/**
 * Compare the median tilt near takeaway with the median near impact.
 * takeawaySet / impactSet: arrays of pixel-landmark arrays (mark frame plus neighbors).
 */
export function torsoTiltChange(takeawaySet, impactSet) {
  const a = takeawaySet.map(torsoTiltDeg).filter(Number.isFinite);
  const b = impactSet.map(torsoTiltDeg).filter(Number.isFinite);
  const spreadA = a.length ? Math.max(...a) - Math.min(...a) : NaN;
  const spreadB = b.length ? Math.max(...b) - Math.min(...b) : NaN;
  const spread = Math.max(spreadA, spreadB);
  const takeaway = median(a);
  const impact = median(b);
  const change = impact - takeaway;
  const reliable = Number.isFinite(change) && Number.isFinite(spread) && spread <= THRESHOLDS.TILT_SPREAD_MAX_DEG;
  return { takeaway, impact, change, spread, reliable, samplesTakeaway: a, samplesImpact: b };
}

// ---------- face-on: hip midpoint shift ----------

export function ankleSeparationPx(px) {
  return Math.abs(px[LM.LEFT_ANKLE].x - px[LM.RIGHT_ANKLE].x);
}

/**
 * Horizontal hip midpoint movement from takeaway to top, as a percentage of the
 * ankle separation (stance width in pixels) at takeaway. Positive = moved RIGHT on screen.
 * Pass the raw shift (px) and stance (px) or landmark arrays.
 */
export function hipShiftPercent(shiftPx, stancePx) {
  if (!(stancePx > 0)) return NaN;
  return (shiftPx / stancePx) * 100;
}

export function hipShiftFromLandmarks(takeawayPx, topPx) {
  const h0 = midpoint(takeawayPx[LM.LEFT_HIP], takeawayPx[LM.RIGHT_HIP]);
  const h1 = midpoint(topPx[LM.LEFT_HIP], topPx[LM.RIGHT_HIP]);
  const stancePx = ankleSeparationPx(takeawayPx);
  const shiftPx = h1.x - h0.x;
  return {
    shiftPx,
    stancePx,
    percent: hipShiftPercent(shiftPx, stancePx),
    screenDirection: shiftPx > 0 ? 'right' : shiftPx < 0 ? 'left' : 'none',
  };
}

/** Interpret an on-screen direction given where the target is on screen. */
export function hipShiftRelativeToTarget(screenDirection, targetOnScreen) {
  if (screenDirection === 'none') return 'no horizontal movement';
  if (targetOnScreen !== 'left' && targetOnScreen !== 'right') return 'unknown (tell me which way the target is)';
  return screenDirection === targetOnScreen ? 'toward the target' : 'away from the target';
}

// ---------- quality checks ----------

function subjectHeightPx(px) {
  const ankleY = (px[LM.LEFT_ANKLE].y + px[LM.RIGHT_ANKLE].y) / 2;
  return ankleY - px[LM.NOSE].y;
}

function torsoLengthPx(px) {
  return dist(midpoint(px[LM.LEFT_SHOULDER], px[LM.RIGHT_SHOULDER]), midpoint(px[LM.LEFT_HIP], px[LM.RIGHT_HIP]));
}

export function keyVisibilityOk(px, min = THRESHOLDS.VISIBILITY_MIN) {
  return KEY_LANDMARKS.every((i) => px[i] && px[i].visibility >= min);
}

export function minKeyVisibility(px) {
  return Math.min(...KEY_LANDMARKS.map((i) => (px[i] ? px[i].visibility : 0)));
}

/**
 * Check one detection run (all poses found in one frame).
 * poses: array of pixel-landmark arrays. Returns { ok, reasons[], primary }.
 */
export function checkFrameDetection(poses, width, height) {
  const reasons = [];
  if (!poses || poses.length === 0) return { ok: false, reasons: ['No person detected in this frame.'], warnings: [], primary: null };
  const clearlyVisible = poses.filter(
    (p) => minKeyVisibility(p) >= THRESHOLDS.SECOND_PERSON_VIS && subjectHeightPx(p) / height >= THRESHOLDS.SECOND_PERSON_HEIGHT_FRAC,
  );
  if (clearlyVisible.length > 1) {
    reasons.push(`${clearlyVisible.length} people are clearly visible. Film with only the golfer in frame.`);
  }
  const primary = (clearlyVisible[0] || poses[0]);
  const warnings = [];
  const heightFrac = subjectHeightPx(primary) / height;
  if (!(heightFrac >= THRESHOLDS.MIN_SUBJECT_HEIGHT_FRAC)) {
    reasons.push(`The golfer is too small in the frame (${(heightFrac * 100).toFixed(0)}% of frame height; need at least ${THRESHOLDS.MIN_SUBJECT_HEIGHT_FRAC * 100}%). Move the camera closer.`);
  } else if (heightFrac < THRESHOLDS.SMALL_SUBJECT_WARN_FRAC) {
    warnings.push(`The golfer is small in the frame (${(heightFrac * 100).toFixed(0)}% of frame height). Tracking worked, but moving the camera closer would make the angles more precise.`);
  }
  for (const i of KEY_LANDMARKS) {
    const p = primary[i];
    if (!p || p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
      reasons.push(`A key body point (${landmarkName(i)}) is outside the frame.`);
      break;
    }
  }
  if (!keyVisibilityOk(primary)) {
    reasons.push(`Tracking is not reliable (lowest key-point visibility ${minKeyVisibility(primary).toFixed(2)}, need ${THRESHOLDS.VISIBILITY_MIN}). Keep head, hands and feet in view with good light.`);
  }
  return { ok: reasons.length === 0, reasons, warnings, primary };
}

export function landmarkName(i) {
  return Object.keys(LM).find((k) => LM[k] === i)?.toLowerCase().replace('_', ' ') || `landmark ${i}`;
}

/**
 * A mark passes if the mark frame itself passes and at least one neighbor passes.
 * frames: [{ offset, poses }] where offset 0 is the mark frame.
 */
export function checkMarkFrames(frames, width, height) {
  const center = frames.find((f) => f.offset === 0);
  const neighbors = frames.filter((f) => f.offset !== 0);
  const c = checkFrameDetection(center?.poses, width, height);
  const n = neighbors.map((f) => checkFrameDetection(f.poses, width, height));
  const goodNeighbor = n.some((r) => r.ok);
  const reasons = [...c.reasons];
  if (c.ok && !goodNeighbor) reasons.push('The frames just before and after this mark did not track reliably.');
  return { ok: c.ok && goodNeighbor, reasons, warnings: c.warnings || [], primary: c.primary, neighborsOk: n.filter((r) => r.ok).length };
}

/**
 * Hand position for a frame: the wrist midpoint when both wrists are visible,
 * otherwise the better-tracked wrist (near impact one wrist is often hidden or blurred).
 */
export function handPoint(px, minVis = 0.5) {
  const l = px[LM.LEFT_WRIST], r = px[LM.RIGHT_WRIST];
  if (l.visibility >= minVis && r.visibility >= minVis) return midpoint(l, r);
  return l.visibility >= r.visibility ? { x: l.x, y: l.y } : { x: r.x, y: r.y };
}

/** Did the hands rise toward the shoulders at the top and return near impact? */
export function checkSwingShape(takeawayPx, topPx, impactPx) {
  const reasons = [];
  const w = handPoint;
  const sh = (p) => midpoint(p[LM.LEFT_SHOULDER], p[LM.RIGHT_SHOULDER]);
  const hp = (p) => midpoint(p[LM.LEFT_HIP], p[LM.RIGHT_HIP]);
  const torso = torsoLengthPx(topPx);
  if (!(torso > 0)) return { ok: false, reasons: ['Could not measure torso length.'] };
  const raised = w(takeawayPx).y - w(topPx).y; // positive = hands higher at the top (y down)
  if (!(raised >= THRESHOLDS.HANDS_RAISED_MIN_FRAC * torso)) {
    reasons.push('The hands do not rise between the takeaway and top marks. Check the marks or refilm.');
  }
  if (!(w(topPx).y <= sh(topPx).y + THRESHOLDS.HANDS_UP_TORSO_FRAC * torso)) {
    reasons.push('At the top mark the hands are not near shoulder height or above. Check the top mark.');
  }
  const dropped = w(impactPx).y - w(topPx).y;
  if (!(dropped >= THRESHOLDS.HANDS_RAISED_MIN_FRAC * torso)) {
    reasons.push('The hands do not come back down between the top and impact marks. Check the marks.');
  }
  if (!(Math.abs(w(impactPx).y - hp(impactPx).y) <= THRESHOLDS.HANDS_DOWN_FRAC * torso)) {
    reasons.push('At the impact mark the hands are not near hip height. Check the impact mark.');
  }
  return { ok: reasons.length === 0, reasons };
}

/** Does the golfer's orientation fit the selected camera view? */
export function checkViewFit(takeawayPx, view) {
  const shoulderSep = Math.abs(takeawayPx[LM.LEFT_SHOULDER].x - takeawayPx[LM.RIGHT_SHOULDER].x);
  const torso = torsoLengthPx(takeawayPx);
  const ratio = torso > 0 ? shoulderSep / torso : NaN;
  if (!Number.isFinite(ratio)) return { ok: false, ratio, reasons: ['Could not judge the camera view.'] };
  if (view === 'dtl') {
    const ok = ratio <= THRESHOLDS.DTL_SHOULDER_RATIO_MAX;
    return { ok, ratio, reasons: ok ? [] : [`This does not look like a down-the-line view (shoulders are ${ratio.toFixed(2)}x torso length apart on screen; expected at most ${THRESHOLDS.DTL_SHOULDER_RATIO_MAX}). Select face-on or refilm from behind the hands.`] };
  }
  if (view === 'faceon') {
    const ok = ratio >= THRESHOLDS.FACE_ON_SHOULDER_RATIO_MIN;
    return { ok, ratio, reasons: ok ? [] : [`This does not look like a face-on view (shoulders are ${ratio.toFixed(2)}x torso length apart on screen; expected at least ${THRESHOLDS.FACE_ON_SHOULDER_RATIO_MIN}). Select down the line or refilm square to the chest.`] };
  }
  return { ok: false, ratio, reasons: ['Unknown view.'] };
}

/** Face-on: are the feet well separated in the image? */
export function checkStance(takeawayPx, width) {
  const sep = ankleSeparationPx(takeawayPx);
  const ok = sep >= THRESHOLDS.STANCE_MIN_FRAC_OF_WIDTH * width;
  return { ok, stancePx: sep, reasons: ok ? [] : [`The feet are not clearly separated on screen (${sep.toFixed(0)} px). The hip-shift percentage needs a visible stance width.`] };
}

/** Camera / feet steadiness: ankle midpoint should not drift much between takeaway and impact. */
export function checkAnkleDrift(takeawayPx, impactPx, height) {
  const a0 = midpoint(takeawayPx[LM.LEFT_ANKLE], takeawayPx[LM.RIGHT_ANKLE]);
  const a1 = midpoint(impactPx[LM.LEFT_ANKLE], impactPx[LM.RIGHT_ANKLE]);
  const drift = dist(a0, a1) / height;
  const ok = drift <= THRESHOLDS.ANKLE_DRIFT_MAX_FRAC;
  return { ok, driftFrac: drift, reasons: ok ? [] : [`The ankles moved ${(drift * 100).toFixed(1)}% of the frame between takeaway and impact. The camera may have moved, or the feet were not planted.`] };
}

// ---------- clip-level checks from a playback scan ----------

/**
 * samples: array of { t, lum: Uint8Array } low-res grayscale frames captured during playback.
 * Returns blank / still / border-motion / frame-timing diagnostics.
 */
export function analyzeScan(samples, opts = {}) {
  const w = opts.width || 48, h = opts.height || 27;
  const result = { blank: false, still: false, borderMotion: NaN, maxDiff: 0, lumStd: NaN, intervalCV: NaN, fps: NaN, reasons: [], warnings: [] };
  if (!samples || samples.length < 2) {
    result.reasons.push('Not enough frames could be read from this clip.');
    return result;
  }
  // Luminance std across all sampled pixels (blank clip detection).
  let sum = 0, sumSq = 0, n = 0;
  for (const s of samples) for (let i = 0; i < s.lum.length; i++) { sum += s.lum[i]; sumSq += s.lum[i] * s.lum[i]; n++; }
  const m = sum / n;
  result.lumStd = Math.sqrt(Math.max(0, sumSq / n - m * m));
  if (result.lumStd < THRESHOLDS.BLANK_CLIP_MAX_STD) {
    result.blank = true;
    result.reasons.push('This clip looks blank (no visible content).');
  }
  // Max mean-abs-diff between samples about half a second apart (still clip detection).
  // Half a second rather than one frame so that slow movement at thumbnail scale still registers.
  const dtMed = median(samples.slice(1).map((s, i) => s.t - samples[i].t).filter((d) => d > 0));
  const stride = Math.max(1, Math.min(samples.length - 1, Math.round(0.5 / (dtMed || 1 / 30))));
  let maxDiff = 0;
  for (let k = stride; k < samples.length; k++) {
    const a = samples[k - stride].lum, b = samples[k].lum;
    let d = 0;
    for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
    maxDiff = Math.max(maxDiff, d / a.length);
  }
  result.maxDiff = maxDiff;
  if (!result.blank && maxDiff < THRESHOLDS.STILL_CLIP_MAX_DIFF) {
    result.still = true;
    result.reasons.push('Nothing moves in this clip. Open a clip of one full swing.');
  }
  // Border motion between first and last sample (camera steadiness heuristic).
  if (opts.borderPairs) {
    const [a, b] = opts.borderPairs;
    result.borderMotion = borderDiff(a, b, w, h);
  } else {
    result.borderMotion = borderDiff(samples[0].lum, samples[samples.length - 1].lum, w, h);
  }
  if (!result.blank && !result.still && result.borderMotion > THRESHOLDS.BORDER_MOTION_MAX) {
    result.warnings.push(`The edges of the frame changed a lot (${result.borderMotion.toFixed(1)}/255). The camera may not be steady; use a tripod.`);
  }
  // Frame timing: coefficient of variation of presented-frame intervals.
  if (opts.timingKnown === false) {
    result.warnings.push('Frame timing could not be checked because the browser did not allow automatic playback (for example iOS Low Power Mode). Tempo still uses the file timestamps.');
    return result;
  }
  const dts = [];
  for (let k = 1; k < samples.length; k++) {
    const dt = samples[k].t - samples[k - 1].t;
    if (dt > 0) dts.push(dt);
  }
  if (dts.length >= 3) {
    const md = median(dts);
    result.fps = md > 0 ? 1 / md : NaN;
    result.intervalCV = stddev(dts) / mean(dts);
    if (result.intervalCV > THRESHOLDS.FRAME_INTERVAL_CV_MAX) {
      result.warnings.push(`Frame timing varies (interval spread ${(result.intervalCV * 100).toFixed(0)}%). The clip may contain a slow-motion section or dropped frames; tempo times may not be real time.`);
    }
  }
  return result;
}

export function borderDiff(a, b, w, h) {
  const bw = Math.max(1, Math.round(w * 0.1)), bh = Math.max(1, Math.round(h * 0.1));
  let d = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x < bw || x >= w - bw || y < bh || y >= h - bh) {
      const i = y * w + x;
      d += Math.abs(a[i] - b[i]);
      n++;
    }
  }
  return n ? d / n : NaN;
}

/** Wrist midpoint motion across the three marks as a fraction of frame height (still-golfer check). */
export function wristMotionFrac(takeawayPx, topPx, impactPx, height) {
  const w = handPoint;
  const a = w(takeawayPx), b = w(topPx), c = w(impactPx);
  return Math.max(dist(a, b), dist(b, c), dist(a, c)) / height;
}

// ---------- AI mark estimation from a sampled wrist trajectory ----------

/**
 * Estimate takeaway / top / impact from sampled frames.
 * samples: [{ t, wrist: {x,y} | null }], pixel coords (the hand point: wrist midpoint or the
 * better-tracked wrist). height: frame height in px.
 * Returns { ok, marks, reasons }.  These are ESTIMATES and are labelled as such by the UI.
 */
export function estimateMarks(samples, height) {
  const pts = samples.filter((s) => s.wrist).slice().sort((a, b) => a.t - b.t);
  if (pts.length < 6) return { ok: false, reasons: ['Not enough tracked frames to estimate marks.'] };
  const ys = pts.map((p) => p.wrist.y);
  // Thresholds are judged against this clip's own hand travel, so the estimate does
  // not depend on how large the golfer is in the frame.
  const rise = Math.max(...ys) - Math.min(...ys);
  if (rise < 0.05 * height) return { ok: false, reasons: ['The hands do not rise far enough for this to look like a swing.'] };
  const moveThresh = Math.max(0.01 * height, 0.1 * rise); // hands have left the address position
  const turnThresh = 0.4 * rise;                           // hands have reversed direction by this much
  const ADDRESS_WINDOW_S = 2.5;                            // how far before the top to look for the address
  // Scan peaks of hand height from the start. A peak counts as the top of the backswing
  // only if the hands were at rest (the address) shortly before it; a high finish at the
  // start of the clip, or a practice waggle, is skipped.
  let from = 0, topIdx = -1, takeawayIdx = -1;
  while (from < pts.length - 2) {
    let peak = from, i;
    for (i = from + 1; i < pts.length; i++) {
      if (pts[i].wrist.y < pts[peak].wrist.y) peak = i;
      else if (pts[i].wrist.y - pts[peak].wrist.y > turnThresh) break;
    }
    if (i >= pts.length) return { ok: false, reasons: ['The hands never come back down after rising; the swing may be cut off or the hands were lost near the top.'] };
    // address: the lowest hand position in the window before this peak
    let addr = -1;
    for (let k = 0; k < peak; k++) {
      if (pts[peak].t - pts[k].t > ADDRESS_WINDOW_S) continue;
      if (addr < 0 || pts[k].wrist.y >= pts[addr].wrist.y) addr = k;
    }
    if (addr >= 0 && pts[addr].wrist.y - pts[peak].wrist.y >= turnThresh) {
      // takeaway: last sample before the peak where the hands are still at the address position
      let ta = addr;
      for (let k = addr; k < peak; k++) if (dist(pts[k].wrist, pts[addr].wrist) <= moveThresh) ta = k;
      if (ta < peak - 1) { topIdx = peak; takeawayIdx = ta; break; }
    }
    from = i;
  }
  if (topIdx < 0) return { ok: false, reasons: ['Could not find the start of the swing (no still hand position before the hands rise).'] };
  // impact: lowest hand position (maximum y) after the top, up to the point where the
  // hands rise again by turnThresh (the follow-through).
  let impactIdx = topIdx + 1;
  for (let i = topIdx + 1; i < pts.length; i++) {
    if (pts[i].wrist.y > pts[impactIdx].wrist.y) impactIdx = i;
    else if (pts[impactIdx].wrist.y - pts[i].wrist.y > turnThresh) break;
  }
  if (!(pts[takeawayIdx].t < pts[topIdx].t && pts[topIdx].t < pts[impactIdx].t)) {
    return { ok: false, reasons: ['Estimated marks were not in order.'] };
  }
  return {
    ok: true,
    reasons: [],
    marks: { takeaway: pts[takeawayIdx].t, top: pts[topIdx].t, impact: pts[impactIdx].t },
    source: 'ai',
  };
}
