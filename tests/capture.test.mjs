import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../public/js/measure.js';
import { CAM, fitCheck, SwingWatcher } from '../public/js/capture.js';

const W = 1080, H = 1920;
function person({ noseY = 500, ankleY = 1400, x = 540, vis = 0.9, wristY = 1000 } = {}) {
  const p = Array.from({ length: 33 }, () => ({ x, y: 900, visibility: vis }));
  p[LM.NOSE] = { x, y: noseY, visibility: vis };
  p[LM.LEFT_SHOULDER] = { x: x + 40, y: noseY + 150, visibility: vis }; p[LM.RIGHT_SHOULDER] = { x: x - 40, y: noseY + 150, visibility: vis };
  p[LM.LEFT_HIP] = { x: x + 30, y: noseY + 500, visibility: vis }; p[LM.RIGHT_HIP] = { x: x - 30, y: noseY + 500, visibility: vis };
  p[LM.LEFT_ANKLE] = { x: x + 50, y: ankleY, visibility: vis }; p[LM.RIGHT_ANKLE] = { x: x - 50, y: ankleY, visibility: vis };
  p[LM.LEFT_WRIST] = { x: x + 120, y: wristY, visibility: vis }; p[LM.RIGHT_WRIST] = { x: x + 110, y: wristY, visibility: vis };
  return p;
}

test('framing check: no person, hidden feet, too small, at the edge, and good', () => {
  assert.equal(fitCheck(null, W, H).ok, false);
  const hiddenFeet = person(); hiddenFeet[LM.LEFT_ANKLE].visibility = 0.2;
  assert.match(fitCheck(hiddenFeet, W, H).reason, /feet/);
  const small = person({ noseY: 900, ankleY: 1300 });
  assert.match(fitCheck(small, W, H).reason, /closer/);
  const edge = person({ x: 20 });
  assert.match(fitCheck(edge, W, H).reason, /inside the frame/);
  const good = fitCheck(person(), W, H);
  assert.equal(good.ok, true);
  assert.equal(good.bodyH, 900);
  assert.ok(900 / H >= CAM.FIT_MIN_BODY_FRAC);
});

test('swing watcher: address → backswing → downswing → done, and no trigger for small moves', () => {
  const w = new SwingWatcher(900);
  w.update({ x: 600, y: 1000 }, 0);
  assert.equal(w.update({ x: 605, y: 990 }, 100), 'address');       // waggle
  assert.equal(w.update({ x: 500, y: 1000 - 0.2 * 900 }, 300), 'address'); // not high enough yet
  assert.equal(w.update({ x: 450, y: 1000 - 0.5 * 900 }, 600), 'backswing');
  assert.equal(w.update({ x: 450, y: 1000 - 0.6 * 900 }, 700), 'backswing');
  assert.equal(w.update({ x: 580, y: 1000 - 0.1 * 900 }, 900), 'downswing');
  assert.equal(w.update({ x: 400, y: 500 }, 900 + CAM.AFTER_SWING_SECONDS * 1000 - 50), 'downswing');
  assert.equal(w.update({ x: 400, y: 500 }, 900 + CAM.AFTER_SWING_SECONDS * 1000 + 10), 'done');
  const still = new SwingWatcher(900);
  for (let t = 0; t < 10000; t += 100) still.update({ x: 600 + (t % 300) / 30, y: 1000 - (t % 200) / 10 }, t);
  assert.equal(still.phase, 'address');
});
