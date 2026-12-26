import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { validSetState } from '../src/set3d-state.js';

const require = createRequire(import.meta.url);
const { writeZdFile, readZdFile } = require('../electron/zd-format.cjs');

test('writeZdFile and readZdFile round-trip project + embedded video/audio bytes after originals are deleted', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-zd-'));
  try {
    const vidPath = path.join(tmp, 'clip.mp4');
    const audPath = path.join(tmp, 'voice.wav');
    const vidBytes = Buffer.from('FAKE_MP4_BINARY_PAYLOAD_0123456789'.repeat(200));
    const audBytes = Buffer.from('FAKE_WAV_BINARY_PAYLOAD_ABCDEFGHIJ'.repeat(150));
    fs.writeFileSync(vidPath, vidBytes);
    fs.writeFileSync(audPath, audBytes);

    const zdPath = path.join(tmp, 'my-edit.zd');
    const camera = { position: [2, 1.65, 3], target: [0, 1.25, 0], focalMm: 50, aspect: '16:9' };
    const set3d = {
      version: 1, preset: 'window-room', camera,
      lighting: { setup: 'daylight', exposureEV: -0.5 },
      placements: [
        { kind: 'character', name: 'Lead', position: [0, 0, 0], yaw: 90, pose: 'sitting', palette: 0, gaze: [1, 1.1, 0] },
        { kind: 'light', name: 'Practical', position: [-1, 2, 0], yaw: 0, watts: 90, kelvin: 3200 },
      ],
      bookmarks: [{ name: 'Close angle', ...camera }],
    };
    assert.equal(validSetState(set3d), true);
    assert.equal(validSetState({ ...set3d, camera: { ...camera, target: camera.position } }), false);
    const saved = await writeZdFile(zdPath, {
      name: 'My Edit',
      set3d,
      format: 'MP4',
      resolution: '1920 × 1080',
      clips: [
        { id: 'c1', track: 'V1', name: 'clip.mp4', path: vidPath, start: 0, dur: 5, brightness: 62, hslBands: [{ id: 'b1', hex: '#3b82f6', hue: 20, sat: 10, light: 0, range: 35 }] },
        { id: 'c2', track: 'V1', name: 'clip.mp4', path: vidPath, start: 5, dur: 4 },
        { id: 'c3', track: 'A1', name: 'voice.wav', path: audPath, start: 0, dur: 9 },
      ],
      media: [
        { name: 'clip.mp4', path: vidPath, kind: 'video', duration: 9 },
        { name: 'voice.wav', path: audPath, kind: 'audio', duration: 9 },
      ],
    });
    assert.equal(saved.ok, true);
    // Deduplicated: clip.mp4 + voice.wav = 2 embedded assets
    assert.equal(saved.assetCount, 2);

    // Delete original media files to prove .zd is 100% self-contained
    fs.unlinkSync(vidPath);
    fs.unlinkSync(audPath);

    const extractRoot = path.join(tmp, 'extracted');
    const opened = await readZdFile(zdPath, extractRoot);
    assert.equal(opened.ok, true);
    assert.equal(opened.project.name, 'My Edit');
    assert.deepEqual(opened.project.set3d, set3d);
    assert.equal(opened.project.clips.length, 3);
    assert.equal(opened.project.clips[0].brightness, 62);
    assert.equal(opened.project.clips[0].hslBands[0].hex, '#3b82f6');
    // Both split video clips point to the same extracted file, whose bytes match bit-for-bit
    assert.equal(opened.project.clips[0].path, opened.project.clips[1].path);
    assert.deepEqual(fs.readFileSync(opened.project.clips[0].path), vidBytes);
    assert.deepEqual(fs.readFileSync(opened.project.clips[2].path), audBytes);
    assert.deepEqual(fs.readFileSync(opened.project.media[0].path), vidBytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('readZdFile rejects invalid files cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-zd-bad-'));
  try {
    const bad = path.join(tmp, 'not-a-zd.zd');
    fs.writeFileSync(bad, 'hello world not a zaude file');
    const res = await readZdFile(bad, path.join(tmp, 'out'));
    assert.equal(res.ok, false);
    assert.match(res.error, /not a valid zaude/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a .zd keeps characters, tracks and notes, and work goes on where it stopped', async () => {
  const { createRequire } = await import('node:module'); const Z = createRequire(import.meta.url)('../electron/zd-format.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-zd-cast-')); const wav = path.join(dir, 'ritsu.wav'); fs.writeFileSync(wav, 'voice'); const shot = path.join(dir, 'a.mp4'); fs.writeFileSync(shot, 'film');
  const zd = path.join(dir, 'x.zd'); const root = path.join(dir, 'sessions');
  assert.ok((await Z.writeZdFile(zd, { clips: [{ id: '1', kind: 'video', path: shot }], cast: [{ id: 'ritsu', name: 'Ritsu', voice: wav }], tracks: [{ id: 'A1', label: 'New voices' }], projectRefmods: ['x'], notes: '# Notes' })).ok);
  const one = await Z.readZdFile(zd, root);
  assert.equal(fs.readFileSync(one.project.cast[0].voice, 'utf8'), 'voice'); assert.equal(one.project.tracks[0].label, 'New voices'); assert.deepEqual(one.project.refmods, ['x']);
  assert.equal(fs.readFileSync(path.join(one.sessionDir, 'zaude-notes.md'), 'utf8'), '# Notes');
  fs.writeFileSync(path.join(one.sessionDir, 'zaude-project.json'), JSON.stringify({ name: 'x', clips: [...one.project.clips, { id: 'take' }], cast: one.project.cast }));
  const two = await Z.readZdFile(zd, root); assert.equal(two.continued, true); assert.equal(two.project.clips.length, 2);
  fs.appendFileSync(zd, ' '); assert.equal((await Z.readZdFile(zd, root)).continued, undefined); // another file: read it fresh
  fs.rmSync(dir, { recursive: true });
});
