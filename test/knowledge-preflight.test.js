import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { validateKnowledgePreflight } = require('../electron/knowledge-preflight.cjs');

const check = (result, id) => result.checks.find(c => c.id === id)?.status;

test('unknown inputs remain inconclusive', () => {
  const result = validateKnowledgePreflight({});
  assert.equal(result.status, 'inconclusive');
  for (const id of ['duration', 'fps', 'frames', 'resolution', 'references', 'dialogue', 'audio', 'contactSheet']) assert.equal(check(result, id), 'inconclusive');
});

test('explicit valid inputs pass without assuming frame conventions', () => {
  const result = validateKnowledgePreflight({ durationSec: 2, fps: 24, frames: 49, width: 640, height: 360, references: [], dialogue: { endSec: 1.5, tailSec: 0.5 }, audio: { durationSec: 2 }, contactSheet: { sampleCount: 12, availableSamples: 12 } });
  assert.equal(result.status, 'pass');
});

test('invalid explicit values fail; samples are not delivery frames', () => {
  const r = validateKnowledgePreflight({ durationSec: -1, fps: 0, frames: 1.5, width: 0, height: 360, references: [], dialogue: { endSec: 3, tailSec: 1 }, audio: { durationSec: -1 }, contactSheet: { sampleCount: 12, availableSamples: 3 } });
  for (const id of ['duration', 'fps', 'frames', 'resolution', 'audio', 'contactSheet']) assert.equal(check(r, id), 'fail', id);
  assert.equal(check(r, 'dialogue'), 'inconclusive');
  assert.equal(r.status, 'fail');
});

test('reference paths must point to existing regular files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  try {
    const file = path.join(dir, 'ref.png'); fs.writeFileSync(file, 'reference');
    assert.equal(check(validateKnowledgePreflight({ references: [file] }), 'references'), 'pass');
    assert.equal(check(validateKnowledgePreflight({ references: [dir] }), 'references'), 'fail');
    assert.equal(check(validateKnowledgePreflight({ references: [path.join(dir, 'missing')] }), 'references'), 'fail');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dialogue timing and optional audio coverage need explicit evidence', () => {
  assert.equal(check(validateKnowledgePreflight({ durationSec: 2, dialogue: { endSec: 1.8, tailSec: 0.3 } }), 'dialogue'), 'fail');
  assert.equal(check(validateKnowledgePreflight({ durationSec: 2, dialogue: { endSec: 1 } }), 'dialogue'), 'inconclusive');
  assert.equal(check(validateKnowledgePreflight({ durationSec: 2, audio: { durationSec: 1, mustCoverShot: true } }), 'audio'), 'fail');
  assert.equal(check(validateKnowledgePreflight({ audio: { durationSec: 1, mustCoverShot: true } }), 'audio'), 'inconclusive');
});
