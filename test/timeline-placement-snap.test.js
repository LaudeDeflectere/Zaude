import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../src/timeline.js';

const v = (id, track, start, dur) => ({ id, track, start, dur, kind: track.startsWith('A') ? 'audio' : 'video', srcIn: 0, srcDur: dur, speed: 1 });
const tracks = T.defaultTracks();

test('placeFile never pushes existing clips when the playhead spot is free', () => {
  const clips = [v('a', 'V1', 0, 5), v('b', 'V1', 20, 5)];
  const { clips: next, clip } = T.placeFile(clips, tracks, 'V1', 8, { name: 'n.mp4', path: '/n.mp4', kind: 'video', duration: 4 });
  assert.equal(clip.track, 'V1');
  assert.equal(clip.start, 8);
  assert.deepEqual(next.filter((c) => c.id !== clip.id).map((c) => c.start), [0, 20]);
});

test('placeFile uses another free video track before moving in time, and never ripples', () => {
  const clips = [v('a', 'V1', 0, 10)];
  const { clips: next, clip } = T.placeFile(clips, tracks, 'V1', 2, { name: 'n.mp4', path: '/n.mp4', kind: 'video', duration: 3 });
  assert.equal(clip.track, 'V2');
  assert.equal(clip.start, 2);
  assert.equal(T.findClip(next, 'a').start, 0);
});

test('placeFile falls back to the first gap that fits after the playhead', () => {
  const clips = [v('a', 'V1', 0, 10), v('b', 'V1', 11, 4), v('c', 'V2', 0, 30)];
  const { clips: next, clip } = T.placeFile(clips, tracks, 'V1', 2, { name: 'n.mp4', path: '/n.mp4', kind: 'video', duration: 3 });
  assert.equal(clip.track, 'V1');
  assert.equal(clip.start, 15);
  assert.deepEqual(next.filter((c) => c.id !== clip.id).map((c) => c.start), [0, 11, 0]);
});

test('placeFile puts audio on audio tracks only', () => {
  const { clip } = T.placeFile([], tracks, 'V1', 0, { name: 's.wav', path: '/s.wav', kind: 'audio', duration: 2 });
  assert.equal(clip.track, 'A1');
});

test('placeFile keeps the audio flag unknown for unprobed video instead of assuming audio', () => {
  const { clip } = T.placeFile([], tracks, 'V1', 0, { name: 'x.mp4', path: '/x.mp4', kind: 'video', duration: 2, hasAudio: null });
  assert.equal(clip.hasAudio, undefined);
});

test('snapClipStart prefers the same-track neighbour over a nearer edge on another track', () => {
  // A1 edge at 5.04 (1 frame after the V1 neighbour's end at 5.0). Candidate start 5.03.
  // The old snap picked 5.04 (closest edge on any track) and left a 1-frame gap on V1.
  const others = [v('a', 'V1', 0, 5), v('x', 'A1', 0, 5.04)];
  const s = T.snapClipStart(others, 'V1', 5.03, 3, 0.2);
  assert.equal(s, 5);
});

test('snapClipStart snaps the clip end flush to the next clip on its track', () => {
  const others = [v('b', 'V1', 10, 5)];
  assert.equal(T.snapClipStart(others, 'V1', 6.94, 3, 0.2), 7);
});

test('snapClipStart leaves the clip where it is when nothing is close', () => {
  assert.equal(T.snapClipStart([v('b', 'V1', 10, 5)], 'V1', 3, 2, 0.2), 3);
});

test('closeGroupGaps closes a one-frame gap left by a group move', () => {
  const clips = [v('a', 'V1', 0, 5), v('b', 'V1', 5 + 1 / 24, 2), v('c', 'V1', 7 + 1 / 24, 2)];
  const out = T.closeGroupGaps(clips, ['b', 'c'], 0.2);
  assert.equal(T.findClip(out, 'b').start, 5);
  assert.equal(T.findClip(out, 'c').start, 7);
});

test('firstFreeStart skips over clips that overlap the requested span', () => {
  const clips = [v('a', 'V1', 0, 3), v('b', 'V1', 4, 2)];
  assert.equal(T.firstFreeStart(clips, 'V1', 1, 1.5), 6);
  assert.equal(T.firstFreeStart(clips, 'V1', 3, 1), 3);
});
