import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { handleRpcMessage } = require('../electron/mcp-server.cjs');
const rpc = (method, params) => handleRpcMessage({jsonrpc:'2.0', id:1, method, params});
const call = async (name, args) => JSON.parse((await rpc('tools/call', {name, arguments:args})).result.content[0].text);

test('MCP exposes advisory preflight and reports explicit invalid fps', async () => {
  const list = await rpc('tools/list');
  assert.ok(list.result.tools.some(t => t.name === 'zaude_knowledge_preflight'));
  const result = await call('zaude_knowledge_preflight', {durationSec:5, fps:-1});
  assert.equal(result.status, 'fail');
  assert.equal(result.checks.find(c => c.id === 'fps').status, 'fail');
});

test('MCP exposes an incomplete shadow beside the unchanged legacy category', async () => {
  const list = await rpc('tools/list');
  assert.ok(list.result.tools.some(t => t.name === 'zaude_knowledge_shadow'));
  const legacy = await call('zaude_memory_category', {category:'dialogue'});
  const result = await call('zaude_knowledge_shadow', {category:'dialogue'});
  assert.deepEqual(result.legacy, legacy);
  assert.equal(result.shadow.ok, true);
  assert.equal(result.shadow.productionSafe, false);
  assert.match(result.warning, /incomplete/i);
  assert.match(result.warning, /identity/i);
  assert.equal(result.unresolvedCount, result.shadow.unresolved.length);
  assert.ok(result.shadow.fallbackRules.length >= 188);
  assert.ok(result.shadow.unresolved.some(x => x.reason === 'not-in-draft'));
});

test('draft read failure keeps exact legacy result and complete fallback', async () => {
  const fs = require('node:fs');
  const original = fs.readFileSync;
  const legacy = await call('zaude_memory_category', {category:'camera', limit:3});
  try {
    fs.readFileSync = function(file, ...rest) {
      if (String(file).endsWith('consolidated-knowledge-draft.json')) throw new Error('draft unavailable');
      return original.call(this, file, ...rest);
    };
    const result = await call('zaude_knowledge_shadow', {category:'camera', limit:3});
    assert.deepEqual(result.legacy, legacy);
    assert.equal(result.shadow.ok, false);
    assert.equal(result.unresolvedCount, null);
    assert.ok(result.shadow.fallbackRules.length >= 188);
  } finally { fs.readFileSync = original; }
});

test('combat comparison matches legacy without writing memory files', async () => {
  const fs = require('node:fs');
  const legacy = await call('zaude_memory_category', {category:'combat', limit:4});
  const original = fs.writeFileSync;
  try {
    fs.writeFileSync = () => { throw new Error('unexpected write'); };
    const result = await call('zaude_knowledge_shadow', {category:'combat', limit:4});
    assert.deepEqual(result.legacy, legacy);
  } finally { fs.writeFileSync = original; }
});
