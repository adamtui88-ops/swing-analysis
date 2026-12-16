// Swing Lab UI. State lives here; math lives in measure.js; pose in pose.js.
import {
  THRESHOLDS, LM, validateMarks, tempo, formatRatio, torsoTiltChange, hipShiftFromLandmarks, hipShiftRelativeToTarget,
  checkMarkFrames, checkSwingShape, checkViewFit, checkStance, checkAnkleDrift, analyzeScan, wristMotionFrac,
  estimateMarks, midpoint, borderDiff, torsoTiltDeg, handPoint, median, keyVisibilityOk,
} from './measure.js';
import { PoseEngine, drawPose } from './pose.js';
import { loadClip, seekTo, decodeFrame, scanClip, sampleLuminance, SCAN_W, SCAN_H } from './video.js';
import { buildFeedback } from './feedback.js';
import { drawTrace, drawTimeline } from './draw.js';
import { CameraSession } from './camera.js';
import { trackBall, launchAngleDeg, BALL } from './ball.js';

const $ = (id) => document.getElementById(id);
const els = {
  file: $('file'), view: $('view'), target: $('target'), targetWrap: $('target-wrap'), clipInfo: $('clip-info'),
  video: $('video'), overlay: $('overlay'), stageEmpty: $('stage-empty'), play: $('play'), speed: $('speed'),
  timeline: $('timeline'), ticks: $('ticks'), time: $('time-readout'), fps: $('fps-readout'),
  estimate: $('estimate'), estimateNote: $('estimate-note'), useEstimates: $('use-estimates'), analyze: $('analyze'),
  progress: $('progress'), banner: $('banner'), engineStatus: $('engine-status'), engineInfo: $('engine-info'),
  tBack: $('t-back'), tDown: $('t-down'), tRatio: $('t-ratio'), tErrors: $('t-errors'), tFlags: $('t-flags'),
  saveRef: $('save-ref'), refReadout: $('ref-readout'), clearRef: $('clear-ref'),
  checks: $('checks'), frames: $('frames'), feedback: $('feedback'),
  mDtl: $('measure-dtl'), mFaceon: $('measure-faceon'), mHead: $('measure-head'), mNone: $('measure-none'),
  mode: $('mode'), infoBtn: $('info-btn'), info: $('info'), scanToggle: $('scan-toggle'), trace: $('trace'), traceNote: $('trace-note'),
  metrics: $('metrics'), timelineCanvas: $('timeline-canvas'), sound: $('sound'),
  record: $('record'), camera: $('camera'), camVideo: $('cam-video'), camOverlay: $('cam-overlay'), camStatus: $('cam-status'),
  camHint: $('cam-hint'), camClose: $('cam-close'), camFlip: $('cam-flip'), camMode: $('cam-mode'), camMax: $('cam-max'), camRec: $('cam-rec'), camInfo: $('cam-info'),
  recInfo: $('rec-info'), recDownload: $('rec-download'),
  ballRest: $('ball-rest'), ballCanvas: $('ball-canvas'), ballZoom: $('ball-zoom'), ballMarkReadout: $('ball-mark-readout'),
  traceBall: $('trace-ball'), ballNote: $('ball-note'), ballResult: $('ball-result'), ballReasons: $('b-reasons'), ballStrip: $('ball-strip'),
};
const MARKS = ['takeaway', 'top', 'impact'];

const state = {
  engine: new PoseEngine(),
  engineError: null,
  clip: null,            // { url, duration, width, height, name }
  clipToken: 0,
  marks: { takeaway: NaN, top: NaN, impact: NaN },
  markSource: { takeaway: null, top: null, impact: null }, // 'user' | 'ai'
  estimates: null,       // { takeaway, top, impact } AI estimates, never used until accepted
  scan: null,            // analyzeScan() output
  scanSamples: null,
  scanMethod: null,
  analysis: null,        // last analysis result (frames + measurements)
  frameStep: 1 / 30,
  busy: false,
  reference: loadReference(),
  mode: 'guided',        // 'guided' plays takeaway → impact and pauses; 'full' plays the whole clip
  showOverlay: true,
  poseScan: null,        // [{ t, px, hand, wrist, nose, tilt }] from "Scan swing"; drives traces + AI estimates
  stopAt: Infinity,
  ball: null,            // { restOffset, restT, mark:{x,y}, result } 2D ball start tracking
};
window.__swingLab = state; // exposed for tests only; holds no clip data beyond what the page already has

// ---------- helpers ----------
function showBanner(msg, kind = 'error') {
  els.banner.hidden = !msg;
  els.banner.textContent = msg || '';
  els.banner.className = 'banner' + (kind === 'info' ? ' info' : '');
}
function setProgress(frac, label) {
  if (frac == null) { els.progress.hidden = true; return; }
  els.progress.hidden = false;
  els.progress.querySelector('.bar').style.width = `${Math.round(frac * 100)}%`;
  els.progress.querySelector('.label').textContent = label || '';
}
function fmt(t) { return Number.isFinite(t) ? `${t.toFixed(3)} s` : 'not set'; }
function setEnabled(enabled) {
  for (const b of document.querySelectorAll('.step, .set')) b.disabled = !enabled;
  els.play.disabled = els.speed.disabled = els.sound.disabled = els.timeline.disabled = !enabled;
  els.estimate.disabled = !enabled || !state.engine.ready;
  refreshMarksUI();
}
function loadReference() {
  try { return JSON.parse(localStorage.getItem('swinglab.reference') || 'null'); } catch { return null; }
}
function saveReference(ref) {
  state.reference = ref;
  if (ref) localStorage.setItem('swinglab.reference', JSON.stringify(ref)); else localStorage.removeItem('swinglab.reference');
  renderReference();
}
function renderReference() {
  const r = state.reference;
  els.refReadout.textContent = r ? `Good shot: ${r.backswing.toFixed(2)} s back, ${r.downswing.toFixed(2)} s down, ${formatRatio(r.ratio)} (${r.name || 'saved clip'})` : 'No reference saved yet.';
  els.clearRef.hidden = !r;
}

// ---------- engine ----------
async function initEngine() {
  try {
    const info = await state.engine.load({ numPoses: 2 });
    els.engineStatus.textContent = 'Pose engine ready (on device)';
    els.engineStatus.className = 'pill pill-ok';
    els.engineInfo.textContent = `${info.package}, ${info.model}, ${info.runningMode} mode, up to ${info.numPoses} people, ${info.delegate}`;
    if (state.clip) els.estimate.disabled = false;
  } catch (e) {
    state.engineError = e;
    els.engineStatus.textContent = 'Pose engine unavailable';
    els.engineStatus.className = 'pill pill-bad';
    showBanner(e.message);
  }
}

// ---------- clip lifecycle ----------
function resetForNewClip() {
  // Clear old marks, overlays, measurements and the previous object URL.
  if (state.clip?.url) URL.revokeObjectURL(state.clip.url);
  state.clip = null;
  state.marks = { takeaway: NaN, top: NaN, impact: NaN };
  state.markSource = { takeaway: null, top: null, impact: null };
  state.estimates = null;
  state.scan = null;
  state.scanSamples = null;
  state.analysis = null;
  state.poseScan = null;
  state.stopAt = Infinity;
  state.ball = null;
  resetBallUI();
  state.frameStep = 1 / 30;
  els.overlay.getContext('2d').clearRect(0, 0, els.overlay.width, els.overlay.height);
  els.ticks.innerHTML = '';
  els.useEstimates.hidden = true;
  els.recInfo.hidden = true;
  els.estimateNote.textContent = '';
  els.fps.textContent = '';
  els.checks.innerHTML = '<li class="muted">Run the analysis to see checks.</li>';
  els.feedback.className = 'feedback muted';
  els.feedback.textContent = 'Waiting for an analysis.';
  els.mDtl.hidden = els.mFaceon.hidden = els.mHead.hidden = true;
  els.mNone.hidden = false;
  els.mNone.textContent = 'Run the analysis to see measurements.';
  els.tFlags.textContent = '';
  renderTrace(0);
  renderTimelineCanvas(0);
  renderMetrics(0);
  for (const fig of els.frames.querySelectorAll('.frame')) {
    const c = fig.querySelector('canvas');
    c.width = 16; c.height = 9;
    c.getContext('2d').clearRect(0, 0, 16, 9);
    fig.querySelector('.neighbors').innerHTML = '';
  }
  showBanner('');
  renderTempo();
  refreshMarksUI();
}

async function onFileChosen(file) {
  if (!file) return;
  state.busy = true;
  resetForNewClip();
  const token = ++state.clipToken;
  els.video.removeAttribute('src');
  els.video.load();
  try {
    const clip = await loadClip(els.video, file);
    if (token !== state.clipToken) { URL.revokeObjectURL(clip.url); return; }
    state.clip = clip;
    els.stageEmpty.hidden = true;
    els.overlay.width = clip.width; els.overlay.height = clip.height;
    els.timeline.max = clip.duration;
    els.clipInfo.textContent = `${clip.name} · ${clip.width}×${clip.height} · ${clip.duration.toFixed(2)} s · ${(clip.size / 1e6).toFixed(1)} MB`;
    setEnabled(true);
    // Playback scan: frame timing, blank/still detection, camera steadiness hint.
    setProgress(0, 'Reading the clip…');
    const scanned = await scanClip(els.video, { onProgress: (f) => setProgress(f, 'Reading the clip…'), shouldAbort: () => token !== state.clipToken });
    if (token !== state.clipToken) return;
    state.scanSamples = scanned.samples;
    state.scanMethod = scanned.method;
    state.scan = analyzeScan(scanned.samples, { width: SCAN_W, height: SCAN_H, timingKnown: scanned.timingKnown !== false });
    if (Number.isFinite(state.scan.fps) && state.scan.fps > 5 && state.scan.fps < 240) {
      state.frameStep = 1 / state.scan.fps;
      els.fps.textContent = `~${state.scan.fps.toFixed(1)} fps from frame timing`;
      for (const b of document.querySelectorAll('.step')) {
        if (Math.abs(Number(b.dataset.step)) > 0.01) b.dataset.step = (Math.sign(Number(b.dataset.step)) * state.frameStep).toFixed(5);
      }
    }
    setProgress(null);
    if (state.scan.blank || state.scan.still) {
      showBanner(state.scan.reasons.join('\n'));
      setEnabled(false);
      els.timeline.disabled = false; els.play.disabled = false;
    } else if (state.scan.warnings.length) {
      showBanner(state.scan.warnings.join('\n'), 'info');
    }
    els.video.playbackRate = Number(els.speed.dataset.rate);
    updateTimeUI();
  } catch (e) {
    if (token !== state.clipToken) return;
    setProgress(null);
    showBanner(e.message);
    if (!state.clip) { els.stageEmpty.hidden = false; els.clipInfo.textContent = ''; }
    setEnabled(false);
  } finally {
    state.busy = false;
  }
}

// ---------- transport ----------
function updateTimeUI() {
  const t = els.video.currentTime || 0;
  els.time.textContent = `${t.toFixed(3)} s`;
  if (document.activeElement !== els.timeline) els.timeline.value = t;
  els.play.textContent = els.video.paused ? '▶' : '❚❚';
  els.play.setAttribute('aria-label', els.video.paused ? 'Play' : 'Pause');
  for (const b of document.querySelectorAll('.go')) b.classList.toggle('active', Number.isFinite(state.marks[b.dataset.mark]) && Math.abs(state.marks[b.dataset.mark] - t) < 0.04);
  drawOverlayForTime(t);
  renderTrace(t);
  renderTimelineCanvas(t);
  renderMetrics(t);
}
els.video.addEventListener('timeupdate', updateTimeUI);
els.video.addEventListener('seeked', updateTimeUI);
els.video.addEventListener('play', () => { updateTimeUI(); watchPlayback(); });
els.video.addEventListener('pause', updateTimeUI);
els.video.addEventListener('ended', updateTimeUI);
// While playing, refresh the overlays every video frame and stop at the guided end point.
function watchPlayback() {
  const v = els.video;
  if (v.paused || v.ended) return;
  if (v.currentTime >= state.stopAt) { v.pause(); v.currentTime = state.stopAt; return; }
  updateTimeUI();
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => watchPlayback()); else setTimeout(watchPlayback, 40);
}
function startPlayback() {
  const v = els.video;
  v.playbackRate = Number(els.speed.dataset.rate);
  state.stopAt = Infinity;
  if (state.mode === 'guided') {
    const a = state.marks.takeaway, c = state.marks.impact;
    if (Number.isFinite(a) && Number.isFinite(c) && c > a) {
      if (v.currentTime < a - 0.005 || v.currentTime >= c - 0.005) v.currentTime = a;
      state.stopAt = c;
    }
  }
  v.play().catch((e) => showBanner(`Playback failed: ${e.message}`));
}
els.play.addEventListener('click', () => { if (els.video.paused) startPlayback(); else els.video.pause(); });
const RATES = [1, 0.5, 0.25];
els.speed.addEventListener('click', () => {
  const cur = Number(els.speed.dataset.rate);
  const next = RATES[(RATES.indexOf(cur) + 1) % RATES.length];
  els.speed.dataset.rate = String(next);
  els.speed.textContent = `${next}×`;
  els.video.playbackRate = next;
});
els.sound.addEventListener('click', () => {
  els.video.muted = !els.video.muted;
  els.sound.textContent = els.video.muted ? 'Sound off' : 'Sound on';
  els.sound.setAttribute('aria-pressed', String(!els.video.muted));
});
for (const b of els.mode.querySelectorAll('.seg-btn')) {
  b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    for (const x of els.mode.querySelectorAll('.seg-btn')) { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', String(x === b)); }
    if (state.mode === 'full') state.stopAt = Infinity;
  });
}
els.scanToggle.addEventListener('click', () => {
  state.showOverlay = !state.showOverlay;
  els.scanToggle.textContent = state.showOverlay ? 'Scan on' : 'Scan off';
  els.scanToggle.setAttribute('aria-pressed', String(state.showOverlay));
  updateTimeUI();
});
els.infoBtn.addEventListener('click', () => { if (els.info.showModal) els.info.showModal(); else els.info.setAttribute('open', ''); });
els.timeline.addEventListener('input', () => { els.video.pause(); els.video.currentTime = Number(els.timeline.value); });
for (const b of document.querySelectorAll('.step')) {
  b.addEventListener('click', async () => {
    els.video.pause();
    await seekTo(els.video, els.video.currentTime + Number(b.dataset.step)).catch((e) => showBanner(e.message));
    updateTimeUI();
  });
}

// ---------- marks ----------
function refreshMarksUI() {
  for (const m of MARKS) {
    $(`mv-${m}`).textContent = fmt(state.marks[m]);
    const src = state.markSource[m];
    const el = $(`ms-${m}`);
    el.textContent = src === 'user' ? 'user-selected' : src === 'ai' ? 'AI estimate (accepted)' : '';
    el.className = 'mark-src' + (src === 'ai' ? ' ai' : '');
    document.querySelector(`.go[data-mark=${m}]`).disabled = !Number.isFinite(state.marks[m]);
  }
  els.analyze.disabled = !(state.clip && state.engine.ready && validateMarks(state.marks, state.clip.duration).ok && !state.scan?.blank && !state.scan?.still);
  els.saveRef.disabled = !tempo(state.marks).ok;
  renderTicks();
  renderTempo();
  refreshBallPanel();
}
function renderTicks() {
  els.ticks.innerHTML = '';
  if (!state.clip) return;
  const add = (t, cls, title) => {
    if (!Number.isFinite(t)) return;
    const d = document.createElement('div');
    d.className = `tick ${cls}`;
    d.style.left = `${(t / state.clip.duration) * 100}%`;
    d.title = title;
    els.ticks.appendChild(d);
  };
  for (const m of MARKS) add(state.marks[m], 'user', `${m} (${state.markSource[m] || 'user'})`);
  if (state.estimates) for (const m of MARKS) add(state.estimates[m], 'ai', `AI estimate: ${m}`);
}
function renderTempo() {
  const r = tempo(state.marks);
  els.tBack.textContent = Number.isFinite(r.backswing) ? `${r.backswing.toFixed(3)} s` : '–';
  els.tDown.textContent = Number.isFinite(r.downswing) ? `${r.downswing.toFixed(3)} s` : '–';
  els.tRatio.textContent = formatRatio(r.ratio);
  const allSet = MARKS.every((m) => Number.isFinite(state.marks[m]));
  els.tErrors.textContent = allSet ? r.errors.join('\n') : '';
  const flags = [];
  if (state.scan?.intervalCV > THRESHOLDS.FRAME_INTERVAL_CV_MAX) flags.push('Frame timing varies in this clip; these are file timestamps and may not be real time.');
  if (state.clip && r.ok) flags.push('Times are video timestamps from the file, not a stopwatch.');
  els.tFlags.textContent = flags.join(' ');
}
for (const b of document.querySelectorAll('.set')) {
  b.addEventListener('click', () => {
    const m = b.dataset.mark;
    state.marks[m] = els.video.currentTime;
    state.markSource[m] = 'user';
    state.analysis = null;
    refreshMarksUI();
  });
}
for (const b of document.querySelectorAll('.go')) {
  b.addEventListener('click', async () => {
    els.video.pause();
    await seekTo(els.video, state.marks[b.dataset.mark]).catch((e) => showBanner(e.message));
    updateTimeUI();
  });
}
els.view.addEventListener('change', () => { els.targetWrap.hidden = els.view.value !== 'faceon'; state.analysis = null; });
els.saveRef.addEventListener('click', () => {
  const r = tempo(state.marks);
  if (r.ok) saveReference({ backswing: r.backswing, downswing: r.downswing, ratio: r.ratio, name: state.clip?.name, savedAt: new Date().toISOString() });
});
els.clearRef.addEventListener('click', () => saveReference(null));
renderReference();

// ---------- overlay on the main stage ----------
function drawOverlayForTime(t) {
  const ctx = els.overlay.getContext('2d');
  ctx.clearRect(0, 0, els.overlay.width, els.overlay.height);
  if (!state.showOverlay) return;
  const exact = analysedFrameAt(t);
  if (exact) { exact.poses.forEach((p, i) => drawPose(ctx, p, { dim: i > 0, radius: Math.max(3, els.overlay.width / 240) })); return; }
  const s = scanSampleAt(t);
  if (s?.px) drawPose(ctx, s.px, { color: '#4caf7a', radius: Math.max(2.5, els.overlay.width / 300) });
}
function analysedFrameAt(t) {
  if (!state.analysis) return null;
  for (const m of MARKS) for (const f of state.analysis.frames[m] || []) if (Math.abs(f.actual - t) < 0.012) return f;
  return null;
}
function scanSampleAt(t, tol) {
  if (!state.poseScan?.length) return null;
  let best = null, bestD = Infinity;
  for (const s of state.poseScan) { const d = Math.abs(s.t - t); if (d < bestD) { bestD = d; best = s; } }
  const limit = tol ?? Math.max(0.06, (state.poseScanStep || 0) * 0.75);
  return bestD <= limit ? best : null;
}
function currentPoseAt(t) {
  const f = analysedFrameAt(t);
  if (f?.poses?.length) return f.poses[0];
  return scanSampleAt(t)?.px || null;
}

// ---------- trace pane, timeline curves, metric chips ----------
function markHands() {
  const out = [];
  for (const m of MARKS) {
    const t = state.marks[m];
    if (!Number.isFinite(t)) continue;
    const pose = currentPoseAt(t);
    out.push({ name: m, label: { takeaway: 'TA', top: 'TOP', impact: 'IMP' }[m], t, hand: pose ? handPoint(pose) : null });
  }
  return out;
}
function renderTrace(t) {
  if (!state.clip) { drawTrace(els.trace, { samples: [], placeholder: 'Hand path appears here' }); return; }
  drawTrace(els.trace, {
    samples: state.poseScan || [],
    pathFrom: Number.isFinite(state.marks.takeaway) ? state.marks.takeaway - 0.05 : -Infinity,
    currentT: t,
    pose: currentPoseAt(t),
    marks: markHands(),
    ball: state.ball?.result?.points || [],
    placeholder: state.engine.ready ? 'Tap "Scan swing" to see the hand path' : 'Pose engine not ready',
  });
}
function renderTimelineCanvas(t) {
  const scan = state.poseScan || [];
  const series = scan.length ? [
    { color: '#2a9d5c', points: scan.map((s) => ({ t: s.t, v: s.tilt })) },
    { color: '#e8822a', points: scan.map((s) => ({ t: s.t, v: s.hand ? -s.hand.y : NaN })) },
    { color: '#7b5cc4', points: scan.map((s) => ({ t: s.t, v: s.nose ? -s.nose.y : NaN })) },
  ] : [];
  const marks = MARKS.map((m) => ({ t: state.marks[m], kind: 'user' }));
  if (state.estimates) for (const m of MARKS) marks.push({ t: state.estimates[m], kind: 'ai' });
  drawTimeline(els.timelineCanvas, { duration: state.clip?.duration, currentT: state.clip ? t : NaN, series, marks });
}
function renderMetrics(t) {
  const chips = els.metrics.querySelectorAll('.metric');
  const set = (i, label, value) => { chips[i].childNodes[1].textContent = label + ' '; chips[i].querySelector('b').textContent = value; };
  const a = state.analysis;
  const r = tempo(state.marks);
  set(0, 'Tempo', r.ok ? formatRatio(r.ratio) : '–');
  if (a && !a.hardFail && (a.tilt || a.hip)) {
    if (a.tilt) set(1, 'Torso tilt', Number.isFinite(a.tilt.change) ? `${a.tilt.takeaway.toFixed(0)}° → ${a.tilt.impact.toFixed(0)}°` : '–');
    else set(1, 'Hip shift', Number.isFinite(a.hip.percent) ? `${a.hip.percent > 0 ? '+' : ''}${a.hip.percent.toFixed(0)}%` : '–');
    set(2, 'Head height', a.head && Number.isFinite(a.head.change) ? `${a.head.change > 0 ? '+' : ''}${a.head.change.toFixed(0)} px` : '–');
    return;
  }
  // Live values at the playhead from the pose scan (estimates, not the checked measurement).
  const pose = currentPoseAt(t);
  const tilt = pose ? torsoTiltDeg(pose) : NaN;
  set(1, 'Torso tilt', Number.isFinite(tilt) ? `${tilt.toFixed(0)}°` : '–');
  const ref = Number.isFinite(state.marks.takeaway) ? currentPoseAt(state.marks.takeaway) : state.poseScan?.find((s) => s.px)?.px;
  const head = pose && ref && pose[LM.NOSE].visibility >= 0.5 && ref[LM.NOSE].visibility >= 0.5 ? pose[LM.NOSE].y - ref[LM.NOSE].y : NaN;
  set(2, 'Head height', Number.isFinite(head) ? `${head > 0 ? '+' : ''}${head.toFixed(0)} px` : '–');
}

// ---------- AI estimates ----------
els.estimate.addEventListener('click', async () => {
  if (!state.clip || !state.engine.ready || state.busy) return;
  state.busy = true;
  const token = state.clipToken;
  const video = els.video;
  const canvas = document.createElement('canvas');
  const step = Math.max(2 * state.frameStep, state.clip.duration / 80);
  const fine = Math.max(THRESHOLDS.NEIGHBOR_OFFSET_S, state.frameStep);
  const samples = [];
  const sampleAt = async (t) => {
    const { actual } = await decodeFrame(video, t, canvas);
    if (samples.some((s) => Math.abs(s.t - actual) < 1e-3)) return;
    const { poses } = state.engine.detect(canvas);
    const p = poses[0] || null;
    // Hand point: wrist midpoint when both wrists are tracked, else the better wrist
    // (near impact one wrist is often hidden). Used for the trace and the estimate.
    const hand = p && (p[LM.LEFT_WRIST].visibility >= 0.5 || p[LM.RIGHT_WRIST].visibility >= 0.5) ? handPoint(p) : null;
    samples.push({
      t: actual,
      px: p,
      wrist: hand,
      hand,
      nose: p && p[LM.NOSE].visibility >= 0.5 ? { x: p[LM.NOSE].x, y: p[LM.NOSE].y } : null,
      tilt: p ? torsoTiltDeg(p) : NaN,
    });
  };
  try {
    video.pause();
    // Pass 1: coarse samples over the whole clip (traces + a first estimate).
    for (let t = 0; t <= state.clip.duration; t += step) {
      if (token !== state.clipToken) return;
      setProgress((t / state.clip.duration) * 0.7, 'Scanning the swing (AI)…');
      await sampleAt(t);
    }
    let est = estimateMarks(samples, state.clip.height);
    // Pass 2: frame-by-frame samples around the coarse takeaway and from the top
    // through impact, so the estimate is not limited to the coarse step.
    if (est.ok) {
      const ranges = [[est.marks.takeaway - step, est.marks.takeaway + step], [est.marks.top - 2 * step, est.marks.impact + 2 * step]];
      const total = ranges.reduce((n, [a, b]) => n + (b - a) / fine, 0);
      let done = 0;
      for (const [a, b] of ranges) {
        for (let t = Math.max(0, a); t <= Math.min(state.clip.duration, b); t += fine) {
          if (token !== state.clipToken) return;
          setProgress(0.7 + 0.3 * (done++ / total), 'Refining the marks frame by frame…');
          await sampleAt(t);
        }
      }
      samples.sort((x, y) => x.t - y.t);
      est = estimateMarks(samples, state.clip.height);
    }
    // Snap each estimate to the nearest well-tracked frame within two frames, because the
    // analysis needs every key point visible (≥ 0.60) at the mark; near impact the far
    // ankle is often hidden for a frame or two.
    if (est.ok) {
      const tracked = (s) => !!(s.px && keyVisibilityOk(s.px));
      // A neighbour must be a different decoded frame (at least 0.4 frame away) within two frames.
      const isNb = (o, s) => { const d = Math.abs(o.t - s.t); return d >= 0.4 * fine && d <= 2 * fine && tracked(o); };
      const trackedSides = (s) => (samples.some((o) => o.t < s.t && isNb(o, s)) ? 1 : 0) + (samples.some((o) => o.t > s.t && isNb(o, s)) ? 1 : 0);
      for (const m of MARKS) {
        const t0 = est.marks[m];
        const near = samples.filter((s) => Math.abs(s.t - t0) <= 2 * fine + 1e-3 && tracked(s))
          .map((s) => ({ s, sides: trackedSides(s), d: Math.abs(s.t - t0) }))
          .sort((x, y) => y.sides - x.sides || x.d - y.d);
        if (near.length) est.marks[m] = near[0].s.t;
      }
      if (!(est.marks.takeaway < est.marks.top && est.marks.top < est.marks.impact)) est = { ok: false, reasons: ['Estimated marks were not in order after snapping to well-tracked frames.'] };
    }
    state.poseScan = samples;
    state.poseScanStep = step;
    els.traceNote.textContent = `2D · ${samples.filter((s) => s.px).length}/${samples.length} tracked`;
    if (!est.ok) {
      state.estimates = null;
      els.estimateNote.textContent = `AI could not estimate: ${est.reasons.join(' ')}`;
      els.useEstimates.hidden = true;
    } else {
      state.estimates = est.marks;
      els.estimateNote.textContent = `AI estimates (not yet used): takeaway ${est.marks.takeaway.toFixed(2)} s, top ${est.marks.top.toFixed(2)} s, impact ${est.marks.impact.toFixed(2)} s. They come from the hand path only: "top" is where the hands are highest, which can be a few frames before the club reverses, and "impact" is the lowest well-tracked hand position. Check them on the frames before accepting.`;
      els.useEstimates.hidden = false;
    }
    renderTicks();
  } catch (e) {
    showBanner(e.message);
  } finally {
    setProgress(null);
    state.busy = false;
    await seekTo(video, Number.isFinite(state.marks.takeaway) ? state.marks.takeaway : 0).catch(() => {});
    updateTimeUI();
  }
});
els.useEstimates.addEventListener('click', () => {
  if (!state.estimates) return;
  for (const m of MARKS) { state.marks[m] = state.estimates[m]; state.markSource[m] = 'ai'; }
  state.analysis = null;
  refreshMarksUI();
});

// ---------- analysis ----------
els.analyze.addEventListener('click', () => runAnalysis().catch((e) => { setProgress(null); showBanner(e.message); state.busy = false; }));

async function runAnalysis() {
  if (state.busy || !state.clip || !state.engine.ready) return;
  const v = validateMarks(state.marks, state.clip.duration);
  if (!v.ok) { showBanner(v.errors.join('\n')); return; }
  if (state.scan?.blank || state.scan?.still) { showBanner(state.scan.reasons.join('\n')); return; }
  state.busy = true;
  showBanner('');
  const token = state.clipToken;
  const video = els.video;
  const { width, height, duration } = state.clip;
  const view = els.view.value;
  const canvas = document.createElement('canvas');
  const scratch = document.createElement('canvas');
  video.pause();
  // Neighbour frames: about one frame either side. We use the measured frame
  // step (or 33 ms) plus a small margin so a seek does not land on the same
  // decoded frame, and we step again if the browser still returns the same frame.
  const step = Math.max(THRESHOLDS.NEIGHBOR_OFFSET_S, state.frameStep || 0) + 0.002;
  const offsets = [-step, 0, step];
  const frames = { takeaway: [], top: [], impact: [] };
  const lum = {};
  let n = 0;
  for (const m of MARKS) {
    let centerActual = null;
    for (const off of [0, -step, step]) {
      if (token !== state.clipToken) return;
      setProgress(n++ / 9, `Decoding and tracking ${m} frame (${off >= 0 ? '+' : ''}${Math.round(off * 1000)} ms)…`);
      let t = Math.min(duration, Math.max(0, state.marks[m] + off));
      let { actual } = await decodeFrame(video, t, canvas);
      let tries = 0;
      while (off !== 0 && centerActual !== null && Math.abs(actual - centerActual) < 1e-3 && tries < 3) {
        // Same frame as the mark: nudge further in the same direction.
        t = Math.min(duration, Math.max(0, t + Math.sign(off) * step * 0.5));
        ({ actual } = await decodeFrame(video, t, canvas));
        tries++;
      }
      const { poses } = state.engine.detect(canvas);
      const bmp = await createImageBitmap(canvas);
      const distinct = off === 0 || Math.abs(actual - centerActual) >= 1e-3;
      frames[m].push({ offset: off, requested: t, actual, poses, bitmap: bmp, distinct });
      if (off === 0) { centerActual = actual; lum[m] = sampleLuminance(video, scratch); }
    }
    frames[m].sort((a, b) => a.offset - b.offset);
  }
  setProgress(null);
  if (token !== state.clipToken) return;

  // ----- checks -----
  const checks = [];
  const add = (status, text) => checks.push({ status, text });
  const markChecks = {};
  for (const m of MARKS) {
    markChecks[m] = checkMarkFrames(frames[m].filter((f) => f.distinct), width, height);
    if (markChecks[m].ok) add('ok', `${cap(m)} frame: one golfer tracked with all key points visible (≥ ${THRESHOLDS.VISIBILITY_MIN}) here and in ${markChecks[m].neighborsOk} nearby frame(s).`);
    else for (const r of markChecks[m].reasons) add('fail', `${cap(m)} frame: ${r}`);
    for (const w of markChecks[m].warnings || []) add('warn', `${cap(m)} frame: ${w}`);
    if (frames[m].some((f) => !f.distinct)) add('warn', `${cap(m)}: a neighbouring seek returned the same decoded frame; only distinct frames were used.`);
  }
  const allMarksOk = MARKS.every((m) => markChecks[m].ok);
  const P = {};
  for (const m of MARKS) P[m] = markChecks[m].primary;
  let shape = null, viewFit = null, drift = null, stance = null, stillGolfer = null;
  if (allMarksOk) {
    const sameOrder = state.marks.takeaway < state.marks.top && state.marks.top < state.marks.impact;
    add(sameOrder ? 'ok' : 'fail', 'Marks are in order: takeaway < top < impact.');
    stillGolfer = wristMotionFrac(P.takeaway, P.top, P.impact, height);
    if (stillGolfer < THRESHOLDS.STILL_WRIST_MOTION_FRAC) add('fail', `The hands barely move between the marks (${(stillGolfer * 100).toFixed(1)}% of frame height). This may be a still clip or the marks are wrong.`);
    else add('ok', `The hands move ${(stillGolfer * 100).toFixed(0)}% of the frame height across the marks.`);
    shape = checkSwingShape(P.takeaway, P.top, P.impact);
    if (shape.ok) add('ok', 'Hands rise toward the shoulders or above at the top and come back down near impact.');
    else for (const r of shape.reasons) add('fail', r);
    viewFit = checkViewFit(P.takeaway, view);
    if (viewFit.ok) add('ok', `Body orientation fits the ${view === 'dtl' ? 'down-the-line' : 'face-on'} view (shoulder separation ${viewFit.ratio.toFixed(2)}× torso length).`);
    else for (const r of viewFit.reasons) add('fail', r);
    drift = checkAnkleDrift(P.takeaway, P.impact, height);
    if (drift.ok) add('ok', `Camera and feet look steady (ankle midpoint moved ${(drift.driftFrac * 100).toFixed(1)}% of frame height).`);
    else for (const r of drift.reasons) add('warn', r);
    if (view === 'faceon') {
      stance = checkStance(P.takeaway, width);
      if (stance.ok) add('ok', `Feet are well separated on screen (${stance.stancePx.toFixed(0)} px).`);
      else for (const r of stance.reasons) add('fail', r);
    }
  }
  const border = borderDiff(lum.takeaway, lum.impact, SCAN_W, SCAN_H);
  if (border > THRESHOLDS.BORDER_MOTION_MAX) add('warn', `The frame edges changed between takeaway and impact (${border.toFixed(1)}/255). The camera may have moved.`);
  else add('ok', `Frame edges stayed similar between takeaway and impact (${border.toFixed(1)}/255), consistent with a fixed camera.`);
  if (state.scan) {
    if (state.scan.intervalCV > THRESHOLDS.FRAME_INTERVAL_CV_MAX) add('warn', `Frame timing varies (interval spread ${(state.scan.intervalCV * 100).toFixed(0)}%). Speed may not be constant; tempo times are file timestamps.`);
    else if (Number.isFinite(state.scan.intervalCV)) add('ok', `Frame timing is regular (~${state.scan.fps.toFixed(1)} fps, spread ${(state.scan.intervalCV * 100).toFixed(0)}%). Playback speed treated as constant.`);
    else if (state.scanMethod === 'seek') add('warn', 'Frame timing was not checked: the browser blocked automatic playback (for example iOS Low Power Mode), so the clip was read by seeking instead. Tempo uses file timestamps.');
  }
  for (const m of MARKS) add('ok', `${cap(m)} mark at ${state.marks[m].toFixed(3)} s is ${state.markSource[m] === 'ai' ? 'an AI estimate you accepted' : 'user-selected'}; frame decoded at ${frames[m][1].actual.toFixed(3)} s.`);

  const hardFail = checks.some((c) => c.status === 'fail');

  // ----- measurements -----
  const tempoResult = tempo(state.marks);
  let tilt = null, hip = null, head = null;
  if (allMarksOk && !hardFail) {
    const good = (m) => frames[m].map((f, i) => ({ f, ok: i === 1 || (f.poses.length && checkMarkFrames([{ offset: 0, poses: f.poses }, { offset: 1, poses: f.poses }], width, height).ok) })).filter((x) => x.ok).map((x) => x.f.poses[0]);
    // Head height: nose y at impact minus nose y at takeaway, pixels, y down (negative = head higher).
    const noseA = good('takeaway').map((p) => p[LM.NOSE].y), noseB = good('impact').map((p) => p[LM.NOSE].y);
    head = { takeaway: median(noseA), impact: median(noseB), change: median(noseB) - median(noseA), spread: Math.max(Math.max(...noseA) - Math.min(...noseA), Math.max(...noseB) - Math.min(...noseB)) };
    if (view === 'dtl') {
      tilt = torsoTiltChange(good('takeaway'), good('impact'));
    } else {
      const sets = good('takeaway').flatMap((a) => good('top').map((b) => hipShiftFromLandmarks(a, b).percent)).filter(Number.isFinite);
      const main = hipShiftFromLandmarks(P.takeaway, P.top);
      const spread = sets.length ? Math.max(...sets) - Math.min(...sets) : NaN;
      hip = { ...main, spread, reliable: Number.isFinite(spread) && spread <= 10, relative: hipShiftRelativeToTarget(main.screenDirection, els.target.value) };
    }
  }
  state.analysis = { frames, checks, tempoResult, tilt, hip, head, view, hardFail };

  renderChecks(checks);
  renderFrames(frames, markChecks);
  renderMeasurements(view, tilt, hip, head);
  if (hardFail) {
    els.feedback.className = 'feedback';
    const fails = checks.filter((c) => c.status === 'fail').map((c) => c.text);
    const aiMarks = MARKS.some((m) => state.markSource[m] === 'ai');
    const markProblem = fails.some((f) => /mark|frame/i.test(f));
    els.feedback.innerHTML = `<div class="box withheld"><span class="label">No suggestion</span>
      <p><strong>These checks failed:</strong></p><ul>${fails.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <p>${markProblem ? `${aiMarks ? 'The AI estimates look wrong for this clip. ' : ''}Open "The three frames" below to see which mark is off, jump to it, step a frame or two to a moment where the whole body is tracked, press "Set at this time", then analyze again.` : 'Refilm a clearer clip: fixed camera at hand height, good light, only you in frame, head, hands and feet visible, one full swing at normal speed.'}</p></div>`;
  } else {
    renderFeedback(buildFeedback({ view, tempoResult, tilt, hip, targetOnScreen: els.target.value, reference: state.reference, warnings: checks.filter((c) => c.status === 'warn').map((c) => c.text) }));
  }
  state.busy = false;
  if (hardFail) $('panel-checks').open = true; else $('panel-measure').open = true;
  refreshBallPanel();
  await seekTo(video, state.marks.takeaway).catch(() => {});
  updateTimeUI();
}

function cap(s) { return s[0].toUpperCase() + s.slice(1); }

function renderChecks(checks) {
  els.checks.innerHTML = '';
  for (const c of checks) {
    const li = document.createElement('li');
    li.className = c.status;
    li.textContent = `${c.status === 'ok' ? '✓' : c.status === 'warn' ? '!' : '✗'} ${c.text}`;
    els.checks.appendChild(li);
  }
}

function renderFrames(frames, markChecks) {
  for (const fig of els.frames.querySelectorAll('.frame')) {
    const m = fig.dataset.mark;
    const list = frames[m];
    const center = list.find((f) => f.offset === 0);
    const c = fig.querySelector('canvas');
    paintFrame(c, center, markChecks[m].ok);
    fig.querySelector('figcaption').textContent = `${cap(m)} · ${center.actual.toFixed(3)} s · ${center.poses.length} pose(s) · ${markChecks[m].ok ? 'tracking OK' : 'tracking NOT reliable'}`;
    const nb = fig.querySelector('.neighbors');
    nb.innerHTML = '';
    for (const f of list.filter((x) => x.offset !== 0)) {
      const wrap = document.createElement('div');
      const cc = document.createElement('canvas');
      paintFrame(cc, f, f.poses.length > 0);
      const lab = document.createElement('span');
      lab.textContent = `${f.offset > 0 ? '+' : ''}${Math.round(f.offset * 1000)} ms · ${f.actual.toFixed(3)} s`;
      wrap.append(cc, lab);
      nb.appendChild(wrap);
    }
  }
}
function paintFrame(canvas, f, ok) {
  canvas.width = f.bitmap.width; canvas.height = f.bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(f.bitmap, 0, 0);
  f.poses.forEach((p, i) => drawPose(ctx, p, { dim: i > 0 || !ok, radius: Math.max(3, canvas.width / 240) }));
}

function renderMeasurements(view, tilt, hip, head) {
  els.mNone.hidden = !!(tilt || hip);
  els.mDtl.hidden = !tilt;
  els.mFaceon.hidden = !hip;
  els.mHead.hidden = !head;
  if (head) $('m-head').textContent = Number.isFinite(head.change) ? `${head.change > 0 ? '+' : ''}${head.change.toFixed(0)} px (spread ${head.spread.toFixed(0)} px across nearby frames)` : 'n/a';
  if (tilt) {
    $('m-tilt-a').textContent = Number.isFinite(tilt.takeaway) ? `${tilt.takeaway.toFixed(1)}°` : 'n/a';
    $('m-tilt-b').textContent = Number.isFinite(tilt.impact) ? `${tilt.impact.toFixed(1)}°` : 'n/a';
    $('m-tilt-d').textContent = Number.isFinite(tilt.change) ? `${tilt.change > 0 ? '+' : ''}${tilt.change.toFixed(1)}°` : 'n/a';
    $('m-tilt-s').textContent = Number.isFinite(tilt.spread) ? `${tilt.spread.toFixed(1)}° ${tilt.reliable ? '(reliable)' : '(too wide, tip withheld)'}` : 'n/a';
  }
  if (hip) {
    $('m-hip-px').textContent = `${hip.shiftPx > 0 ? '+' : ''}${hip.shiftPx.toFixed(0)} px`;
    $('m-hip-st').textContent = `${hip.stancePx.toFixed(0)} px`;
    $('m-hip-pct').textContent = Number.isFinite(hip.percent) ? `${hip.percent > 0 ? '+' : ''}${hip.percent.toFixed(0)}% (spread ${Number.isFinite(hip.spread) ? hip.spread.toFixed(0) : '?'} pts)` : 'n/a';
    $('m-hip-dir').textContent = `${hip.screenDirection} on screen · ${hip.relative}`;
  }
  if (!tilt && !hip) { els.mNone.textContent = 'Measurements are withheld because a check failed. See the checks and frames above.'; $('panel-measure').open = true; }
}

function renderFeedback(fb) {
  els.feedback.className = 'feedback';
  const src = (fb.sources || []).map((s) => `<code>${s}</code>`).join(' ');
  els.feedback.innerHTML = `
    <h3>${esc(fb.title)}</h3>
    ${fb.measurement ? `<p class="lead">${esc(fb.measurement)}</p>` : ''}
    ${fb.practice ? `<p class="lead"><strong>Try:</strong> ${esc(fb.practice)}</p>` : ''}
    <details class="more"><summary>Why, sources and limits</summary>
    ${fb.measurement ? `<div class="box"><span class="label">Measured in this clip</span><p>${esc(fb.measurement)}</p><p class="small muted">Supporting frames: ${(fb.frames || []).join(', ')} (see "The three frames").</p></div>` : ''}
    ${fb.explain ? `<div class="box"><span class="label">What might explain it</span><p>${esc(fb.explain)}</p></div>` : ''}
    ${fb.idea ? `<div class="box"><span class="label">Coaching idea (not a measurement)</span><p>${esc(fb.idea)}</p><p class="small muted">Sources: ${src} in SOURCES.md</p></div>` : ''}
    ${fb.practice ? `<div class="box"><span class="label">Try this</span><p>${esc(fb.practice)}</p></div>` : ''}
    ${fb.check ? `<div class="box"><span class="label">Check on your next swing</span><p>${esc(fb.check)}</p></div>` : ''}
    ${fb.withheld?.length ? `<div class="box withheld"><span class="label">Withheld</span><ul>${fb.withheld.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    ${fb.warnings?.length ? `<div class="box withheld"><span class="label">Warnings</span><ul>${fb.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    <div class="box"><span class="label">Limits</span><ul>${fb.caveats.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
    </details>`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- ball start (2D) ----------
const ballUI = { rgba: null, w: 0, h: 0 };
function resetBallUI() {
  ballUI.rgba = null;
  const c = els.ballCanvas; c.width = 16; c.height = 9; c.getContext('2d').clearRect(0, 0, 16, 9);
  els.ballZoom.getContext('2d').clearRect(0, 0, 160, 160);
  els.ballMarkReadout.textContent = 'Tap the ball on the frame.';
  els.ballResult.hidden = true;
  els.ballStrip.innerHTML = '';
  els.traceBall.disabled = true;
  els.ballNote.textContent = 'Set the impact mark first.';
}
function ballRestOffset() { return Number(els.ballRest.querySelector('.active').dataset.off); }
function ballRestTime() {
  const step = Math.max(THRESHOLDS.NEIGHBOR_OFFSET_S, state.frameStep || 0) + 0.002;
  return Math.max(0, state.marks.impact + ballRestOffset() * step);
}
let ballFrameToken = 0;
async function refreshBallPanel() {
  if (!state.clip || !Number.isFinite(state.marks.impact)) { resetBallUI(); return; }
  const t = ballRestTime();
  if (state.ball && Math.abs(state.ball.restT - t) < 1e-3 && ballUI.rgba) return;
  const token = ++ballFrameToken;
  els.ballNote.textContent = 'Decoding the rest frame…';
  if (state.busy) return; // the analysis owns the video right now; the panel refreshes after it
  try {
    const canvas = document.createElement('canvas');
    const { actual } = await decodeFrame(els.video, t, canvas);
    if (token !== ballFrameToken) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ballUI.rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    ballUI.w = canvas.width; ballUI.h = canvas.height;
    els.ballCanvas.width = canvas.width; els.ballCanvas.height = canvas.height;
    els.ballCanvas.getContext('2d').drawImage(canvas, 0, 0);
    state.ball = { restOffset: ballRestOffset(), restT: actual, mark: state.ball?.mark && state.ball.restT === actual ? state.ball.mark : null, result: null };
    els.ballResult.hidden = true; els.ballStrip.innerHTML = '';
    els.ballNote.textContent = `Rest frame at ${actual.toFixed(3)} s. Tap the ball, then trace.`;
    els.traceBall.disabled = !state.ball.mark;
    drawBallMark();
  } catch (e) { els.ballNote.textContent = e.message; }
}
function drawBallMark() {
  const m = state.ball?.mark;
  const c = els.ballCanvas, ctx = c.getContext('2d');
  if (ballUI.rgba) {
    const img = new ImageData(new Uint8ClampedArray(ballUI.rgba), ballUI.w, ballUI.h);
    ctx.putImageData(img, 0, 0);
  }
  const z = els.ballZoom.getContext('2d');
  z.clearRect(0, 0, 160, 160);
  if (!m) return;
  ctx.save(); ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = Math.max(2, c.width / 400);
  ctx.beginPath(); ctx.arc(m.x, m.y, Math.max(8, c.width / 60), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  // 4× magnifier around the mark
  z.imageSmoothingEnabled = false;
  z.drawImage(c, m.x - 20, m.y - 20, 40, 40, 0, 0, 160, 160);
  z.strokeStyle = '#ff3b30'; z.lineWidth = 1;
  z.beginPath(); z.moveTo(80, 0); z.lineTo(80, 160); z.moveTo(0, 80); z.lineTo(160, 80); z.stroke();
  els.ballMarkReadout.textContent = `Ball at ${m.x}, ${m.y} px`;
}
function setBallMark(x, y) {
  if (!state.ball || !ballUI.rgba) return;
  state.ball.mark = { x: Math.max(0, Math.min(ballUI.w - 1, Math.round(x))), y: Math.max(0, Math.min(ballUI.h - 1, Math.round(y))) };
  state.ball.result = null;
  els.ballResult.hidden = true; els.ballStrip.innerHTML = '';
  els.traceBall.disabled = false;
  drawBallMark();
  renderTrace(els.video.currentTime || 0);
}
els.ballCanvas.addEventListener('click', (e) => {
  const r = els.ballCanvas.getBoundingClientRect();
  if (!r.width || !els.ballCanvas.width) return;
  setBallMark(((e.clientX - r.left) / r.width) * els.ballCanvas.width, ((e.clientY - r.top) / r.height) * els.ballCanvas.height);
});
for (const b of document.querySelectorAll('.nudge')) b.addEventListener('click', () => { if (state.ball?.mark) setBallMark(state.ball.mark.x + Number(b.dataset.dx), state.ball.mark.y + Number(b.dataset.dy)); });
for (const b of els.ballRest.querySelectorAll('.seg-btn')) {
  b.addEventListener('click', () => {
    for (const x of els.ballRest.querySelectorAll('.seg-btn')) x.classList.toggle('active', x === b);
    refreshBallPanel();
  });
}
els.traceBall.addEventListener('click', async () => {
  if (!state.ball?.mark || state.busy || !state.clip) return;
  state.busy = true;
  const token = state.clipToken;
  const video = els.video; video.pause();
  const step = Math.max(THRESHOLDS.NEIGHBOR_OFFSET_S, state.frameStep || 0) + 0.002;
  const canvas = document.createElement('canvas');
  const frames = [{ t: state.ball.restT, rgba: ballUI.rgba }];
  const bitmaps = [];
  try {
    let lastActual = state.ball.restT;
    for (let i = 1; i <= BALL.MAX_FRAMES; i++) {
      if (token !== state.clipToken) return;
      const t = state.ball.restT + i * step;
      if (t > state.clip.duration) break;
      setProgress(i / BALL.MAX_FRAMES, `Decoding frame +${i} after the rest frame…`);
      let { actual } = await decodeFrame(video, t, canvas);
      if (Math.abs(actual - lastActual) < 1e-3) { ({ actual } = await decodeFrame(video, t + step * 0.5, canvas)); }
      if (Math.abs(actual - lastActual) < 1e-3) continue; // same decoded frame, skip
      lastActual = actual;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      frames.push({ t: actual, rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data });
      bitmaps.push(await createImageBitmap(canvas));
    }
    const result = trackBall(frames, ballUI.w, ballUI.h, state.ball.mark);
    state.ball.result = result;
    renderBallResult(result, bitmaps, frames);
  } catch (e) {
    showBanner(e.message);
  } finally {
    setProgress(null);
    state.busy = false;
    await seekTo(video, state.marks.impact).catch(() => {});
    updateTimeUI();
  }
});
function renderBallResult(r, bitmaps, frames) {
  els.ballResult.hidden = false;
  $('b-frames').textContent = `${r.tracked} of ${frames.length - 1} decoded`;
  $('b-step').textContent = r.velocity ? `${r.velocity.x > 0 ? '+' : ''}${r.velocity.x.toFixed(0)}, ${r.velocity.y > 0 ? '+' : ''}${r.velocity.y.toFixed(0)} px` : '–';
  const view = els.view.value;
  const angle = launchAngleDeg(r.points);
  if (view === 'faceon') {
    $('b-angle-label').textContent = 'Launch angle (on screen)';
    $('b-angle').textContent = r.ok && Number.isFinite(angle) ? `${angle.toFixed(0)}°` : 'withheld';
    $('b-angle-note').textContent = 'from horizontal, first 3 tracked frames; only valid with a level camera square to the target line';
  } else {
    $('b-angle-label').textContent = 'Rise on screen';
    $('b-angle').textContent = r.ok && Number.isFinite(angle) ? `${angle.toFixed(0)}° (not a launch angle in this view)` : 'withheld';
    $('b-angle-note').textContent = 'down the line, the ball moves away from the camera, so screen angles are not launch angles';
  }
  let dir = '–';
  if (r.ok && r.points.length >= 3) {
    const dx = r.points[r.points.length - 1].x - r.points[0].x;
    const dy = r.points[r.points.length - 1].y - r.points[0].y;
    dir = `${dx > 0 ? 'right' : 'left'} ${Math.abs(dx).toFixed(0)} px, ${dy < 0 ? 'up' : 'down'} ${Math.abs(dy).toFixed(0)} px over ${r.points.length - 1} frames`;
    if (view === 'faceon' && els.target.value) dir += ` (target on the ${els.target.value})`;
  }
  $('b-dir').textContent = dir;
  els.ballReasons.textContent = [...r.reasons, ...r.warnings].join(' ');
  els.ballStrip.innerHTML = '';
  r.points.slice(1).forEach((p, i) => {
    const bmp = bitmaps[i]; if (!bmp) return;
    const fig = document.createElement('figure');
    const c = document.createElement('canvas');
    const cx = Math.round(p.x), cy = Math.round(p.y), R = Math.max(40, Math.round(ballUI.w / 12));
    c.width = 2 * R; c.height = 2 * R;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, cx - R, cy - R, 2 * R, 2 * R, 0, 0, 2 * R, 2 * R);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(R, R, Math.max(6, R / 5), 0, Math.PI * 2); ctx.stroke();
    const cap = document.createElement('figcaption'); cap.textContent = `+${i + 1} · ${p.t.toFixed(3)} s · ${Math.round(p.x)},${Math.round(p.y)}`;
    fig.append(c, cap); els.ballStrip.appendChild(fig);
  });
  $('panel-ball').open = true;
  renderTrace(els.video.currentTime || 0);
}

// ---------- live camera recording ----------
let camera = null;
function camStatus(text, kind = 'info') {
  els.camStatus.textContent = text;
  els.camStatus.className = `cam-status ${kind}`;
  els.camRec.classList.toggle('on', !!camera?.recording);
}
async function openCamera() {
  if (!state.engine.ready) { showBanner('The pose engine is not ready yet.'); return; }
  showBanner('');
  if (els.camera.showModal) els.camera.showModal(); else els.camera.setAttribute('open', '');
  camStatus('Opening camera…');
  camera = camera || new CameraSession({
    video: els.camVideo, canvas: els.camOverlay,
    onStatus: camStatus,
    onError: (e) => camStatus(e.message, 'info'),
    onRate: (rate, errors, why, readyState) => {
      const v = camera.video;
      els.camInfo.textContent = `${v.videoWidth}×${v.videoHeight} · ${rate}/s tracking${errors ? ` · ${errors} errors` : ''}${why ? ` · ${why}` : rate === 0 ? ` · ran, no result (rs ${readyState}${v.paused ? ', paused' : ''})` : ''}`;
    },
    onClip: (file, meta) => {
      closeCamera();
      state.recording = { file, meta };
      onFileChosen(file).then(() => {
        if (state.clip?.name !== file.name) return;
        els.recInfo.hidden = false;
        els.recDownload.href = state.clip.url;
        els.recDownload.download = file.name;
      });
    },
  });
  camera.mode = els.camMode.querySelector('.active').dataset.mode;
  camera.maxSeconds = Number(els.camMax.value);
  try {
    const info = await camera.start();
    els.camInfo.textContent = `${info.width}×${info.height}${info.fps ? ` ${Math.round(info.fps)} fps` : ''}`;
    document.querySelector('.cam-stage').classList.toggle('mirror', info.facingMode === 'user');
    camStatus(camera.mode === 'auto' ? 'Fit your whole body inside the frame' : 'Press record when ready');
  } catch (e) {
    camStatus(e.message, 'info');
    els.camHint.textContent = 'You can still use "Choose MP4 or WebM" to open a clip filmed with the camera app.';
  }
}
function closeCamera() {
  camera?.stopStream();
  if (els.camera.open) els.camera.close();
}
els.record.addEventListener('click', openCamera);
els.camClose.addEventListener('click', closeCamera);
els.camera.addEventListener('cancel', (e) => { e.preventDefault(); closeCamera(); });
els.camFlip.addEventListener('click', async () => {
  if (!camera || camera.recording) return;
  try {
    const info = await camera.flip();
    document.querySelector('.cam-stage').classList.toggle('mirror', info.facingMode === 'user');
  } catch (e) { camStatus(e.message, 'info'); }
});
for (const b of els.camMode.querySelectorAll('.seg-btn')) {
  b.addEventListener('click', () => {
    for (const x of els.camMode.querySelectorAll('.seg-btn')) x.classList.toggle('active', x === b);
    camera?.setMode(b.dataset.mode);
    els.camHint.textContent = b.dataset.mode === 'auto' ? 'Hold your address inside the brackets; recording starts and stops by itself' : 'Press the red button to start and stop';
  });
}
els.camMax.addEventListener('change', () => { if (camera) camera.maxSeconds = Number(els.camMax.value); });
els.camRec.addEventListener('click', () => {
  if (!camera?.stream) return;
  if (camera.recording) camera.stopRecording();
  else camera.startRecording('manual');
  camStatus(camera.recording ? 'Recording.' : 'Stopping…', 'rec');
});
window.__swingLabCamera = () => camera; // tests only

// ---------- wire up ----------
els.file.addEventListener('change', () => onFileChosen(els.file.files[0]));
els.targetWrap.hidden = els.view.value !== 'faceon';
setEnabled(false);
renderTrace(0);
renderTimelineCanvas(0);
initEngine().then(() => renderTrace(0));
