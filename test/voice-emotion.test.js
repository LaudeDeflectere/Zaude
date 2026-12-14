import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/voice-emotion.js';

test('tokenizeWords keeps punctuation attached and indexes only words', () => {
  const w = E.tokenizeWords('No.  Absolutely not, Kenji!');
  assert.deepEqual(w.map((x) => x.text), ['No.', 'Absolutely', 'not,', 'Kenji!']);
  assert.deepEqual(w.map((x) => x.index), [0, 1, 2, 3]);
});

test('buildDelivery groups consecutive same-emotion words into quoted phrases in order', () => {
  const words = E.tokenizeWords('I told you never to open that door');
  const colors = { 2: 'angry', 3: 'angry', 6: 'sad', 7: 'sad' };
  const d = E.buildDelivery(words, colors);
  assert.match(d, /"you never": angry/);
  assert.match(d, /"that door": sad/);
  assert.ok(d.indexOf('you never') < d.indexOf('that door'));
  assert.equal(E.buildDelivery(words, {}), '');
});

test('remapColors keeps colors on unchanged words after an edit earlier in the sentence', () => {
  const before = E.tokenizeWords('please stay here');
  const after = E.tokenizeWords('oh please stay here');
  const moved = E.remapColors(before, after, { 1: 'sad', 2: 'calm' });
  assert.deepEqual(moved, { 2: 'sad', 3: 'calm' });
});

test('every emotion has a color, label and direction', () => {
  for (const e of E.EMOTIONS) {
    assert.ok(e.id && e.color && e.label && e.direction, e.id);
  }
});
