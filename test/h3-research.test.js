import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { handleRpcMessage } = createRequire(import.meta.url)('../electron/mcp-server.cjs');
const rpc = (method, params) => handleRpcMessage({ jsonrpc: '2.0', id: 1, method, params });
const name = 'zaude_h3_research';
const call = async args => (await rpc('tools/call', { name, arguments: args })).result;

test('H3 evidence is discoverable, advisory and scoped by problem', async () => {
  const tool = (await rpc('tools/list')).result.tools.find(t => t.name === name);
  assert.equal(tool.annotations.readOnlyHint, true);
  const all = JSON.parse((await call({})).content[0].text);
  assert.deepEqual(Object.keys(all.topics), tool.inputSchema.properties.problem.enum);
  assert.deepEqual(all.verifiedCorrections, []);
  assert.match(all.instrumentation, /snapshot_native_v2/);
  for (const problem of Object.keys(all.topics)) {
    const one = JSON.parse((await call({problem})).content[0].text);
    assert.deepEqual(one.topics, { [problem]: all.topics[problem] });
  }
});
test('H3 reference rejects unsupported topics and path inputs', async () => {
  for (const problem of ['../rules.json', 'constructor', 'P99', ['P01'], null]) {
    assert.equal((await call({problem})).isError, true);
  }
});
