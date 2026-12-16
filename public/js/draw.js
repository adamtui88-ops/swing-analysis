// Drawing for the trace pane and the timeline curves. Pure canvas code, no state.
import { POSE_CONNECTIONS } from './pose.js';
import { LM, midpoint } from './measure.js';

const ORANGE = '#e8822a', GREEN = '#1f6f43', PURPLE = '#7b5cc4', GRID = '#e3ddd0';

/** Map clip pixels into a canvas while keeping aspect; points decide the framing. */
export function fitTransform(points, cw, ch, pad = 0.14) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const m = Math.max(bw, bh) * pad;
  const x0 = minX - m, y0 = minY - m, w = bw + 2 * m, h = bh + 2 * m;
  const s = Math.min(cw / w, ch / h);
  const ox = (cw - w * s) / 2, oy = (ch - h * s) / 2;
  return (p) => ({ x: ox + (p.x - x0) * s, y: oy + (p.y - y0) * s });
}

function grid(ctx, w, h, step = 32) {
  ctx.save();
  ctx.strokeStyle = GRID; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = step; x < w; x += step) { ctx.moveTo(x + .5, 0); ctx.lineTo(x + .5, h); }
  for (let y = step; y < h; y += step) { ctx.moveTo(0, y + .5); ctx.lineTo(w, y + .5); }
  ctx.stroke();
  ctx.restore();
}

function skeleton(ctx, px, T, { color = GREEN, alpha = 1, lineWidth = 2 } = {}) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const c of POSE_CONNECTIONS) {
    const a = px[c.start], b = px[c.end];
    if (!a || !b || a.visibility < 0.5 || b.visibility < 0.5) continue;
    const pa = T(a), pb = T(b);
    ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
  }
  ctx.stroke();
  ctx.fillStyle = color;
  for (const p of px) {
    if (!p || p.visibility < 0.5) continue;
    const q = T(p);
    ctx.beginPath(); ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

/**
 * Trace pane: hand path from the pose scan, the skeleton nearest the playhead,
 * the torso line, and the hand position at each mark.
 * data: { samples: [{t, px, hand}], currentT, pose (px array or null), marks: [{name, hand, t}], width, height }
 */
export function drawTrace(canvas, data) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  grid(ctx, w, h);
  const samples = (data?.samples || []).filter((s) => s.px);
  const pts = [];
  for (const s of samples) for (const p of s.px) if (p.visibility >= 0.5) pts.push(p);
  if (data?.pose) for (const p of data.pose) if (p.visibility >= 0.5) pts.push(p);
  for (const p of data?.ball || []) pts.push({ x: p.x, y: p.y });
  if (!pts.length) {
    ctx.save();
    ctx.fillStyle = '#8a9089'; ctx.font = '13px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(data?.placeholder || 'Scan the swing to see the hand path', w / 2, h / 2);
    ctx.restore();
    return;
  }
  const T = fitTransform(pts, w, h);
  // hand path (ordered by time), faded before the playhead's time, solid up to it
  const from = Number.isFinite(data.pathFrom) ? data.pathFrom : -Infinity;
  const hands = samples.filter((s) => s.hand && s.t >= from).map((s) => ({ t: s.t, p: T(s.hand) }));
  if (hands.length > 1) {
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = ORANGE; ctx.globalAlpha = 0.35; ctx.lineWidth = 2.5;
    ctx.beginPath();
    hands.forEach((hp, i) => (i ? ctx.lineTo(hp.p.x, hp.p.y) : ctx.moveTo(hp.p.x, hp.p.y)));
    ctx.stroke();
    ctx.globalAlpha = 1; ctx.lineWidth = 3;
    ctx.beginPath();
    let started = false;
    for (const hp of hands) {
      if (Number.isFinite(data.currentT) && hp.t > data.currentT + 1e-6) break;
      if (!started) { ctx.moveTo(hp.p.x, hp.p.y); started = true; } else ctx.lineTo(hp.p.x, hp.p.y);
    }
    ctx.stroke();
    ctx.fillStyle = ORANGE;
    for (const hp of hands) { ctx.beginPath(); ctx.arc(hp.p.x, hp.p.y, 1.6, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }
  // skeleton at the playhead plus a thick torso line
  if (data.pose) {
    skeleton(ctx, data.pose, T, { color: '#5a7a66', alpha: 0.9, lineWidth: 1.6 });
    const s = midpoint(data.pose[LM.LEFT_SHOULDER], data.pose[LM.RIGHT_SHOULDER]);
    const hp = midpoint(data.pose[LM.LEFT_HIP], data.pose[LM.RIGHT_HIP]);
    const a = T(s), b = T(hp);
    ctx.save();
    ctx.strokeStyle = GREEN; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.restore();
  }
  // ball path (white dots), when the ball was traced
  if (data.ball?.length > 1) {
    ctx.save();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
    ctx.beginPath(); data.ball.forEach((p, i) => { const q = T(p); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); }); ctx.stroke();
    ctx.setLineDash([]);
    for (const p of data.ball) { const q = T(p); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(q.x, q.y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#555'; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.restore();
  }
  // marks: hand position at takeaway / top / impact
  ctx.save();
  ctx.font = 'bold 10px system-ui, sans-serif'; ctx.textAlign = 'center';
  for (const m of data.marks || []) {
    if (!m.hand) continue;
    const q = T(m.hand);
    ctx.fillStyle = PURPLE;
    ctx.beginPath(); ctx.arc(q.x, q.y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(q.x, q.y, 2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = PURPLE;
    ctx.fillText(m.label || m.name, q.x, q.y - 8);
  }
  ctx.restore();
}

/**
 * Timeline strip: normalised metric curves over clip time, mark ticks and the playhead.
 * data: { duration, currentT, series: [{ color, points: [{t, v}] }], marks: [{t, kind}] }
 */
export function drawTimeline(canvas, data) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const dur = data?.duration;
  if (!(dur > 0)) return;
  const X = (t) => (t / dur) * w;
  const padY = 6;
  for (const s of data.series || []) {
    const pts = s.points.filter((p) => Number.isFinite(p.v));
    if (pts.length < 2) continue;
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
    const range = hi - lo || 1;
    ctx.save();
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.globalAlpha = 0.9;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = X(p.t), y = h - padY - ((p.v - lo) / range) * (h - 2 * padY);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }
  for (const m of data.marks || []) {
    if (!Number.isFinite(m.t)) continue;
    ctx.save();
    ctx.strokeStyle = m.kind === 'ai' ? '#c58b00' : GREEN;
    ctx.lineWidth = 2;
    if (m.kind === 'ai') ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(X(m.t), 0); ctx.lineTo(X(m.t), h); ctx.stroke();
    ctx.restore();
  }
  if (Number.isFinite(data.currentT)) {
    ctx.save();
    ctx.strokeStyle = '#1e2a22'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(X(data.currentT), 0); ctx.lineTo(X(data.currentT), h); ctx.stroke();
    ctx.restore();
  }
}
