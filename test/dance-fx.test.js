import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createStore } from '../src/store.js';
import { createActions, initialState } from '../src/actions.js';
import { effectsAt, effectTime } from '../src/dance-fx.js';

const require = createRequire(import.meta.url);
const { buildRenderArgs } = require('../electron/render.cjs');

test('dance effects stay at their source frame after clip movement and trim', () => {
  const effect = { kind: 'punch', sourceTime: 5, strength: 0.7 };
  const clip = { start: 10, dur: 10, srcIn: 2, speed: 1, danceFx: [effect] };
  assert.equal(effectTime(clip, effect), 13);
  assert.ok(effectsAt(clip, 13).punch > 0);
  const movedAndTrimmed = { ...clip, start: 20, srcIn: 4, dur: 8 };
  assert.equal(effectTime(movedAndTrimmed, effect), 21);
  assert.ok(effectsAt(movedAndTrimmed, 21).punch > 0);
  assert.equal(effectsAt(movedAndTrimmed, 22).punch, 0);
});

test('beat effects are added to the selected clip and can be cleared', () => {
  const clip = { id: 'dance', kind: 'video', track: 'V1', path: '/tmp/dance.mp4', name: 'dance', start: 2, dur: 4, srcIn: 1, speed: 1 };
  const store = createStore({ ...initialState(), clips: [clip], selected: clip.id, selectedIds: [clip.id], playhead: 3,
    beats: { enabled: true, bpm: 120, offset: 0, beatsPerBar: 4, subdivisions: 2, snap: true, markers: [] } });
  const actions = createActions(store, {});
  actions.addDanceEffect({ videoId: clip.id, kind: 'flash', scope: 'bar', strength: 0.5, color: '#FF00FF' });
  const fx = store.get().clips[0].danceFx;
  assert.deepEqual(fx.map((event) => event.sourceTime), [1, 3]);
  actions.clearDanceEffects(clip.id);
  assert.deepEqual(store.get().clips[0].danceFx, []);
});

test('export range shifts source-anchored effects into the output timeline', () => {
  const built = buildRenderArgs({ clips: [{ id: 'dance', kind: 'video', track: 'V1', path: '/tmp/dance.mp4',
    start: 0, dur: 10, srcIn: 0, speed: 1, hasAudio: false,
    danceFx: [{ kind: 'flash', sourceTime: 4, strength: 0.5, color: '#FF00FF' },
      { kind: 'punch', sourceTime: 5, strength: 0.5 }] }],
    width: 320, height: 480, fps: 30, rangeStart: 3, rangeEnd: 6, output: '/tmp/out.mp4' });
  assert.equal(built.error, undefined);
  const graph = built.args[built.args.indexOf('-filter_complex') + 1];
  assert.match(graph, /zoompan=z=.*on\/30-2/);
  assert.match(graph, /drawbox=.*between\(t,0\.955,1\.09\)/);
});
