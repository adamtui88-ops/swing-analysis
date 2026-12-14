# Sources

How these were gathered, honestly: this build ran in a sandbox whose network only
allows package registries and a few hosts. Web **search** worked, so the links
below come from search results and the short excerpts those results returned.
The coaching pages themselves (PGA.com, mytpi.com, golf.com, golfdigest.com,
golf.psu.edu, developers.google.com) could **not be opened** from here, so I did not
read them in full. The MediaPipe API facts were verified a different way: from the
official `@mediapipe/tasks-vision@1.4.0` package (README and `vision.d.ts`)
downloaded from the npm registry, and by running the model in a real browser.

Treat the coaching entries as "excerpt-level" support. If you can share stronger
sources (a PGA professional's filming guide, the TPI pages, Grober's paper), I
will tie the cues to those instead. Nothing here is medical or injury advice.

## Measured facts (what the app computes; no coaching source needed)

| Id | What | How it is measured | Notes |
|---|---|---|---|
| `tempo` | Backswing, downswing, ratio | Video timestamps of your three marks: `top − takeaway`, `impact − top`, ratio | Pure arithmetic on file timestamps. Not real time if the clip was slowed. |
| `torso-tilt` | Torso angle from vertical, down the line | `atan2(|shoulderMidX − hipMidX|, hipMidY − shoulderMidY)` in pixels, y down; median of the mark frame ± 33 ms | A 2D projection; depends on camera being level and on the hand line. |
| `hip-shift` | Hip midpoint horizontal movement, face-on | `(hipMidX_top − hipMidX_takeaway) / ankleSeparation_takeaway × 100` | Visible movement of tracked points, not foot pressure. |

## Pose tracking (official, verified)

| Id | Source | What it supports |
|---|---|---|
| `mp-web-guide` | [Pose landmark detection guide for Web](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker/web_js) (page not opened; search excerpt only) | `@mediapipe/tasks-vision` npm package, `createFromOptions()`, `runningMode` IMAGE vs VIDEO, `detect()` runs synchronously. |
| `mp-overview` | [Pose landmark detection guide](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker) (search excerpt only) | 33 landmarks, index 0 = nose; each landmark has `visibility` and `presence`; normalized x, y in 0..1 by image width and height; default confidence thresholds 0.5. |
| `mp-package` | `@mediapipe/tasks-vision@1.4.0` from https://registry.npmjs.org (README + `vision.d.ts`, read in full) | Exact API used by `public/js/pose.js`: `FilesetResolver.forVisionTasks(wasmPath)`, `PoseLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath, delegate }, runningMode, numPoses, minPoseDetectionConfidence, minPosePresenceConfidence, minTrackingConfidence })`, `detect(image)` → `{ landmarks: NormalizedLandmark[][], worldLandmarks }`, `NormalizedLandmark { x, y, z, visibility, presence? }`, `POSE_CONNECTIONS`. |
| `mp-model` | https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task (URL quoted in the package README; downloaded by `scripts/setup.mjs`) | The Pose Landmarker Lite model. |
| `mp-indices` | BlazePose topology as used by MediaPipe (nose 0, shoulders 11/12, elbows 13/14, wrists 15/16, hips 23/24, knees 25/26, ankles 27/28) | The index map in `public/js/measure.js`. The search excerpt confirmed only "33 landmarks, index 0 = nose"; the other indices are from the MediaPipe topology and were checked by drawing the skeleton with the package's own `POSE_CONNECTIONS` on a real photo (the browser test and screenshots). |

## Filming (coaching practice)

| Id | Source | Excerpt-level support for |
|---|---|---|
| `golfcom-film` | [GOLF.com: Do these 6 things to record your golf swing perfectly every time](https://golf.com/instruction/record-golf-swing-video-6-things/) | Tripod, camera at hand height and level, down-the-line lined up with the hand line so the shaft looks straight; the camera "directly behind the ball" distorts the swing. |
| `golfcom-angle` | [GOLF.com: Here's why a bad camera angle could be messing with your golf swing](https://golf.com/instruction/bad-camera-angle-messing-with-your-golf-swing/) | A camera that is not on the swing-plane line gives a misleading picture. |
| `golfwrx-camera` | [GolfWRX: What golfers should see in swing videos with proper camera alignment](https://golfwrx.com/164981/what-golfers-should-see-in-swing-videos-with-proper-camera-alignment/) | Camera just inside an alignment stick parallel to the target line; height matters less than being level for face-on. |
| `psu-2d` | [Penn State Golf Teaching & Research Center: Possibilities and limitations of 2D](https://golf.psu.edu/biomechanics-of-golf/visual-assessment-3d-data/possibilities-and-limitations-of-2d) | Why the app keeps claims within what one 2D camera can show. Page not opened; listed because the title matches the limitation we state. |

## Positions and tempo (coaching ideas)

| Id | Source | Excerpt-level support for |
|---|---|---|
| `golfcom-takeaway` | [GOLF.com: Do these 3 things for a perfect takeaway, according to a Top 100 instructor](https://golf.com/instruction/do-these-3-things-for-perfect-golf-swing-takeaway-according-top-100-instructor/) | The takeaway as the foundation of the backswing; a halfway-back shaft checkpoint. Used only to explain what "takeaway" means in the UI. |
| `golfwrx-top` | [GolfWRX: The takeaway, part 2](https://www.golfwrx.com/69027/the-takeaway-part-2/) and [backswing checklist (Golf Digest)](https://www.golfdigest.com/story/backswing-checklist) | "Top" = where the backswing stops and the forward motion begins (the definition the app uses for the top mark). |
| `golfdigest-impact` | [Golf Digest: Todd Anderson, fix your swing fundamentals](https://www.golfdigest.com/gallery/todd-anderson-fix-your-swing-fundamentals) | General impact description. Not used for any measurement. |
| `tour-tempo` | [GOLF.com: Why golf swing tempo keys distance](https://golf.com/instruction/why-golf-swing-tempo-keys-distance/) and [Golf Digest: Yale professor Robert Grober's swing tempo lecture](https://www.golfdigest.com/story/yale-professor-robert-grober-golf-swing-tempo-lecture) | The widely-cited ~3:1 backswing:downswing time ratio measured on tour swings (Novosel, Tour Tempo; Grober's sensor study). This describes good players; it is not proof that matching 3:1 helps an amateur. |
| `pga-tempo` | [PGA.com: Find a rhythm and tempo that fits your game](https://www.pga.com/story/find-a-rhythm-and-tempo-that-fits-your-game) | Tempo as a personal, repeatable rhythm rather than a fixed number; why the app compares with your own good shot. |
| `tpi-loss-of-posture` | [TPI: Loss of posture](https://www.mytpi.com/improve-my-game/swing-characteristics/loss-of-posture) | TPI describes loss of posture as "any significant alteration of the body's angles from set up during the swing". The posture cue. |
| `tpi-early-extension` | [TPI: Early extension](https://www.mytpi.com/improve-my-game/swing-characteristics/early-extension) | TPI describes early extension as excessive movement of the pelvis toward the ball / target line during the swing. The posture cue. |
| `tpi-sway` | [TPI: Sway](https://www.mytpi.com/improve-my-game/swing-characteristics/sway) | TPI describes sway as excessive lower-body lateral movement away from the target during the backswing. The face-on "away from target" cue. |
| `tpi-slide` | [TPI: Slide](https://www.mytpi.com/improve-my-game/swing-characteristics/slide) | TPI describes slide as excessive lower-body lateral movement toward the target during the downswing. The face-on "toward target" cue. |
| `tpi-research` | [PubMed: Correlation of TPI level 1 movement screens and golf swing faults](https://pubmed.ncbi.nlm.nih.gov/24476744/) | That TPI's characteristics are used in published research. No claim about causes is made in the app. |

## What is coaching idea vs. measured fact in the app

- Measured: tempo times and ratio; torso tilt at two moments and its change; hip-shift pixels and percentage; every pass/fail check.
- Coaching idea (labelled "Coaching idea (not a measurement)" in the UI): the names "loss of posture", "early extension", "sway", "slide", the 3:1 tempo description, and each practice drill.
- Not claimed anywhere: clubface, club path, ball flight, speed, 3D rotation, force, injury, or that any drill will fix anything.
