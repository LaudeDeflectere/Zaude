import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAgentTool } from '../src/agent-bridge.js';
import { createActions, initialState } from '../src/actions.js';

const clip = (id, extra = {}) => ({ id, name: id, track: 'V1', start: 0, dur: 4, srcDur: 4, srcIn: 0, speed: 1, ...extra });
function setup(clips) {
  const state = { ...initialState(), clips, selected: 'other', selectedIds: ['other'] };
  const store = { get: () => state, set: patch => Object.assign(state, patch) };
  return { state, store, actions: createActions(store, {}) };
}

test('AI speed control changes only the explicitly identified clip and supports undo', async () => {
  const env = setup([clip('target'), clip('other', { track: 'V2' })]);
  const result = await executeAgentTool({ tool: 'zaude_set_speed', args: { clipId: 'target', speed: 2 } }, env);
  assert.equal(result.ok, true);
  assert.equal(env.state.clips[0].speed, 2);
  assert.equal(env.state.clips[0].dur, 2);
  assert.equal(env.state.clips[1].dur, 4);
  assert.equal(env.state.selected, 'other');
  env.actions.undo();
  assert.equal(env.state.clips[0].speed, 1);
});

test('AI speed control rejects missing or invalid targets and values without edits', async () => {
  for (const args of [{ speed: 2 }, { clipId: 'missing', speed: 2 }, { clipId: 'target', speed: 0 }, { clipId: 'target', speed: '2' }, { clipId: 'target', speed: 4.01 }]) {
    const env = setup([clip('target')]);
    const before = structuredClone(env.state);
    const result = await executeAgentTool({ tool: 'zaude_set_speed', args }, env);
    assert.equal(result.ok, false);
    assert.deepEqual(env.state, before);
  }
});

test('AI speed control refuses locked, linked, or shared-track clips without edits', async () => {
  for (const clips of [[clip('target', { locked: true })], [clip('target', { linkedTo: 'other' }), clip('other', { track: 'A1' })], [clip('target'), clip('other', { track: 'A1', linkedTo: 'target' })], [clip('target'), clip('other', { start: 10 })], [clip('target'), clip('other', { start: 2 })]]) {
    const env = setup(clips);
    const before = structuredClone(env.state);
    const result = await executeAgentTool({ tool: 'zaude_set_speed', args: { clipId: 'target', speed: 2 } }, env);
    assert.equal(result.ok, false);
    assert.deepEqual(env.state, before);
  }
});
