import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vs = require('../electron/voice-space.cjs');
const { buildRenderArgs } = require('../electron/render.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-test-'));
process.env.ZAUDE_IR_CACHE = path.join(tmp, 'irs');
const voice = path.join(tmp, 'voice.wav');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=2:sample_rate=48000', '-af', 'volume=0.5', voice]);

const chan = (file, c) => {
  const out = execFileSync('ffmpeg', ['-nostats', '-i', file, '-af', `pan=mono|c0=c${c},volumedetect`, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  return out;
};
const meanDb = (file, c) => {
  const r = spawnSync('ffmpeg', ['-nostats', '-i', file, '-af', `pan=mono|c0=c${c},volumedetect`, '-f', 'null', '-']);
  return Number(/mean_volume: (-?[\d.]+)/.exec(r.stderr.toString())[1]);
};

test('normalizeParams clamps and defaults', () => {
  const p = vs.normalizeParams({ env: 'nope', distance: 999, azimuth: -500, fx: 'x' });
  assert.equal(p.env, vs.DEFAULTS.env);
  assert.equal(p.distance, 40);
  assert.equal(p.azimuth, -140); // wraps around the circle
  assert.equal(p.fx, 'none');
});

test('IR is cached, stereo, unit energy, and decays', () => {
  const f = vs.ensureIR({ env: 'corridor' });
  assert.ok(fs.existsSync(f));
  assert.equal(vs.ensureIR({ env: 'corridor' }), f);
  assert.equal(vs.ensureIR({ env: 'dry' }), null);
  const ir = vs.synthIR({ rt60: 1.5, size: 20, bright: 0.6, predelayMs: 10 });
  const e = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += ir.left[i] ** 2; return s; };
  const n = ir.left.length;
  assert.ok(Math.abs(e(0, n) - 1) < 1e-3);
  assert.ok(e(0, n / 4) > 10 * e(n / 2, n), 'energy should decay');
});

test('every environment and fx renders', async () => {
  for (const env of Object.keys(vs.ENVIRONMENTS)) {
    const r = await vs.renderVoiceSpace({ input: voice, output: path.join(tmp, `${env}.wav`), params: { env } });
    assert.ok(r.ok, `${env}: ${r.error}`);
  }
  for (const fx of Object.keys(vs.VOICE_FX)) {
    const r = await vs.renderVoiceSpace({ input: voice, output: path.join(tmp, `fx_${fx}.wav`), params: { env: 'dry', fx } });
    assert.ok(r.ok, `${fx}: ${r.error}`);
  }
});

test('direction pans toward the speaker side', async () => {
  const L = path.join(tmp, 'left.wav'), R = path.join(tmp, 'right.wav');
  await vs.renderVoiceSpace({ input: voice, output: L, params: { env: 'dry', azimuth: -80 } });
  await vs.renderVoiceSpace({ input: voice, output: R, params: { env: 'dry', azimuth: 80 } });
  assert.ok(meanDb(L, 0) > meanDb(L, 1) + 6);
  assert.ok(meanDb(R, 1) > meanDb(R, 0) + 6);
});

test('distance makes the voice quieter, occlusion quieter still', async () => {
  const near = path.join(tmp, 'near.wav'), far = path.join(tmp, 'far.wav'), occ = path.join(tmp, 'occ.wav');
  await vs.renderVoiceSpace({ input: voice, output: near, params: { env: 'dry', distance: 1 } });
  await vs.renderVoiceSpace({ input: voice, output: far, params: { env: 'dry', distance: 10 } });
  await vs.renderVoiceSpace({ input: voice, output: occ, params: { env: 'dry', distance: 10, occlusion: 1 } });
  assert.ok(meanDb(near, 0) > meanDb(far, 0) + 8);
  assert.ok(meanDb(far, 0) > meanDb(occ, 0) + 6);
});

test('timeline export uses Voice Space for a clip', () => {
  const out = path.join(tmp, 'tl.mp4');
  const clips = [
    { id: 'v1', kind: 'image', track: 'V1', path: path.join(__dirname, '..', 'assets', 'icon.png'), start: 0, dur: 2, srcIn: 0 },
    { id: 'a1', kind: 'audio', track: 'A1', path: voice, start: 0, dur: 2, srcIn: 0, voiceSpace: { enabled: true, env: 'cave', distance: 4, azimuth: 30 } },
  ];
  if (!fs.existsSync(clips[0].path)) clips[0] = { id: 'v1', kind: 'video', track: 'V1', path: makeVideo(), start: 0, dur: 2, srcIn: 0, hasAudio: false };
  const built = buildRenderArgs({ clips, resolution: '640x360', width: 640, height: 360, fps: 24, quality: 'draft', output: out, encoder: 'libx264' });
  assert.ok(!built.error, built.error);
  const graph = built.args[built.args.indexOf('-filter_complex') + 1];
  assert.match(graph, /afir=/);
  assert.match(graph, /join=inputs=2:channel_layout=stereo/);
  execFileSync('ffmpeg', built.args.filter((a) => a !== '-progress' && a !== 'pipe:1'), { stdio: 'ignore' });
  assert.ok(fs.statSync(out).size > 1000);
});

function makeVideo() {
  const f = path.join(tmp, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:d=2:r=24', '-pix_fmt', 'yuv420p', f]);
  return f;
}

const energy = (file) => {
  const r = spawnSync('ffmpeg', ['-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
  const s = r.stderr.toString();
  const last = (re) => { const m = [...s.matchAll(re)]; return Number(m[m.length - 1][1]); };
  const mean = last(/mean_volume: (-?[\d.]+)/g);
  const n = last(/n_samples: (\d+)/g);
  return Math.pow(10, mean / 10) * n;
};

test('rooms keep the voice in front of the reverb (direct >= reverb at 3 m)', async () => {
  const src = path.join(tmp, 'drr_noise.wav');
  // short noise bursts (speech-like on/off) so direct and reverb energies add
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=3:c=pink:r=48000:a=0.3', '-af', "volume='if(lt(mod(t,0.5),0.25),1,0)':eval=frame", src]);
  for (const env of ['tavern', 'corridor', 'cave', 'throne_hall', 'cathedral', 'heaven']) {
    const full = path.join(tmp, `drr_${env}.wav`), dry = path.join(tmp, `drr_${env}_dry.wav`);
    await vs.renderVoiceSpace({ input: src, output: full, params: { env, distance: 3, micClean: false } });
    await vs.renderVoiceSpace({ input: src, output: dry, params: { env: 'dry', distance: 3, micClean: false } });
    const F = energy(full), D = energy(dry);
    const drr = 10 * Math.log10(D / Math.max(1e-9, F - D));
    assert.ok(drr > 3, `${env}: direct-to-reverb ${drr.toFixed(1)} dB`);
  }
});

test('azimuth covers the full circle; behind is duller than front', async () => {
  assert.equal(vs.normalizeParams({ azimuth: 270 }).azimuth, -90);
  assert.equal(vs.normalizeParams({ azimuth: 180 }).azimuth, 180);
  const F = path.join(tmp, 'front.wav'), B = path.join(tmp, 'behind.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=2:c=pink:r=48000:a=0.3', path.join(tmp, 'noise.wav')]);
  await vs.renderVoiceSpace({ input: path.join(tmp, 'noise.wav'), output: F, params: { env: 'dry', azimuth: 0, micClean: false } });
  await vs.renderVoiceSpace({ input: path.join(tmp, 'noise.wav'), output: B, params: { env: 'dry', azimuth: 180, micClean: false } });
  const hi = (f) => { const r = spawnSync('ffmpeg', ['-nostats', '-i', f, '-af', 'highpass=f=5000,volumedetect', '-f', 'null', '-']); return Number(/mean_volume: (-?[\d.]+)/.exec(r.stderr.toString())[1]); };
  assert.ok(hi(F) > hi(B) + 2, 'behind should lose treble');
});

test('built-in presets exist and render', async () => {
  for (const id of ['telephone', 'forest', 'office_door']) {
    assert.ok(vs.PRESETS[id]);
    const r = await vs.renderVoiceSpace({ input: voice, output: path.join(tmp, `preset_${id}.wav`), params: vs.PRESETS[id].params });
    assert.ok(r.ok, r.error);
  }
});
