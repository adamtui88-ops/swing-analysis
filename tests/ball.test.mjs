import test from 'node:test';
import assert from 'node:assert/strict';
import { trackBall, launchAngleDeg, sampleBall, estimateRadius } from '../public/js/ball.js';

// Synthetic frames: green "grass" with a little noise, a red ball that rests then flies,
// a static white object (should never be picked) and a moving dark "club" (wrong colour).
const W = 240, H = 180;
function frame(seed, objs) {
  const d = new Uint8ClampedArray(W * H * 4);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < W * H; i++) { const n = rnd() * 12; d[i * 4] = 60 + n; d[i * 4 + 1] = 140 + n; d[i * 4 + 2] = 50 + n; d[i * 4 + 3] = 255; }
  for (const o of objs) {
    for (let y = Math.floor(o.y - o.r); y <= Math.ceil(o.y + o.r); y++) for (let x = Math.floor(o.x - o.r); x <= Math.ceil(o.x + o.r); x++) {
      if (x < 0 || y < 0 || x >= W || y >= H || Math.hypot(x - o.x, y - o.y) > o.r) continue;
      const i = (y * W + x) * 4; d[i] = o.c[0]; d[i + 1] = o.c[1]; d[i + 2] = o.c[2];
    }
  }
  return d;
}
const RED = [220, 40, 40], WHITE = [250, 250, 250], DARK = [30, 30, 30];
const ballAt = (k) => ({ x: 40 + 18 * k, y: 120 - 7 * k, r: 5, c: RED });
const frames = [];
for (let k = 0; k <= 7; k++) {
  frames.push({ t: 1 + k / 30, rgba: frame(7, [k === 0 ? ballAt(0) : ballAt(k), { x: 200, y: 40, r: 6, c: WHITE }, { x: 30 + 25 * k, y: 100 - 20 * k, r: 4, c: DARK }]) });
}

test('ball sampling: colour, background and radius at the mark', () => {
  const s = sampleBall(frames[0].rgba, W, H, 40, 120, 5);
  assert.ok(s.color[0] > 200 && s.color[1] < 60, 'red ball');
  assert.ok(s.background[1] > 120, 'green background');
  assert.ok(s.contrast > 100);
  assert.equal(estimateRadius(frames[0].rgba, W, H, 40, 120), 5);
});

test('ball tracking follows the red ball, ignores the static white object and the dark moving club', () => {
  const r = trackBall(frames, W, H, { x: 41, y: 119 });
  assert.equal(r.ok, true, r.reasons.join(' '));
  assert.equal(r.tracked, 7);
  for (let k = 1; k <= 7; k++) {
    assert.ok(Math.abs(r.points[k].x - ballAt(k).x) <= 1.5 && Math.abs(r.points[k].y - ballAt(k).y) <= 1.5, `frame ${k}: ${r.points[k].x},${r.points[k].y}`);
  }
  assert.ok(Math.abs(r.velocity.x - 18) <= 1.5 && Math.abs(r.velocity.y + 7) <= 1.5);
  const a = launchAngleDeg(r.points);
  assert.ok(Math.abs(a - 21.25) < 2, `angle ${a}`);
});

test('ball tracking reports failure honestly: ball did not move, too few frames, bad mark', () => {
  const still = [frames[0], frames[0], frames[0], frames[0]];
  const r1 = trackBall(still, W, H, { x: 40, y: 120 });
  assert.equal(r1.ok, false);
  assert.match(r1.reasons.join(' '), /not found in the first frame/);
  const r2 = trackBall(frames.slice(0, 3), W, H, { x: 40, y: 120 });
  assert.equal(r2.ok, false);
  assert.match(r2.reasons.join(' '), /Only 2 frame/);
  const r3 = trackBall(frames, W, H, { x: 120, y: 60 }); // tapped grass: no contrast
  assert.equal(r3.ok, false);
  assert.match(r3.reasons.join(' '), /does not stand out/);
  assert.ok(Number.isNaN(launchAngleDeg(r2.points.slice(0, 2))));
});
