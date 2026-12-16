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
  if (showFigure) {
    // Stick-figure golfer at address (down-the-line), about 60% of the frame height.
    const H = h * 0.6, top = (h - H) / 2, cx = w * 0.5, S = H;
    const P = (x, y) => [cx + (x - 0.5) * S * 0.55, top + y * S];
    ctx.globalAlpha = 0.55; ctx.lineWidth = Math.max(5, w / 90); ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff';
    const line = (pts) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(...P(...p)) : ctx.moveTo(...P(...p)))); ctx.stroke(); };
    ctx.beginPath(); ctx.arc(...P(0.56, 0.08), S * 0.07, 0, Math.PI * 2); ctx.stroke();     // head
    line([[0.55, 0.16], [0.44, 0.52]]);                                                       // spine
    line([[0.44, 0.52], [0.48, 0.76], [0.42, 0.98]]);                                         // leg
    line([[0.44, 0.52], [0.52, 0.76], [0.50, 0.98]]);                                         // other leg
    line([[0.55, 0.20], [0.70, 0.38], [0.74, 0.55]]);                                         // arm to hands
    ctx.lineWidth = Math.max(3, w / 160);
    line([[0.74, 0.55], [0.98, 0.98]]);                                                       // club
  }
  ctx.restore();
}

