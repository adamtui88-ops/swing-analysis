// End-to-end tests in headless Chromium against the real app, real MediaPipe
// runtime and real detections. Requires: npm run setup (vendor files) and the
// fixtures from tests/make-fixtures.mjs. Uses the pre-installed Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = (n) => join(FIX, n);

let server, browser, page, base;
const errors = [];

before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/');
  await page.waitForFunction(() => /ready|unavailable/.test(document.getElementById('engine-status').textContent), null, { timeout: 60000 });
});
after(async () => { await browser?.close(); server?.close(); });

const bannerText = () => page.evaluate(() => (document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent));
const waitScanDone = () => page.waitForFunction(() => document.getElementById('progress').hidden && window.__swingLab.busy === false, null, { timeout: 30000 });
async function openClip(name) {
  await page.setInputFiles('#file', fx(name));
  await page.waitForFunction(() => window.__swingLab.clip !== null || !document.getElementById('banner').hidden, null, { timeout: 20000 });
  await waitScanDone();
}
async function setMark(mark, t) {
  await page.evaluate(async ({ mark, t }) => {
    const v = document.getElementById('video');
    v.pause();
    await new Promise((res) => { const h = () => { v.removeEventListener('seeked', h); res(); }; v.addEventListener('seeked', h); v.currentTime = t; });
    document.querySelector(`.set[data-mark=${mark}]`).click();
  }, { mark, t });
}
const text = (sel) => page.locator(sel).innerText();
const checksText = () => page.evaluate(() => [...document.querySelectorAll('#checks li')].map((li) => li.className + ' | ' + li.textContent));

test('engine loads from local files and reports package, model and IMAGE mode', async () => {
  assert.match(await text('#engine-status'), /ready/);
  const info = await text('#engine-info');
  assert.match(info, /@mediapipe\/tasks-vision 1\.4\.0/);
  assert.match(info, /pose_landmarker_lite/);
  assert.match(info, /IMAGE mode, up to 2 people/);
  assert.equal(await bannerText(), '');
});

test('a blank clip is rejected and analysis stays disabled', async () => {
  await openClip('blank.webm');
  assert.match(await bannerText(), /blank/i);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
  const scan = await page.evaluate(() => ({ blank: window.__swingLab.scan.blank, n: window.__swingLab.scanSamples.length }));
  assert.equal(scan.blank, true);
  assert.ok(scan.n > 10, 'frames were sampled during the scan');
});

test('a still clip of a real person is rejected because nothing moves', async () => {
  await openClip('still.webm');
  assert.match(await bannerText(), /Nothing moves/);
  const scan = await page.evaluate(() => ({ still: window.__swingLab.scan.still, blank: window.__swingLab.scan.blank, maxDiff: window.__swingLab.scan.maxDiff }));
  assert.equal(scan.still, true);
  assert.equal(scan.blank, false);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
});

test('a moving clip with no person fails the tracking checks with real detections', async () => {
  await openClip('shape.webm');
  assert.equal(await bannerText(), '');
  await setMark('takeaway', 0.4);
  await setMark('top', 1.5);
  await setMark('impact', 2.5);
  assert.equal(await page.locator('#analyze').isDisabled(), false);
  await page.click('#analyze');
  await page.waitForFunction(() => window.__swingLab.analysis !== null, null, { timeout: 60000 });
  const checks = await checksText();
  assert.ok(checks.some((c) => /^fail/.test(c) && /No person detected/.test(c)), checks.join('\n'));
  assert.match(await text('#feedback'), /No suggestion/i);
  assert.match(await text('#measure-none'), /withheld/);
});

test('invalid marks are reported and block analysis', async () => {
  await setMark('takeaway', 2.0);
  await setMark('top', 1.0);
  await setMark('impact', 0.5);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
  assert.match(await text('#t-errors'), /top mark must come after/);
  assert.equal(await text('#t-ratio'), 'n/a');
});

test('tempo updates live from marks and one frame changes the ratio', async () => {
  await setMark('takeaway', 0.0);
  await setMark('top', 0.9);
  await setMark('impact', 1.2);
  const marks = await page.evaluate(() => ({ ...window.__swingLab.marks }));
  // The browser snaps currentTime to decodable frames; check the displayed arithmetic matches the stored marks.
  const r = await page.evaluate(() => [document.getElementById('t-back').textContent, document.getElementById('t-down').textContent, document.getElementById('t-ratio').textContent]);
  assert.equal(r[0], `${(marks.top - marks.takeaway).toFixed(3)} s`);
  assert.equal(r[1], `${(marks.impact - marks.top).toFixed(3)} s`);
  assert.equal(r[2], `${((marks.top - marks.takeaway) / (marks.impact - marks.top)).toFixed(2)}:1`);
  assert.match(await text('#ms-impact'), /user-selected/);
  await setMark('impact', 1.4);
  const r2 = await text('#t-ratio');
  assert.notEqual(r2, r[2]);
  await page.click('#save-ref');
  assert.match(await text('#ref-readout'), /Good shot/);
});

test('a real person who moves but never swings: tracked on decoded frames, swing-shape checks fail', async () => {
  await openClip('person-pan.webm');
  // The whole picture pans, so the steadiness heuristic must warn (an info banner, not a rejection).
  assert.match(await bannerText(), /camera may not be steady/);
  assert.deepEqual(await page.evaluate(() => Object.values(window.__swingLab.marks).map(Number.isFinite)), [false, false, false], 'marks cleared on new clip');
  await setMark('takeaway', 0.3);
  await setMark('top', 1.5);
  await setMark('impact', 2.7);
  await page.click('#analyze');
  await page.waitForFunction(() => window.__swingLab.analysis !== null, null, { timeout: 90000 });
  const a = await page.evaluate(() => {
    const s = window.__swingLab;
    const f = s.analysis.frames;
    const summary = {};
    for (const m of ['takeaway', 'top', 'impact']) {
      summary[m] = f[m].map((x) => ({ offset: x.offset, actual: x.actual, poses: x.poses.length, n: x.poses[0]?.length, inFrame: x.poses[0] ? x.poses[0].every((p) => p.x >= 0 && p.x <= s.clip.width && p.y >= 0 && p.y <= s.clip.height) : null, noseVis: x.poses[0]?.[0].visibility, bmp: [x.bitmap.width, x.bitmap.height] }));
    }
    return { summary, w: s.clip.width, h: s.clip.height };
  });
  assert.equal(a.w, 800); assert.equal(a.h, 600);
  for (const m of ['takeaway', 'top', 'impact']) {
    assert.equal(a.summary[m].length, 3);
    const offs = a.summary[m].map((x) => x.offset);
    assert.ok(offs[0] < -0.03 && offs[0] > -0.06 && offs[1] === 0 && offs[2] > 0.03 && offs[2] < 0.06, `neighbour offsets about one frame either side: ${offs}`);
    const centre = a.summary[m][1];
    assert.equal(centre.poses, 1, `${m}: exactly one person detected`);
    assert.equal(centre.n, 33);
    assert.equal(centre.inFrame, true, `${m}: pixel coordinates inside the 800x600 frame`);
    assert.ok(centre.noseVis > 0.9);
    assert.deepEqual(centre.bmp, [800, 600]);
    assert.ok(a.summary[m][2].actual > a.summary[m][0].actual, 'neighbour frames are distinct decoded times');
  }
  const checks = await checksText();
  assert.ok(checks.some((c) => /^ok/.test(c) && /Takeaway frame: one golfer tracked/.test(c)), checks.join('\n'));
  // The picture pans upward, so the hands "rise" with it, but they never come back down: a swing-shape check must fail.
  assert.ok(checks.some((c) => /^fail/.test(c) && /hands do not (rise|come back down)/.test(c)), checks.join('\n'));
  // The pan also moves the ankles, which the steadiness check must report.
  assert.ok(checks.some((c) => /^warn/.test(c) && /ankles moved/.test(c)), checks.join('\n'));
  assert.ok(checks.some((c) => /user-selected/.test(c)));
  assert.match(await text('#feedback'), /No suggestion/i);
  // The three frames are painted at the real decoded resolution
  const dims = await page.evaluate(() => [...document.querySelectorAll('#frames .frame > canvas')].map((c) => [c.width, c.height]));
  assert.deepEqual(dims, [[800, 600], [800, 600], [800, 600]]);
  const caps = await page.evaluate(() => [...document.querySelectorAll('#frames figcaption')].map((c) => c.textContent));
  assert.ok(caps.every((c) => /1 pose\(s\)/.test(c)), caps.join('\n'));
});

test('AI estimates are kept separate from user marks until accepted', async () => {
  await page.click('#estimate');
  await page.waitForFunction(() => document.getElementById('estimate-note').textContent.length > 0 && window.__swingLab.busy === false, null, { timeout: 120000 });
  const note = await text('#estimate-note');
  // On a non-swinging person the estimator must not invent a swing; either way the user marks are untouched.
  assert.match(note, /AI/);
  const src = await page.evaluate(() => ({ ...window.__swingLab.markSource }));
  assert.deepEqual(src, { takeaway: 'user', top: 'user', impact: 'user' });
});

test('replacing the clip clears marks, overlays, measurements and revokes the old object URL', async () => {
  const oldUrl = await page.evaluate(() => window.__swingLab.clip.url);
  await openClip('blank.webm');
  const s = await page.evaluate(async (oldUrl) => {
    let revoked = false;
    try { await fetch(oldUrl); } catch { revoked = true; }
    const canvases = [...document.querySelectorAll('#frames .frame > canvas')].map((c) => [c.width, c.height]);
    return {
      revoked,
      marks: Object.values(window.__swingLab.marks).map(Number.isFinite),
      analysis: window.__swingLab.analysis,
      estimates: window.__swingLab.estimates,
      canvases,
      checks: document.getElementById('checks').textContent,
      feedback: document.getElementById('feedback').textContent,
      ticks: document.querySelectorAll('.tick').length,
    };
  }, oldUrl);
  assert.equal(s.revoked, true, 'old object URL no longer fetchable');
  assert.deepEqual(s.marks, [false, false, false]);
  assert.equal(s.analysis, null);
  assert.equal(s.estimates, null);
  assert.deepEqual(s.canvases, [[16, 9], [16, 9], [16, 9]]);
  assert.match(s.checks, /Run the analysis/);
  assert.match(s.feedback, /Waiting/);
  assert.equal(s.ticks, 0);
});

test('when the browser blocks automatic playback (iOS Low Power Mode) the clip is read by seeking', async () => {
  const p3 = await browser.newPage();
  await p3.addInitScript(() => {
    HTMLMediaElement.prototype.play = function () {
      const e = new DOMException('The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.', 'NotAllowedError');
      return Promise.reject(e);
    };
  });
  await p3.goto(base + '/');
  await p3.waitForFunction(() => /ready/.test(document.getElementById('engine-status').textContent), null, { timeout: 60000 });
  await p3.setInputFiles('#file', fx('person-pan.webm'));
  await p3.waitForFunction(() => window.__swingLab.scan !== null || !document.getElementById('banner').hidden, null, { timeout: 60000 });
  await p3.waitForFunction(() => document.getElementById('progress').hidden && window.__swingLab.busy === false, null, { timeout: 60000 });
  const s = await p3.evaluate(() => ({ method: window.__swingLab.scanMethod, n: window.__swingLab.scanSamples.length, still: window.__swingLab.scan.still, blank: window.__swingLab.scan.blank, cv: window.__swingLab.scan.intervalCV, banner: document.getElementById('banner').textContent, setDisabled: document.querySelector('.set').disabled, emptyShown: !document.getElementById('stage-empty').hidden }));
  assert.equal(s.method, 'seek');
  assert.ok(s.n > 20, `sampled ${s.n} frames by seeking`);
  assert.equal(s.still, false);
  assert.equal(s.blank, false);
  assert.ok(Number.isNaN(s.cv));
  assert.doesNotMatch(s.banner, /Playback failed/);
  assert.match(s.banner, /could not be checked/);
  assert.equal(s.setDisabled, false, 'marks can be set');
  assert.equal(s.emptyShown, false);
  await p3.close();
});

test('live camera: framing feedback, manual recording, and the recording loads as a clip', async () => {
  // A separate browser with Chromium's fake camera fed from a still photo of a person.
  const cam = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${fx('person-cam.y4m')}`] });
  try {
  const p4 = await cam.newPage({ viewport: { width: 390, height: 844 } });
  const errs = [];
  p4.on('pageerror', (e) => errs.push(e.message));
  await p4.goto(base + '/');
  await p4.waitForFunction(() => /ready/.test(document.getElementById('engine-status').textContent), null, { timeout: 60000 });
  await p4.click('#record');
  await p4.waitForFunction(() => document.getElementById('camera').open && window.__swingLabCamera()?.stream, null, { timeout: 30000 });
  // the fit check runs on real detections of the fake feed
  await p4.waitForFunction(() => window.__swingLabCamera().fit.ok, null, { timeout: 30000 });
  const auto = await p4.evaluate(() => ({ status: document.getElementById('cam-status').textContent, w: document.getElementById('cam-overlay').width, h: document.getElementById('cam-overlay').height }));
  assert.match(auto.status, /Good framing/);
  assert.deepEqual([auto.w, auto.h], [480, 640]);
  // auto mode: a still address starts a recording, and with no swing it is discarded at the limit
  await p4.selectOption('#cam-max', '5');
  await p4.waitForFunction(() => window.__swingLabCamera().recording, null, { timeout: 5000 });
  await p4.waitForFunction(() => !window.__swingLabCamera().recording, null, { timeout: 10000 });
  await p4.waitForFunction(() => /No swing seen/.test(document.getElementById('cam-status').textContent), null, { timeout: 5000 });
  assert.equal(await p4.evaluate(() => window.__swingLab.clip), null, 'a discarded auto recording never becomes a clip');
  // manual: record two seconds and stop
  await p4.click('#cam-mode .seg-btn[data-mode=manual]');
  await p4.click('#cam-rec');
  await p4.waitForFunction(() => window.__swingLabCamera().recording, null, { timeout: 5000 });
  await p4.waitForTimeout(2000);
  await p4.click('#cam-rec');
  await p4.waitForFunction(() => window.__swingLab.clip !== null && document.getElementById('progress').hidden && window.__swingLab.busy === false, null, { timeout: 60000 });
  const s = await p4.evaluate(() => ({ open: document.getElementById('camera').open, name: window.__swingLab.clip.name, dur: window.__swingLab.clip.duration, w: window.__swingLab.clip.width, h: window.__swingLab.clip.height, recInfo: !document.getElementById('rec-info').hidden, download: document.getElementById('rec-download').getAttribute('download'), banner: document.getElementById('banner').textContent }));
  assert.equal(s.open, false, 'camera dialog closes after recording');
  assert.match(s.name, /^swing-.*\.(mp4|webm)$/);
  assert.ok(s.dur > 1.5 && s.dur < 4, `recorded ${s.dur} s`);
  assert.deepEqual([s.w, s.h], [480, 640]);
  assert.equal(s.recInfo, true);
  assert.equal(s.download, s.name);
  assert.match(s.banner, /Nothing moves|^$/); // a still photo may be rejected as still; the file itself loaded
  assert.deepEqual(errs, []);
  } finally { await cam.close(); }
});

test('ball start: tap the ball on the rest frame, trace it through the following frames', async () => {
  await openClip('ball.webm');
  assert.doesNotMatch(await bannerText(), /blank|Nothing moves/); // the moving block makes it a moving clip
  // impact mark at 1.000 s: the last frame where the ball is still at rest
  await page.evaluate(async () => { const v = document.getElementById('video'); v.pause(); await new Promise((res) => { v.addEventListener('seeked', res, { once: true }); v.currentTime = 1.0; }); document.querySelector('.set[data-mark=impact]').click(); });
  await page.evaluate(() => { document.getElementById('panel-ball').open = true; });
  await page.click('#ball-rest .seg-btn[data-off="0"]');
  await page.waitForFunction(() => /Tap the ball/.test(document.getElementById('ball-note').textContent), null, { timeout: 20000 });
  const rest = await page.evaluate(() => window.__swingLab.ball.restT);
  assert.ok(Math.abs(rest - 1.0) < 0.02, `rest frame ${rest}`);
  // tap the ball (centre 127,307 in the 640×360 frame), slightly off-centre on purpose
  await page.evaluate(() => { const c = document.getElementById('ball-canvas'); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('click', { clientX: r.left + (129 / 640) * r.width, clientY: r.top + (305 / 360) * r.height, bubbles: true })); });
  assert.match(await text('#ball-mark-readout'), /Ball at 12[89], 30[456]/);
  await page.click('#trace-ball');
  await page.waitForFunction(() => window.__swingLab.ball?.result && window.__swingLab.busy === false, null, { timeout: 60000 });
  const r = await page.evaluate(() => { const b = window.__swingLab.ball.result; return { ok: b.ok, tracked: b.tracked, v: b.velocity, pts: b.points.map((p) => [Math.round(p.x), Math.round(p.y)]), reasons: b.reasons, frames: document.getElementById('b-frames').textContent, dir: document.getElementById('b-dir').textContent, strip: document.querySelectorAll('#ball-strip canvas').length }; });
  assert.equal(r.ok, true, r.reasons.join(' '));
  assert.ok(r.tracked >= 5, `tracked ${r.tracked}`);
  assert.ok(Math.abs(r.v.x - 18) <= 3 && Math.abs(r.v.y + 7) <= 3, `velocity ${JSON.stringify(r.v)} points ${JSON.stringify(r.pts)}`);
  assert.match(r.dir, /right \d+ px, up \d+ px/);
  assert.equal(r.strip, r.tracked);
  // the same tap on the mat, away from the ball, is refused with a reason
  await page.evaluate(() => { const c = document.getElementById('ball-canvas'); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('click', { clientX: r.left + (400 / 640) * r.width, clientY: r.top + (250 / 360) * r.height, bubbles: true })); });
  await page.click('#trace-ball');
  await page.waitForFunction(() => window.__swingLab.ball?.result && window.__swingLab.busy === false, null, { timeout: 60000 });
  assert.match(await text('#b-reasons'), /does not stand out|not found/);
});

test('a missing model file gives a helpful error', async () => {
  const p2 = await browser.newPage();
  await p2.route('**/vendor/models/pose_landmarker_lite.task', (route) => route.fulfill({ status: 404, body: 'missing' }));
  await p2.goto(base + '/');
  await p2.waitForFunction(() => /unavailable/.test(document.getElementById('engine-status').textContent), null, { timeout: 30000 });
  const msg = await p2.evaluate(() => document.getElementById('banner').textContent);
  assert.match(msg, /npm run setup/);
  await p2.close();
});

test('no uncaught page errors during the run', () => {
  assert.deepEqual(errors, []);
});
