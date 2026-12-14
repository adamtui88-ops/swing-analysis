#!/usr/bin/env node
// Swing Lab setup: fetch the pinned @mediapipe/tasks-vision package from the
// official npm registry and Google's Pose Landmarker Lite model from the
// official MediaPipe model bucket, verify them, and place them under
// public/vendor so the app can serve everything locally. No npm install needed.
//
// Sources (official):
//   https://registry.npmjs.org/@mediapipe/tasks-vision   (package metadata + tarball, sha512 integrity)
//   https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.swingLab.mediapipeTasksVision;
const MODEL_URL = pkg.swingLab.poseModelUrl;
const VENDOR = join(ROOT, 'public', 'vendor');
const MP_DIR = join(VENDOR, 'mediapipe');
const MODEL_DIR = join(VENDOR, 'models');
const CACHE = join(ROOT, '.setup-cache');

// Files we need from the npm tarball (paths inside the tarball are prefixed "package/").
const WANTED = [
  'vision_bundle.mjs',
  'vision.d.ts',
  'LICENSE',
  'NOTICE',
  'README.md',
  'wasm/vision_wasm_internal.js',
  'wasm/vision_wasm_internal.wasm',
  'wasm/vision_wasm_module_internal.js',
  'wasm/vision_wasm_module_internal.wasm',
];

async function fetchBytes(url, label) {
  process.stdout.write(`Downloading ${label} ...\n  ${url}\n`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  process.stdout.write(`  ${(buf.length / 1024 / 1024).toFixed(2)} MB\n`);
  return buf;
}

function sha(alg, buf) { return createHash(alg).update(buf).digest(); }

// Minimal ustar reader: enough for npm tarballs.
function untar(buf) {
  const files = new Map();
  let off = 0;
  let longName = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const nameRaw = header.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const prefix = header.toString('utf8', 345, 500).replace(/\0.*$/, '');
    const size = parseInt(header.toString('utf8', 124, 136).replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    let name = longName || (prefix ? `${prefix}/${nameRaw}` : nameRaw);
    longName = null;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/, '');
    } else if (type === '0' || type === '\0' || type === '') {
      files.set(name, Buffer.from(data));
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function main() {
  mkdirSync(MP_DIR, { recursive: true });
  mkdirSync(join(MP_DIR, 'wasm'), { recursive: true });
  mkdirSync(MODEL_DIR, { recursive: true });
  mkdirSync(CACHE, { recursive: true });

  // 1. npm registry metadata for the pinned version (gives the official tarball URL and sha512).
  const metaUrl = `https://registry.npmjs.org/@mediapipe/tasks-vision/${VERSION}`;
  const metaRes = await fetch(metaUrl);
  if (!metaRes.ok) throw new Error(`Could not read npm metadata for @mediapipe/tasks-vision@${VERSION}: HTTP ${metaRes.status}`);
  const meta = await metaRes.json();
  const tarballUrl = meta.dist.tarball;
  const integrity = meta.dist.integrity; // "sha512-<base64>"

  const tgzPath = join(CACHE, `tasks-vision-${VERSION}.tgz`);
  let tgz;
  if (existsSync(tgzPath)) {
    tgz = readFileSync(tgzPath);
    console.log(`Using cached ${tgzPath}`);
  } else {
    tgz = await fetchBytes(tarballUrl, `@mediapipe/tasks-vision@${VERSION}`);
    writeFileSync(tgzPath, tgz);
  }
  const got = 'sha512-' + sha('sha512', tgz).toString('base64');
  if (integrity && got !== integrity) {
    throw new Error(`Integrity mismatch for tasks-vision tarball.\n expected ${integrity}\n got      ${got}`);
  }
  console.log(`Verified tarball integrity (${integrity ? 'sha512 matches npm registry' : 'no integrity published'})`);

  const files = untar(gunzipSync(tgz));
  const written = [];
  for (const rel of WANTED) {
    const data = files.get(`package/${rel}`);
    if (!data) throw new Error(`File missing from tarball: package/${rel}. The package layout may have changed; check the pinned version.`);
    const out = join(MP_DIR, rel);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, data);
    written.push({ file: `mediapipe/${rel}`, bytes: data.length, sha256: sha('sha256', data).toString('hex') });
  }

  // 2. Pose Landmarker Lite model from Google's official bucket.
  const modelPath = join(MODEL_DIR, 'pose_landmarker_lite.task');
  const model = await fetchBytes(MODEL_URL, 'Pose Landmarker Lite model');
  if (model.length < 1_000_000) throw new Error(`Model download looks too small (${model.length} bytes).`);
  writeFileSync(modelPath, model);
  written.push({ file: 'models/pose_landmarker_lite.task', bytes: model.length, sha256: sha('sha256', model).toString('hex') });

  const manifest = {
    generatedAt: new Date().toISOString(),
    mediapipeTasksVision: { version: VERSION, tarball: tarballUrl, integrity, license: 'Apache-2.0' },
    poseModel: { url: MODEL_URL, variant: 'pose_landmarker_lite float16 v1' },
    files: written,
  };
  writeFileSync(join(VENDOR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('\nSetup complete. Files in public/vendor:');
  for (const w of written) console.log(`  ${w.file}  ${w.bytes} bytes`);
  console.log('\nNow run: npm start');
}

main().catch((err) => {
  console.error('\nSetup failed:', err.message);
  console.error('Both downloads come from official hosts (registry.npmjs.org and storage.googleapis.com).');
  console.error('If you are offline or behind a proxy, retry when you have access; the app needs these files once, then works offline.');
  process.exit(1);
});
