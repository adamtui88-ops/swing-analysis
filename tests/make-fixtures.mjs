// Generates synthetic test clips with ffmpeg. These are TEST fixtures only;
// they are never shipped with the app and never shown in the live interface.
//   blank.webm       black frames                      -> must be rejected as blank
//   shape.webm       a moving rectangle, no person     -> must fail "no person detected"
//   still.webm       a real photo of a person, frozen  -> must be rejected as a still clip
//   person-pan.webm  the same photo, slowly panning    -> moves, tracks a real person, but the
//                                                         hands never rise, so the swing checks fail
// The photo is Google's own MediaPipe pose test image (fetched at run time, not committed).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
mkdirSync(DIR, { recursive: true });
const PHOTO_URL = 'https://storage.googleapis.com/mediapipe-assets/pose.jpg';

function ff(args) { execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' }); }

const photo = join(DIR, 'pose.jpg');
if (!existsSync(photo)) {
  const res = await fetch(PHOTO_URL);
  if (!res.ok) throw new Error(`Could not fetch test photo: HTTP ${res.status}`);
  writeFileSync(photo, Buffer.from(await res.arrayBuffer()));
}

if (!existsSync(join(DIR, 'blank.webm'))) ff(['-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=3', '-c:v', 'libvpx', '-b:v', '300k', join(DIR, 'blank.webm')]);
if (!existsSync(join(DIR, 'shape.webm'))) ff(['-f', 'lavfi', '-i', 'color=c=#d9d2c0:s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'color=c=#1f6f43:s=80x120:r=30:d=3', '-filter_complex', "[0:v][1:v]overlay=x='100+120*t':y=120:shortest=1", '-c:v', 'libvpx', '-b:v', '600k', join(DIR, 'shape.webm')]);
if (!existsSync(join(DIR, 'still.webm'))) ff(['-loop', '1', '-framerate', '30', '-t', '3', '-i', photo, '-vf', 'scale=1000:666', '-c:v', 'libvpx', '-b:v', '1500k', '-pix_fmt', 'yuv420p', join(DIR, 'still.webm')]);
// Fake-camera input for the recording test (Chromium --use-file-for-fake-video-capture needs y4m).
if (!existsSync(join(DIR, 'person-cam.y4m'))) ff(['-loop', '1', '-framerate', '30', '-t', '4', '-i', photo, '-vf', "crop=550:517:250:150,scale=-2:640,crop=480:640", '-pix_fmt', 'yuv420p', join(DIR, 'person-cam.y4m')]);
if (!existsSync(join(DIR, 'person-pan.webm'))) ff(['-loop', '1', '-framerate', '30', '-t', '3', '-i', photo, '-vf', "scale=750:500,pad=1000:700:125:100:color=#d9d2c0,crop=800:600:'t*60':'t*30'", '-c:v', 'libvpx', '-b:v', '1500k', '-pix_fmt', 'yuv420p', join(DIR, 'person-pan.webm')]);
console.log('Fixtures ready in', DIR);
