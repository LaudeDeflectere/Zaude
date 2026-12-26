// Voice lines on the timeline (pure model, no DOM). A video clip carries `lines`: what is said in it.
//   line = { id, speaker, text, in, out, inner }   in/out = seconds in the clip's own file, so cutting never breaks them
// A recording is an audio clip with `dub`:
//   dub  = { line, host, at, take }  host = the video clip it belongs to, at = where it starts in the host's file
import { newId, clipEnd, splitAt } from './timeline.js';

const EPS = 1e-6;
const rate = (c) => c.speed || 1;
export const toTimeline = (host, src) => host.start + (src - (host.srcIn || 0)) / rate(host);
export const toSource = (host, t) => (host.srcIn || 0) + (t - host.start) * rate(host);
const usedEnd = (c) => (c.srcIn || 0) + c.dur * rate(c);

// Every line that can still be seen, in playing order. After a split both halves carry the line; the half with more of it shows it.
export function linesOf(clips) {
  const best = new Map();
  for (const clip of clips) {
    if (clip.kind !== 'video' || !Array.isArray(clip.lines)) continue;
    for (const line of clip.lines) {
      const from = Math.max(line.in, clip.srcIn || 0); const to = Math.min(line.out, usedEnd(clip));
      if (to - from < Math.min(0.15, (line.out - line.in) / 3)) continue;
      const old = best.get(line.id);
      if (!old || to - from > old.seen) best.set(line.id, { line, clip, seen: to - from, start: toTimeline(clip, line.in), end: toTimeline(clip, line.out) });
    }
  }
  return [...best.values()].sort((a, b) => a.start - b.start);
}

export const dubsOf = (clips, lineId) => clips.filter((c) => c.kind === 'audio' && c.dub && c.dub.line === lineId);

export function setLine(clips, lineId, patch) {
  return clips.map((c) => (Array.isArray(c.lines) && c.lines.some((l) => l.id === lineId)
    ? { ...c, lines: c.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l)) } : c));
}

export function addLine(clips, clipId, line) {
  return clips.map((c) => (c.id === clipId ? { ...c, lines: [...(c.lines || []), { inner: false, ...line }] } : c));
}

export function removeLine(clips, lineId) {
  return clips.filter((c) => !(c.dub && c.dub.line === lineId))
    .map((c) => (Array.isArray(c.lines) ? { ...c, lines: c.lines.filter((l) => l.id !== lineId) } : c));
}

// ---------- the original voice is silent where a new recording lies ----------
// voiceOff = [[from, to], ...] in the clip's own seconds. Only used with a recording that is not muted.
export function refreshVoiceOff(clips) {
  const off = new Map();
  const lines = new Map(clips.flatMap((c) => (c.lines || []).map((l) => [l.id, l])));
  for (const d of clips) {
    if (!d.dub || d.muted) continue;
    const line = lines.get(d.dub.line);
    if (!line || line.keepOriginal) continue;
    off.set(d.dub.line, [Math.max(0, line.in - 0.12), line.out + 0.2]);
  }
  return clips.map((c) => {
    if (!Array.isArray(c.lines) || !c.lines.length) return c;
    const next = c.lines.map((l) => off.get(l.id)).filter(Boolean);
    if (JSON.stringify(next) === JSON.stringify(c.voiceOff || [])) return c;
    if (!next.length) { const { voiceOff, ...rest } = c; return rest; }
    return { ...c, voiceOff: next };
  });
}

// 0..1 factor for the original sound at a moment of the clip's file, with 40 ms soft edges.
export function voiceOffGain(clip, src) {
  let g = 1;
  for (const [a, b] of clip.voiceOff || []) {
    if (src >= a && src <= b) return 0;
    g = Math.min(g, src < a ? (a - src) / 0.04 : (src - b) / 0.04);
  }
  return Math.max(0, Math.min(1, g));
}

// ---------- recordings follow their picture ----------
// Called with the timeline before and after an edit: a recording whose picture moved moves by the same amount.
// A recording the user moved by hand keeps its new place.
export function followHosts(prev, next) {
  if (!next.some((c) => c.dub)) return next;
  const before = new Map(prev.map((c) => [c.id, c]));
  return next.map((d) => {
    if (!d.dub || !d.dub.host) return d;
    const was = before.get(d.id);
    if (!was || !was.dub) return d;
    const at = d.dub.at;
    const old = before.get(d.dub.host);
    // after a split the part that shows this moment is the new host
    const hosts = next.filter((c) => c.kind === 'video' && (c.id === d.dub.host || (old && c.path === old.path && c.lines && c.lines.some((l) => l.id === d.dub.line))));
    const host = hosts.find((c) => at >= (c.srcIn || 0) - 0.05 && at < usedEnd(c)) || hosts.find((c) => c.id === d.dub.host);
    if (!old || !host) return d;
    if (Math.abs(d.start - was.start) > EPS) return { ...d, dub: { ...d.dub, host: host.id, at: toSource(host, d.start) } }; // moved by hand (or together)
    const start = Math.max(0, d.start + toTimeline(host, at) - toTimeline(old, at));
    if (Math.abs(start - d.start) < EPS && host.id === d.dub.host) return d;
    return { ...d, start, dub: { ...d.dub, host: host.id } };
  });
}

// The file of a clip was replaced by one that begins `offset` seconds later: every time inside the file moves with it.
export function shiftSource(clip, offset) {
  if (!offset) return clip;
  const cut = (t) => t - offset;
  return { ...clip, srcIn: Math.max(0, cut(clip.srcIn || 0)), ...(clip.lines ? { lines: clip.lines.map((l) => ({ ...l, in: cut(l.in), out: cut(l.out), takes: (l.takes || []).map((k) => ({ ...k, at: cut(k.at) })) })) } : {}), ...(clip.voiceOff ? { voiceOff: clip.voiceOff.map((x) => x.map(cut)) } : {}) };
}

// ---------- cutting without gaps ----------
// Takes [from, to) out of the picture clip `id`'s place and closes the gap on every track.
// Sounds that lie across the place (music, room sound) are only shortened, so everything behind stays in sync.
function closeGap(clips, from, to) {
  const d = to - from;
  return clips.map((c) => {
    if (c.start >= to - EPS) return { ...c, start: c.start - d };
    if (c.dub) return c; // follows its picture, see followHosts
    if (c.kind === 'audio' && c.start < from - EPS && clipEnd(c) > to + EPS) return { ...c, dur: c.dur - d };
    if (c.kind === 'audio' && c.start < from - EPS && clipEnd(c) > from + EPS) return { ...c, dur: from - c.start };
    if (c.kind === 'audio' && c.start >= from - EPS) { // begins inside the removed part
      const cut = to - c.start;
      return cut >= c.dur - 0.02 ? null : { ...c, start: from, dur: c.dur - cut, srcIn: (c.srcIn || 0) + cut * rate(c) };
    }
    return c;
  }).filter(Boolean);
}

// side 'start': the clip begins at t; side 'end': it ends at t. Nothing is lost: drag the edge to get it back.
export function trimAndClose(clips, id, side, t) {
  const c = clips.find((x) => x.id === id);
  if (!c || c.locked || c.ramp || !(t > c.start + 0.02 && t < clipEnd(c) - 0.02)) return null;
  const end = clipEnd(c);
  const [from, to] = side === 'start' ? [c.start, t] : [t, end];
  const rest = closeGap(clips.filter((x) => x.id !== id), from, to);
  const kept = side === 'start'
    ? { ...c, dur: end - t, srcIn: (c.srcIn || 0) + (t - c.start) * rate(c) }
    : { ...c, dur: t - c.start };
  return followHosts(clips, [...rest, kept].sort((a, b) => a.start - b.start));
}

// Makes room for a new shot of `dur` seconds at t. Sounds that lie across t are made longer when their file allows it.
export function openGap(clips, t, dur) {
  const split = splitAt(clips, t, 'V1');
  const out = split.map((c) => {
    if (c.start >= t - 0.001) return { ...c, start: c.start + dur };
    if (c.dub || c.kind !== 'audio' || clipEnd(c) <= t + 0.001) return c;
    return { ...c, dur: Math.min(c.dur + dur, c.loop ? Infinity : Math.max(c.dur, ((c.srcDur || c.dur) - (c.srcIn || 0)) / rate(c))) };
  });
  return followHosts(clips, out);
}

// Cuts waiting time around the spoken part of a clip: at most `before` seconds ahead of the first word and `after` behind the last.
export function tighten(clips, id, before = 0.4, after = 0.55) {
  const c = clips.find((x) => x.id === id);
  if (!c || !Array.isArray(c.lines) || !c.lines.length) return null;
  const first = Math.min(...c.lines.map((l) => l.in)); const last = Math.max(...c.lines.map((l) => l.out));
  let next = clips; let changed = false;
  const end = toTimeline(c, last + after); const start = toTimeline(c, first - before);
  if (end < clipEnd(c) - 0.1) { const n = trimAndClose(next, id, 'end', end); if (n) { next = n; changed = true; } }
  if (start > c.start + 0.1) { const n = trimAndClose(next, id, 'start', start); if (n) { next = n; changed = true; } }
  return changed ? next : null;
}

// Everything that has to be right again after any edit: recordings follow their picture, recordings of deleted shots go, the original is silent only where needed.
export function afterEdit(prev, next) {
  if (!next.some((c) => c.dub || c.voiceOff)) return next;
  const lines = new Set(next.flatMap((c) => (c.lines || []).map((l) => l.id)));
  const had = new Set(prev.flatMap((c) => (c.lines || []).map((l) => l.id)));
  return refreshVoiceOff(followHosts(prev, next.filter((c) => !c.dub || lines.has(c.dub.line) || !had.has(c.dub.line))));
}

// Puts a take of a line on the timeline, in place of the take that was there.
//   take = { id, raw, dur, skip, at, voices: { voiceId: file }, voice }   skip = seconds of the file before the shot began to play
export function placeDub(clips, { line, clip }, take) {
  const at = take.at ?? line.in; const skip = take.skip || 0; const dur = take.dur - skip;
  const start = Math.max(0, toTimeline(clip, at));
  const rest = clips.filter((c) => !(c.dub && c.dub.line === line.id));
  const busy = (tr) => rest.some((c) => c.track === tr && (c.bed || (c.start < start + dur - 0.01 && clipEnd(c) > start + 0.01)));
  let n = 1; while (busy(`A${n}`)) n += 1;
  const id = newId() + Math.random().toString(36).slice(2, 7);
  const dubClip = {
    id, kind: 'audio', track: `A${n}`, name: `${line.inner ? '💭 ' : ''}${line.speaker}: ${line.text}`.slice(0, 60), path: (take.voices || {})[take.voice] || take.raw, start, dur, srcIn: skip, srcDur: take.dur,
    speed: 1, volume: 1, muted: false, hasAudio: true, voiceSpace: line.inner ? INNER_SOUND : (clip.room || { enabled: false }),
    dub: { line: line.id, host: clip.id, at, take: take.id },
  };
  return { id, clips: refreshVoiceOff([...rest, dubClip]) };
}

export const INNER_SOUND = { enabled: true, env: 'dry', fx: 'inner_voice', distance: 0.4, micClean: true, gainDb: 1 };

// The shot was made again (another file, maybe another length). It keeps its beginning; what comes behind moves so that no gap and no overlap appears.
// The old picture stays in `other`.
export function replacePicture(clips, id, { path, url, recipe, latent, fileDur, grow = false }) {
  const c = clips.find((x) => x.id === id); if (!c) return clips;
  const speed = rate(c); const srcIn = Math.min(c.srcIn || 0, Math.max(0, fileDur - 0.5));
  const room = Math.floor(((fileDur - srcIn) / speed) * 24 + 0.05) / 24; const dur = grow ? room : Math.min(c.dur, room);
  let next = clips;
  if (dur < c.dur - 0.001) next = trimAndClose(clips, id, 'end', c.start + dur) || clips;
  else if (dur > c.dur + 0.001) next = openGap(clips, clipEnd(c), dur - c.dur);
  const old = { path: c.path, name: c.name, srcDur: c.srcDur, latent: c.latent, recipe: c.recipe, srcIn: c.srcIn, dur: c.dur };
  return next.map((x) => (x.id === id ? { ...x, path, url: url || undefined, recipe, latent: latent || undefined, srcIn, dur, srcDur: fileDur, other: old, name: x.name.includes('↻') ? x.name : `${x.name} ↻` } : x));
}

// ---------- recordings into character voices ----------
export const voiceOf = (cast, line) => (line.voice === '' ? null : (cast || []).find((c) => c.id === (line.voice || line.who)) || (cast || []).find((c) => c.name === line.speaker) || null);
export const takeOnTimeline = (clips, line) => { const d = dubsOf(clips, line.id)[0]; return d ? (line.takes || []).find((t) => t.id === d.dub.take) || null : null; };
// Is this take already spoken by this voice sample? (Another sample for the same character counts as a new voice.)
export const isConverted = (take, character) => Boolean(take && character && (take.voices || {})[character.id] && (!(take.made || {})[character.id] || take.made[character.id] === character.voice));

// What "Convert voices" has to do. usable = ids of characters whose voice sample can be read.
export function conversionPlan(clips, cast, usable) {
  const jobs = []; const people = new Map(); let done = 0;
  for (const { line } of linesOf(clips)) {
    const c = voiceOf(cast, line); const key = c ? c.id : `?${line.speaker}`;
    const p = people.get(key) || { id: c ? c.id : null, name: c ? c.name : line.speaker, lines: 0, recorded: 0, open: 0, ready: Boolean(c && usable.includes(c.id)), takes: [] };
    if (line.voice === '') continue; // the user keeps the own voice here
    p.lines += 1; people.set(key, p);
    const take = takeOnTimeline(clips, line); if (!take) continue;
    p.recorded += 1; p.takes.push(take);
    if (isConverted(take, c) && take.voice === c.id) { done += 1; continue; }
    p.open += 1; if (p.ready) jobs.push({ line: line.id, take: take.id, character: c.id });
  }
  const list = [...people.values()];
  return { jobs, done, people: list, missing: list.filter((p) => p.open && !p.ready) };
}

// Old and new picture of a shot change places, together with their lengths.
// Everything the lips need: the new voices that sound during this shot file, in its own seconds, and their words.
// Cut pieces of the same file belong together. Thoughts move no lips.
export function lipVoices(clips, clip) {
  const pieces = clips.filter((c) => c.kind === 'video' && c.path === clip.path); const voices = []; const words = [];
  for (const p of pieces) for (const line of p.lines || []) {
    if (line.inner) continue;
    for (const d of dubsOf(clips, line.id)) { if (d.muted || !d.path) continue; voices.push({ path: d.path, srcIn: d.srcIn || 0, dur: d.dur * rate(d), at: toSource(p, d.start), speed: rate(d) / rate(p) }); if (!words.includes(line.text)) words.push(line.text); }
  }
  const from = Math.min(...pieces.map((p) => p.srcIn || 0)); const to = Math.max(...pieces.map((p) => (p.srcIn || 0) + p.dur * rate(p)));
  return { voices: voices.sort((a, b) => a.at - b.at), words: words.join(' '), srcIn: from, dur: to - from };
}
export function swapPicture(clips, clip) {
  const o = clip.other; if (!o) return clips;
  const now = { path: clip.path, name: clip.name, srcDur: clip.srcDur, latent: clip.latent };
  if (o.dur === undefined) return clips.map((x) => (x.path === clip.path && x.other ? { ...x, ...x.other, url: undefined, other: { ...now, name: x.name } } : x)); // improved picture: every piece of the shot
  let next = clips;
  if (o.dur < clip.dur - 0.001) next = trimAndClose(clips, clip.id, 'end', clip.start + o.dur) || clips;
  else if (o.dur > clip.dur + 0.001) next = openGap(clips, clipEnd(clip), o.dur - clip.dur);
  return next.map((x) => (x.id === clip.id ? { ...x, ...o, url: undefined, other: { ...now, recipe: clip.recipe, srcIn: clip.srcIn, dur: clip.dur } } : x));
}
