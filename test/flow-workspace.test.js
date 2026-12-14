import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlowWorkspace, downloadFlowBundle } from '../src/flow-workspace.js';

function dom() {
  const doc = { createElement(tag) { return { tag, children: [], dataset: {}, addEventListener(type, cb) { this[type] = cb; }, append(...items) { this.children.push(...items); }, setAttribute() {} }; } };
  return { ownerDocument: doc, children: [], append(...items) { this.children.push(...items); } };
}

test('workspace preserves original story and selected shot without mutation', async () => {
  const root = dom(); const shot = { shotNumber: 2, prompt: '  exact\nPrompt ', dialogueCheck: { line: 'hi' }, refmods: [{ file: 'a' }] };
  const before = structuredClone(shot); const copied = [];
  const workspace = createFlowWorkspace({ root, story: 'Story\r\nexact ', shot, copy: async text => copied.push(text) });
  await workspace.copyPrompt();
  assert.deepEqual(copied, ['  exact\nPrompt ']);
  assert.equal(workspace.bundle().story, 'Story\r\nexact ');
  assert.deepEqual(workspace.bundle().shot, before);
  assert.deepEqual(shot, before);
});

test('missing data is reported and cannot be copied', async () => {
  const root = dom(); const workspace = createFlowWorkspace({ root });
  assert.deepEqual(workspace.missing, ['Original script', 'Selected shot', 'Shot prompt']);
  assert.match(root.children[3].textContent, /Missing: Original script/);
  await assert.rejects(workspace.copyPrompt(), /missing/);
});

test('failed injected handlers are not reported as successful', async () => {
  const root = dom();
  createFlowWorkspace({ root, story: 'x', shot: { prompt: 'x' }, openFlow: async () => ({ ok: false, error: 'Rejected' }) });
  await root.children.find(el => el.textContent === 'Open Flow').click();
  assert.equal(root.children[3].textContent, 'Rejected');
});

test('explicit export contains original script and selected shot snapshot only', async () => {
  const root = dom(); const exports = []; const shot = { shotNumber: 2, prompt: 'second' };
  createFlowWorkspace({ root, story: 'first\nsecond', shot, exportBundle: b => exports.push(b) });
  shot.prompt = 'changed';
  assert.equal(exports.length, 0);
  await root.children.find(el => el.textContent === 'Export handoff').click();
  assert.deepEqual(exports, [{ story: 'first\nsecond', shot: { shotNumber: 2, prompt: 'second' } }]);
});

test('download uses a JSON blob and a downloadable anchor', async () => {
  let blob; let link;
  const url = { createObjectURL(b) { blob = b; return 'blob:handoff'; }, revokeObjectURL() {} };
  const doc = { createElement() { return link = { click() { this.clicked = true; } }; } };
  downloadFlowBundle({ story: 'private', shot: { prompt: 'x' } }, { document: doc, URL: url, Blob });
  assert.equal(blob.type, 'application/json');
  assert.deepEqual(JSON.parse(await blob.text()), { story: 'private', shot: { prompt: 'x' } });
  assert.equal(link.href, 'blob:handoff');
  assert.equal(link.download, 'zaude-flow-handoff.json');
  assert.equal(link.clicked, true);
});
