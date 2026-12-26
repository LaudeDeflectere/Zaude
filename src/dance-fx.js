import { rampLocal } from './time-ramp.js';
// Source-anchored dance hits stay attached when a clip moves, trims, or splits.
export function effectTime(clip, effect) {
  return (Number(clip?.start) || 0) + rampLocal(clip || {}, Number(effect?.sourceTime) - (Number(clip?.srcIn) || 0));
}

export function effectsAt(clip, timelineTime) {
  let flash = null;
  let punch = 0;
  if (!clip || !Array.isArray(clip.danceFx)) return { flash, punch };
  for (const effect of clip.danceFx) {
    const time = effectTime(clip, effect);
    if (!Number.isFinite(time) || time < clip.start || time >= clip.start + clip.dur) continue;
    const delta = Math.abs(timelineTime - time);
    const strength = Math.max(0, Math.min(1, Number(effect.strength) || 0));
    if (effect.kind === 'flash' && delta < 0.09) {
      const opacity = 0.30 * strength * (1 - delta / 0.09);
      if (!flash || opacity > flash.opacity) flash = { color: /^#[0-9a-f]{6}$/i.test(effect.color) ? effect.color : '#FFFFFF', opacity };
    }
    if (effect.kind === 'punch' && delta < 0.18) {
      punch = Math.max(punch, 0.14 * strength * (1 - delta / 0.18));
    }
  }
  return { flash, punch };
}
