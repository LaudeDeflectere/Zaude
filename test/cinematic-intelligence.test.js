import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ci = require('../electron/cinematic-intelligence.cjs');

test('unbound scenes do not invent a RefMod subject token', () => {
  const r = ci.compilePlan({plan:'key-door', model:'minimax-h3-fl2va'});
  assert.equal(r.ok,true);
  assert.doesNotMatch(r.shots[0].prompt, /<Subject 1>/);
  assert.match(r.shots[0].prompt, /person/i);
});

test('seed key-door plan compiles with provisional evidence and continuous hands', () => {
  const result = ci.compilePlan({ plan: 'key-door', model: 'minimax-h3-fl2va' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'provisional');
  assert.equal(result.shots.length, 3);
  assert.match(result.shots[0].prompt, /a person/);
  assert.deepEqual(result.shots[0].exit, result.shots[1].entry);
  assert.deepEqual(result.shots[1].exit, result.shots[2].entry);
  assert.ok(result.shots.every(s => s.evidence.length === 0));
});

test('composes caller IR and detects discontinuities', () => {
  const shots = [
    { framing: 'wide', orientation: 'front', action: 'pick-key' },
    { framing: 'close', orientation: 'back', action: 'unlock-door' }
  ];
  const result = ci.compilePlan({ shots, model: 'minimax-h3-fl2va' });
  assert.equal(result.ok, true);
  assert.match(result.shots[0].prompt, /Wide shot.*facing the camera/);
  assert.equal(ci.compilePlan({ shots: shots.reverse(), model: 'minimax-h3-fl2va' }).code, 'CONTINUITY_MISMATCH');
});

test('unsupported models and malformed or unknown IR fail closed', () => {
  assert.equal(ci.compilePlan({ plan: 'key-door', model: 'wan' }).code, 'UNSUPPORTED_MODEL');
  assert.equal(ci.compilePlan({ plan: 'missing', model: 'minimax-h3-fl2va' }).code, 'UNKNOWN_PLAN');
  assert.equal(ci.compilePlan({ shots: [], model: 'minimax-h3-fl2va' }).code, 'INVALID_IR');
  assert.equal(ci.compilePlan({ shots: [null], model: 'minimax-h3-fl2va' }).code, 'INVALID_IR');
  assert.equal(ci.compilePlan({ shots: [{ framing: 'unknown', orientation: 'front', action: 'pick-key' }], model: 'minimax-h3-fl2va' }).code, 'UNKNOWN_COMPONENT');
});

test('registry and outputs are isolated from mutation', () => {
  const a = ci.getRegistry();
  assert.deepEqual([a.framing.length, a.orientation.length, a.actions.length], [3, 3, 3]);
  for (const component of [...a.framing, ...a.orientation, ...a.actions, ...a.plans]) {
    assert.equal(component.status, 'provisional');
    assert.deepEqual(component.evidence, []);
  }
  a.actions[0].entry.rightHand = 'corrupt';
  const compiled = ci.compilePlan({ plan: 'key-door', model: 'minimax-h3-fl2va' });
  assert.equal(compiled.shots[0].entry.rightHand, 'free');
  compiled.shots[0].entry.rightHand = 'corrupt';
  assert.equal(ci.getRegistry().actions[0].entry.rightHand, 'free');
});

test('compiled text reaches the existing H3 FL2VA graph with the bound RefMod slot', () => {
  const { buildFl2vGraph } = require('../electron/frame-to-frame.cjs');
  const shot = ci.compilePlan({ plan: 'key-door', model: 'minimax-h3-fl2va' }).shots[0];
  const graph = buildFl2vGraph({ prompt: shot.prompt, refmods: [{ file: 'person.safetensors', name: 'Person' }] });
  assert.match(graph['5'].inputs.prompt, /<Subject 1> is Person/);
  assert.ok(graph['5'].inputs.prompt.includes(shot.prompt));
});
