// Turns measurements into one carefully-hedged suggestion.
// Coaching cues are tied to SOURCES.md ids; measurements are from this clip only.
import { formatRatio, THRESHOLDS } from './measure.js';

export const CUES = {
  posture: {
    title: 'Keep your spine angle through the ball',
    idea: 'Coaches describe losing the setup forward bend before impact as "loss of posture" or, when the hips move toward the ball, "early extension".',
    practice: 'Hit three slow half swings with your backside brushing a chair or alignment stick placed just behind you at address, keeping light contact from takeaway to impact.',
    check: 'Refilm from the same down-the-line spot and compare the torso-tilt numbers at takeaway and near impact. Look for the change to shrink before you judge anything else.',
    sources: ['tpi-loss-of-posture', 'tpi-early-extension'],
  },
  sway: {
    title: 'Turn around a steadier lower body in the backswing',
    idea: 'Coaches describe excessive lower-body movement away from the target in the backswing as "sway"; a stable platform lets the body rotate rather than slide.',
    practice: 'Place a club or stick on the ground just outside your trail foot and make three slow half swings where the trail hip turns without pushing out past it.',
    check: 'Refilm face-on from the same spot and compare the hip-shift percentage at the top with this clip.',
    sources: ['tpi-sway'],
  },
  slide: {
    title: 'Settle the lead side before you fire',
    idea: 'Coaches describe excessive lower-body movement toward the target during the downswing as "slide". Some lateral movement toward the target is normal.',
    practice: 'Make three slow half swings feeling the lead hip turn back behind you rather than travel toward the target.',
    check: 'Refilm face-on and compare the hip-shift percentage near impact.',
    sources: ['tpi-slide'],
  },
  tempo: {
    title: 'Groove a repeatable tempo',
    idea: 'Many tour swings have been measured at roughly a 3:1 backswing-to-downswing time ratio. This is a description of good players, not a rule, and your own good shots are the better reference.',
    practice: 'Hit three half swings counting a steady "one-two-three" back and "one" down, then compare the measured ratio with the shot you struck well.',
    check: 'Refilm and compare backswing time, downswing time and ratio with your saved good shot.',
    sources: ['tour-tempo', 'pga-tempo'],
  },
};

/**
 * Build the single suggestion. Returns { kind, title, measurement, frames, explain, practice, check, sources, caveats, withheld }.
 */
export function buildFeedback({ view, tempoResult, tilt, hip, targetOnScreen, reference, warnings = [] }) {
  const caveats = [
    'One 2D camera can only show movement in the picture plane. Perspective, lens distortion and tracking error of a few pixels can create or hide small changes.',
    'Compare three slow half swings from the same camera spot before drawing conclusions from any single number.',
    'Nothing here says anything about clubface, club path, ball flight, speed, 3D rotation, force, injury or guarantees a fix.',
  ];
  const out = { caveats, warnings, withheld: [], sources: [] };

  if (view === 'dtl' && tilt) {
    if (!tilt.reliable) {
      out.withheld.push(`The posture tip is withheld: nearby torso-tilt estimates span ${tilt.spread.toFixed(1)} degrees (limit ${THRESHOLDS.TILT_SPREAD_MAX_DEG}). Refilm with better light, a steadier camera and the whole body in view.`);
    } else if (Math.abs(tilt.change) >= 5) {
      const dir = tilt.change < 0 ? 'more upright' : 'more bent forward';
      return {
        ...out,
        kind: 'posture',
        title: CUES.posture.title,
        measurement: `Torso tilt from vertical: ${tilt.takeaway.toFixed(1)} degrees at takeaway, ${tilt.impact.toFixed(1)} degrees near impact (change ${tilt.change > 0 ? '+' : ''}${tilt.change.toFixed(1)} degrees; you appear ${dir}).`,
        frames: ['takeaway', 'impact'],
        explain: `What might explain it: a real change in posture, or the camera not being level or not on the hand line, or the shoulders or hips being tracked a few pixels off in one of the frames. First check the overlay on both frames and the camera position.`,
        practice: CUES.posture.practice,
        check: CUES.posture.check,
        idea: CUES.posture.idea,
        sources: CUES.posture.sources,
      };
    }
  }

  if (view === 'faceon' && hip && Number.isFinite(hip.percent)) {
    if (hip.reliable === false) {
      out.withheld.push(`The hip-shift tip is withheld: nearby estimates span ${hip.spread.toFixed(0)} percentage points. Refilm with the camera square to your chest and feet clearly visible.`);
    } else if (Math.abs(hip.percent) >= 15) {
      const rel = hip.relative;
      const kind = rel === 'away from the target' ? 'sway' : 'slide';
      const cue = CUES[kind];
      return {
        ...out,
        kind,
        title: cue.title,
        measurement: `Hip midpoint moved ${Math.abs(hip.shiftPx).toFixed(0)} px ${hip.screenDirection} on screen from takeaway to the top, which is ${Math.abs(hip.percent).toFixed(0)}% of your stance width (${hip.stancePx.toFixed(0)} px between ankles at takeaway). That is ${rel}.`,
        frames: ['takeaway', 'top'],
        explain: 'What might explain it: a real lateral move, or the camera not being square to you, or the hips being tracked off centre in one frame. This is visible movement of the hip points on screen, not foot pressure; pressure cannot be seen in video.',
        practice: cue.practice,
        check: cue.check,
        idea: cue.idea,
        sources: cue.sources,
      };
    }
  }

  // Default: tempo, which is pure video-time arithmetic and always available with valid marks.
  if (tempoResult?.ok) {
    let cmp = '';
    if (reference?.ratio) {
      cmp = ` Your saved good shot measured ${reference.backswing.toFixed(2)} s back, ${reference.downswing.toFixed(2)} s down (${formatRatio(reference.ratio)}).`;
    }
    return {
      ...out,
      kind: 'tempo',
      title: CUES.tempo.title,
      measurement: `Backswing ${tempoResult.backswing.toFixed(2)} s, downswing ${tempoResult.downswing.toFixed(2)} s, tempo ${formatRatio(tempoResult.ratio)} (video time).${cmp}`,
      frames: ['takeaway', 'top', 'impact'],
      explain: 'Tempo depends entirely on where the three marks sit; moving a mark by one frame changes the ratio. Use the step buttons to confirm each mark on the actual frame.',
      practice: CUES.tempo.practice,
      check: CUES.tempo.check,
      idea: CUES.tempo.idea,
      sources: CUES.tempo.sources,
    };
  }
  return { ...out, kind: 'none', title: 'No suggestion yet', measurement: '', explain: 'Set three valid marks and run the analysis.', practice: '', check: '', sources: [] };
}
