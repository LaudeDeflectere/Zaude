import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pictureIn, frameFrom } from '../src/mouth-frame.js';
import { lipVoices } from '../src/dub.js';

test('the frame is measured on the picture, not on the bars beside it', () => {
  const pic = pictureIn(1000, 500, 800, 800); assert.deepEqual(pic, { x: 250, y: 0, w: 500, h: 500 });
  const f = frameFrom({ x: 500, y: 250 }, { x: 350, y: 300 }, pic); assert.deepEqual(Object.values(f).map((v) => Math.round(v * 1000)), [200, 500, 300, 100]); // pulled to the left
  assert.equal(frameFrom({ x: 0, y: 0 }, { x: 2000, y: 900 }, pic).w, 1);
});

test('the lips get the recordings of spoken lines in the seconds of the shot file', () => {
  const shot = { id: 's', kind: 'video', path: 'a.mp4', start: 10, srcIn: 2, dur: 4, speed: 1, lines: [{ id: 'l', text: 'Hello.' }, { id: 't', text: 'Thought', inner: true }] };
  const voice = (line, more) => ({ id: line, kind: 'audio', path: `${line}.wav`, start: 11, dur: 1.5, srcIn: 0.2, dub: { line }, ...more });
  assert.deepEqual(lipVoices([shot, voice('l'), voice('t')], shot), { voices: [{ path: 'l.wav', srcIn: 0.2, dur: 1.5, at: 3, speed: 1 }], words: 'Hello.', srcIn: 2, dur: 4 });
  const slow = lipVoices([{ ...shot, speed: 0.5 }, voice('l')], { ...shot, speed: 0.5 }).voices[0]; assert.equal(slow.at, 2.5); assert.equal(slow.speed, 2); // in a slowed shot the voice passes twice as fast
  assert.equal(lipVoices([shot, voice('l', { muted: true })], shot).voices.length, 0);
});
