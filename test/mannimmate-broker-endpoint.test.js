import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { runJob, runDoctor } = createRequire(import.meta.url)('../electron/mannimmate.cjs');

test('Mannimmate child processes receive the remote broker endpoint, honoring overrides', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-broker-test-'));
  const old = process.env.MANNIMMATE_BROKER_COMFY_URL;
  try {
    fs.writeFileSync(path.join(dir, 'mannimmate_cli.py'), 'import os,json\nprint(json.dumps({"event":"error","message":os.getenv("MANNIMMATE_BROKER_COMFY_URL", "missing")}))\nraise SystemExit(1)\n');
    delete process.env.MANNIMMATE_BROKER_COMFY_URL;
    const run = () => runJob({ mannimmateDir: dir, python: 'python3', request: { mode: 'text-render', prompt: 'fixture', dryRun: true }, promptDir: path.join(dir,'prompts'), outDir: path.join(dir,'out'), onEvent: () => {} }).promise;
    assert.equal((await run()).error, 'http://127.0.0.1:8190');
    assert.equal((await runDoctor({mannimmateDir: dir, python:'python3'})).data.message, 'http://127.0.0.1:8190');
    process.env.MANNIMMATE_BROKER_COMFY_URL = 'http://127.0.0.1:9001';
    assert.equal((await run()).error, 'http://127.0.0.1:9001');
    assert.equal((await runDoctor({mannimmateDir: dir, python:'python3'})).data.message, 'http://127.0.0.1:9001');
  } finally {
    if (old === undefined) delete process.env.MANNIMMATE_BROKER_COMFY_URL;
    else process.env.MANNIMMATE_BROKER_COMFY_URL = old;
    fs.rmSync(dir, {recursive:true, force:true});
  }
});
