// Choreo Edit planner. Pure: takes the song analysis (choreo-music.py) and clip analysis
// (choreo-clips.py + labels) and returns where to cut, which part leads, and how each clip is
// time-warped. See docs/CHOREO_EDIT.md for the idea behind it.
//
// Two questions are answered separately. How intense is this moment (the energy curve)? That sets
// how long shots last and how wild the clips may be. Which sound leads (below)? That sets where
// exactly a cut lands and how the motion inside the shot is shaped.
//
// Cuts and clips are then chosen together, because a cut is only good if both sides of it fit:
// whole actions are not chopped, eyes and screen movement agree across it, faces take turns.
//
//   drums      cut just after a kick; motion builds, builds, builds and then stops dead on the hit
//   hats       cut on the 3rd or 7th hi-hat of the bar; lighter, pulsing motion
//   vocals     the drums are ignored; cuts and motion follow the voice
//   chords     no drums, no voice: one change per bar, calm even motion at the song's tempo
//   suspended  no cut and no landing until the chord resolves; motion drains away

const FPS = 24;
const DEFAULT_DELAY = 0.05; // seconds between the hit and the picture change
const MIN_SHOT = 0.4;
const MIN_LAST = 1; // the edit ends on a shot you can take in
const LEADS = ['drums', 'hats', 'vocals', 'chords', 'suspended'];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const toFrame = (t) => Math.round(t * FPS) / FPS;

function curveAt(curve, rate, t) {
  if (!curve || !curve.length) return 0;
  const p = clamp(t * rate, 0, curve.length - 1);
  const i = Math.floor(p);
  const next = curve[Math.min(curve.length - 1, i + 1)];
  return curve[i] + (next - curve[i]) * (p - i);
}

// Who leads each bar. `force` pins one part for the whole edit.
function leadBars(music, force = 'auto') {
  const bars = music.bars || [];
  const sungShare = (b) => (music.phrases || []).reduce((s, p) => s + Math.max(0, Math.min(p.end, b.end) - Math.max(p.start, b.start)), 0) / (b.end - b.start);
  const loudest = Math.max(1e-6, ...bars.map((b) => b.vocals));
  const drumTop = Math.max(1e-6, ...bars.map((b) => b.drums));
  let run = 0; // bars since the last vocal bar, so drums and hats take turns
  return bars.map((bar) => {
    if (force === 'drums' || force === 'hats' || force === 'vocals') return { ...bar, lead: force };
    if (bar.vocals > Math.max(0.12, loudest * 0.28) && sungShare(bar) >= 0.4) {
      run = 0;
      return { ...bar, lead: 'vocals' };
    }
    const weakDrums = bar.drums < drumTop * 0.35;
    // two bars on the drums, two on the hats, as long as there really is a 3rd or 7th hat to land on
    const hasHat = bar.hats[2].strength > 0 || bar.hats[6].strength > 0;
    const lead = hasHat && (weakDrums || run % 4 >= 2) ? 'hats' : weakDrums ? 'chords' : 'drums';
    run += 1;
    return { ...bar, lead };
  });
}

function suspensions(music) {
  const beat = 60 / (music.bpm || 120);
  return (music.chords || []).filter((c) => c.suspended && c.tension >= 0.3 && c.end - c.start >= beat * 1.8)
    .map((c) => ({ ...c, end: Math.min(c.end, c.start + beat * 8) }));
}

// Least-squares fit that only ever goes up (dir 1) or only ever goes down (dir -1).
function oneWay(values, dir) {
  const blocks = [];
  for (const v of values) {
    blocks.push({ sum: v * dir, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.n <= b.sum / b.n + 1e-9) break;
      a.sum += b.sum; a.n += b.n;
      blocks.pop();
    }
  }
  const fitted = blocks.flatMap((b) => Array(b.n).fill((b.sum / b.n) * dir));
  return { fitted, error: Math.sqrt(mean(values.map((v, i) => (v - fitted[i]) ** 2))) };
}

// How intense the edit is at every moment (0 calm .. 1 full), following the song's sections.
// The edit climbs or it comes down, never slow-fast-slow: a dancer cannot be at full speed for a
// moment and calm again. It also needs a run-up, so the last bars before a change lead into it.
function energyArc(music, bars, from, duration) {
  const to = from + duration;
  const sections = music.sections && music.sections.length ? music.sections : [{ start: 0, end: music.duration, intensity: 0.65 }];
  const top = Math.max(...sections.map((s) => s.intensity));
  const low = Math.min(top - 0.5, ...sections.map((s) => s.intensity));
  const paceOf = (v) => clamp((v - low) / (top - low), 0, 1) ** 2 * (0.35 + 0.65 * clamp(top / 0.8, 0, 1));
  const at = (t) => sections.find((s) => t >= s.start && t < s.end) || (t < sections[0].start ? sections[0] : sections[sections.length - 1]);
  let inside = bars.filter((b) => (b.start + b.end) / 2 > from && (b.start + b.end) / 2 < to);
  if (!inside.length) inside = [{ start: from, end: to }];
  const raw = inside.map((b) => paceOf(at((b.start + b.end) / 2).intensity));
  const up = oneWay(raw, 1);
  const down = oneWay(raw, -1);
  const dir = down.error < up.error - 0.02 ? -1 : 1;
  let { fitted, error } = dir > 0 ? up : down;
  // a whole song may breathe out once at the end: it climbs, stays, and comes down for the outro
  let turn = null;
  if (duration >= 60) {
    for (const s of sections) {
      const k = inside.findIndex((b) => (b.start + b.end) / 2 > s.start);
      if (k < inside.length * 0.6 || inside.length - k < 2) continue;
      const a = oneWay(raw.slice(0, k), 1);
      const b = oneWay(raw.slice(k), -1);
      const whole = Math.sqrt((a.error ** 2 * k + b.error ** 2 * (inside.length - k)) / inside.length);
      if (b.fitted[0] < a.fitted[k - 1] && whole < error - 0.03) { fitted = a.fitted.concat(b.fitted); error = whole; turn = inside[k].start; }
    }
  }
  const dirAt = (t) => (turn == null ? dir : t >= turn - 0.2 ? -1 : 1);
  const levels = [];
  inside.forEach((b, i) => {
    const last = levels[levels.length - 1];
    if (last && Math.abs(last.pace - fitted[i]) < 0.06) { last.end = b.end; last.bars += 1; } else levels.push({ start: b.start, end: b.end, pace: fitted[i], bars: 1 });
  });
  levels[0].start = Math.min(levels[0].start, from);
  levels[levels.length - 1].end = Math.max(levels[levels.length - 1].end, to);
  const bar = 240 / (music.bpm || 120);
  const points = [];
  const first = levels[0];
  // even a song that opens at full power gets a moment to pick up speed
  if (dirAt(from) > 0 && first.pace > 0.6) points.push([from, 0.5], [from + 3 * bar, first.pace]); else points.push([from, first.pace]);
  for (let i = 1; i < levels.length; i++) {
    const a = levels[i - 1];
    const b = levels[i];
    const run = Math.min(4 * bar, (a.end - a.start) * 0.5);
    const runOut = Math.min(4 * bar, (b.end - b.start) * 0.5);
    if (b.pace > a.pace) points.push([b.start - run, a.pace], [b.start, a.pace + 0.45 * (b.pace - a.pace)], [b.start + Math.min(bar, runOut), b.pace]);
    else points.push([b.start, a.pace], [b.start + runOut, b.pace]);
  }
  points.push([to, levels[levels.length - 1].pace]);
  points.sort((x, y) => x[0] - y[0]);
  const pace = (t) => {
    if (t <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [t1, p1] = points[i];
      const [t0, p0] = points[i - 1];
      if (t <= t1) return t1 > t0 ? p0 + ((p1 - p0) * (t - t0)) / (t1 - t0) : p1;
    }
    return points[points.length - 1][1];
  };
  return { pace, dir, dirAt, turn, error, levels };
}

const feel = (pace) => (pace < 0.45 ? 'slow' : pace < 0.75 ? 'building' : 'fast');

// The stretch of the song that tells one clear story: calm, a change, more, another change, full.
// Returns the best few starts, best first: [{ start, score }].
function pickWindows(music, bars, duration, count = 5) {
  const usable = bars.filter((b) => b.start + duration <= music.duration + 0.01);
  if (!usable.length) return [{ start: 0, score: 0 }];
  const sus = suspensions(music);
  return usable.map((b) => {
    const end = b.start + duration;
    const arc = energyArc(music, bars, b.start, duration);
    const share = arc.levels.map((l) => (Math.min(l.end, end) - Math.max(l.start, b.start)) / duration);
    const balance = -share.reduce((s, p) => s + (p > 0 ? p * Math.log(p) : 0), 0); // no level should be a stub
    const travel = arc.levels[arc.levels.length - 1].pace - arc.levels[0].pace;
    const hasSus = sus.some((c) => c.start > b.start + 1 && c.end < end - 1) ? 0.1 : 0;
    const finish = curveAt(music.curves.energy, music.curves.rate, end - 0.5) > 0.2 ? 0.1 : -0.3;
    const score = (travel > 0 ? travel : -0.5 * travel) + 0.4 * balance - 4 * arc.error + hasSus + finish;
    return { start: b.start, score };
  }).sort((a, b) => b.score - a.score || a.start - b.start).slice(0, count);
}

const nearest = (list, t, within) => {
  let hit = null;
  for (const o of list || []) {
    const d = Math.abs(o.t - t);
    if (d <= within && (!hit || d < Math.abs(hit.t - t))) hit = o;
  }
  return hit;
};

// The drum a dancer would hear on this beat: the strongest hit around it, near ones preferred.
function drumOn(music, t, within = 0.15) {
  let best = null;
  for (const list of [music.kicks, music.snares]) {
    for (const o of list || []) {
      const d = Math.abs(o.t - t);
      if (d > within) continue;
      const score = (o.s == null ? 0.5 : o.s) - 0.5 * (d / within) + (list === music.kicks ? 0.05 : 0);
      if (!best || score > best.score) best = { ...o, score };
    }
  }
  return best;
}

// How long a shot should last at this intensity, in seconds: nearly two bars in a quiet intro, over
// a bar when calm, two beats at full.
function shotLength(pace, bpm) {
  const beats = (5 + 5 * clamp(0.25 - pace, 0, 0.25)) * 2 ** (-1.3 * clamp((pace - 0.25) / 0.65, 0, 1));
  return clamp((beats * 60) / (bpm || 120), 0.6, 4.4);
}

// Every place a cut could land: [{ hit, lead, why, weight }] in song time. `hit` is the sound; the
// picture changes just after it.
function cutPoints(music, bars, arc, from, to) {
  const out = [];
  bars.forEach((bar) => {
    if (bar.end < from || bar.start > to) return;
    const beat = (bar.end - bar.start) / 4;
    if (bar.lead === 'drums') {
      for (let b = 0; b < 4; b++) {
        const drum = drumOn(music, bar.start + b * beat);
        if (!drum) continue; // nothing was hit here, so there is nothing to land on
        out.push({ hit: drum.t, lead: 'drums', why: `drum ${b + 1}`, weight: [0.9, 0.2, 0.6, 0.2][b] });
      }
    } else if (bar.lead === 'chords') {
      out.push({ hit: bar.start, lead: 'chords', why: 'bar starts', weight: 0.9 });
    } else if (bar.lead === 'hats') {
      for (const hat of [bar.hats[2], bar.hats[6]]) {
        out.push({ hit: hat.t, lead: 'hats', why: `hi-hat ${hat.n}`, weight: 0.3 + 0.6 * hat.strength });
      }
    }
  });
  // vocals: phrase starts first, then syllables by strength
  const sung = bars.filter((b) => b.lead === 'vocals');
  const inSung = (t) => sung.some((b) => t >= b.start - 0.05 && t < b.end - 0.05);
  const voice = [];
  for (const p of music.phrases || []) {
    const on = nearest(music.vocalOnsets, p.start, 0.25);
    const t = on ? on.t : p.start;
    if (inSung(t)) voice.push({ hit: t, lead: 'vocals', why: 'phrase starts', weight: 1 });
  }
  for (const o of music.vocalOnsets || []) {
    if (inSung(o.t) && voice.every((v) => Math.abs(v.hit - o.t) > 0.05)) voice.push({ hit: o.t, lead: 'vocals', why: 'sung accent', weight: 0.2 + 0.6 * o.s });
  }
  let list = out.concat(voice);
  const barAt = (t) => bars.find((b) => t >= b.start - 0.05 && t < b.end - 0.05) || bars[bars.length - 1];
  // a suspended chord swallows every cut until it resolves, unless it outstays the pace
  for (const c of suspensions(music)) {
    if (c.end < from || c.start > to) continue;
    if ((music.changes || []).some((x) => x.kind === 'section' && c.start - x.t > 0.15 && c.start - x.t < 1)) continue;
    if (c.end - c.start > 1.7 * shotLength(arc.pace(c.start), music.bpm)) continue;
    list = list.filter((x) => x.hit < c.start - 0.15 || x.hit > c.end - 0.15);
    list.push({ hit: c.start, lead: 'suspended', why: `${c.name} hangs`, weight: 2.5, until: c.end });
    if (!list.some((x) => Math.abs(x.hit - c.end) < 0.3)) list.push({ hit: c.end, lead: barAt(c.end).lead, why: 'chord resolves', weight: 1 });
  }
  // where the song itself changes, the picture has to change
  const say = { section: 'the song changes', detour: 'chords leave the loop', melody: 'new melody' };
  for (const c of music.changes || []) {
    if (c.t <= from || c.t >= to) continue;
    const close = list.filter((x) => Math.abs(x.hit - c.t) < 0.2);
    const on = close.sort((a, b) => b.weight - a.weight)[0];
    const drum = drumOn(music, c.t);
    const hit = on || { hit: drum ? drum.t : c.t, lead: barAt(c.t + 0.1).lead };
    list = list.filter((x) => !close.includes(x));
    list.push({ ...hit, why: say[c.kind], change: c.kind, weight: c.kind === 'section' ? 8 : 1 + c.s });
  }
  return list.filter((c) => c.hit > from + MIN_SHOT && c.hit < to - MIN_LAST).sort((a, b) => a.hit - b.hit);
}

// Cut candidates thinned out to the ones worth landing on, plus the start and end of the edit.
function landingPoints(music, bars, arc, from, duration, delay) {
  const kept = [];
  for (const c of cutPoints(music, bars, arc, from, from + duration).sort((a, b) => b.weight - a.weight)) {
    if (kept.every((k) => Math.abs(k.hit - c.hit) >= 0.34)) kept.push(c);
  }
  kept.sort((a, b) => a.hit - b.hit);
  const barAt = (t) => bars.find((b) => t >= b.start - 0.05 && t < b.end - 0.05) || bars[0];
  return [
    { hit: 0, at: 0, lead: barAt(from).lead, why: 'start', weight: 0 },
    ...kept.map((c) => ({ ...c, hit: c.hit - from, until: c.until ? c.until - from : null, at: toFrame(c.hit + (c.lead === 'hats' ? delay * 0.6 : delay) - from) })),
    { hit: duration, at: toFrame(duration), lead: null, why: 'end', weight: 0 },
  ];
}

// One shot between two landing points, on the 24 fps grid, relative to the edit's start.
function segmentBetween(points, i, j, arc, from) {
  const a = points[i];
  const b = points[j];
  const dur = b.at - a.at;
  return {
    start: a.at, dur, lead: a.lead, why: a.why, change: a.change || null, hit: a.hit,
    land: j < points.length - 1 ? clamp(b.hit - a.at, 0, dur) : dur, // the picture stays a moment after the next sound
    pace: arc.pace(from + (a.at + b.at) / 2),
    hits: points.slice(i + 1, j).filter((p) => p.weight >= 0.4).map((p) => ({ t: p.hit - a.at, s: Math.min(1, p.weight) })),
  };
}

// The speed the picture should seem to move at, one value per output frame.
function targetCurve(seg, music, from) {
  const n = Math.max(2, Math.round(seg.dur * FPS));
  const rate = music.curves.rate;
  const out = [];
  const pace = seg.pace == null ? 1 : seg.pace;
  const depth = 0.3 + 0.7 * pace; // a calm shot breathes with the hits, only a wild one is thrown at them
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / FPS;
    const song = from + seg.start + t;
    const p = clamp(t / Math.max(0.1, seg.land), 0, 1);
    let v;
    if (seg.lead === 'drums') {
      v = t <= seg.land ? 0.3 + 2.4 * p ** 2.2 : 0.25;
    } else if (seg.lead === 'hats') {
      v = t <= seg.land ? 0.6 + 0.9 * curveAt(music.curves.hats, rate, song) + 0.7 * p ** 3 : 0.35;
    } else if (seg.lead === 'vocals') {
      const rise = curveAt(music.path.z, rate, song + 0.08) - curveAt(music.path.z, rate, song - 0.08);
      v = 0.45 + 1.3 * curveAt(music.curves.vocals, rate, song) + clamp(rise * 1.5, -0.25, 0.5);
    } else if (seg.lead === 'chords') {
      v = 0.8;
    } else {
      v = 0.95 - 0.75 * p; // drains away and never lands
    }
    if (seg.lead !== 'chords') {
      v = 1 + (v - 1) * depth;
    }
    // when the music stops, the picture stops
    if (curveAt(music.curves.energy, rate, song) < 0.04) v = 0.1;
    out.push(Math.max(0.1, v));
  }
  return out;
}

function correlation(a, b) {
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0; let aa = 0; let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2;
  }
  return aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
}

// Warps source frames [a, a+span) so the motion you see follows `target`: where the clip itself is
// still, time runs faster; where it already moves, time runs slower. Returns source offsets in
// seconds at every output frame edge (length n + 1).
function warp(motion, a, span, target, { min = 0.2, max = 3 } = {}) {
  const n = target.length;
  const seg = motion.slice(a, a + Math.ceil(span) + 1);
  const floor = Math.max(1e-4, mean(seg) * 0.6);
  let src = Array.from({ length: n + 1 }, (_, i) => (span * i) / n);
  // two passes: motion is read where the previous pass put each output frame
  for (let pass = 0; pass < 3; pass++) {
    let speed = target.map((g, i) => g / (curveAt(seg, 1, (src[i] + src[i + 1]) / 2) + floor));
    for (let k = 0; k < 6; k++) { // clamp to believable speeds, then rescale to use exactly `span`
      const scale = span / speed.reduce((s, v) => s + v, 0);
      speed = speed.map((v) => clamp(v * scale, min, max));
    }
    const total = speed.reduce((s, v) => s + v, 0);
    const next = [0];
    for (const v of speed) next.push(next[next.length - 1] + (v * span) / total);
    src = next;
  }
  return src.map((f) => f / FPS);
}

// A whole action carried over several hits: the clip's own strongest movements are moved onto the
// hits, and between them the picture builds up to the next one. Returns the same thing as warp().
function warpToHits(motion, a, span, n, seg, limits) {
  const average = span / n;
  const slow = Array.from({ length: Math.floor(span) }, (_, i) => mean(motion.slice(Math.max(0, a + i - 2), a + i + 3)));
  const top = Math.max(1e-4, ...slow);
  const peaks = [];
  slow.forEach((v, i) => {
    if (i > 5 && i < slow.length - 5 && v > 0.35 * top && v === Math.max(...slow.slice(i - 5, i + 6))) peaks.push({ f: i, s: v / top });
  });
  const hits = seg.hits.map((h) => ({ f: h.t * FPS, s: h.s })).filter((h) => h.f > 6 && h.f < n - 6);
  const strain = (h0, h1, p0, p1) => {
    const rate = (p1 - p0) / Math.max(1, h1 - h0) / average;
    return rate < 0.6 || rate > 1.7 ? Infinity : 1.2 * Math.log2(rate) ** 2;
  };
  // best order-preserving pairing of movements and hits
  const nodes = [{ h: 0, p: 0, gain: 0, prev: null }];
  for (const h of hits) {
    for (const p of peaks) {
      let best = null;
      for (const m of nodes) {
        if (m.h >= h.f - 6 || m.p >= p.f - 4) continue;
        const gain = m.gain + h.s * p.s - strain(m.h, h.f, m.p, p.f);
        if (Number.isFinite(gain) && (!best || gain > best.gain)) best = { h: h.f, p: p.f, gain, prev: m };
      }
      if (best) nodes.push(best);
    }
  }
  let last = null;
  for (const m of nodes) {
    const gain = m.gain - strain(m.h, n, m.p, span);
    if (Number.isFinite(gain) && (!last || gain > last.gain)) last = { h: n, p: span, gain, prev: m };
  }
  const anchors = [];
  for (let m = last; m; m = m.prev) anchors.unshift(m);
  if (anchors.length < 3) return { src: null, landed: 0 };
  const depth = 0.25 + 0.45 * seg.pace;
  const src = [0];
  for (let k = 1; k < anchors.length; k++) {
    const f0 = Math.round(anchors[k - 1].h);
    const frames = Math.round(anchors[k].h) - f0;
    const target = Array.from({ length: frames }, (_, i) => 1 + depth * (1.6 * ((i + 0.5) / frames) ** 2 - 0.55));
    const piece = warp(motion, Math.round(a + anchors[k - 1].p), anchors[k].p - anchors[k - 1].p, target, limits);
    for (const v of piece.slice(1)) src.push(anchors[k - 1].p / FPS + v);
  }
  return { src, landed: anchors.length - 2 };
}

// Fewest straight pieces that stay within `tol` source seconds of the full curve.
function simplify(src, tol = 0.4 / FPS) {
  const keep = new Set([0, src.length - 1]);
  const split = (a, b) => {
    let worst = 0; let at = -1;
    for (let i = a + 1; i < b; i++) {
      const e = Math.abs(src[i] - (src[a] + ((src[b] - src[a]) * (i - a)) / (b - a)));
      if (e > worst) { worst = e; at = i; }
    }
    if (worst > tol) { keep.add(at); split(a, at); split(at, b); }
  };
  split(0, src.length - 1);
  return [...keep].sort((x, y) => x - y).map((i) => ({ t: Number((i / FPS).toFixed(5)), s: Number(src[i].toFixed(5)) }));
}

// How intense a stretch of a clip feels, 0..1 on the same scale as the energy curve: what really
// moves on screen first, then what the AI saw. Never a slow shot just because it is called a fight.
const ACTION = ['fight', 'run'];
function clipPace(shot, motion) {
  const l = shot.label || {};
  const moving = clamp(Math.log(Math.max(1e-4, motion) / 0.006) / Math.log(0.085 / 0.006), 0, 1);
  const seen = l.energy != null ? clamp(l.energy / 10, 0, 1) : moving;
  const pace = 0.65 * moving + 0.35 * seen;
  if (ACTION.includes(l.category)) return Math.max(pace, 0.6 * clamp(moving / 0.4, 0, 1));
  return l.category && moving < 0.75 ? Math.min(pace, 0.62) : pace;
}

// How well a shot suits the part that leads (0..1); intensity is judged separately.
function fit(lead, shot) {
  const l = shot.label || {};
  const eerie = l.eerie != null ? clamp(l.eerie / 10, 0, 1) : 1 - shot.luma;
  if (lead === 'vocals') return l.face === true || l.category === 'closeup' ? 1 : 0;
  if (lead === 'suspended') return eerie;
  if (lead === 'chords') return l.category === 'scenery' || l.category === 'walk' ? 1 : 0;
  return 0.5;
}

// 0..1: do two shots look like the same place and light?
function sameScene(a, b) {
  if (!a.look || !b.look) return a.clip.path === b.clip.path ? 1 : 0;
  return a.look.reduce((s, v, i) => s + Math.min(v, b.look[i]), 0);
}

// Shot numbers in file names (s01, s14b) are the story order, even across folders.
const shotNumber = (file) => (/(?:^|[_-])s(\d{2,3}[a-z]?)(?=[_.-])/i.exec(file.split(/[\\/]/).pop()) || [])[1] || null;
const storyKey = (file) => (shotNumber(file) ? `${shotNumber(file).toLowerCase()} ${file}` : file);

const folderOf = (shot) => shot.clip.path.replace(/[^\\/]+$/, '');

const SAME_SCENE = 0.77;
function flattenShots(clips) {
  const shots = [];
  const order = [...clips].sort((a, b) => storyKey(a.path).localeCompare(storyKey(b.path), 'en', { numeric: true }));
  clips.forEach((c) => {
    let own = c.shots || [];
    const angles = own.slice(1).map((s) => s.from);
    // a short file with angle changes in it is one directed moment, not several loose shots
    if (own.length > 1 && c.frames <= 12 * FPS) {
      const main = own.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
      own = [{ ...main, from: 0, to: c.frames }];
    }
    own.forEach((s) => shots.push({ ...s, clip: c, angles, take: shotNumber(c.path), order: order.indexOf(c) / Math.max(1, clips.length - 1) }));
  });
  // neighbouring files (in name order) that look alike anywhere are one scene
  let scene = 0;
  order.forEach((c, i) => {
    const mine = shots.filter((s) => s.clip === c);
    const before = i ? shots.filter((s) => s.clip === order[i - 1]) : [];
    // usually the file right before it, but other takes may sit in between
    const source = order.slice(Math.max(0, i - 4), i).reverse().find((p) => continues(p, c)) || null;
    const flows = Boolean(source);
    if (i && !flows && !mine.some((s) => before.some((b) => sameScene(s, b) >= SAME_SCENE))) scene += 1;
    mine.forEach((s) => { s.scene = scene; s.follows = source; s.number = parseInt(s.take, 10) || null; });
  });
  return shots;
}

// Does clip b start on the very picture clip a ends on? Then they are one action in two files.
function continues(a, b) {
  if (!a.last || !b.first || a === b) return false;
  return mean(a.last.map((v, i) => Math.abs(v - b.first[i]))) < 0.085;
}

const RUSH = 3;
const sum = (arr, a, b) => arr.slice(Math.floor(a), Math.ceil(b)).reduce((x, y) => x + y, 0);
const isFight = (shot) => (shot.label || {}).category === 'fight';
const isAction = (shot) => ACTION.includes((shot.label || {}).category);

// 0..1: how much a cut on this frame would interrupt a movement.
function roughAt(clip, f) {
  const points = clip.points || [[0, 0], [clip.frames, 0]];
  for (let i = 1; i < points.length; i++) {
    const [f1, r1] = points[i];
    const [f0, r0] = points[i - 1];
    if (f <= f1) return f1 > f0 ? r0 + ((r1 - r0) * (f - f0)) / (f1 - f0) : r1;
  }
  return 0;
}

// What the viewer has in front of them on one side of a cut: framing, eyes, who, screen movement.
function edgeOf(clip, f, side, speed) {
  const views = clip.views || [];
  let view = null;
  for (const v of views) if (!view || Math.abs(v.f - f) < Math.abs(view.f - f)) view = v;
  const lo = side === 'in' ? f : f - 10;
  const part = (arr) => mean((arr || []).slice(Math.max(0, Math.round(lo)), Math.round(lo) + 10)) * speed;
  return { size: view ? view.size : null, gaze: view ? view.gaze : null, who: view && view.people.length ? view.people[0] : null,
    move: [part(clip.dx), part(clip.dy), 0.7 * part(clip.dz)] };
}

// The stretches of every shot worth using for one segment, judged on their own. They run from one
// resting point of the clip to another, so an action is shown whole and the tempo adapts to it.
function candidates(seg, shots, isLast, n = Math.max(2, Math.round(seg.dur * FPS))) {
  const out = [];
  const [slowest, fastest] = seg.pace < 0.45 ? [0.6, 1.25] : seg.pace < 0.75 ? [0.7, 1.55] : [0.8, 2];
  for (const shot of shots) {
    const found = [];
    const { clip } = shot;
    const marks = (clip.points || [[0, 0], [clip.frames, 0]]).map((p) => p[0]).filter((f) => f >= shot.from && f <= shot.to);
    const fight = isFight(shot);
    for (const a of marks) {
      const ends = marks.filter((b) => b > a);
      for (const speed of [0.85, 1, 1.2]) if (a + n * speed <= shot.to) ends.push(a + n * speed);
      for (const b of ends) {
        const span = Math.min(b, clip.frames - 1) - a;
        const speed = span / n;
        if (speed < slowest || speed > fastest) continue;
        const pace = clipPace(shot, mean(clip.motion.slice(a, Math.ceil(a + span))) * speed);
        // a clip wilder than the music hurts more than one that is a little too calm
        let score = -(pace > seg.pace ? 26 : 8) * (pace - seg.pace) ** 2 + 0.35 * fit(seg.lead, shot);
        score -= 1.1 * roughAt(clip, a) + 1.1 * roughAt(clip, b);
        // a fall must be seen landing: what a fight leaves out is missed
        if (fight) score -= 3.5 * (1 - sum(clip.motion, a, a + span) / Math.max(1e-6, sum(clip.motion, shot.from, shot.to)));
        else score -= 0.7 * (1 - sum(clip.motion, a, a + span) / Math.max(1e-6, sum(clip.motion, shot.from, shot.to)));
        // slow motion shows its repeated frames; at full power nobody moves slower than they really did
        score -= 1.6 * Math.max(0, Math.log2(0.88 / speed)) + 4 * Math.max(0, Math.log2(1.45 / speed)) * clamp((seg.pace - 0.8) / 0.2, 0, 1);
        score -= 0.25 * Math.abs(Math.log2(speed)) + RUSH * Math.max(0, Math.log2(speed / (1.45 + 1.5 * clamp(seg.pace - 0.8, 0, 0.2)))); // fast, but still readable
        // how long a shot may last comes from the music; an action may ride over several hits
        const want = shotLength(seg.pace, seg.bpm);
        // angle changes inside the clip count as cuts: they keep a long fight as busy as the music
        const inner = 1 + shot.angles.filter((f) => f > a + 6 && f < a + span - 6).length;
        const seen = seg.dur > want ? Math.max(want, seg.dur / inner) : seg.dur;
        score -= (fight && pace > 0.6 && seg.dur > want ? 0.35 + 3 * clamp(seg.pace - 0.75, 0, 0.25) : 2) * Math.log2(seen / want) ** 2;
        // an action needs somebody doing it: the empty street before the runner arrives is not a run
        if (isAction(shot) && (clip.views || []).some((v) => v.people.length)) {
          const near = clip.views.filter((v) => v.f >= a && v.f <= a + span);
          if (!(near.length ? near : [clip.views.reduce((x, v) => (Math.abs(v.f - a) < Math.abs(x.f - a) ? v : x))]).some((v) => v.people.length)) score -= 4;
        }
        // blows are what the run-up leads to: they wait until the song is nearly there
        if (fight) score -= 9 * Math.max(0, 0.8 - seg.pace) * clamp(pace / 0.7, 0, 1) ** 3;
        if (shot.label && shot.label.text) score -= isLast ? 0 : 2;
        if (isLast && b >= clip.frames - 2) score += 0.8; // the clip's own ending closes the edit
        const opens = clipPace(shot, mean(clip.motion.slice(a, Math.ceil(a + Math.min(span, FPS * speed)))) * speed);
        found.push({ shot, a, span, speed, score, pace, opens, lo: a, hi: a + span, in: edgeOf(clip, a, 'in', speed), out: edgeOf(clip, a + span, 'out', speed) });
      }
    }
    found.sort((x, y) => y.score - x.score);
    out.push(...found.slice(0, 4));
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 48);
}

// How well the end of one shot leads into the start of the next.
function joint(prev, next) {
  let score = 0;
  const a = prev.out;
  const b = next.in;
  const one = a.who && a.who === b.who;
  if (a.size != null && b.size != null) {
    const leap = Math.abs(a.size - b.size);
    // from far away straight into the face, or the other way round
    score -= (one ? 0.9 : 0.5) * Math.max(0, leap - (one ? 1 : 2));
    if (one && leap === 0) score -= 0.25; // same person, same framing: looks like a hiccup
  }
  if (one && a.gaze === 'camera' && b.gaze !== 'camera') score -= b.size >= 2 ? 1.8 : 0.7; // had our eyes, lost them again
  if (!one && ((a.gaze === 'left' && b.gaze === 'right') || (a.gaze === 'right' && b.gaze === 'left'))) score += 0.25; // they look at each other
  // screen movement carries on in one direction
  const la = Math.hypot(...a.move);
  const lb = Math.hypot(...b.move);
  // momentum: a swinging camera does not cut to a picture that stands still (the other way round is
  // what a drop looks like, so that costs less)
  score -= 1.6 * clamp((la - lb - 0.006) / 0.02, 0, 1) + 0.6 * clamp((lb - la - 0.012) / 0.03, 0, 1);
  if (la > 0.004 && lb > 0.004) {
    const agree = a.move.reduce((s, v, i) => s + v * b.move[i], 0) / (la * lb);
    score += (agree < 0 ? 1.3 : 0.4) * agree * clamp(Math.min(la, lb) / 0.015, 0.25, 1);
  }
  return score;
}

// What adding `next` to the chain does to the edit as a whole.
function linkScore(chain, next, seg, dir) {
  const prev = chain.picks[chain.picks.length - 1];
  const flows = next.shot.follows === prev.shot.clip && prev.hi >= prev.shot.clip.frames - 14 && next.lo <= 14;
  const kicksIn = seg.change === 'section' && dir > 0 && seg.pace > 0.8;
  if (flows) return kicksIn ? -3 : 3; // the same action goes on in the next file; a drop starts something new
  let score = joint(prev, next);
  // when the song kicks in, the picture has to kick in with it: harder than what came before
  if (seg.change === 'section' && dir > 0) score += 6 * clamp(next.opens - prev.pace - 0.08, -0.5, 0.2) * clamp(seg.pace / 0.8, 0, 1);
  if (next.shot.follows && !chain.picks.some((p) => p.shot.clip === next.shot.follows)) score -= 4; // joining an action halfway
  if (chain.picks.some((p) => p.shot.follows === next.shot.clip)) score -= 6; // its beginning cannot come after its end
  // never slow-fast-slow: once the clips have reached a level they do not fall back behind it
  score -= 12 * Math.max(0, dir * (chain.reached - next.pace) - 0.06);
  if (dir > 0 && !isAction(next.shot) && chain.picks.some((p) => isAction(p.shot))) score -= 1; // no strolling in between
  // and no leaps the song did not ask for
  score -= 4 * Math.max(0, Math.abs(next.pace - prev.pace) - Math.abs(seg.pace - chain.seg.pace) - 0.18);
  const same = sameScene(prev.shot, next.shot);
  score += seg.change ? -0.3 * same : 0.5 * seg.pace ** 2 * same;
  if (next.shot.scene === prev.shot.scene) {
    if (next.shot.order < prev.shot.order) score -= 2.5; // the same scene does not jump back in time
  } else {
    score += next.shot.order >= prev.shot.order ? 0.12 : -0.12;
    if (isAction(next.shot) && chain.picks.some((p) => p.shot.scene === next.shot.scene)) score -= 3; // we already left that place
  }
  // a fighter's own clips belong together: his fight is finished before the next one starts
  if (isFight(next.shot) && isFight(prev.shot) && next.shot.lead && next.shot.lead === prev.shot.lead) score += 3;
  // shots numbered one after the other were made to lead into each other: threat, swing, block
  if (isAction(next.shot) && next.shot.number && prev.shot.number && next.shot.number === prev.shot.number + 1) score += 1.5;
  if (next.shot.take && chain.picks.some((p) => p.shot.number === next.shot.number && folderOf(p.shot) === folderOf(next.shot) && p.shot.take > next.shot.take)) score -= 3; // s14a does not come after s14c
  // everybody gets their moment before the fight belongs to the hero
  const who = next.shot.lead;
  if (who && !isAction(next.shot)) {
    const before = chain.picks.filter((p) => p.shot.lead === who).length;
    score += before ? -0.3 * Math.min(4, before) : 0.6;
    if (prev.shot.lead === who) score -= 0.7;
  }
  for (const p of chain.picks) {
    // another take of the same moment is that moment again
    if (p.shot.clip !== next.shot.clip) { if (next.shot.take && p.shot.take === next.shot.take) score -= isFight(next.shot) ? 1.2 : 4; continue; }
    // a clip is one moment: showing pieces of it is chopping. Only a last resort for small libraries.
    score -= 5 + 9 * (Math.max(0, Math.min(p.hi, next.hi) - Math.max(p.lo, next.lo)) / (next.hi - next.lo)) + (next.lo < p.lo ? 1 : 0);
  }
  return score;
}

// The person a clip is about: whoever is most often the main person in it.
function leadOf(clip) {
  const count = new Map();
  for (const v of clip.views || []) {
    // a silhouette or a turned back says little about who it is
    if (v.people[0]) count.set(v.people[0], (count.get(v.people[0]) || 0) + (v.gaze === 'none' || v.gaze === 'away' ? 0.25 : 1));
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// Chooses cuts and clips together (beam search over landing points): how long a shot lasts depends
// on the action in it, and a shot is only right next to its neighbours.
const reach = (before, now, dir) => (before == null ? now : dir * Math.max(dir * before, dir * now));
function chooseChain(points, arc, from, bpm, shots, { width = 90, perShot = 7, longest = 5 } = {}) {
  const end = points.length - 1;
  for (const s of shots) s.lead = leadOf(s.clip);
  const beams = points.map(() => []);
  beams[0] = [{ picks: [], segs: [], score: 0, reached: null, seg: null }];
  for (let i = 0; i < end; i++) {
    const ending = new Map();
    const varied = [];
    // near-identical chains must not crowd out different ones
    for (const c of beams[i].sort((x, y) => y.score - x.score)) {
      const key = c.picks.length ? c.picks[c.picks.length - 1].shot : null;
      const count = ending.get(key) || 0;
      if (count >= perShot) continue;
      ending.set(key, count + 1);
      varied.push(c);
      if (varied.length >= width) break;
    }
    beams[i] = null;
    if (!varied.length) continue;
    let lost = 0; // a change in the song that passes without a cut
    for (let j = i + 1; j <= end; j++) {
      const dur = points[j].at - points[i].at;
      if (dur > longest) break;
      const allowed = dur >= MIN_SHOT && (j < end || dur >= MIN_LAST) && !(points[i].until && points[j].hit < points[i].until - 0.16);
      if (allowed) {
        const seg = { ...segmentBetween(points, i, j, arc, from), bpm };
        for (const o of candidates(seg, shots, j === end)) {
          for (const chain of varied) {
            const score = chain.score + o.score + points[j].weight * 0.5 - lost + (chain.seg ? linkScore(chain, o, seg, arc.dirAt(from + seg.start + 0.1)) : 0);
            beams[j].push({ chain, o, seg, score });
          }
        }
        if (beams[j].length > 6000) beams[j] = beams[j].sort((x, y) => y.score - x.score).slice(0, 2500);
      }
      if (points[j].change === 'section') lost += 5;
    }
    if (beams[i + 1]) {
      beams[i + 1] = beams[i + 1].map(({ chain, o, seg, score }) => ({
        picks: [...chain.picks, o], segs: [...chain.segs, seg], score, seg,
        reached: reach(chain.reached, o.pace, arc.dirAt(from + seg.start + 0.1)),
      }));
    }
  }
  return beams[end].sort((x, y) => y.score - x.score)[0] || null;
}

// At full power the hits are felt in the picture too: a short punch-in on the strong drums, and one
// flash where the song kicks in. Nothing below that, so it means something when it comes.
function hitEffects(seg, music, from, pace) {
  const out = [];
  if (seg.change === 'section' && pace(from + seg.start + 1.5) > 0.8 && pace(from + seg.start - 3) < 0.8) out.push({ kind: 'flash', t: 1 / FPS, strength: 1 });
  let last = -1;
  for (const o of [...(music.kicks || []), ...(music.snares || [])].sort((a, b) => a.t - b.t)) {
    const t = o.t - from - seg.start;
    if (t < 0 || t > seg.dur - 0.1 || pace(o.t) < 0.85 || (o.s == null ? 0.5 : o.s) < 0.45 || t - last < 0.4) continue;
    out.push({ kind: 'punch', t: Number(t.toFixed(3)), strength: Number((0.25 + 0.35 * (o.s == null ? 0.5 : o.s)).toFixed(2)) });
    last = t;
  }
  return out;
}

function planChoreo({ music, clips, duration = 30, start = null, lead = 'auto', delay = DEFAULT_DELAY } = {}) {
  if (!music || !music.bars || !music.bars.length) return { ok: false, error: 'No bars were found in this song.' };
  const usable = (clips || []).filter((c) => c && c.ok !== false && c.motion && c.motion.length);
  if (!usable.length) return { ok: false, error: 'None of the clips could be analysed.' };
  const length = toFrame(Math.min(Number(duration) || 30, music.duration));
  const wait = clamp(Number.isFinite(Number(delay)) ? Number(delay) : DEFAULT_DELAY, 0, 0.2);
  const bars = leadBars(music, LEADS.includes(lead) ? lead : 'auto');
  const starts = start != null && Number.isFinite(Number(start))
    ? [{ start: clamp(Number(start), 0, Math.max(0, music.duration - length)), score: 0 }]
    : pickWindows(music, bars, length);
  const shots = flattenShots(usable);
  // the song offers a few good stretches; the one these clips tell best wins
  const chainAt = (start, arc, options) => chooseChain(landingPoints(music, bars, arc, start, length, wait), arc, start, music.bpm, shots, options);
  const tryAll = (list, options) => list.map((w) => {
    const arc = energyArc(music, bars, w.start, length);
    const chain = chainAt(w.start, arc, options);
    return { ...w, arc, chain, total: chain ? chain.score + 4 * w.score : -Infinity };
  }).filter((w) => w.chain).sort((a, b) => b.total - a.total);
  // a quick look at all of them, then a thorough one at the finalists
  const [best] = tryAll(starts.length > 1 ? tryAll(starts, { width: 24, perShot: 4 }).slice(0, 3) : starts);
  if (!best) return { ok: false, error: 'The clips are too short to fill this edit. Add longer clips.' };
  const { start: from, arc, chain } = best;
  const out = chain.segs.map((seg, i) => {
    const pick = chain.picks[i];
    const { clip } = pick.shot;
    const limits = seg.lead === 'suspended' ? { min: 0.15, max: 1.2 + 0.6 * seg.pace } : { min: 0.25, max: 1.4 + 1.6 * seg.pace };
    const target = targetCurve(seg, music, from);
    const ride = isFight(pick.shot) && seg.hits.length ? warpToHits(clip.motion, pick.a, pick.span, target.length, seg, limits) : { src: null, landed: 0 };
    const src = ride.src || warp(clip.motion, pick.a, pick.span, target, limits);
    const { bpm, hits, ...rest } = seg;
    return {
      ...rest, path: clip.path, srcIn: pick.a / FPS, ramp: simplify(src), score: Number(pick.score.toFixed(3)), landed: ride.landed,
      joint: i ? Number(joint(chain.picks[i - 1], pick).toFixed(2)) : 0, enters: pick.in, leaves: pick.out, who: pick.shot.lead,
      flows: i > 0 && pick.shot.follows === chain.picks[i - 1].shot.clip,
      fx: hitEffects(seg, music, from, arc.pace), clipPace: Number(pick.pace.toFixed(3)), label: pick.shot.label || null,
    };
  });
  return {
    ok: true, from, duration: length, bpm: music.bpm, delay: wait, segments: out,
    levels: arc.levels.map((l) => ({ start: Math.max(0, l.start - from), end: Math.min(length, l.end - from), pace: l.pace, feel: feel(l.pace) }))
      .filter((l) => l.end > l.start),
    changes: (music.changes || []).filter((c) => c.t > from && c.t < from + length).map((c) => ({ ...c, t: c.t - from })),
    bars: bars.filter((b) => b.end > from && b.start < from + length).map((b) => ({ start: b.start - from, end: b.end - from, lead: b.lead })),
  };
}

module.exports = { FPS, LEADS, planChoreo, leadBars, energyArc, pickWindows, clipPace, joint, warpToHits, continues, targetCurve, warp, simplify, suspensions, curveAt, correlation };
