import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../src/dub.js';

const video = (id, start, dur, extra = {}) => ({ id, kind: 'video', track: 'V1', path: `/${id}.mp4`, start, dur, srcIn: 0, srcDur: 10, speed: 1, ...extra });
const line = (id, a, b) => ({ id, speaker: 'Ritsu', text: 'Hey.', in: a, out: b });
const setup = () => [video('a', 0, 5, { lines: [line('l1', 2, 3)] }), video('b', 5, 5, { lines: [line('l2', 1, 2)] }),
  { id: 'bed', kind: 'audio', track: 'A4', path: '/bed.wav', bed: true, start: 0, dur: 10, srcIn: 0, srcDur: 60, speed: 1 }];
const place = (clips, id) => { const l = D.linesOf(clips).find((x) => x.line.id === id); return D.placeDub(clips, l, { id: 't1', raw: '/r.wav', dur: 1.2 }); };

test('lines appear at their place on the timeline', () => {
  assert.deepEqual(D.linesOf(setup()).map((l) => [l.line.id, l.start, l.end]), [['l1', 2, 3], ['l2', 6, 7]]);
});
test('cutting the start of a clip closes the gap on all tracks and takes recordings along', () => {
  let clips = place(setup(), 'l1').clips; clips = place(clips, 'l2').clips;
  const next = D.trimAndClose(clips, 'a', 'start', 1.5); const get = (id) => next.find((c) => c.id === id);
  assert.equal(get('a').start, 0); assert.equal(get('a').srcIn, 1.5); assert.equal(get('b').start, 3.5); assert.equal(get('bed').dur, 8.5);
  const dubs = Object.fromEntries(next.filter((c) => c.dub).map((c) => [c.dub.line, c.start]));
  assert.deepEqual(dubs, { l1: 0.5, l2: 4.5 });
});
test('cutting the end keeps the recording of this clip and moves the next one', () => {
  let clips = place(setup(), 'l1').clips; clips = place(clips, 'l2').clips;
  const next = D.trimAndClose(clips, 'a', 'end', 4); const dubs = Object.fromEntries(next.filter((c) => c.dub).map((c) => [c.dub.line, c.start]));
  assert.deepEqual(dubs, { l1: 2, l2: 5 }); assert.equal(next.find((c) => c.id === 'bed').dur, 9);
});
test('tighten removes the waiting time and nothing of the words', () => {
  const next = D.tighten(setup(), 'a', 0.4, 0.5); const a = next.find((c) => c.id === 'a');
  assert.ok(Math.abs(a.srcIn - 1.6) < 1e-9); assert.ok(Math.abs(a.srcIn + a.dur - 3.5) < 1e-9); assert.ok(Math.abs(next.find((c) => c.id === 'b').start - a.dur) < 1e-9);
});
test('only the replaced words of the original go silent, and return when the recording is muted', () => {
  const { clips, id } = place(setup(), 'l1'); const a = clips.find((c) => c.id === 'a');
  assert.equal(D.voiceOffGain(a, 2.5), 0); assert.equal(D.voiceOffGain(a, 0.5), 1);
  const back = D.refreshVoiceOff(clips.map((c) => (c.id === id ? { ...c, muted: true } : c)));
  assert.equal(D.voiceOffGain(back.find((c) => c.id === 'a'), 2.5), 1);
});
test('a second take takes the place of the first; the bed track stays free; an inner line sounds like a thought', () => {
  const one = place(setup(), 'l1'); const two = place(D.setLine(one.clips, 'l1', { inner: true }), 'l1');
  assert.equal(two.clips.filter((c) => c.dub).length, 1); const d = two.clips.find((c) => c.dub);
  assert.equal(d.track, 'A1'); assert.equal(d.voiceSpace.fx, 'inner_voice');
});
test('deleting a shot takes its recording along; the seconds before the shot began are skipped', () => {
  const l = D.linesOf(setup())[0]; const { clips } = D.placeDub(setup(), l, { id: 't', raw: '/r.wav', dur: 2, skip: 0.3, at: 1.4 }); const d = clips.find((c) => c.dub);
  assert.deepEqual([d.start, d.srcIn, d.dur], [1.4, 0.3, 1.7]);
  assert.equal(D.afterEdit(clips, clips.filter((c) => c.id !== 'a')).some((c) => c.dub), false);
});
test('a recording moved by hand stays there and still follows later cuts', () => {
  const { clips, id } = place(setup(), 'l2');
  const moved = D.followHosts(clips, clips.map((c) => (c.id === id ? { ...c, start: c.start + 0.2 } : c)));
  assert.ok(Math.abs(moved.find((c) => c.id === id).start - 6.2) < 1e-9);
  const next = D.trimAndClose(moved, 'a', 'end', 4);
  assert.ok(Math.abs(next.find((c) => c.id === id).start - 5.2) < 1e-9);
});
test('opening a gap splits the picture, moves what is behind and keeps the room sound', () => {
  const { clips, id } = place(setup(), 'l1'); const next = D.openGap(clips, 1, 3);
  assert.equal(next.find((c) => c.id === id).start, 5); assert.equal(next.find((c) => c.id === 'b').start, 8); assert.equal(next.find((c) => c.id === 'bed').dur, 13);
  assert.equal(D.linesOf(next).length, 2);
});
