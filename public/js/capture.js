// Pure helpers for the live camera: framing check, swing watcher, guide drawing.
// No MediaPipe import here so these can be unit-tested in Node.
import { LM, handPoint } from './measure.js';

export const CAM = {
  FIT_MIN_BODY_FRAC: 0.30,     // nose-to-ankle height must be at least this fraction of the frame height
  FIT_MARGIN_FRAC: 0.03,       // key points must be this far inside the frame edges
  FIT_VIS_MIN: 0.5,            // visibility needed for the live fit check (the analysis uses 0.60 later)
  STILL_SECONDS: 0.8,          // how long the golfer must be still at address before auto recording starts
  STILL_MOVE_FRAC: 0.04,       // hand movement (of body height) that still counts as still
  RISE_FRAC: 0.35,             // hands this far above the address position (of body height) = backswing seen
  RETURN_FRAC: 0.15,           // hands back within this of the address height = downswing seen
  AFTER_SWING_SECONDS: 1.5,    // keep recording this long after the downswing to capture the finish
  DETECT_INTERVAL_MS: 50,      // live detection at most every 50 ms
  LOST_SECONDS: 1.0,           // person lost for this long while waiting = back to searching
  DETECT_MAX_SIDE: 480,        // live detection runs on a frame scaled to this longer side (px)
};

const MIME_CANDIDATES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return null;
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

/** Does the detected person fit the frame well enough to film a swing? */
export function fitCheck(px, width, height) {
  if (!px) return { ok: false, reason: 'No person detected' };
  const key = [LM.NOSE, LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP, LM.LEFT_ANKLE, LM.RIGHT_ANKLE];
  const lowVis = key.some((i) => px[i].visibility < CAM.FIT_VIS_MIN);
  if (lowVis) return { ok: false, reason: 'Show head, hips and both feet' };
  const mx = width * CAM.FIT_MARGIN_FRAC, my = height * CAM.FIT_MARGIN_FRAC;
  const outside = key.some((i) => px[i].x < mx || px[i].x > width - mx || px[i].y < my || px[i].y > height - my);
  if (outside) return { ok: false, reason: 'Step back: keep the whole body inside the frame' };
  const ankleY = Math.max(px[LM.LEFT_ANKLE].y, px[LM.RIGHT_ANKLE].y);
  const bodyH = ankleY - px[LM.NOSE].y;
  const frac = bodyH / height;
  if (frac < CAM.FIT_MIN_BODY_FRAC) return { ok: false, reason: 'Move the camera closer: you are small in the frame', bodyH };
  return { ok: true, reason: 'Good framing', bodyH };
}

/**
 * Swing detector for the live loop. Feed hand points (pixels) with timestamps.
 * Phases: address (still) → backswing (hands rose) → downswing (hands returned) → done.
 */
export class SwingWatcher {
  constructor(bodyH) {
    this.bodyH = bodyH;
    this.phase = 'address';
    this.address = null;
    this.topY = Infinity;
    this.downAt = null;
  }
  update(hand, t) {
    if (!hand) return this.phase;
    if (!this.address) { this.address = { ...hand }; return this.phase; }
    if (this.phase === 'address') {
      if (this.address.y - hand.y > CAM.RISE_FRAC * this.bodyH) { this.phase = 'backswing'; this.topY = hand.y; }
    } else if (this.phase === 'backswing') {
      this.topY = Math.min(this.topY, hand.y);
      if (hand.y > this.address.y - CAM.RETURN_FRAC * this.bodyH) { this.phase = 'downswing'; this.downAt = t; }
    } else if (this.phase === 'downswing') {
      if (t - this.downAt >= CAM.AFTER_SWING_SECONDS * 1000) this.phase = 'done';
    }
    return this.phase;
  }
}

/** Corner brackets and a golfer silhouette as a framing guide. */
export function drawGuide(ctx, w, h, { fit = false, showFigure = true } = {}) {
  const color = fit ? '#4caf7a' : 'rgba(255,255,255,0.9)';
  const L = Math.min(w, h) * 0.08, pad = Math.min(w, h) * 0.05;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(3, w / 180); ctx.lineCap = 'round';
  for (const [x, y, sx, sy] of [[pad, pad, 1, 1], [w - pad, pad, -1, 1], [pad, h - pad, 1, -1], [w - pad, h - pad, -1, -1]]) {
    ctx.beginPath(); ctx.moveTo(x, y + sy * L); ctx.lineTo(x, y); ctx.lineTo(x + sx * L, y); ctx.stroke();
  }
  if (showFigure) drawGolferFigure(ctx, w, h);
  ctx.restore();
}


/**
 * A golfer at address, seen down the line (back to the camera's left, ball to the right).
 * Built from thick rounded strokes drawn three times (dark halo, white outline, translucent
 * interior) so the parts merge into one outlined silhouette that reads on any background.
 * Design box: x 0..1 (width = 0.62 × height), y 0..1.
 */
export function drawGolferFigure(ctx, w, h, { heightFrac = 0.62 } = {}) {
  const H = h * heightFrac, W = H * 0.62, top = (h - H) / 2, left = (w - W) / 2;
  const P = (x, y) => [left + x * W, top + y * H];
  const edge = H * 0.012;
  // [points, width as a fraction of H]
  const parts = [
    [[[0.41, 0.53], [0.49, 0.74], [0.46, 0.955]], 0.09],                         // back leg
    [[[0.46, 0.955], [0.58, 0.965]], 0.048],                                     // back foot
    [[[0.37, 0.53], [0.44, 0.74], [0.41, 0.955]], 0.095],                        // front leg
    [[[0.41, 0.955], [0.54, 0.965]], 0.052],                                     // front foot
    [[[0.60, 0.21], [0.52, 0.35], [0.37, 0.52]], 0.15],                          // torso, tilted forward from the hips
    [[[0.61, 0.24], [0.67, 0.38], [0.69, 0.53]], 0.058],                         // arms hanging to the grip
    [[[0.70, 0.54], [0.92, 0.955]], 0.02],                                       // shaft
    [[[0.90, 0.957], [0.98, 0.952]], 0.038],                                     // clubhead
  ];
  const headC = P(0.64, 0.10), headR = H * 0.066;
  const ball = [...P(1.02, 0.953), H * 0.015];
  const pass = (c2, delta, style) => {
    c2.save();
    c2.strokeStyle = style; c2.fillStyle = style; c2.lineCap = 'round'; c2.lineJoin = 'round';
    for (const [pts, wf] of parts) {
      c2.lineWidth = Math.max(1, wf * H + delta);
      c2.beginPath(); pts.forEach((p, i) => (i ? c2.lineTo(...P(...p)) : c2.moveTo(...P(...p)))); c2.stroke();
    }
    c2.beginPath(); c2.arc(headC[0], headC[1], Math.max(1, headR + delta / 2), 0, Math.PI * 2); c2.fill();
    c2.restore();
  };
  ctx.save();
  ctx.globalAlpha = 0.35; pass(ctx, edge * 2, '#000');       // soft dark halo
  ctx.globalAlpha = 0.95; pass(ctx, 0, '#fff');              // white outline
  // Translucent interior drawn opaque on a scratch canvas first, so overlapping limbs
  // do not show inner edges, then composited at reduced alpha.
  const off = drawGolferFigure.scratch || (drawGolferFigure.scratch = document.createElement('canvas'));
  if (off.width !== w || off.height !== h) { off.width = w; off.height = h; }
  const c2 = off.getContext('2d');
  c2.clearRect(0, 0, w, h);
  pass(c2, -edge * 2, '#9fb8a8');
  ctx.globalAlpha = 0.6; ctx.drawImage(off, 0, 0);
  ctx.globalAlpha = 0.95; ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(ball[0], ball[1], ball[2], 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
