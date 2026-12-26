import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const motionSpeed = require('../electron/motion-speed.cjs');
const composer = require('../electron/shot-composer.cjs');

test('quick_slide pins core slide to 0.5s (12 frames @ 24fps) instead of stretching across 4s shot', () => {
  const res = motionSpeed.buildMotionTiming({
    action: 'Ren slides under the rusted pipe',
    duration: 4.0,
    preset: 'quick_slide',
    actionSec: 0.5,
    fps: 24,
  });
  assert.equal(res.ok, true);
  assert.equal(res.presetId, 'quick_slide');
  assert.equal(res.actionSec, 0.5);
  assert.equal(res.actionFrames, 12);
  assert.ok(res.preRunSec > 0, 'expected brief drop-in pre-run beat');
  assert.ok(res.recoverySec > 0, 'expected pop-up recovery beat');
  assert.ok(res.settleSec > 1.5, 'remaining time should settle cleanly, not stretch the slide');
  assert.equal(res.phases[0].start, 0);
  assert.equal(res.phases[res.phases.length - 1].end, 4.0);
  assert.ok(res.negativeGuards.some((g) => /0\.50s|multi-second slide/i.test(g)));
});

test('sprint_with_prerun always inserts a quick pre-run before full sprint', () => {
  const res = motionSpeed.buildMotionTiming({
    action: 'Kai sprints down the rooftop',
    duration: 5.0,
    speed: 'fast',
  });
  assert.equal(res.ok, true);
  assert.equal(res.presetId, 'sprint_with_prerun');
  assert.equal(res.speedMultiplier, 1.75);
  assert.equal(res.phases[0].phase, 'pre_run');
  assert.match(res.phases[0].description, /pre-run|momentum/i);
  assert.equal(res.phases[1].phase, 'action');
  assert.ok(res.negativeGuards.some((g) => /frame 0/i.test(g)));
});

test('numeric speed multiplier scales base action durations inversely and clamps bounds', () => {
  const slow = motionSpeed.buildMotionTiming({ action: 'Ren punches', preset: 'punch_snap', duration: 4.0, speed: 0.5 });
  const fast = motionSpeed.buildMotionTiming({ action: 'Ren punches', preset: 'punch_snap', duration: 4.0, speed: 2.0 });
  assert.ok(fast.actionSec < slow.actionSec);
  const clamped = motionSpeed.resolveSpeedMultiplier(99);
  assert.equal(clamped.multiplier, 4.0);
});

test('Shot Composer integrates motion speed modifiers and passes strict prompt validation', () => {
  const res = composer.composeShot({
    compositionId: 'diagonal_action_arc',
    style: 'preferred_anime',
    action: 'Ren slides under the rusted pipe barrier',
    subjects: ['Ren, lean 17yo boy with spiky black hair and dark navy gakuran jacket'],
    duration: 4,
    movementPreset: 'quick_slide',
    actionSec: 0.5,
    preRunSec: 0.3,
    recoverySec: 0.4,
    scene: {
      location: 'concrete high school rooftop walkway',
      timeOfDay: 'midday',
      weather: 'overcast daylight',
    },
  });
  assert.equal(res.ok, true, res.error || '');
  assert.equal(res.validation.ok, true);
  assert.equal(res.metadata.motionTiming.actionSec, 0.5);
  assert.equal(res.metadata.motionTiming.actionFrames, 12);
  assert.match(res.prompt, /\[ACTION\].*0\.50?s \(12 frames\)/);
  assert.match(res.prompt, /\[NEGATIVE\].*multi-second slide|0\.50s/i);
});

test('dramatic_cel_contrast + lightingPreset enforces high-contrast shadows with zero franchise words', () => {
  const res = composer.composeShot({
    compositionId: 'low_angle_hero_silhouette',
    style: 'dramatic_cel_contrast',
    lightingPreset: 'dramatic_shadow',
    action: 'Ren stands coiled on the shadowed concrete rooftop as wind lifts his jacket',
    subjects: ['Ren, lean 17yo boy with spiky black hair and dark navy gakuran jacket'],
    duration: 3,
    scene: { location: 'concrete high school rooftop', timeOfDay: 'late afternoon' },
  });
  assert.equal(res.ok, true, res.error || '');
  assert.match(res.prompt, /[LIGHTING].*core shadow bands/i);
  assert.match(res.prompt, /[NEGATIVE].*uniform flat/i);
  assert.doesNotMatch(res.prompt, /(fate|jujutsu|kaisen)/i);
});
