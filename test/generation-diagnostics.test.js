import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runJob } = require('../electron/mannimmate.cjs');
const { appendGenerationRecord } = require('../electron/generation-log.cjs');

test('failed subprocess diagnostics are persisted with job ID without output secrets', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zaude-diagnostics-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'mannimmate_cli.py'), `import sys, json\nprint(json.dumps({'event':'error','message':'RuntimeError: unusual spectral widget malfunction'}))\nprint('prompt: PRIVATE PROMPT', file=sys.stderr)\nprint('token=SUPERSECRET', file=sys.stderr)\nprint('backend capacitor misaligned', file=sys.stderr)\nsys.exit(1)\n`);
  const request = { mode: 'text-render', prompt: 'PRIVATE PROMPT', dryRun: true };
  const { promise } = runJob({ mannimmateDir: dir, python: 'python3', request, promptDir: path.join(dir,'p'), outDir: path.join(dir,'o'), onEvent() {} });
  const result = await promise;
  const file = path.join(dir, 'history.jsonl');
  await appendGenerationRecord(file, { event:'end', jobId:'job-abc', request, result });
  const text = await fs.readFile(file, 'utf8');
  const row = JSON.parse(text);
  assert.equal(row.jobId, 'job-abc');
  assert.equal(row.outcome, 'failure');
  assert.equal(row.diagnostics.exitCode, 1);
  assert.match(row.diagnostics.error, /unusual spectral widget malfunction/);
  assert.match(row.diagnostics.stderr, /backend capacitor misaligned/);
  assert.doesNotMatch(text, /PRIVATE PROMPT|SUPERSECRET/);
});

test('diagnostics retain bounded unknown details while redacting credentials', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zaude-diagnostics-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.jsonl');
  await fs.writeFile(file, '', { mode: 0o666 });
  await fs.chmod(file, 0o666);
  await appendGenerationRecord(file, { event: 'end', jobId: 'other-1', request: {}, result: {
    ok: false, code: 7, error: 'RuntimeError: spectral widget failed token=SECRET', stderr: 'X'.repeat(50000) + '\nunknown accelerator fault Authorization: Bearer TOPSECRET',
  } });
  const text = await fs.readFile(file, 'utf8');
  assert.ok(text.length < 10000);
  assert.match(text, /spectral widget failed/);
  assert.match(text, /unknown accelerator fault/);
  assert.doesNotMatch(text, /SECRET|TOPSECRET/);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  }
});

test('a failed history write does not change the job outcome', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zaude-diagnostics-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const blocker = path.join(dir, 'not-a-directory');
  await fs.writeFile(blocker, 'x');
  const { createGenerationRecorder } = require('../electron/generation-log.cjs');
  assert.equal(typeof createGenerationRecorder, 'function');
  let warnings = 0;
  const record = createGenerationRecorder(path.join(blocker, 'history.jsonl'), () => { warnings++; });
  const result = { ok: false, code: 1, error: 'Connection refused' };
  await record({ event: 'end', jobId: 'job-1', request: {}, result });
  assert.equal(result.code, 1);
  assert.equal(warnings, 1);
});
