import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { prepareConsolidation, revisePreparation, undoRevision } = require('../electron/knowledge-consolidation.cjs');

test('preparation preserves source evidence and marks exact duplicate without merging', () => {
  const records = [{ id: 'a', text: 'Keep static cameras', evidence: ['file:1'] }, { id: 'b', text: 'Keep static cameras', evidence: ['file:2'] }];
  const before = structuredClone(records);
  const result = prepareConsolidation({ cadence: 'session', records });
  assert.deepEqual(records, before);
  assert.deepEqual(result.records, before);
  assert.deepEqual(result.duplicates.exact, [{ ids: ['a', 'b'] }]);
});

test('similar text produces review candidates without merging', () => {
  const result = prepareConsolidation({ cadence: 'daily', records: [{ id: 'a', text: 'Keep static cameras for dialogue' }, { id: 'b', text: 'Keep static cameras for combat' }] });
  assert.deepEqual(result.duplicates.candidates.map(c => c.ids), [['a', 'b']]);
  assert.equal(result.duplicates.candidates[0].status, 'unreviewed');
  assert.equal(result.records.length, 2);
});

test('explicit contradictory claims remain unresolved with evidence', () => {
  const result = prepareConsolidation({ cadence: 'weekly', records: [{ id: 'a', text: 'Camera moves', claimKey: 'camera', polarity: 'yes', evidence: ['a:1'] }, { id: 'b', text: 'Camera is static', claimKey: 'camera', polarity: 'no', evidence: ['b:1'] }] });
  assert.deepEqual(result.contradictions, [{ ids: ['a', 'b'], claimKey: 'camera', status: 'unresolved' }]);
  assert.deepEqual(result.records[1].evidence, ['b:1']);
});

test('revisions preserve originals and can be undone', () => {
  const initial = prepareConsolidation({ cadence: 'session', records: [{ id: 'a', text: 'test', evidence: ['x'] }] });
  const revision = revisePreparation(initial, { note: 'review later' });
  assert.equal(revision.note, 'review later');
  assert.deepEqual(undoRevision(revision), initial);
  assert.equal(initial.note, undefined);
});

test('rejects whitespace-only record identifiers', () => {
  assert.throws(() => prepareConsolidation({ cadence: 'session', records: [{ id: '  ', text: 'a' }] }));
});

test('rejects invalid triggers and duplicate IDs', () => {
  assert.throws(() => prepareConsolidation({ cadence: 'monthly', records: [] }));
  assert.throws(() => prepareConsolidation({ cadence: 'daily', records: [{ id: 'x', text: 'a' }, { id: 'x', text: 'b' }] }));
});
