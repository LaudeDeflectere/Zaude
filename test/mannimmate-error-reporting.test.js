import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { runJob } = createRequire(import.meta.url)('../electron/mannimmate.cjs');

test('reports CLI JSON error from stdout when stderr is empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-mann-error-'));
  try {
    fs.writeFileSync(path.join(dir, 'mannimmate_cli.py'), 'import json, sys\nprint(json.dumps({"event": "error", "message": "GPU preflight connection refused"}))\nsys.exit(1)\n');
    const events = [];
    const { promise } = runJob({ mannimmateDir: dir, python: 'python3', request: { mode: 'text-render', prompt: 'test', dryRun: true }, promptDir: path.join(dir, 'prompts'), outDir: path.join(dir, 'out'), onEvent: e => events.push(e) });
    const result = await promise;
    assert.equal(result.ok, false);
    assert.equal(result.error, 'GPU preflight connection refused');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
