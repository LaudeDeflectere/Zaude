import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { checkConnection } = require('../electron/tranklena-check.cjs');
test('reports independent connection layers without claiming GPU readiness', async () => {
  const result = await checkConnection({ ssh: async () => ({ok:true}), tunnel: async () => ({ok:false, detail:'refused'}), broker: async () => ({ok:true}) });
  assert.equal(result.ssh.ok, true);
  assert.equal(result.tunnel.ok, false);
  assert.equal(result.broker.ok, true);
  assert.match(result.notice, /GPU.*not.*(checked|tested)/i);
});
