# Swing Lab

A small website that opens a short video of your golf swing, tracks your body
on the actual decoded frames with Google's MediaPipe Pose Landmarker (fully
on-device), and gives feedback grounded in measurements of that clip.

Nothing is uploaded. The clip and all body points stay in your browser.

## Run it

Requires Node.js 20 or newer. No `npm install` is needed to run the app.

```bash
npm run setup     # one time: fetches @mediapipe/tasks-vision 1.4.0 and the Pose Landmarker Lite model
npm start         # serves http://127.0.0.1:8787/
```

Open http://127.0.0.1:8787/ in Chrome, Edge, Firefox or Safari.

`npm run setup` downloads from the official hosts only
(registry.npmjs.org for the pinned package, with sha512 integrity checked
against the registry; storage.googleapis.com/mediapipe-models for the model)
and writes `public/vendor/manifest.json` with every file's SHA-256. After that
the app works offline.

## Use it

1. Film one full swing (see the guide inside the app):
   fixed camera at hand height, level, good light, normal speed (not slow-mo),
   head, hands and feet in view, only you in frame, 2 to 10 seconds, MP4 or WebM.
   Default view is **down the line**: camera behind you on a line parallel to the
   target line through your hands. **Face-on** is a separate view (camera square to
   your chest); for face-on, tell the app which way the target is on screen.
2. Open the clip, or press **Record with camera** to film it in the browser (see
   "Recording in the browser" below). The app plays it once to read frame timing
   and to reject blank or still clips, then shows the timeline.
3. Replay at 1×, ½ or ¼ speed (tap the speed chip to cycle), step by one frame
   or 5 ms, and press **Set at this time** on:
   - **Takeaway**: last still frame before the club moves
   - **Top**: the frame where the club changes direction
   - **Impact**: the closest visible frame to the ball
   Marks must be in order. Tempo updates live as you set them. The **Takeaway /
   Top / Impact** segment chips under the timeline jump to a mark.
   **Guided replay** (header toggle) plays from the takeaway mark to the impact
   mark at the chosen speed and pauses; **Full swing** plays the whole clip.
   Optional: **Scan swing (AI marks + traces)** runs the pose tracker on about 80
   frames spread over the clip. That scan draws the hand path and skeleton in the
   right-hand **2D view** pane, the metric curves on the timeline (green torso tilt,
   orange hand height, purple head height) and proposes marks, drawn as dashed
   amber lines, which are never used until you press **Use AI estimates**.
   The source of every mark (user-selected or accepted AI estimate) is shown.
   **Scan on/off** on the video pane hides or shows the skeleton overlay.
4. Press **Analyze these marks**. For each mark the app seeks, waits for the seek
   to finish, decodes the frame and the frames about 33 ms either side, runs Pose
   Landmarker in IMAGE mode with up to two people, converts normalized
   coordinates to pixels using the video's real width and height, and draws the
   joints on those frames so you can check and re-mark.
5. Read the tip card (headline, the measurement behind it, one thing to try;
   expand **Why, sources and limits** for the rest) and the collapsible Tempo,
   Checks, Frames and Measurements cards. The metric chips above the timeline
   show live values at the playhead from the scan until an analysis has passed its
   checks; then they show the checked takeaway → impact measurements.

## Recording in the browser

**Record with camera** opens the phone or laptop camera inside the page (needs
HTTPS or localhost, and camera permission). While the preview runs, the live
pose tracker (Pose Landmarker in VIDEO mode, one person) draws the skeleton and a
framing guide: corner brackets and a golfer silhouette until a person fits, green
brackets once they do. The framing check (`public/js/capture.js`, `fitCheck`)
needs nose, shoulders, hips and both ankles tracked (visibility ≥ 0.5), all of
them at least 3% inside the frame edges, and a nose-to-ankle height of at least
30% of the frame height; otherwise it says what to change ("Move the camera
closer", "Show head, hips and both feet", "Step back").

- **Auto** (default): once the framing is good and the hands have been still for
  0.8 s, recording starts. The swing watcher then waits for the hand point to rise
  by 35% of the body height above the address (backswing) and come back to within
  15% of the address height (downswing), keeps recording 1.5 s more for the
  finish, and stops. If no swing is seen within the chosen limit (5 / 7 / 10 /
  15 s) the recording is discarded and the app waits for the next address.
- **Manual**: the red button starts and stops.
- The recording (MediaRecorder; MP4/H.264 where the browser offers it, otherwise
  WebM) is turned into a File and opened exactly like a chosen file, so all the
  same checks apply. A **Download clip** link keeps a copy; nothing is uploaded.
- **Flip** switches between back and front cameras (the front preview is
  mirrored; the recording is not).

Tested with Chromium's fake camera device: `tests/capture.test.mjs` covers the
framing check and the swing watcher with synthetic landmarks; browser test 11
opens the camera on a looped still photo of a person, sees the framing feedback,
sees an auto recording start at the still address and be discarded at the limit,
then records manually for two seconds and gets a clip of the right size and name.
With the real IMG_3678 clip fed in as the fake camera (cropped so the golfer is
large enough), Auto started at the address, reported backswing and downswing, and
produced a 4.9 s MP4 that loaded at 30 fps (manual run, not in the test suite,
because the clip is not committed).

Limits: the live tracker runs the lite model on the CPU (the same delegate the
clip analysis uses, because the GPU delegate returned nothing on a phone in
testing) on a frame scaled to 480 px, and shows its rate in the corner (for
example "12/s tracking"); very old phones may drop below 10 per second; the auto trigger looks only at hand
height, so a practice swing also triggers it (as in the app it imitates); Chrome's
WebM recordings carry no duration, which the loader works around by seeking to
the end once.

## What is measured

- **Tempo** (video time): backswing = top − takeaway; downswing = impact − top;
  tempo = backswing ÷ downswing. Zero and reversed intervals are refused. Times are
  file timestamps; if frame timing varies (slow-motion section, dropped frames)
  the app flags it. Save one shot you struck well and later clips are compared with it.
- **Down the line: torso tilt from vertical.** Shoulder midpoint and hip midpoint
  in pixels (y down): `atan2(|shoulderMidX − hipMidX|, hipMidY − shoulderMidY)` in
  degrees. The median over the mark frame and its two neighbours at takeaway is
  compared with the median near impact. If nearby estimates span more than 10°,
  the tip is withheld.
- **Face-on: hip shift.** Horizontal hip-midpoint movement from takeaway to top,
  divided by the ankle separation at takeaway, × 100 = % of stance width, with the
  on-screen direction and, once you say where the target is, "toward" or "away
  from" the target. This is visible movement of tracked points, not foot pressure.
- **Head height.** Nose y at impact minus nose y at takeaway, in screen pixels
  (y down, so negative = head higher), median over the good frames at each mark,
  with the spread across nearby frames. Shown as a measurement only; no tip is
  built on it.

## Quality checks (thresholds in `public/js/measure.js`, `THRESHOLDS`)

| Check | Rule |
|---|---|
| Blank clip | luminance standard deviation across sampled frames < 4 (0–255) |
| Still clip | max mean-abs luminance change between samples ~0.5 s apart < 1.5 |
| Hands barely move | wrist midpoint moves < 3% of frame height across the three marks |
| One clearly visible golfer | a second pose with all key points ≥ 0.60 visible and ≥ 25% of frame height = "multiple people" |
| Tiny subject | nose-to-ankle span < 18% of frame height is rejected; 18–30% passes with a warning to move closer |
| Key points | nose, shoulders, hips, ankles inside the frame with visibility ≥ 0.60 on the mark frame and on at least one neighbour (about one frame either side; the app re-seeks if the browser returns the same decoded frame) |
| Swing shape | at the top the wrist midpoint is at least 15% of torso length higher than at takeaway and within 25% of torso length of shoulder height or above; near impact it has dropped and sits within 60% of torso length of hip height |
| View fit | shoulder x-separation ÷ torso length ≤ 0.55 for down the line, ≥ 0.75 for face-on |
| Stance (face-on) | ankle separation ≥ 8% of frame width |
| Steady camera / planted feet | ankle midpoint drift takeaway→impact ≤ 5% of frame height; frame-border luminance change ≤ 12/255 |
| Constant speed | coefficient of variation of presented-frame intervals ≤ 0.35 |

Any failed check withholds measurements and the coaching suggestion and asks for a
clearer clip. These thresholds are quality gates only; they never change the arithmetic.
If you change one, update the matching unit test in `tests/measure.test.mjs`.

## Tests

```bash
npm run test:unit      # pure math and feedback gating (node:test, no browser)
npm run test:browser   # real app + real MediaPipe detections in headless Chromium (needs ffmpeg and Playwright)
npm test               # both
```

The browser suite generates synthetic clips with ffmpeg in `tests/fixtures/`
(blank, moving rectangle, a still photo of a person, the same photo panning).
Fixtures are never served by the app. Real swing tests need real swing videos;
see "Pending" below.

## Ball start (2D, experimental)

The **Ball start** card tracks where the ball went on screen for the first frames
after it leaves. It is deliberately limited to what one phone camera can show:

- You choose the **rest frame** (impact −2, −1 or the impact frame: the last frame
  where the ball still sits on the tee) and **tap the ball** on it; a 4× magnifier
  and nudge buttons help on a phone.
- `public/js/ball.js` samples the ball's colour and its surrounding background at
  the tap, estimates the ball radius, then in each following frame (up to 12, one
  per decoded frame) keeps pixels that match the ball colour **and** differ from
  the rest frame, groups them into blobs, and follows the blob that continues the
  path (first frame: strongest colour match that has moved at least 1.5 radii;
  later frames: nearest to the predicted position among blobs scoring at least
  30% of the best). It stops at the frame edge or when nothing matches.
- Reported: frames tracked, first step in px per frame, direction on screen, and,
  for **face-on** clips only, a launch angle from horizontal over the first three
  tracked frames (valid only with a level camera square to the target line).
  Down the line, the ball moves away from the camera, so the card says the screen
  angle is not a launch angle.
- Withheld with a reason when the tap has no colour contrast (grass, not the
  ball), when the ball is not found in the first frame (wrong rest frame, or it
  never moved), or when fewer than 3 frames were tracked.
- Not measured, by design: distance, speed, apex, curve, spin, landing. Those
  need a launch monitor; drawing a full flight from this data would be invention.

Tests: `tests/ball.test.mjs` tracks a synthetic red ball across 7 frames with a
static white object and a moving dark "club" as distractors (velocity and launch
angle within 2°), and checks the three refusal cases. Browser test 12 does the
whole flow on `tests/fixtures/ball.webm` (a red ball at rest until 1.0 s, then
flying up and right at 18 px per frame) and checks that tapping the mat is
refused. **Real-clip validation is pending**: in the two night-time down-the-line
clips the ball at rest is hidden behind the golfer's hands and club, so there is
nothing to tap. A daytime face-on clip at 60 or 240 fps with a contrasting ball
is needed; mark that test as pending until then.

## Project layout

```
server.mjs              tiny static server (no dependencies)
scripts/setup.mjs       fetches and verifies the MediaPipe package and model
public/index.html       the app
public/styles.css
public/js/app.js        UI and analysis flow
public/js/measure.js    all math and quality checks (pure, unit-tested)
public/js/pose.js       Pose Landmarker wrapper and overlay drawing
public/js/draw.js       trace pane (hand path, skeleton) and timeline curves
public/js/ball.js       2D ball start tracking from decoded frames (pure, unit-tested)
public/js/camera.js     live camera session: preview, live pose, auto capture, MediaRecorder
public/js/capture.js    pure camera helpers (framing check, swing watcher, guide drawing)
public/js/video.js      file loading, exact seeks, frame decoding, playback scan
public/js/feedback.js   turns measurements into one hedged suggestion
public/vendor/          generated by setup (ignored by git)
tests/                  unit tests, fixture generator, browser tests
SOURCES.md              sources and which cue each supports
```

## Limitations

- One 2D camera: perspective, lens distortion, camera height/alignment and a few
  pixels of tracking error can create or hide small changes. Compare three slow half
  swings from the same spot before concluding anything.
- No clubface, club path, ball flight, speed, 3D rotation, force or injury claims.
- Pose Landmarker Lite is the smallest model; fast arm motion near impact can blur
  and lower visibility. The app rejects such frames rather than guessing.
- Times are video timestamps. A slow-motion recording stretches them; ratios stay
  comparable within one clip but absolute times are not real time.
- The AI mark estimator is a simple wrist-trajectory heuristic. Always check its
  marks on the frames; the UI keeps them separate until you accept them.
- MP4 (H.264) decoding depends on the browser build. The open-source Chromium used in
  the automated tests plays WebM only; everyday Chrome, Edge, Safari and Firefox play MP4.

## Verified with real clips (14 Dec 2026)

Two down-the-line iPhone clips (portrait 1080×1920, H.264 .mov, driving range at
night) were run through the live app in headless Chromium with real detections.
The clips are not in the repository. Marks were chosen by eye from frame-by-frame
contact sheets and checked against the decoded frames shown by the app.

| Clip | Marks (s) | Backswing | Downswing | Tempo | Torso tilt takeaway → impact | Result |
|---|---|---|---|---|---|---|
| IMG_3678 (30 fps, regular timing) | 4.571 / 5.272 / 5.507 | 0.701 s | 0.235 s | 2.98:1 | 28.0° → 23.3° (−4.7°, spread 0.9°) | all checks pass; change under 5°, so the tempo suggestion is shown |
| IMG_3680 (60 fps nominal, timing spread 39%) | 3.220 / 3.820 / 4.087 | 0.600 s | 0.267 s | 2.25:1 | 33.8° → 23.4° (−10.4°, spread 5.0°) | all checks pass; posture suggestion shown; tempo flagged because frame timing varies |

One-frame sensitivity, measured in the app (IMG_3678): top one frame earlier → 2.47:1;
top one frame later → 3.68:1; takeaway one frame earlier → 3.12:1; impact one frame
later → 2.62:1. IMG_3680 moves between 1.87:1 and 2.74:1 for the same one-frame changes.

Two findings from these runs:

- At the exact impact frame the far (lead) ankle is partly hidden behind the trail
  leg in a down-the-line view, and its visibility fell to 0.45–0.49, below the 0.60
  gate. The frame one step later (0.71–0.84) passed. The app therefore asks you to
  mark the closest *well-tracked* frame to impact and shows the neighbours so you can see why.
- The app's "hands do not come back down" check caught an impact mark that had been
  set while the golfer was still at the top. That is the check working as intended.

### AI mark estimates (how they work, and what changed on 14 Dec 2026)

"Scan swing" samples about 80 frames across the clip, then re-samples frame by
frame around the coarse takeaway and from the coarse top through impact. The
estimate uses the hand point (wrist midpoint, or the better-tracked wrist when
one is hidden) and this clip's own hand travel as its scale:

- **takeaway**: last frame, before the top, where the hands are still within
  10% of the hand travel of the address position (the lowest hand position in the
  2.5 s before the top);
- **top**: the first peak of hand height that is preceded by an address and is
  followed by the hands dropping by 40% of the hand travel (a waggle or a high
  finish at the start of the clip is skipped);
- **impact**: the lowest hand position after the top, before the hands rise again
  by 40% of the hand travel;
- each estimate is then snapped to the nearest frame (within two frames) where
  all key points are tracked, preferring one with tracked neighbours, because
  the analysis needs that.

Earlier the estimate needed both wrists visible (so most of the downswing was
dropped), used fixed fractions of the frame height, and took "impact" as the
first frame where the hands came within 3% of the frame height of the address
position. On IMG_3678 that gave impact 5.27 s against a real 5.51 s, so the
analysis correctly refused to give a tip ("hands do not come back down"). After
the change the estimates on that clip are takeaway 4.59 s, top 5.18 s, impact
5.55 s (manual marks 4.571 / 5.272 / 5.507); on IMG_3680 they are 3.23 / 3.80 /
4.08 s (manual 3.220 / 3.820 / 4.087). The remaining difference at the top is
real: the hands peak before the club reverses, and the app cannot see the club,
so the note under the estimates says so. The estimates stay labelled and are
never used until accepted. Unit tests cover a plain swing path and a path with
a high finish and a small golfer; browser test 8 covers the UI flow.

When an analysis fails, the tip card now lists the failed checks and says what
to do (step a frame or two and set the mark again, or refilm).

### Threshold and logic changes made after the real-clip runs

- **Subject size gate lowered from 30% to 18% of frame height, with a warning band
  from 18% to 30%.** The original 30% was my own guess. In both real clips the golfer
  spans 19–23% of a tall portrait frame and every key point tracked at ≥ 0.65 except the
  hidden far ankle at impact. Unit test: a 20%-tall subject passes with a warning, a
  14%-tall subject still fails.
- **Neighbour frames are forced to be distinct decoded frames.** Seeking exactly ±33 ms
  on a 30 fps clip returned the same frame as the mark; the app now uses the measured
  frame step plus 2 ms and re-seeks if the browser returns the mark frame again.
  Browser test: neighbour times must differ from the mark time.
- **Hand position uses the better-tracked wrist when one wrist is hidden** (near impact
  one wrist is often blurred or occluded). Unit test: a hidden wrist does not move the hand point.

## Pending

- A face-on clip to verify the hip-shift path with real detections.
