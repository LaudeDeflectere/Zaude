import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeZdFile, readZdFile, readZdManifest, MAGIC } = require('../electron/zd-format.cjs');

const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)]);
const WAV_HEAD = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(64, 2)]);

test('zd assets keep the real file extension even when the clip label has none', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-zd-ext-'));
  try {
    const vid = path.join(tmp, 'episode.mp4');
    fs.writeFileSync(vid, MP4_HEAD);
    const zd = path.join(tmp, 'p.zd');
    const progress = [];
    const res = await writeZdFile(zd, {
      name: 'p',
      clips: [{ id: 'c1', track: 'V1', kind: 'video', name: 'E1 shot 01', path: vid, start: 0, dur: 1 }],
    }, (p) => progress.push(p));
    assert.equal(res.ok, true);
    assert.equal(readZdManifest(zd).manifest.assets[0].name, 'episode.mp4');
    assert.equal(progress.at(-1).bytes, MP4_HEAD.length);

    const opened = await readZdFile(zd, path.join(tmp, 'x'));
    assert.match(opened.project.clips[0].path, /\.mp4$/);
    assert.equal(opened.project.clips[0].name, 'E1 shot 01');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('legacy zd assets stored without an extension get one sniffed from their bytes on open', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-zd-legacy-'));
  try {
    // Hand-build an archive the way older builds named assets: after the clip label.
    const manifest = {
      version: 1,
      project: { name: 'legacy', clips: [
        { id: 'c1', kind: 'video', name: 'E1 shot 01', path: 'zd://m0', start: 0, dur: 1 },
        { id: 'c2', kind: 'audio', name: 'line 1', path: 'zd://m1', start: 0, dur: 1 },
      ] },
      assets: [
        { id: 'm0', name: 'E1 shot 01', size: MP4_HEAD.length, offset: 0 },
        { id: 'm1', name: 'line 1', size: WAV_HEAD.length, offset: MP4_HEAD.length },
      ],
    };
    const mbuf = Buffer.from(JSON.stringify(manifest));
    const header = Buffer.alloc(16);
    MAGIC.copy(header, 0);
    header.writeBigUInt64LE(BigInt(mbuf.length), 8);
    const zd = path.join(tmp, 'legacy.zd');
    fs.writeFileSync(zd, Buffer.concat([header, mbuf, MP4_HEAD, WAV_HEAD]));

    const seen = [];
    const opened = await readZdFile(zd, path.join(tmp, 'x'), (p) => seen.push(p));
    assert.equal(opened.ok, true);
    assert.match(opened.project.clips[0].path, /\.mp4$/);
    assert.match(opened.project.clips[1].path, /\.wav$/);
    assert.deepEqual(fs.readFileSync(opened.project.clips[1].path), WAV_HEAD);
    assert.equal(seen.at(-1).done, 2);
    assert.equal(seen.at(-1).bytes, seen.at(-1).totalBytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Modal usage probe never blocks the main event loop', { skip: process.platform === 'win32' && 'POSIX shell stub' }, async () => {
  const modal = require('../electron/modal-runner.cjs');
  // A fake `modal` that sleeps: a spawnSync-based probe would freeze the timer below.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-modal-'));
  const fake = path.join(bin, 'modal');
  fs.writeFileSync(fake, '#!/bin/sh\nsleep 0.6\necho "[]"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  try {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 20);
    const pending = modal.getModalUsage({ fresh: true });
    assert.ok(pending instanceof Promise, 'getModalUsage must be async');
    const again = modal.getModalUsage({ fresh: true });
    assert.equal(again, pending, 'concurrent callers share one in-flight probe');
    const u = await pending;
    clearInterval(timer);
    assert.equal(u.cliInstalled, true);
    assert.ok(ticks >= 20, `event loop starved during probe (${ticks} ticks)`);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(bin, { recursive: true, force: true });
  }
});
