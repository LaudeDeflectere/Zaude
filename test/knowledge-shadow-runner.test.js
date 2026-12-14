import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runProgressiveTestBatch } = require('../electron/testing-runner.cjs');

async function run(root, shadowKnowledge, throwOnShadow = false) {
  const events = [], requests = [];
  const result = await runProgressiveTestBatch({
    appRoot: root, shots: [{ shotNumber: 1, prompt: 'A dialogue scene', seconds: 2 }],
    enableStage1: false, enableStage2: false, shadowKnowledge,
    renderShotFn: async req => { requests.push(req); return { ok: true, videoPath: '/fake.mp4' }; },
    critiqueStageFn: async () => ({ scores: { overall: 9 }, verdict: 'pass' }),
    onEvent: e => { events.push(e); if (throwOnShadow && e.type === 'knowledge_shadow') throw new Error('observer failed'); },
  });
  return { events, requests, result };
}

test('opt-in shadow compares draft mapping with legacy rules without changing render', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-runner-'));
  try {
    fs.mkdirSync(path.join(root, 'memory'));
    fs.writeFileSync(path.join(root, 'memory/rules.json'), JSON.stringify({ rules: [
      { id: 'legacy-a', category: 'Two-Person Dialogue', pattern: 'dialogue', fix: 'Keep headroom', active: true },
      { id: 'legacy-b', category: 'General', pattern: 'other', fix: 'Other', active: false },
    ] }));
    fs.writeFileSync(path.join(root, 'memory/consolidated-knowledge-draft.json'), JSON.stringify({
      format: 'zaude-knowledge-audit-v1', entries: [{ id: 'draft-a', tags: ['dialogue'] }, { id: 'draft-b', tags: ['camera'] }],
      mapping: [{ source_id: 'legacy-a', consolidated_entries: ['draft-a'] }, { source_id: 'legacy-b', consolidated_entries: [] }],
    }));
    const baseline = await run(root);
    const observed = await run(root, { enabled: true, tags: ['dialogue'] });
    assert.deepEqual(observed.requests, baseline.requests);
    assert.equal(baseline.events.some(e => e.type === 'knowledge_shadow'), false);
    const event = observed.events.find(e => e.type === 'knowledge_shadow');
    assert.ok(event);
    assert.equal(event.ok, true);
    assert.deepEqual(event.tags, ['dialogue']);
    assert.deepEqual(event.entryIds, ['draft-a']);
    assert.equal(event.unresolvedCount, 1);
    assert.deepEqual(event.legacyRuleIds, ['legacy-a']);
    assert.deepEqual(event.matchedLegacyRuleIds, ['legacy-a']);
    assert.deepEqual(event.legacyOnlyRuleIds, []);
    assert.equal(observed.result.completed, 1);
    const derived = await run(root, { enabled: true });
    assert.deepEqual(derived.events.find(e => e.type === 'knowledge_shadow').tags, ['dialogue']);
    const throwing = await run(root, { enabled: true }, true);
    assert.deepEqual(throwing.requests, baseline.requests);
    assert.equal(throwing.result.completed, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('missing draft and throwing shadow observer cannot interrupt rendering', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-failure-'));
  try {
    const baseline = await run(root);
    const failed = await run(root, { enabled: true });
    assert.deepEqual(failed.requests, baseline.requests);
    assert.equal(failed.events.find(e => e.type === 'knowledge_shadow').ok, false);
    const throwing = await run(root, { enabled: true }, true);
    assert.deepEqual(throwing.requests, baseline.requests);
    assert.equal(throwing.result.completed, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
