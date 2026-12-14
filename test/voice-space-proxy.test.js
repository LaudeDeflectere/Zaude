import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createProxyCache } = require('../electron/voice-space-proxy.cjs');

test('Voice Space playback proxies render once per (file, range, params) and are reused', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-vsproxy-'));
  try {
    const src = path.join(tmp, 'line.wav');
    fs.writeFileSync(src, Buffer.alloc(2000, 1));
    const calls = [];
    const render = async ({ input, output, params, startSec, durationSec }) => {
      calls.push({ input, startSec, durationSec, env: params.env });
      await new Promise((r) => setTimeout(r, 30));
      fs.writeFileSync(output, Buffer.alloc(500, 2));
      return { ok: true };
    };
    const cache = createProxyCache(path.join(tmp, 'cache'), { render });
    const req = { filePath: src, srcIn: 1.5, dur: 2, params: { enabled: true, env: 'hall' } };

    const [a, b] = await Promise.all([cache.get(req), cache.get(req)]);
    assert.equal(a.ok, true);
    assert.equal(a.path, b.path, 'concurrent identical requests share one render');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { input: src, startSec: 1.5, durationSec: 2, env: 'hall' });

    const again = await cache.get(req);
    assert.equal(again.cached, true);
    assert.equal(calls.length, 1, 'second request is served from disk');

    const other = await cache.get({ ...req, params: { enabled: true, env: 'cave' } });
    assert.notEqual(other.path, a.path, 'changed settings give a new proxy');
    assert.equal(calls.length, 2);

    const missing = await cache.get({ ...req, filePath: path.join(tmp, 'nope.wav') });
    assert.equal(missing.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
