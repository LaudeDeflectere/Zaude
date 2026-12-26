import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as T from '../src/timeline.js';
import { rampSource, rampSpeed, rampLocal } from '../src/time-ramp.js';

const require = createRequire(import.meta.url);
const P = require('../electron/choreo-plan.cjs');
const render = require('../electron/render.cjs');
const { cleanLabel, cleanView, labelClips } = require('../electron/choreo.cjs');

const near = (a, b, e, msg) => assert.ok(Math.abs(a - b) <= e, `${msg || ''} expected ${b} ± ${e}, got ${a}`);

// 120 BPM song: bars 0-3 drums, bar 4 hangs on a suspended chord, bars 5-8 sung, bars 9+ drums.
function song() {
  const bars = [];
  const kicks = [];
  for (let i = 0; i < 16; i++) {
    const start = i * 2;
    const sung = i >= 5 && i <= 8;
    bars.push({ start, end: start + 2, beats: [0, 0.5, 1, 1.5].map((b) => start + b), drums: 8, hatDensity: 6, vocals: sung ? 0.6 : 0.01, energy: 0.7,
      hats: Array.from({ length: 8 }, (_, n) => ({ n: n + 1, t: start + n * 0.25, strength: 0.6 })) });
    for (const b of [0, 0.5, 1, 1.5]) kicks.push({ t: start + b + 0.004, s: 0.9 });
  }
  const flat = (v) => Array(32 * 25).fill(v);
  return {
    ok: true, bpm: 120, duration: 32, bars, kicks, snares: [], beats: bars.flatMap((b) => b.beats),
    phrases: [{ start: 10, end: 13.5 }, { start: 14.2, end: 18 }],
    vocalOnsets: [{ t: 10.05, s: 1 }, { t: 12, s: 0.8 }, { t: 14.2, s: 1 }, { t: 16, s: 0.9 }],
    chords: [{ start: 0, end: 8, name: 'C', suspended: false, tension: 0 }, { start: 8, end: 10, name: 'Gsus4', suspended: true, tension: 0.8 }, { start: 10, end: 32, name: 'C', suspended: false, tension: 0 }],
    curves: { rate: 25, hats: flat(0.4), vocals: flat(0.5), energy: flat(0.7) }, path: { rate: 25, z: flat(0.3) },
  };
}

function clip(name, motion, label) {
  const n = motion.length;
  return { ok: true, path: `/v/${name}.mp4`, fps: 24, frames: n, motion, dx: Array(n).fill(0.01), dy: Array(n).fill(0),
    shots: [{ from: 0, to: n, motion: motion.reduce((a, b) => a + b) / n, luma: 0.5, label }] };
}
const library = () => [
  ...[1, 2, 3, 4].map((i) => clip(`fight${i}`, Array.from({ length: 144 }, (_, f) => 0.05 + 0.04 * Math.sin(f / (4 + i))), { category: 'fight', energy: 9, eerie: 1 })),
  ...[1, 2, 3].map((i) => clip(`face${i}`, Array(144).fill(0.01), { category: 'closeup', face: true, energy: 3, eerie: 2 })),
  clip('lonely', Array(144).fill(0.008), { category: 'scenery', energy: 1, eerie: 9 }),
];

test('cuts come 50 ms after the sound, on the frame grid, with no gaps', () => {
  const plan = P.planChoreo({ music: song(), clips: library(), duration: 24, start: 0 });
  assert.ok(plan.ok, plan.error);
  let t = 0;
  for (const [i, s] of plan.segments.entries()) {
    near(s.start, t, 1e-6, 'back to back');
    near(s.start * 24, Math.round(s.start * 24), 1e-6, 'frame grid');
    if (i) assert.ok(s.start - s.hit > 0 && s.start - s.hit <= 0.05 + 0.5 / 24 + 1e-6, `lag ${s.start - s.hit}`);
    t += s.dur;
  }
  near(t, 24, 1e-6, 'full length');
});

test('hats change only on the 3rd or 7th, vocals ignore the drums, suspended chords hold', () => {
  const gentle = { ...song(), sections: [{ start: 0, end: 32, intensity: 0.4 }] };
  // enough different clips that none has to be stretched or repeated
  const clips = ['a', 'b', 'c'].flatMap((dir) => library().map((c) => ({ ...c, path: c.path.replace('/v/', `/${dir}/`) })));
  const plan = P.planChoreo({ music: gentle, clips, duration: 24, start: 0 });
  const by = (lead) => plan.segments.filter((s) => s.lead === lead);
  const leads = new Set(plan.segments.map((s) => s.lead));
  assert.ok(leads.has('vocals') && leads.size >= 3, [...leads].join());
  for (const s of by('hats')) assert.match(s.why, /hi-hat [37]$|chord resolves|start/);
  for (const s of by('vocals')) assert.ok([10.05, 12, 14.2, 16].some((o) => Math.abs(o - s.hit) < 0.06) || s.why === 'chord resolves', `${s.hit}`);
  const sus = by('suspended');
  assert.equal(sus.length, 1);
  assert.ok(sus[0].dur > 1.9, 'no cut until the chord resolves');
  const wild = { ...song(), sections: [{ start: 0, end: 32, intensity: 1 }] };
  assert.ok(!P.planChoreo({ music: wild, clips: library(), duration: 24, start: 0 }).segments.some((s) => s.lead === 'suspended'), 'a long hold would stall a full-speed part');
});

// The same busy drums all the way through, but the song itself goes calm -> fuller -> full.
function risingSong() {
  const m = song();
  m.sections = [{ start: 0, end: 10, intensity: 0.4 }, { start: 10, end: 18, intensity: 0.75 }, { start: 18, end: 32, intensity: 1 }];
  m.changes = [{ t: 10, kind: 'section', s: 1 }, { t: 18, kind: 'section', s: 1 }];
  m.chords = [];
  return m;
}
const wide = () => [...library(), clip('walk1', Array(144).fill(0.022), { category: 'walk', energy: 5, eerie: 2 }), clip('walk2', Array(144).fill(0.028), { category: 'walk', energy: 5, eerie: 2 })];
// the biggest fall back after a higher level was reached
const relapse = (values) => { let top = -1; return Math.max(...values.map((v) => { top = Math.max(top, v); return top - v; })); };

test('no fights in a calm part, however busy the drums are', () => {
  const plan = P.planChoreo({ music: risingSong(), clips: wide(), duration: 28, start: 0 });
  assert.ok(plan.ok, plan.error);
  const calm = plan.segments.filter((s) => s.start + s.dur <= 10.1);
  const full = plan.segments.filter((s) => s.start >= 19);
  assert.ok(calm.length && calm.every((s) => !s.path.includes('fight')), calm.map((s) => s.path).join());
  assert.ok(full.length && full.every((s) => s.path.includes('fight')), full.map((s) => s.path).join());
});

test('the energy climbs step by step: never slow-fast-slow, and never from calm to full in one cut', () => {
  const plan = P.planChoreo({ music: risingSong(), clips: wide(), duration: 28, start: 0 });
  assert.ok(relapse(plan.segments.map((s) => s.pace)) < 1e-9);
  assert.ok(relapse(plan.segments.map((s) => s.clipPace)) < 0.15, plan.segments.map((s) => s.clipPace).join());
  const steps = plan.segments.slice(1).map((s, i) => s.pace - plan.segments[i].pace);
  assert.ok(Math.max(...steps) < 0.45, `biggest step ${Math.max(...steps)}`);
});

test('cutting speeds up with the energy', () => {
  const clips = wide().concat(wide().map((c) => ({ ...c, path: c.path.replace('/v/', '/w/') })));
  for (const c of clips) for (const s of c.shots) if (s.label.category === 'fight') s.label = { ...s.label, category: 'run' };
  const lengths = P.planChoreo({ music: risingSong(), clips, duration: 28, start: 0 }).segments.map((s) => s.dur);
  const avg = (a) => a.reduce((x, y) => x + y) / a.length;
  assert.ok(avg(lengths.slice(0, 3)) > 1.5 * avg(lengths.slice(-4)), lengths.join());
});

// One side of a cut: framing 0 wide .. 4 extreme, eyes, person, screen movement.
const edge = (size, gaze, who = 'black male', move = [0, 0, 0]) => ({ size, gaze, who, move });
const cutScore = (a, b) => P.joint({ out: a }, { in: b });

test('eyes: waking up into our eyes is fine, losing them again is not', () => {
  assert.ok(cutScore(edge(3, 'down'), edge(3, 'camera')) > cutScore(edge(3, 'camera'), edge(3, 'down')) + 1);
  assert.ok(cutScore(edge(2, 'left', 'red male'), edge(2, 'right')) > cutScore(edge(2, 'left', 'red male'), edge(2, 'left')), 'two people look at each other');
});

test('framing and movement: no leap from far away into the eyes, no movement thrown back', () => {
  assert.ok(cutScore(edge(1, 'camera'), edge(2, 'camera')) > cutScore(edge(1, 'camera'), edge(4, 'camera')) + 1);
  const left = [-0.02, 0, 0];
  assert.ok(cutScore(edge(2, 'none', 'a', left), edge(2, 'none', 'b', left)) > cutScore(edge(2, 'none', 'a', left), edge(2, 'none', 'b', [0.02, 0, 0])) + 1);
  assert.ok(cutScore(edge(2, 'none', 'a', [0, 0, 0.02]), edge(2, 'none', 'b', [0, 0, -0.02])) < -0.5, 'pushing in, then pulling out');
});

test('a fight is shown whole, and files that continue each other stay in order', () => {
  const clips = wide().filter((c) => !c.path.includes('fight'));
  const still = (v) => Array(144).fill(v);
  for (const [i, name] of ['z1', 'z2', 'z3'].entries()) {
    const c = clip(name, Array.from({ length: 96 }, (_, f) => 0.07 + 0.03 * Math.sin(f / 5)), { category: 'fight', energy: 9, eerie: 1 });
    clips.push({ ...c, first: still(i / 3), last: still((i + 1) / 3), points: [[0, 0], [30, 0.8], [60, 0.8], [96, 0]] });
  }
  const plan = P.planChoreo({ music: risingSong(), clips, duration: 28, start: 0 });
  assert.ok(plan.ok, plan.error);
  const fights = plan.segments.filter((s) => s.path.includes('/z'));
  assert.deepEqual(fights.slice(0, 3).map((s) => s.path), ['/v/z1.mp4', '/v/z2.mp4', '/v/z3.mp4']);
  for (const s of fights.slice(0, 3)) {
    assert.ok(s.srcIn < 0.05 && s.srcIn + s.ramp.at(-1).s > 3.9, `${s.path} was chopped: ${s.srcIn}-${s.srcIn + s.ramp.at(-1).s}`);
  }
  assert.ok(fights[1].flows && fights[2].flows);
});

// calm, building, full power, then an outro: a whole song
function wholeSong() {
  const one = song();
  const later = (list) => [0, 1, 2].flatMap((k) => list.map((o) => ({ ...o, t: o.t + 32 * k })));
  const bars = [0, 1, 2].flatMap((k) => one.bars.map((b) => ({ ...b, start: b.start + 32 * k, end: b.end + 32 * k, beats: b.beats.map((t) => t + 32 * k), hats: b.hats.map((h) => ({ ...h, t: h.t + 32 * k })), vocals: 0.01 })));
  const flat = (v) => Array(96 * 25).fill(v);
  return { ...one, duration: 96, bars, kicks: later(one.kicks), phrases: [], vocalOnsets: [], chords: [],
    sections: [{ start: 0, end: 32, intensity: 0.2 }, { start: 32, end: 48, intensity: 0.7 }, { start: 48, end: 80, intensity: 1 }, { start: 80, end: 96, intensity: 0.4 }],
    changes: [{ t: 32, kind: 'section', s: 1 }, { t: 48, kind: 'section', s: 1 }, { t: 80, kind: 'section', s: 1 }],
    curves: { rate: 25, hats: flat(0.4), vocals: flat(0.1), energy: flat(0.7) }, path: { rate: 25, z: flat(0.3) } };
}

test('a whole song climbs, stays, and breathes out once at the end; half a minute never does', () => {
  const music = wholeSong();
  const bars = P.leadBars(music);
  const arc = P.energyArc(music, bars, 0, 96);
  assert.equal(arc.turn, 80);
  assert.ok(arc.pace(10) < arc.pace(40) && arc.pace(40) < arc.pace(60) && arc.pace(94) < arc.pace(60) - 0.3);
  assert.equal(P.energyArc(music, bars, 60, 30).turn, null);
});

test('at the drop the picture kicks in with the song, and only there the hits punch', () => {
  const many = ['a', 'b', 'c'].flatMap((dir) => wide().map((c) => ({ ...c, path: c.path.replace('/v/', `/${dir}/`) })));
  const plan = P.planChoreo({ music: wholeSong(), clips: many, duration: 96, start: 0 });
  assert.ok(plan.ok, plan.error);
  const drop = plan.segments.findIndex((s) => Math.abs(s.start - 48) < 0.2);
  assert.ok(drop > 0, 'a cut on the drop');
  assert.ok(plan.segments[drop].clipPace > plan.segments[drop - 1].clipPace, 'harder than what came before');
  assert.equal(plan.segments[drop].fx[0].kind, 'flash');
  const punches = plan.segments.flatMap((s) => s.fx.map((f) => ({ ...f, at: s.start + f.t }))).filter((f) => f.kind === 'punch');
  assert.ok(punches.length > 10 && punches.every((f) => f.at > 47 && f.at < 84), 'punches belong to full power');
});

test('momentum: a swinging camera does not cut to a picture that stands still', () => {
  const still = edge(2, 'left', 'b');
  assert.ok(cutScore(edge(2, 'left', 'a', [0.03, 0, 0]), still) < cutScore(edge(2, 'left', 'a', [0.004, 0, 0]), still) - 1);
});

test('blows inside a long action are moved onto the hits', () => {
  const motion = Array.from({ length: 96 }, (_, f) => 0.02 + 0.1 * Math.exp(-(((f - 30) / 3) ** 2)) + 0.1 * Math.exp(-(((f - 66) / 3) ** 2)));
  const { src, landed } = P.warpToHits(motion, 0, 96, 96, { pace: 1, hits: [{ t: 1.5, s: 1 }, { t: 2.5, s: 1 }] }, { min: 0.25, max: 3 });
  assert.equal(landed, 2);
  near(src[36] * 24, 30, 1.5, 'first blow'); near(src[60] * 24, 66, 1.5, 'second blow'); near(src[96] * 24, 96, 0.1, 'ends on its last frame');
  assert.ok(src.every((v, i) => !i || v >= src[i - 1]), 'never runs backwards');
});

test('different people share the calm part', () => {
  const clips = wide();
  const seen = (who) => [0, 72, 140].map((f) => ({ f, size: 3, gaze: 'camera', people: [who] }));
  clips.forEach((c) => { c.views = seen(/face1|face2|walk1/.test(c.path) ? 'black male' : c.path.includes('face3') ? 'black female' : c.path.includes('lonely') ? 'white male' : 'red male'); });
  const calm = P.planChoreo({ music: risingSong(), clips, duration: 28, start: 0 }).segments.filter((s) => s.start < 9);
  assert.ok(new Set(calm.map((s) => s.who)).size >= 3, calm.map((s) => s.who).join());
  calm.slice(1).forEach((s, i) => assert.notEqual(s.who, calm[i].who, 'the same face twice in a row'));
});

test('the picture changes where the song changes', () => {
  const plan = P.planChoreo({ music: risingSong(), clips: wide(), duration: 28, start: 0 });
  for (const t of [10, 18]) assert.ok(plan.segments.some((s) => Math.abs(s.hit - t) < 0.2 && s.why === 'the song changes'), `no cut at ${t}`);
});

test('a dip or spike in the song does not turn into slow-fast-slow', () => {
  const m = risingSong();
  m.sections = [{ start: 0, end: 10, intensity: 0.4 }, { start: 10, end: 16, intensity: 1 }, { start: 16, end: 32, intensity: 0.45 }];
  const arc = P.energyArc(m, m.bars, 0, 28);
  const values = Array.from({ length: 57 }, (_, i) => arc.pace(i / 2));
  assert.ok(relapse(values) < 1e-9 || relapse([...values].reverse()) < 1e-9, values.join());
});

test('an edit that starts at full power still gets a run-up', () => {
  const m = song();
  m.sections = [{ start: 0, end: 32, intensity: 1 }];
  const arc = P.energyArc(m, m.bars, 0, 24);
  assert.ok(arc.pace(0) <= 0.5 && arc.pace(3) < arc.pace(8) && arc.pace(8) > 0.95);
});

test('the drum warp builds up to the hit and then stops', () => {
  const m = song();
  const seg = { start: 0, dur: 1, land: 0.95, lead: 'drums' };
  const src = P.warp(Array(144).fill(0.03), 10, 24, P.targetCurve(seg, m, 0));
  const speed = src.slice(1).map((v, i) => (v - src[i]) * 24);
  near(src[24], 1, 1e-6, 'uses exactly the source span');
  assert.ok(speed[20] > speed[12] && speed[12] > speed[5], 'speeds up');
  assert.ok(speed[23] < speed[21] * 0.4, `stops after the hit (${speed[21]} -> ${speed[23]})`);
});

test('ramps survive split, trim and speed changes', () => {
  const ramp = [{ t: 0, s: 0 }, { t: 1, s: 0.5 }, { t: 2, s: 2.5 }];
  const c = { id: 'a', track: 'V1', start: 3, dur: 2, srcIn: 1, srcDur: 10, speed: 1.25, ramp };
  near(rampSource(c, 1.5), 1.5, 1e-9);
  near(rampSpeed(c, 1.5), 2, 1e-9);
  near(rampLocal(c, 1.5), 1.5, 1e-9);
  const [l, r] = T.splitAt([c], 4.5);
  near(l.dur, 1.5, 1e-9); near(r.srcIn, 2.5, 1e-9); near(r.speed, 2, 1e-9);
  near(T.sourceUsed(l) + T.sourceUsed(r), 2.5, 1e-9);
  for (const t of [0, 0.2, 0.49]) near(r.srcIn + rampSource(r, t), c.srcIn + rampSource(c, 1.5 + t), 1e-9, 'same picture after a split');
  const trimmed = T.adjustStart([c], 'a', 0.5)[0];
  near(trimmed.srcIn, 1.25, 1e-9);
  const slow = T.setSpeed([c], 'a', 0.5)[0];
  near(slow.dur, 5, 1e-9); near(rampSource(slow, 5), 2.5, 1e-9);
});

test('export follows the ramp frame by frame and leaves no black frames at cuts', { timeout: 60000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choreo-'));
  try {
    // every source frame n is a flat grey of luma 40 + n, so the export reveals which frame it shows
    const src = path.join(dir, 'src.mkv');
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=24:d=4,format=yuv420p,geq=lum=40+N:cb=128:cr=128', '-c:v', 'ffv1', src]).status, 0);
    const mk = (id, start, srcIn) => ({ id, kind: 'video', track: 'V1', path: src, start, dur: 1, srcIn, srcDur: 4, speed: 1, hasAudio: false,
      ramp: [{ t: 0, s: 0 }, { t: 0.75, s: 0.25 }, { t: 0.875, s: 0.99 }, { t: 1, s: 1 }] });
    const clips = [mk('a', 0, 1 / 24), mk('b', 1, 2)];
    const out = path.join(dir, 'out.mkv');
    const built = render.buildRenderArgs({ clips, width: 64, height: 64, fps: 24, output: out });
    const args = built.args.slice(0, built.args.indexOf('-c:v')).concat(['-c:v', 'ffv1', '-r', '24', '-t', '2', out]);
    const run = spawnSync('ffmpeg', args, { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']).stdout;
    const size = 64 * 64 * 1.5;
    assert.equal(raw.length / size, 48);
    for (let f = 0; f < 48; f++) {
      const c = clips[f < 24 ? 0 : 1];
      const want = (c.srcIn + rampSource(c, (f % 24) / 24)) * 24;
      near(raw[f * size + 32 * 64 + 32] - 40, want, 3, `frame ${f}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('labels are cleaned, and a missing vision model is not an error', async () => {
  assert.deepEqual(cleanLabel({ category: 'nonsense', energy: 99, eerie: 'x', face: 1, text: true, emotion: 'calm', summary: 's' }),
    { category: null, emotion: 'calm', energy: 10, eerie: null, face: false, text: true, summary: 's' });
  assert.deepEqual(cleanView({ size: 'close', gaze: 'camera', people: [{ hair: 'pink', sex: 'male' }, { hair: 'unclear', sex: 'male' }] }, 5), { f: 5, size: 3, gaze: 'camera', people: ['red male'] });
  assert.equal(cleanView({ size: 'huge', gaze: 'camera' }, 5), null);
  const res = await labelClips(library(), { cacheDir: '/nonexistent', fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(res, { model: null, labelled: 0 });
});

const python = ['.venv-music/bin/python', 'python3'].find((p) => spawnSync(p, ['-c', 'import numpy, scipy']).status === 0);
test('song analysis finds tempo, bars, hats and a suspended chord in a synthetic song', { skip: !python && 'numpy/scipy not installed', timeout: 60000 }, () => {
  const code = `
import sys, json
import numpy as np
sys.path.insert(0, 'electron')
from importlib import import_module
m = import_module('choreo-music')
SR = m.SR; n = SR * 24; t = np.arange(n) / SR; y = np.zeros(n); rng = np.random.default_rng(1)
def add(at, s):
    i = int(at * SR); s = s[:max(0, n - i)]; y[i:i + len(s)] += s
e = np.arange(int(.15 * SR)) / SR
for b in range(48):
    if b % 2 == 0: add(b * .5, .8 * np.sin(2 * np.pi * 60 * e) * np.exp(-e * 25))
    else: add(b * .5, .4 * rng.standard_normal(len(e)) * np.exp(-e * 40))
hp = np.diff(rng.standard_normal(1200), n=3) * .03 * np.exp(-np.arange(1197) / 250)
for h in range(96): add(h * .25, hp)
for bar in range(12):
    notes = (60, 65, 67) if bar == 6 else (60, 64, 67) if bar % 2 == 0 else (55, 59, 62)
    seg = (t >= bar * 2) & (t < bar * 2 + 2)
    for k in notes:
        for o in (1, 2): y[seg] += .07 / o * np.sin(2 * np.pi * o * 440 * 2 ** ((k - 69) / 12) * t[seg])
d = m.analyze(np.stack([y, y], 1).astype(np.float32))
print(json.dumps({'bpm': d['bpm'], 'first': d['bars'][1]['start'] % 2, 'hats': len(d['hats']), 'n_sections': len(d['sections']), 'sus': [[c['start'], c['end']] for c in d['chords'] if c['suspended']]}))
`;
  const run = spawnSync(python, ['-c', code], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout);
  near(got.bpm, 120, 2, 'tempo');
  assert.ok(got.first < 0.08 || got.first > 1.92, `bars start on the one (${got.first})`);
  assert.ok(got.hats > 70, `hats ${got.hats}`);
  assert.ok(got.sus.some(([a, b]) => a < 13 && b > 13), JSON.stringify(got.sus));
  assert.ok(got.n_sections <= 2, `an even song has no false drama (${got.n_sections})`);
});

test('the analysis hears a lift that is in the sound, not in the drums', { skip: !python && 'numpy/scipy not installed' }, () => {
  const code = `
import sys, json
import numpy as np
sys.path.insert(0, 'electron')
from importlib import import_module
m = import_module('choreo-music')
rng = np.random.default_rng(0)
bars = [{'start': i * 2.0, 'end': i * 2.0 + 2, 'drums': 8.0, 'hatDensity': 5.0, 'vocals': 0.0} for i in range(24)]
frames = int(48 * m.SR / m.HOP)
S = np.abs(rng.normal(1, .1, (m.N_FFT // 2 + 1, frames)))
S[:, :frames // 2] *= .15
beats = np.arange(0, 48, .5)
chroma = np.zeros((96, 12)); 
for i in range(96): chroma[i, [(0, 4, 7), (9, 0, 4)][(i // 4) % 2]] = 1
chroma[72:76] = 0; chroma[72:76, [1, 6, 8]] = 1
s, c = m.feeling(bars, S, np.zeros_like(S), np.zeros(frames), beats, chroma)
print(json.dumps([s, c]))
`;
  const run = spawnSync(python, ['-c', code], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const [sections, changes] = JSON.parse(run.stdout);
  assert.deepEqual(sections.map((x) => x.start), [0, 24]);
  assert.ok(sections[1].intensity - sections[0].intensity > 0.3);
  assert.ok(changes.some((c) => c.kind === 'detour' && c.t === 36), JSON.stringify(changes));
});
