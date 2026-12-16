// Ball start tracking in 2D, from the decoded frames after impact. Pure code, unit-tested.
//
// The user marks the ball on the frame where it still sits still (the "rest" frame). The
// ball's colour is sampled there. In each following frame we look for pixels that
// (a) match that colour and (b) differ from the rest frame (so the empty tee and the
// static background drop out), group them into blobs, and follow the blob that
// continues the path. Output is on-screen pixels only: no distance, speed or curve.

export const BALL = {
  MAX_FRAMES: 12,            // how many frames after the rest frame to search
  FIRST_RADIUS_FRAC: 0.14,   // first search radius as a fraction of the frame width
  MIN_RADIUS_FRAC: 0.04,     // later search radius: at least this fraction of the width
  RADIUS_VEL_MULT: 1.6,      // ...or this multiple of the last step
  MIN_MOVE_FACTOR: 1.5,      // the ball must have moved at least this × its radius in the first frame
  MIN_AREA: 3,               // pixels
  MAX_AREA_MULT: 60,         // × the rest-ball area (motion blur stretches the ball)
  MOTION_MIN: 30,            // colour change (RGB distance) vs the rest frame to count as moved
  COLOR_THR_MIN: 40,         // colour distance threshold floor (RGB Euclidean)
  COLOR_THR_FRAC: 0.5,       // threshold as a fraction of ball-to-background colour distance
  MIN_TRACKED: 3,            // frames needed before any angle or direction is reported
};

const cdist = (d, i, c) => Math.hypot(d[i] - c[0], d[i + 1] - c[1], d[i + 2] - c[2]);

/** Mean colour inside a radius, and in a ring outside it (the local background). */
export function sampleBall(rgba, w, h, x, y, r) {
  const acc = [0, 0, 0], ring = [0, 0, 0];
  let n = 0, m = 0;
  const R = Math.ceil(r * 4);
  for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) {
    for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) {
      const d = Math.hypot(xx - x, yy - y);
      const i = (yy * w + xx) * 4;
      if (d <= r) { acc[0] += rgba[i]; acc[1] += rgba[i + 1]; acc[2] += rgba[i + 2]; n++; }
      else if (d >= 2 * r && d <= 4 * r) { ring[0] += rgba[i]; ring[1] += rgba[i + 1]; ring[2] += rgba[i + 2]; m++; }
    }
  }
  const color = n ? acc.map((v) => v / n) : [0, 0, 0];
  const background = m ? ring.map((v) => v / m) : color;
  return { color, background, contrast: Math.hypot(...color.map((v, k) => v - background[k])) };
}

/**
 * Estimate the ball radius at the tap: grow outward while the colour stays close to
 * the centre pixel. Returns a radius in px between 3 and 40.
 */
export function estimateRadius(rgba, w, h, x, y) {
  const i0 = (y * w + x) * 4;
  const c = [rgba[i0], rgba[i0 + 1], rgba[i0 + 2]];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  const lens = dirs.map(([dx, dy]) => {
    let k = 0;
    for (; k < 40; k++) {
      const xx = x + dx * (k + 1), yy = y + dy * (k + 1);
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) break;
      if (cdist(rgba, (yy * w + xx) * 4, c) > 45) break;
    }
    return k;
  });
  lens.sort((a, b) => a - b);
  return Math.max(3, Math.min(40, Math.round(lens[Math.floor(lens.length / 2)])));
}

/** Connected blobs of matching pixels inside a window. */
export function findBlobs(rgba, rest, w, h, win, { color, thr, motionMin }) {
  const x0 = Math.max(0, Math.floor(win.x - win.r)), x1 = Math.min(w - 1, Math.ceil(win.x + win.r));
  const y0 = Math.max(0, Math.floor(win.y - win.r)), y1 = Math.min(h - 1, Math.ceil(win.y + win.r));
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  if (W <= 0 || H <= 0) return [];
  const mask = new Uint8Array(W * H);
  const sim = new Float32Array(W * H);
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      if (Math.hypot(xx - win.x, yy - win.y) > win.r) continue;
      const i = (yy * w + xx) * 4;
      const dc = cdist(rgba, i, color);
      if (dc > thr) continue;
      if (Math.hypot(rgba[i] - rest[i], rgba[i + 1] - rest[i + 1], rgba[i + 2] - rest[i + 2]) < motionMin) continue;
      const k = (yy - y0) * W + (xx - x0);
      mask[k] = 1; sim[k] = 1 - dc / thr;
    }
  }
  const seen = new Uint8Array(W * H);
  const blobs = [];
  const stack = [];
  for (let k = 0; k < W * H; k++) {
    if (!mask[k] || seen[k]) continue;
    let sx = 0, sy = 0, n = 0, score = 0, minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    stack.length = 0; stack.push(k); seen[k] = 1;
    while (stack.length) {
      const q = stack.pop();
      const qx = q % W, qy = (q - qx) / W;
      sx += qx; sy += qy; n++; score += sim[q];
      if (qx < minx) minx = qx; if (qx > maxx) maxx = qx; if (qy < miny) miny = qy; if (qy > maxy) maxy = qy;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = qx + dx, ny = qy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const nk = ny * W + nx;
        if (mask[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
      }
    }
    blobs.push({ x: x0 + sx / n, y: y0 + sy / n, area: n, score, bw: maxx - minx + 1, bh: maxy - miny + 1 });
  }
  return blobs;
}

/**
 * frames: [{ t, rgba }] in time order; frames[0] is the rest frame with the ball still.
 * ref: { x, y } the user's tap on the rest frame (pixels).
 * exclude: optional per-frame rectangles [{x0,y0,x1,y1}] (the golfer's body) to ignore.
 * Returns { ok, points, ball:{x,y,r,color}, velocity, reasons, warnings }.
 */
export function trackBall(frames, w, h, ref, { exclude = [] } = {}) {
  const reasons = [], warnings = [];
  if (!frames?.length || frames.length < 2) return { ok: false, points: [], reasons: ['Not enough frames after the rest frame.'], warnings };
  const rest = frames[0].rgba;
  const x = Math.round(ref.x), y = Math.round(ref.y);
  if (x < 0 || y < 0 || x >= w || y >= h) return { ok: false, points: [], reasons: ['The ball mark is outside the frame.'], warnings };
  const r = estimateRadius(rest, w, h, x, y);
  const { color, background, contrast } = sampleBall(rest, w, h, x, y, r);
  if (contrast < 25) reasons.push(`The ball does not stand out from its background at the mark (colour contrast ${contrast.toFixed(0)}). Tap the ball itself, or use a ball that contrasts with the mat.`);
  const thr = Math.max(BALL.COLOR_THR_MIN, BALL.COLOR_THR_FRAC * contrast);
  const area0 = Math.PI * r * r;
  const inside = (b, rects) => rects.some((q) => b.x >= q.x0 && b.x <= q.x1 && b.y >= q.y0 && b.y <= q.y1);
  const points = [{ t: frames[0].t, x, y, area: area0, rest: true }];
  let v = null;
  for (let i = 1; i < frames.length && i <= BALL.MAX_FRAMES; i++) {
    const last = points[points.length - 1];
    const win = v
      ? { x: last.x + v.x, y: last.y + v.y, r: Math.max(BALL.MIN_RADIUS_FRAC * w, BALL.RADIUS_VEL_MULT * Math.hypot(v.x, v.y)) }
      : { x, y, r: BALL.FIRST_RADIUS_FRAC * w };
    let blobs = findBlobs(frames[i].rgba, rest, w, h, win, { color, thr, motionMin: BALL.MOTION_MIN })
      .filter((b) => b.area >= BALL.MIN_AREA && b.area <= BALL.MAX_AREA_MULT * area0 && !inside(b, exclude[i] || []));
    if (!v) blobs = blobs.filter((b) => Math.hypot(b.x - x, b.y - y) >= BALL.MIN_MOVE_FACTOR * r);
    if (!blobs.length) { if (i === 1) reasons.push('The ball was not found in the first frame after the rest frame. Check the rest frame (the ball must still be on the tee there) and the frame rate.'); break; }
    let pick;
    if (!v) {
      pick = blobs.sort((a, b) => b.score - a.score)[0];
    } else {
      const best = Math.max(...blobs.map((b) => b.score));
      pick = blobs.filter((b) => b.score >= 0.3 * best).sort((a, b) => Math.hypot(a.x - win.x, a.y - win.y) - Math.hypot(b.x - win.x, b.y - win.y))[0];
    }
    v = { x: pick.x - last.x, y: pick.y - last.y };
    points.push({ t: frames[i].t, x: pick.x, y: pick.y, area: pick.area });
    if (pick.x < r || pick.y < r || pick.x > w - r || pick.y > h - r) { warnings.push('The ball reached the frame edge.'); break; }
  }
  const tracked = points.length - 1;
  if (tracked < BALL.MIN_TRACKED) reasons.push(`Only ${tracked} frame(s) tracked after the ball left; at least ${BALL.MIN_TRACKED} are needed. A higher frame rate (60 or 240 fps) keeps the ball in view longer.`);
  const ok = reasons.length === 0;
  let velocity = null, angleDeg = NaN;
  if (tracked >= 1) {
    // first-step velocity, px per frame, y down
    velocity = { x: points[1].x - points[0].x, y: points[1].y - points[0].y };
    angleDeg = (Math.atan2(-velocity.y, Math.abs(velocity.x)) * 180) / Math.PI;
  }
  return { ok, points, ball: { x, y, r, color, background, contrast }, velocity, angleDeg, tracked, reasons, warnings };
}

/** Launch angle from horizontal (face-on) using the first few tracked points. */
export function launchAngleDeg(points) {
  const pts = points.slice(0, Math.min(points.length, 4));
  if (pts.length < 3) return NaN;
  const dx = pts[pts.length - 1].x - pts[0].x, dy = pts[pts.length - 1].y - pts[0].y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return NaN;
  return (Math.atan2(-dy, Math.abs(dx)) * 180) / Math.PI;
}
