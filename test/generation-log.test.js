import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { appendGenerationRecord, buildRecord } = require('../electron/generation-log.cjs');

test('logs allowlisted generation parameters and only a prompt hash', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zaude-generation-log-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'logs', 'generation.jsonl');
  const prompt = 'A red kite flying over the sea';
  const secrets = {
    prompt,
    mode: 'refmod', backend: 'modal', seed: 908, width: 1280, height: 720,
    quality: '720', fps: 24, seconds: 6.5, refmodMode: 'continue',
    model: 'singularity-v2', steps: 8,
    refmods: [{ file: '/private/cast/hero.safetensors', identityStrength: 0.8 }],
    firstFrame: 'C:\\private\\frames\\opening.png',
    modalEndpoint: 'https://private.example/modal.run', modalToken: 'token-secret',
    apiKey: 'api-key-secret', path: '/private/output.mp4', error: 'private failure detail',
    promptFile: '/private/cache/raw-prompt.txt', rawResponse: 'provider data',
  };
  const record = await appendGenerationRecord(file, { event: 'start', jobId: 'job-123', request: secrets }, {
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  const serialized = await fs.readFile(file, 'utf8');
  const stored = JSON.parse(serialized.trim());

  assert.equal(serialized.endsWith('\n'), true);
  assert.equal(stored.schemaVersion, 1);
  assert.equal(stored.event, 'start');
  assert.equal(stored.timestamp, '2026-01-02T03:04:05.000Z');
  assert.equal(stored.parameters.mode, 'refmod');
  assert.equal(stored.parameters.backend, 'modal');
  assert.equal(stored.parameters.seed, 908);
  assert.equal(stored.parameters.width, 1280);
  assert.equal(stored.parameters.height, 720);
  assert.equal(stored.parameters.quality, '720');
  assert.equal(stored.parameters.fps, 24);
  assert.equal(stored.parameters.seconds, 6.5);
  assert.equal(stored.parameters.steps, 8);
  assert.deepEqual(stored.parameters.refAssetBasenames, ['opening.png', 'hero.safetensors']);
  assert.equal(stored.promptSha256, crypto.createHash('sha256').update(prompt).digest('hex'));
  assert.equal(JSON.stringify(record), JSON.stringify(stored));
  for (const forbidden of [prompt, 'token-secret', 'api-key-secret', 'private.example', '/private/', 'private failure detail', 'provider data']) {
    assert.equal(serialized.includes(forbidden), false, `record leaked ${forbidden}`);
  }
});

test('end records retain outcome and drop malformed or unlisted values', () => {
  const record = buildRecord({
    event: 'end',
    jobId: 'done',
    request: {
      mode: 'text-render', backend: 'local', seed: 'not-a-number', width: -10,
      height: 480, fps: 24, seconds: 5, steps: 0, prompt: 'hidden prompt',
      endpoint: 'should not be copied', ref: '/home/user/image.png',
    },
    result: { ok: true, path: '/private/output.mp4', error: 'do not copy' },
    durationMs: 1200,
  }, () => new Date('2026-03-04T05:06:07Z'));

  assert.equal(record.event, 'end');
  assert.equal(record.outcome, 'success');
  assert.equal(record.durationMs, 1200);
  assert.equal(record.parameters.height, 480);
  assert.equal(record.parameters.fps, 24);
  assert.deepEqual(record.parameters.refAssetBasenames, ['image.png']);
  assert.equal('seed' in record.parameters, false);
  assert.equal('width' in record.parameters, false);
  assert.equal('steps' in record.parameters, false);
  assert.equal('endpoint' in record.parameters, false);
  assert.equal(JSON.stringify(record).includes('hidden prompt'), false);
  assert.equal(JSON.stringify(record).includes('/private/'), false);
  assert.equal(JSON.stringify(record).includes('do not copy'), false);
});

test('append errors reject so callers can handle logging failures', async () => {
  await assert.rejects(appendGenerationRecord('', { event: 'start', request: {} }), /filePath/);
  assert.throws(() => buildRecord({ event: 'update', request: {} }), /event/);
  assert.throws(() => buildRecord({ event: 'start', request: null }), /request/);
});
