// Video loading, exact-frame seeking and a playback scan. All in-browser.
import { THRESHOLDS } from './measure.js';

export const SCAN_W = 48;
export const SCAN_H = 27;

/** Load a File into a <video>. Resolves with metadata or rejects with a helpful error. */
export function loadClip(video, file) {
  return new Promise((resolve, reject) => {
    const type = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();
    const looksVideo = type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/.test(name);
    if (!looksVideo) {
      reject(new Error(`"${file.name}" is not a video file. Choose a short MP4 or WebM clip.`));
      return;
    }
    if (type && video.canPlayType(type) === '') {
      reject(new Error(`This browser cannot play "${type}" video. Export the clip as MP4 (H.264) or WebM and try again.`));
      return;
    }
    const url = URL.createObjectURL(file);
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onErr);
    };
    const onErr = () => {
      cleanup();
      URL.revokeObjectURL(url);
      const code = video.error?.code;
      const why = code === 4 ? 'the format or codec is not supported by this browser' : code === 3 ? 'the file could not be decoded' : 'the file could not be opened';
      reject(new Error(`Could not open "${file.name}": ${why}. Try MP4 (H.264) or WebM.`));
    };
    const onMeta = () => {
      cleanup();
      if (video.duration === Infinity) {
        // Chrome writes no duration into MediaRecorder WebM files; seeking far past
        // the end makes the browser compute it, then we come back to the start.
        const onDur = () => {
          if (!Number.isFinite(video.duration)) return;
          video.removeEventListener('durationchange', onDur);
          video.currentTime = 0;
          video.addEventListener('seeked', finish, { once: true });
        };
        video.addEventListener('durationchange', onDur);
        video.currentTime = 1e101;
        return;
      }
      finish();
    };
    const finish = () => {
      const { duration, videoWidth, videoHeight } = video;
      if (!(videoWidth > 0 && videoHeight > 0)) {
        URL.revokeObjectURL(url);
        reject(new Error(`"${file.name}" has no video track.`));
        return;
      }
      if (!Number.isFinite(duration) || duration <= 0) {
        URL.revokeObjectURL(url);
        reject(new Error(`"${file.name}" has no readable duration. Re-export the clip and try again.`));
        return;
      }
      if (duration < THRESHOLDS.MIN_CLIP_SECONDS) {
        URL.revokeObjectURL(url);
        reject(new Error(`The clip is too short (${duration.toFixed(2)} s). Film one full swing, about 2 to 10 seconds.`));
        return;
      }
      if (duration > THRESHOLDS.MAX_CLIP_SECONDS) {
        URL.revokeObjectURL(url);
        reject(new Error(`The clip is too long (${duration.toFixed(0)} s). Trim it to one swing, under ${THRESHOLDS.MAX_CLIP_SECONDS} s.`));
        return;
      }
      resolve({ url, duration, width: videoWidth, height: videoHeight, name: file.name, size: file.size, type: file.type });
    };
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('error', onErr);
    video.src = url;
    video.load();
  });
}

/** Seek and wait until the frame at `t` is actually available. */
export function seekTo(video, t, timeoutMs = 4000) {
  const target = Math.max(0, Math.min(video.duration || t, t));
  return new Promise((resolve, reject) => {
    if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2 && !video.seeking) {
      resolve(video.currentTime);
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', onSeeked);
      reject(new Error(`Seeking to ${target.toFixed(3)} s timed out. The clip may be damaged or still loading.`));
    }, timeoutMs);
    const onSeeked = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      // One more paint so the frame is really decoded before we read pixels.
      if ('requestVideoFrameCallback' in video) {
        let settled = false;
        const fallback = setTimeout(() => { if (!settled) { settled = true; resolve(video.currentTime); } }, 120);
        video.requestVideoFrameCallback(() => { if (!settled) { settled = true; clearTimeout(fallback); resolve(video.currentTime); } });
      } else {
        requestAnimationFrame(() => resolve(video.currentTime));
      }
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = target;
  });
}

/** Decode the actual frame at `t` into a canvas sized to the video's real pixel dimensions. */
export async function decodeFrame(video, t, canvas) {
  const actual = await seekTo(video, t);
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return { requested: t, actual, width: canvas.width, height: canvas.height };
}

/** Grayscale thumbnail of the current video frame as Uint8Array (SCAN_W x SCAN_H). */
export function sampleLuminance(video, scratch) {
  scratch.width = SCAN_W;
  scratch.height = SCAN_H;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, SCAN_W, SCAN_H);
  const d = ctx.getImageData(0, 0, SCAN_W, SCAN_H).data;
  const lum = new Uint8Array(SCAN_W * SCAN_H);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) lum[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  return lum;
}

/**
 * Play the clip once (muted, 1x) and sample every presented frame.
 * Returns { samples: [{ t, lum }], usedFrameCallback }.
 */
export async function scanClip(video, { onProgress, shouldAbort } = {}) {
  const scratch = document.createElement('canvas');
  const samples = [];
  const hasRVFC = 'requestVideoFrameCallback' in video;
  video.pause();
  await seekTo(video, 0);
  video.muted = true;
  video.playbackRate = 1;
  const finished = new Promise((resolve) => {
    const onEnd = () => { video.removeEventListener('ended', onEnd); resolve(); };
    video.addEventListener('ended', onEnd);
  });
  let lastT = -1;
  const tick = (now, meta) => {
    if (shouldAbort?.()) return;
    const t = meta?.mediaTime ?? video.currentTime;
    if (t > lastT) {
      samples.push({ t, lum: sampleLuminance(video, scratch) });
      lastT = t;
      onProgress?.(t / video.duration);
    }
    if (!video.ended && !video.paused) {
      if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
    }
  };
  if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
  try {
    await video.play();
  } catch (e) {
    // iOS Low Power Mode and some browsers refuse play() without a tap.
    // Fall back to stepping through the clip with seeks; no playback needed.
    if (e && (e.name === 'NotAllowedError' || /not allowed/i.test(e.message))) {
      return scanBySeeking(video, { onProgress, shouldAbort });
    }
    throw new Error(`Playback failed: ${e.message}`);
  }
  await Promise.race([finished, new Promise((r) => setTimeout(r, (video.duration + 5) * 1000))]);
  video.pause();
  await seekTo(video, 0);
  return { samples, usedFrameCallback: hasRVFC, method: 'playback' };
}

/**
 * Fallback scan: seek through the clip at about 12 samples per second and
 * read each decoded frame. Works without playback permission. Frame timing
 * cannot be measured this way, so the result says timingKnown: false.
 */
export async function scanBySeeking(video, { onProgress, shouldAbort } = {}) {
  const scratch = document.createElement('canvas');
  const samples = [];
  const step = Math.max(1 / 30, Math.min(1 / 12, video.duration / 150));
  video.pause();
  for (let t = 0; t <= video.duration; t += step) {
    if (shouldAbort?.()) break;
    const actual = await seekTo(video, t);
    samples.push({ t: actual, lum: sampleLuminance(video, scratch) });
    onProgress?.(t / video.duration);
  }
  await seekTo(video, 0);
  return { samples, usedFrameCallback: false, method: 'seek', timingKnown: false };
}
