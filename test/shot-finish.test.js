import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const F = createRequire(import.meta.url)('../electron/shot-finish.cjs');
const ff = (...a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a], { maxBuffer: 5e8 }); assert.equal(r.status, 0, String(r.stderr)); return r.stdout; };
const has = spawnSync('ffmpeg', ['-version']).status === 0;

test('a drawing is held until even a small field changes', () => {
  const plain = () => Buffer.alloc(864 * 480, 100); const mouth = plain(); for (let y = 200; y < 208; y += 1) mouth.fill(40, y * 864 + 400, y * 864 + 408); // a tiny open mouth
  assert.deepEqual(F.drawings([plain(), plain(), plain(), mouth, mouth, plain(), plain()]), [0, 3, 5]);
  assert.deepEqual(F.drawings([plain(), mouth, plain(), mouth]), [0, 3]); // never shorter than two pictures
});

test('the frame around the mouth stays in the picture, the length fits H3', () => {
  assert.deepEqual(F.boxOf({ x: 0.5, y: 0.5, w: 0.9, h: 0.9 }, 864, 480), { x: 432, y: 240, w: 432, h: 240 });
  assert.throws(() => F.boxOf(null, 864, 480)); assert.deepEqual([1, 5, 6, 90, 91, 243].map(F.gridFrames), [22, 22, 22, 90, 107, 243]);
  assert.deepEqual(F.part({ srcIn: 1, dur: 2, fileDur: 5 }), { from: 0.75, count: 60 });
});

test('a new voice lies at its place, and only the mouth is replaced', { skip: !has }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-finish-test-')); const f = (n) => path.join(dir, n);
  ff('-f', 'lavfi', '-i', 'sine=440:d=2', f('v.wav')); await F.mixVoices([{ path: f('v.wav'), srcIn: 0.5, dur: 0.5, at: 1 }, { path: f('v.wav'), srcIn: 0, dur: 0.5, at: 1.75 }], 0.25, '3.0000', f('m.wav'));
  const s = ff('-i', f('m.wav'), '-ac', '1', '-ar', '1000', '-f', 's16le', '-'); const loud = (a, b) => { let m = 0; for (let i = a; i < b; i += 1) m = Math.max(m, Math.abs(s.readInt16LE(i * 2))); return m > 500; };
  assert.equal(s.length, 6000); assert.deepEqual([loud(0, 700), loud(800, 1200), loud(1300, 1450), loud(1550, 1950), loud(2050, 2990)], [false, true, false, true, false]);
  for (const [n, c] of [['a', 'gray'], ['b', 'white']]) ff('-f', 'lavfi', '-i', `color=${c}:s=320x176:r=24:d=1`, '-pix_fmt', 'yuv420p', f(`${n}.mp4`));
  await F.layMouth({ video: f('a.mp4'), from: 0, count: 24, drawn: f('b.mp4'), box: { x: 100, y: 60, w: 80, h: 60 }, size: { width: 320, height: 176 }, out: f('c.mp4') });
  const p = ff('-i', f('c.mp4'), '-f', 'rawvideo', '-pix_fmt', 'gray', '-'); assert.equal(p.length, 24 * 320 * 176);
  for (const n of [0, 12, 23]) { const at = (x, y) => p[n * 320 * 176 + y * 320 + x]; assert.ok(at(140, 90) > 225, 'mouth new'); assert.ok(Math.abs(at(50, 90) - at(300, 20)) < 4 && at(50, 90) < 150, 'rest untouched'); }
  fs.rmSync(dir, { recursive: true });
});

test('the result is what was saved, not the video that went in', () => {
  const done = { outputs: { 6: { images: [{ filename: 'in.mp4', type: 'input' }] }, 24: { images: [{ filename: 'new.mp4', type: 'output' }] } } };
  assert.equal(F.resultFile(done, /\.mp4$/).filename, 'new.mp4'); assert.equal(F.resultFile(done, /\.png$/), undefined);
});

test('a new drawing keeps the light of the old picture', { skip: !has }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-light-test-')); const f = (n) => path.join(dir, n);
  ff('-f', 'lavfi', '-i', 'color=0x603020:s=320x176', '-frames:v', '1', f('dark.png')); ff('-f', 'lavfi', '-i', 'color=0xe0b080:s=320x176,drawbox=x=158:y=0:w=3:h=176:color=black:t=fill', '-frames:v', '1', f('new.png'));
  await F.keepLight(f('new.png'), f('dark.png'), 320, 176, f('out.png')); const p = ff('-i', f('out.png'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'); const at = (x) => [...p.subarray((88 * 320 + x) * 3, (88 * 320 + x) * 3 + 3)];
  at(30).forEach((v, i) => assert.ok(Math.abs(v - [0x60, 0x30, 0x20][i]) <= 3, `${at(30)}`)); assert.ok(at(159)[0] < 20, 'the line is there'); fs.rmSync(dir, { recursive: true });
});
