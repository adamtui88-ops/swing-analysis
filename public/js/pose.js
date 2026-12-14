// Thin wrapper around MediaPipe Pose Landmarker (tasks-vision), served locally.
// Runs fully on-device: WASM runtime, model and all frames stay in this browser.
import { FilesetResolver, PoseLandmarker, DrawingUtils } from '../vendor/mediapipe/vision_bundle.mjs';
import { toPixels } from './measure.js';

export const WASM_PATH = 'vendor/mediapipe/wasm';
export const MODEL_PATH = 'vendor/models/pose_landmarker_lite.task';

export class PoseEngine {
  constructor() {
    this.landmarker = null;
    this.ready = false;
    this.info = null;
  }

  /** Load the WASM runtime and model. Throws a helpful error if files are missing. */
  async load({ numPoses = 2 } = {}) {
    const head = await fetch(MODEL_PATH, { method: 'HEAD' }).catch(() => null);
    if (!head || !head.ok) {
      throw new Error(`The pose model is missing (${MODEL_PATH}). Run "npm run setup" in the Swing Lab folder, then reload.`);
    }
    let vision;
    try {
      vision = await FilesetResolver.forVisionTasks(WASM_PATH);
    } catch (e) {
      throw new Error(`The MediaPipe runtime could not be loaded from ${WASM_PATH}. Run "npm run setup" and reload. (${e.message})`);
    }
    // IMAGE mode: every decoded frame is analysed on its own, with no temporal
    // tracking carried over, so each mark's frame is judged independently.
    this.landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numPoses,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    });
    this.ready = true;
    const manifest = await fetch('vendor/manifest.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    this.info = {
      package: `@mediapipe/tasks-vision ${manifest?.mediapipeTasksVision?.version || '(version unknown)'}`,
      model: manifest?.poseModel?.variant || 'pose_landmarker_lite',
      runningMode: 'IMAGE',
      numPoses,
      delegate: 'CPU',
    };
    return this.info;
  }

  /**
   * Detect poses in a canvas (or image). Returns pixel-space landmark arrays,
   * one per detected person, converted with the canvas's own width and height.
   */
  detect(source) {
    if (!this.ready) throw new Error('Pose engine not loaded.');
    const width = source.width ?? source.videoWidth ?? source.naturalWidth;
    const height = source.height ?? source.videoHeight ?? source.naturalHeight;
    const result = this.landmarker.detect(source);
    const poses = (result.landmarks || []).map((lm) => toPixels(lm, width, height));
    return { poses, width, height, normalized: result.landmarks || [] };
  }

  close() {
    try { this.landmarker?.close(); } catch { /* ignore */ }
    this.landmarker = null;
    this.ready = false;
  }
}

export const POSE_CONNECTIONS = PoseLandmarker.POSE_CONNECTIONS;

/** Draw pixel-space landmarks onto a 2D canvas context. */
export function drawPose(ctx, posePx, { color = '#1f6f43', dim = false, radius = 4 } = {}) {
  const c = dim ? 'rgba(200,60,60,0.8)' : color;
  ctx.save();
  ctx.lineWidth = Math.max(1.5, radius * 0.6);
  ctx.strokeStyle = c;
  ctx.fillStyle = c;
  for (const conn of POSE_CONNECTIONS) {
    const a = posePx[conn.start], b = posePx[conn.end];
    if (!a || !b) continue;
    if (a.visibility < 0.3 || b.visibility < 0.3) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let i = 0; i < posePx.length; i++) {
    const p = posePx[i];
    if (!p || p.visibility < 0.3) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
    if (p.visibility < 0.6) {
      ctx.strokeStyle = '#d9534f';
      ctx.stroke();
      ctx.strokeStyle = c;
    }
  }
  ctx.restore();
}

export { DrawingUtils };
