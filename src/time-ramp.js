// Speed ramps: a clip can carry `ramp`, a list of { t, s } points that map seconds since the clip's
// start on the timeline (t) to seconds since its source in-point (s). Straight lines join the points.
// `clip.speed` stays the average speed, so code that only knows constant speeds still gets the right
// source length.

export const hasRamp = (clip) => Boolean(clip && Array.isArray(clip.ramp) && clip.ramp.length >= 2);

function pieceAt(ramp, t) {
  let i = 1;
  while (i < ramp.length - 1 && t >= ramp[i].t) i += 1;
  return [ramp[i - 1], ramp[i]];
}

const slope = ([a, b]) => (b.s - a.s) / Math.max(1e-6, b.t - a.t);

// Source seconds after the in-point at local time t. Past the ends the first / last speed continues.
export function rampSource(clip, t) {
  if (!hasRamp(clip)) return t * (clip.speed || 1);
  const piece = pieceAt(clip.ramp, t);
  return piece[0].s + (t - piece[0].t) * slope(piece);
}

export function rampSpeed(clip, t) {
  return hasRamp(clip) ? slope(pieceAt(clip.ramp, t)) : (clip.speed || 1);
}

// Properties of the part of a clip between local times a and b (for splitting and trimming).
export function rampSlice(clip, a, b) {
  const s0 = rampSource(clip, a);
  const s1 = rampSource(clip, b);
  const inner = clip.ramp.filter((p) => p.t > a + 1e-6 && p.t < b - 1e-6).map((p) => ({ t: p.t - a, s: p.s - s0 }));
  return {
    srcIn: Math.max(0, (clip.srcIn || 0) + s0),
    dur: b - a,
    speed: (s1 - s0) / Math.max(1e-6, b - a),
    ramp: [{ t: 0, s: 0 }, ...inner, { t: b - a, s: s1 - s0 }],
  };
}

// Stretches the whole ramp to a new timeline length.
export function rampScale(clip, dur) {
  const k = dur / clip.dur;
  return clip.ramp.map((p) => ({ t: p.t * k, s: p.s }));
}

// Inverse of rampSource: the local timeline time at which a source offset is on screen.
export function rampLocal(clip, s) {
  if (!hasRamp(clip)) return s / (clip.speed || 1);
  const { ramp } = clip;
  let i = 1;
  while (i < ramp.length - 1 && s >= ramp[i].s) i += 1;
  return ramp[i - 1].t + (s - ramp[i - 1].s) / Math.max(1e-6, slope([ramp[i - 1], ramp[i]]));
}
