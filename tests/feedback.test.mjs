import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFeedback, CUES } from '../public/js/feedback.js';

const tempoOk = { ok: true, backswing: 0.9, downswing: 0.3, ratio: 3 };

test('posture tip only when reliable and the change is at least 5 degrees', () => {
  const big = buildFeedback({ view: 'dtl', tempoResult: tempoOk, tilt: { takeaway: 30, impact: 22, change: -8, spread: 2, reliable: true } });
  assert.equal(big.kind, 'posture');
  assert.ok(/more upright/.test(big.measurement));
  assert.deepEqual(big.frames, ['takeaway', 'impact']);
  const small = buildFeedback({ view: 'dtl', tempoResult: tempoOk, tilt: { takeaway: 30, impact: 28, change: -2, spread: 2, reliable: true } });
  assert.equal(small.kind, 'tempo');
  const noisy = buildFeedback({ view: 'dtl', tempoResult: tempoOk, tilt: { takeaway: 30, impact: 20, change: -10, spread: 14, reliable: false } });
  assert.equal(noisy.kind, 'tempo');
  assert.ok(noisy.withheld.some((w) => /withheld/.test(w)));
});

test('hip shift tip distinguishes sway (away) from slide (toward) and withholds when noisy', () => {
  const hip = { shiftPx: 30, stancePx: 150, percent: 20, screenDirection: 'right', relative: 'away from the target', spread: 3, reliable: true };
  const sway = buildFeedback({ view: 'faceon', tempoResult: tempoOk, hip });
  assert.equal(sway.kind, 'sway');
  assert.ok(/not foot pressure/.test(sway.explain));
  const slide = buildFeedback({ view: 'faceon', tempoResult: tempoOk, hip: { ...hip, relative: 'toward the target' } });
  assert.equal(slide.kind, 'slide');
  const noisy = buildFeedback({ view: 'faceon', tempoResult: tempoOk, hip: { ...hip, spread: 25, reliable: false } });
  assert.equal(noisy.kind, 'tempo');
  assert.equal(noisy.withheld.length, 1);
});

test('tempo fallback compares with a saved reference and every tip carries sources and limits', () => {
  const fb = buildFeedback({ view: 'dtl', tempoResult: tempoOk, tilt: null, reference: { backswing: 0.8, downswing: 0.27, ratio: 2.96 } });
  assert.equal(fb.kind, 'tempo');
  assert.ok(/saved good shot/.test(fb.measurement));
  assert.ok(fb.sources.length > 0);
  assert.ok(fb.caveats.some((c) => /clubface/.test(c)));
  for (const k of Object.keys(CUES)) assert.ok(CUES[k].sources.length > 0, `${k} has sources`);
  const none = buildFeedback({ view: 'dtl', tempoResult: { ok: false } });
  assert.equal(none.kind, 'none');
});
