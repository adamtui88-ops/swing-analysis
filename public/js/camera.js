// Live camera: preview, pose guide, automatic swing capture with MediaRecorder.
// Everything stays in the browser; the recording becomes a File for the normal clip flow.
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';
import { WASM_PATH, MODEL_PATH, drawPose } from './pose.js';
import { LM, toPixels, handPoint } from './measure.js';
import { CAM, fitCheck, SwingWatcher, drawGuide, pickMimeType } from './capture.js';

export { CAM, fitCheck, SwingWatcher, drawGuide, pickMimeType };

export class CameraSession {
  /**
   * opts: { video, canvas, onStatus(text, kind), onClip(file, meta), onError(err) }
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.stream = null;
    this.detector = null;
    this.recorder = null;
    this.mode = 'auto';
    this.maxSeconds = 7;
    this.facingMode = 'environment';
    this.running = false;
    this.lastDetect = 0;
    this.lastPose = null;
    this.fit = { ok: false, reason: 'No person detected' };
    this.autoState = 'searching';
    this.stillSince = null;
    this.stillRef = null;
    this.lostSince = null;
    this.watcher = null;
    this.recordStart = null;
    this.recordReason = null;
    this.mimeType = pickMimeType();
    this.detections = 0; this.detectErrors = 0; this.rate = 0; this.rateSince = performance.now();
  }

  get recording() { return !!this.recorder && this.recorder.state === 'recording'; }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open the camera here. Camera access needs HTTPS (or localhost) and a recent browser.');
    if (this.mimeType === null) throw new Error('This browser cannot record video (MediaRecorder is missing). Use the file picker instead.');
    const constraints = { audio: false, video: { facingMode: this.facingMode, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60, min: 24 } } };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (e) {
      if (e.name === 'NotAllowedError') throw new Error('Camera permission was denied. Allow the camera for this site in the browser settings and try again.');
      if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      } else throw new Error(`The camera could not be opened: ${e.message}`);
    }
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    await new Promise((r) => (this.video.videoWidth ? r() : this.video.addEventListener('loadedmetadata', r, { once: true })));
    this.canvas.width = this.video.videoWidth; this.canvas.height = this.video.videoHeight;
    if (!this.detector) this.detector = await createLiveDetector();
    this.running = true;
    this.resetAuto();
    this.loop();
    const track = this.stream.getVideoTracks()[0];
    const s = track.getSettings?.() || {};
    return { width: this.video.videoWidth, height: this.video.videoHeight, fps: s.frameRate, mimeType: this.mimeType, facingMode: s.facingMode };
  }

  async flip() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    this.stopStream();
    return this.start();
  }

  stopStream() {
    this.running = false;
    if (this.recording) { try { this.recorder.stop(); } catch { /* ignore */ } }
    this.recorder = null;
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    this.video.srcObject = null;
  }

  stop() {
    this.stopStream();
    try { this.detector?.close(); } catch { /* ignore */ }
    this.detector = null;
  }

  resetAuto() {
    this.autoState = 'searching';
    this.stillSince = null; this.stillRef = null; this.lostSince = null; this.watcher = null;
  }

  setMode(mode) {
    this.mode = mode;
    // Leaving auto mode while it is waiting for a swing: drop that recording.
    if (this.recording && this.recordReason === 'auto' && mode !== 'auto') this.stopRecording({ discard: true });
    this.resetAuto();
  }

  // ---- recording ----
  startRecording(reason = 'manual') {
    if (!this.stream || this.recording) return;
    const rec = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType, videoBitsPerSecond: 8_000_000 } : { videoBitsPerSecond: 8_000_000 });
    rec.chunks = [];
    rec.discard = false;
    rec.reason = reason;
    rec.startedAt = performance.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.onstop = () => this.finishRecording(rec);
    rec.onerror = (e) => this.onError?.(new Error(`Recording failed: ${e.error?.message || e.message || 'unknown error'}`));
    this.recorder = rec;
    this.recordStart = rec.startedAt;
    this.recordReason = reason;
    rec.start(250);
    this.notice(reason === 'auto' ? 'Recording. Swing when ready.' : 'Recording.', 'rec', 1500);
  }

  stopRecording({ discard = false } = {}) {
    if (!this.recording) return;
    this.recorder.discard = discard;
    this.recorder.stop();
  }

  finishRecording(rec) {
    if (this.recorder === rec) this.recorder = null;
    const type = rec.mimeType || this.mimeType || rec.chunks[0]?.type || 'video/webm';
    const seconds = (performance.now() - rec.startedAt) / 1000;
    if (rec.discard) { this.notice('No swing seen in time. Set up again.', 'info', 2500); this.resetAuto(); return; }
    const base = type.split(';')[0];
    const ext = base.includes('mp4') ? 'mp4' : 'webm';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = new File(rec.chunks, `swing-${stamp}.${ext}`, { type: base });
    this.onClip?.(file, { seconds, reason: rec.reason, mimeType: type, width: this.canvas.width, height: this.canvas.height });
    this.resetAuto();
  }

  /** Status that stays on screen for a while, not overwritten by the live loop. */
  notice(text, kind, ms = 2000) { this.noticeUntil = performance.now() + ms; this.onStatus?.(text, kind); }
  say(text, kind) { if (!(performance.now() < (this.noticeUntil || 0))) this.onStatus?.(text, kind); }

  // ---- live loop ----
  loop() {
    if (!this.running) return;
    const now = performance.now();
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (vw && vh && (this.canvas.width !== vw || this.canvas.height !== vh)) { this.canvas.width = vw; this.canvas.height = vh; }
    // Why detection is not running, shown in the corner readout so a phone can be diagnosed.
    this.skipWhy = !this.detector ? 'tracker not loaded' : !(vw && vh) ? `no video size (${vw}×${vh})` : (this.video.readyState < 2 && this.video.paused) ? `video not playing (readyState ${this.video.readyState})` : '';
    if (now - this.lastDetect >= CAM.DETECT_INTERVAL_MS && !this.skipWhy) {
      this.lastDetect = now;
      let px = null;
      try {
        // Detect on a downscaled copy of the frame: much faster on the CPU, and the
        // normalised landmarks map back onto the full-size frame.
        const src = this.scaledFrame(vw, vh);
        const res = this.detector.detectForVideo(src, now);
        const lm = res.landmarks?.[0];
        px = lm ? toPixels(lm, vw, vh) : null;
        this.detections++;
      } catch (e) {
        this.detectErrors++;
        this.notice(`Live tracking error: ${e.message}`, 'info', 4000);
        this.onError?.(e);
      }
      this.lastPose = px;
      this.fit = fitCheck(px, vw, vh);
      this.stepAuto(px, now);
    }
    if (now - this.rateSince >= 1000) {
      this.rate = this.detections; this.detections = 0; this.rateSince = now;
      this.onRate?.(this.rate, this.detectErrors, this.skipWhy, this.video.readyState);
    }
    this.draw();
    if (this.recording && (now - this.recordStart) / 1000 >= this.maxSeconds) {
      // Auto: no swing within the limit → discard and try again. Manual: just stop.
      const sawSwing = this.watcher && this.watcher.phase !== 'address';
      this.stopRecording({ discard: this.recordReason === 'auto' && !sawSwing });
    }
    requestAnimationFrame(() => this.loop());
  }

  stepAuto(px, now) {
    const hand = px && (px[LM.LEFT_WRIST].visibility >= 0.5 || px[LM.RIGHT_WRIST].visibility >= 0.5) ? handPoint(px) : null;
    if (this.recording) {
      if (this.watcher && hand) {
        const phase = this.watcher.update(hand, now);
        if (phase === 'backswing') this.say('Backswing…', 'rec');
        else if (phase === 'downswing') this.say('Swing captured, keep still…', 'rec');
        else if (phase === 'done') this.stopRecording();
      }
      return;
    }
    if (this.mode !== 'auto') { this.say(this.fit.ok ? 'Good framing. Press record.' : this.fit.reason, this.fit.ok ? 'ok' : 'info'); return; }
    if (!this.fit.ok) {
      this.stillSince = null; this.stillRef = null;
      this.say(this.fit.reason, 'info');
      return;
    }
    if (!hand) { this.say('Show your hands', 'info'); return; }
    const bodyH = this.fit.bodyH;
    if (!this.stillRef || Math.hypot(hand.x - this.stillRef.x, hand.y - this.stillRef.y) > CAM.STILL_MOVE_FRAC * bodyH) {
      this.stillRef = { ...hand }; this.stillSince = now;
      this.say('Good framing. Hold your address…', 'ok');
      return;
    }
    if (now - this.stillSince >= CAM.STILL_SECONDS * 1000) {
      this.watcher = new SwingWatcher(bodyH);
      this.watcher.update(hand, now);
      this.startRecording('auto');
    } else {
      this.say('Good framing. Hold your address…', 'ok');
    }
  }

  /** The current camera frame scaled so its longer side is CAM.DETECT_MAX_SIDE px. */
  scaledFrame(vw, vh) {
    const k = Math.min(1, CAM.DETECT_MAX_SIDE / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * k)), h = Math.max(1, Math.round(vh * k));
    const c = this.scratch || (this.scratch = document.createElement('canvas'));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.getContext('2d', { willReadFrequently: true }).drawImage(this.video, 0, 0, w, h);
    return c;
  }

  draw() {
    const ctx = this.canvas.getContext('2d');
    const w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    drawGuide(ctx, w, h, { fit: this.fit.ok, showFigure: !this.fit.ok && !this.recording });
    if (this.lastPose) drawPose(ctx, this.lastPose, { color: this.fit.ok ? '#4caf7a' : '#ffffff', radius: Math.max(3, w / 240) });
    if (this.recording) {
      const s = (performance.now() - this.recordStart) / 1000;
      ctx.save();
      ctx.fillStyle = '#e53935'; ctx.beginPath(); ctx.arc(w * 0.06, h * 0.04, Math.max(6, w / 90), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(14, w / 30)}px system-ui, sans-serif`; ctx.textBaseline = 'middle';
      ctx.fillText(`${s.toFixed(1)} s / ${this.maxSeconds} s`, w * 0.06 + w / 40, h * 0.04);
      ctx.restore();
    }
  }
}

/** A separate Pose Landmarker in VIDEO mode for the live camera (one person). */
export async function createLiveDetector() {
  const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
  const make = (delegate) => PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MODEL_PATH, delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  // CPU on purpose: it is the delegate the clip analysis already uses, so it is known to
  // work on the same device; the GPU delegate silently returns nothing on some phones.
  return make('CPU');
}

