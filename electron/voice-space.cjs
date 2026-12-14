// Voice Space: place a dry studio voice recording into a scene.
//
// Pipeline per clip (all local FFmpeg, no GPU):
//   mic cleanup (condenser @ ~15 cm: rumble cut, proximity-effect de-boom, de-ess, gentle compression)
//   -> optional voice FX (phone, radio, helmet, megaphone, inner voice)
//   -> DIRECT path: distance loss + air absorption, facing (speaker turned away = duller), occlusion,
//                   direction (equal-power pan + interaural time delay + head shadow on the far ear)
//   -> ROOM path:   convolution with a procedurally generated stereo impulse response
//                   (pre-delay, early reflections from the room size, frequency-dependent decay)
//   -> mix + limiter.
// The impulse responses are generated in JS (deterministic, cached as WAV), so every parameter
// can change without shipping IR files.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const SR = 48000;

// rt60 = decay (s), size = metres (rough longest dimension), bright = 0 dark .. 1 bright surfaces,
// wet = room level at 1 m, er = early-reflection pattern scale, predelay ms
const ENVIRONMENTS = {
  dry: { label: 'Dry (no room)', icon: '🎙️', rt60: 0, size: 0, bright: 0.5, wet: 0, predelay: 0 },
  studio: { label: 'Studio / Voice Booth', icon: '🎧', rt60: 0.18, size: 2.5, bright: 0.45, wet: 0.08, predelay: 2 },
  small_room: { label: 'Small Room / Bedroom', icon: '🛏️', rt60: 0.3, size: 4, bright: 0.45, wet: 0.12, predelay: 4 },
  office: { label: 'Office', icon: '🖨️', rt60: 0.5, size: 7, bright: 0.55, wet: 0.18, predelay: 6 },
  car: { label: 'Car Interior', icon: '🚗', rt60: 0.1, size: 1.8, bright: 0.3, wet: 0.14, predelay: 1 },
  tavern: { label: 'Tavern / Guild Hall (wood)', icon: '🍺', rt60: 0.7, size: 14, bright: 0.4, wet: 0.13, predelay: 10 },
  corridor: { label: 'Stone Dungeon Corridor', icon: '🏰', rt60: 1.2, size: 24, bright: 0.6, wet: 0.14, predelay: 14 },
  cave: { label: 'Cave', icon: '🪨', rt60: 1.6, size: 30, bright: 0.35, wet: 0.14, predelay: 22 },
  throne_hall: { label: 'Throne Hall / Castle', icon: '👑', rt60: 1.9, size: 40, bright: 0.5, wet: 0.13, predelay: 28 },
  cathedral: { label: 'Cathedral / Temple', icon: '⛪', rt60: 2.8, size: 60, bright: 0.5, wet: 0.14, predelay: 40 },
  heaven: { label: 'Heaven / Ethereal Void', icon: '☁️', rt60: 3.2, size: 80, bright: 0.7, wet: 0.15, predelay: 60 },
  town_street: { label: 'Town Street (outdoor)', icon: '🏘️', rt60: 0.45, size: 12, bright: 0.6, wet: 0.1, predelay: 18, sparse: true },
  forest: { label: 'Forest (outdoor)', icon: '🌲', rt60: 0.35, size: 25, bright: 0.25, wet: 0.07, predelay: 30, sparse: true },
  open_field: { label: 'Open Field (outdoor)', icon: '🌾', rt60: 0.08, size: 50, bright: 0.3, wet: 0.03, predelay: 45, sparse: true },
};

const VOICE_FX = {
  none: { label: 'None', chain: '' },
  phone: { label: 'Phone call', chain: 'highpass=f=320,lowpass=f=3300,acompressor=threshold=-24dB:ratio=6:attack=5:release=80:makeup=4,acrusher=bits=12:mix=0.25' },
  radio: { label: 'Walkie-talkie / Radio', chain: 'highpass=f=450,lowpass=f=2800,equalizer=f=1500:t=q:w=1:g=6,acompressor=threshold=-26dB:ratio=8:attack=3:release=60:makeup=5,asoftclip=type=tanh' },
  helmet: { label: 'Helmet / Mask', chain: 'lowpass=f=4200,equalizer=f=650:t=q:w=1.2:g=5,aecho=0.8:0.6:3|7:0.25|0.15' },
  megaphone: { label: 'Megaphone / PA', chain: 'highpass=f=600,lowpass=f=4500,equalizer=f=2000:t=q:w=0.8:g=8,asoftclip=type=atan:param=1.6' },
  inner_voice: { label: 'Inner voice / Thought', chain: 'lowpass=f=7000,equalizer=f=220:t=q:w=1:g=2,chorus=0.6:0.8:30:0.3:0.25:2' },
  monster: { label: 'Monster (pitch down)', chain: 'asetrate=48000*0.8,aresample=48000,atempo=1.25,equalizer=f=150:t=q:w=1:g=4' },
};

// Built-in presets (user-approved sounds). `params` replace the clip's position/room settings;
// mic cleanup settings are kept. Keep in sync with src/voice-space-presets.js.
const PRESETS = {
  telephone: { label: '📞 Telephone', params: { env: 'dry', fx: 'phone', distance: 1, azimuth: 0, facing: 0, occlusion: 0 } },
  forest: { label: '🌲 Forest', params: { env: 'forest', fx: 'none', distance: 6, azimuth: 70, facing: 0, occlusion: 0 } },
  office_door: { label: '🚪 Office (behind door)', params: { env: 'office', fx: 'none', distance: 3, azimuth: 0, facing: 0, occlusion: 0.9 } },
};

const DEFAULTS = {
  enabled: true,
  env: 'small_room',
  distance: 1.5,   // m from camera/listener
  azimuth: 0,      // deg, 0 = in front, -90 = hard left, +90 = hard right, +-180 = behind
  facing: 0,       // deg, 0 = speaking toward camera, 180 = turned away
  size: 1.0,       // room size multiplier (decay + reflection spacing)
  bright: null,    // 0..1 surface brightness override (null = environment default)
  reverbDb: 0,     // room level trim
  width: 0.8,      // stereo width of the room 0..1
  occlusion: 0,    // 0 = clear line of sight, 1 = behind a closed door/wall
  micClean: true,  // condenser @ 15 cm cleanup
  micDistanceCm: 15,
  fx: 'none',
  gainDb: 0,
};

const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// wrap any angle into -180..180 (180 stays 180)
const wrapDeg = (v) => { const n = Number(v); if (!Number.isFinite(n)) return 0; if (n >= -180 && n <= 180) return n; return ((((n + 180) % 360) + 360) % 360) - 180; };

function normalizeParams(p = {}) {
  const q = { ...DEFAULTS, ...(p || {}) };
  return {
    enabled: q.enabled !== false,
    env: ENVIRONMENTS[q.env] ? q.env : DEFAULTS.env,
    distance: clamp(q.distance, 0.2, 40, 1.5),
    azimuth: wrapDeg(q.azimuth),
    facing: clamp(q.facing, 0, 180, 0),
    size: clamp(q.size, 0.4, 2.5, 1),
    bright: q.bright == null || q.bright === '' ? null : clamp(q.bright, 0, 1, 0.5),
    reverbDb: clamp(q.reverbDb, -24, 12, 0),
    width: clamp(q.width, 0, 1, 0.8),
    occlusion: clamp(q.occlusion, 0, 1, 0),
    micClean: q.micClean !== false,
    micDistanceCm: clamp(q.micDistanceCm, 3, 100, 15),
    fx: VOICE_FX[q.fx] ? q.fx : 'none',
    gainDb: clamp(q.gainDb, -24, 24, 0),
  };
}

// ---------------------------------------------------------------- impulse response
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Returns { left: Float32Array, right: Float32Array } normalised to unit energy per channel.
function synthIR({ rt60, size, bright, predelayMs, width = 0.8, sparse = false, seed = 7 }) {
  const len = Math.max(0.12, Math.min(8, rt60 * 1.25 + predelayMs / 1000 + 0.05));
  const n = Math.round(len * SR);
  const rnd = mulberry32(seed);
  const out = [new Float32Array(n), new Float32Array(n)];
  const pre = Math.round((predelayMs / 1000) * SR);
  // Early reflections: first-order image sources of a box ~size long, size/2.5 wide, 3-6 m high.
  const L = Math.max(1.2, size), W = Math.max(1, size / 2.5), H = Math.min(6, Math.max(2.2, size / 6));
  const paths = [L, W, H, L * 1.4, W * 1.7, Math.hypot(L, W), Math.hypot(W, H), L * 2];
  const erEnd = pre + Math.round((Math.max(...paths) / 343) * SR);
  paths.forEach((d, i) => {
    const t = pre + Math.round((d / 343) * SR * (0.55 + rnd() * 0.25));
    if (t >= n) return;
    const g = (sparse ? 0.45 : 0.75) / (1 + d / 6) * (0.7 + rnd() * 0.3);
    const pan = (rnd() * 2 - 1) * width;               // reflections arrive from both sides
    const gl = g * Math.sqrt(0.5 * (1 - pan)), gr = g * Math.sqrt(0.5 * (1 + pan));
    const sign = rnd() < 0.5 ? -1 : 1;
    out[0][t] += sign * gl;
    out[1][Math.min(n - 1, t + Math.round(rnd() * 0.0006 * SR))] += sign * gr;
  });
  if (rt60 > 0.02) {
    // Late tail: decorrelated noise per channel, low band decays slower than high band (damping).
    const kLow = 6.91 / rt60;
    const kHigh = 6.91 / Math.max(0.05, rt60 * (0.35 + 0.6 * bright));
    const lpCoef = Math.exp(-2 * Math.PI * 1500 / SR);   // split at ~1.5 kHz
    const onset = Math.max(pre, Math.round(erEnd * 0.6));
    const ramp = Math.round(0.02 * SR);
    for (let ch = 0; ch < 2; ch++) {
      let lp = 0;
      const shared = mulberry32(seed * 31 + 11);           // common component -> controls stereo width
      const own = mulberry32(seed * 97 + ch * 1013 + 5);
      for (let i = onset; i < n; i++) {
        const t = (i - pre) / SR;
        const x = width * (own() * 2 - 1) + (1 - width) * (shared() * 2 - 1);
        lp = (1 - lpCoef) * x + lpCoef * lp;
        const hi = x - lp;
        let v = lp * Math.exp(-kLow * t) + hi * Math.exp(-kHigh * t);
        if (sparse) v *= rnd() < 0.08 ? 3 : 0.25;          // outdoors: scattered distant reflections, no dense tail
        if (i - onset < ramp) v *= (i - onset) / ramp;
        out[ch][i] += v * 0.35;
      }
    }
  }
  for (const ch of out) {
    let e = 0;
    for (let i = 0; i < n; i++) e += ch[i] * ch[i];
    const s = e > 0 ? 1 / Math.sqrt(e) : 1;
    for (let i = 0; i < n; i++) ch[i] *= s;
  }
  return { left: out[0], right: out[1] };
}

function writeWavStereoFloat(file, left, right) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 8);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 8, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(3, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 8, 28); buf.writeUInt16LE(8, 32); buf.writeUInt16LE(32, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) { buf.writeFloatLE(left[i], 44 + i * 8); buf.writeFloatLE(right[i], 48 + i * 8); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

function irCacheDir() {
  return process.env.ZAUDE_IR_CACHE || path.join(os.tmpdir(), 'zaude-voice-space-irs');
}

// Generates (or reuses) the IR WAV for these params. Returns null for a dry environment.
function ensureIR(params) {
  const p = normalizeParams(params);
  const env = ENVIRONMENTS[p.env];
  if (!env.rt60 || env.wet <= 0) return null;
  const spec = {
    rt60: +(env.rt60 * p.size).toFixed(3),
    size: +(env.size * p.size).toFixed(2),
    bright: +(p.bright == null ? env.bright : p.bright).toFixed(2),
    predelayMs: Math.round(env.predelay * Math.sqrt(p.size)),
    width: +p.width.toFixed(2),
    sparse: Boolean(env.sparse),
    v: 2,
  };
  const key = crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
  const file = path.join(irCacheDir(), `vs_${p.env}_${key}.wav`);
  if (!fs.existsSync(file)) {
    const ir = synthIR({ ...spec, seed: parseInt(key.slice(0, 8), 16) });
    writeWavStereoFloat(file, ir.left, ir.right);
  }
  return file;
}

// ---------------------------------------------------------------- filter graph
const r3 = (n) => Number(Number(n).toFixed(4));
const db = (g) => Math.pow(10, g / 20);

function micCleanChain(p) {
  if (!p.micClean) return '';
  // Proximity effect grows as the mic gets closer: more low-mid cut below ~20 cm.
  const boom = p.micDistanceCm < 25 ? -(2 + (25 - p.micDistanceCm) * 0.15) : -1;
  return [
    'highpass=f=75:p=2',
    `equalizer=f=170:t=q:w=0.9:g=${r3(boom)}`,
    'equalizer=f=4200:t=q:w=1.4:g=-1.2',
    'deesser=i=0.35:m=0.5:f=0.5',
    'acompressor=threshold=-21dB:ratio=2.2:attack=8:release=140:makeup=1.6',
  ].join(',');
}

// Build the filter_complex fragment. inputLabel: mono or stereo voice; irInputLabel: the IR input
// (omit when ensureIR returned null). Produces a stereo 48 kHz signal at outputLabel.
function buildVoiceSpaceGraph({ params, inputLabel = '[0:a]', irInputLabel = '[1:a]', outputLabel = '[aout]', tag = 'vs', tailSec = null }) {
  const p = normalizeParams(params);
  const env = ENVIRONMENTS[p.env];
  const hasRoom = env.rt60 > 0 && env.wet > 0;
  const T = (s) => `[${tag}_${s}]`;
  const g = [];
  const pre = [
    'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=mono',
    micCleanChain(p), VOICE_FX[p.fx].chain,
  ].filter(Boolean).join(',');
  const tail = tailSec != null ? tailSec : (hasRoom ? Math.min(8, env.rt60 * p.size * 1.2 + 0.2) : 0);
  g.push(`${inputLabel}${pre}${tail > 0 ? `,apad=pad_dur=${r3(tail)}` : ''},asplit=2${T('d')}${T('w')}`);

  // ---- direct path
  const d = p.distance;
  // film-mix distance law (-14 dB/decade instead of physical -20) so far voices stay usable
  const distDb = Math.max(-24, Math.min(6, -14 * Math.log10(d / 1.0)));
  const air = Math.max(2500, Math.min(20000, 20000 / (1 + 0.06 * Math.max(0, d - 1))));
  const face = p.facing / 180;                       // 0 toward .. 1 away
  const occl = p.occlusion;
  const direct = [
    `volume=${r3(db(distDb - face * 5 - occl * 12))}`,
    air < 19000 ? `lowpass=f=${Math.round(air)}` : '',
    face > 0.02 ? `treble=g=${r3(-face * 10)}:f=2500` : '',
    face > 0.02 ? `equalizer=f=1800:t=q:w=1.2:g=${r3(-face * 3)}` : '',
    occl > 0.02 ? `lowpass=f=${Math.round(9000 - occl * 8200)},equalizer=f=250:t=q:w=1:g=${r3(occl * 3)}` : '',
  ].filter(Boolean).join(',');
  // direction (full circle, 0 = in front, +-180 = behind): equal-power pan on the lateral
  // component + ITD + head shadow on the far ear; sources behind get a pinna-style treble dip.
  const az = (p.azimuth * Math.PI) / 180;
  const lat = Math.sin(az);
  const behind = Math.max(0, -Math.cos(az));
  const th = (Math.asin(lat) + Math.PI / 2) / 2;      // 0..pi/2
  const gl = Math.cos(th), gr = Math.sin(th);
  const itdSamples = Math.round(Math.abs(lat) * 0.00066 * SR);
  const shadow = r3(-6 * Math.abs(lat));
  const farIsLeft = lat > 0.01, farIsRight = lat < -0.01;
  const back = behind > 0.05 ? `treble=g=${r3(-5 * behind)}:f=4000,equalizer=f=2500:t=q:w=1:g=${r3(-2.5 * behind)}` : '';
  const earL = [`volume=${r3(gl * Math.SQRT2)}`, back, farIsLeft && itdSamples ? `adelay=${itdSamples}S` : '', farIsLeft && shadow < -0.2 ? `treble=g=${shadow}:f=3000` : ''].filter(Boolean).join(',');
  const earR = [`volume=${r3(gr * Math.SQRT2)}`, back, farIsRight && itdSamples ? `adelay=${itdSamples}S` : '', farIsRight && shadow < -0.2 ? `treble=g=${shadow}:f=3000` : ''].filter(Boolean).join(',');

  g.push(`${T('d')}${direct || 'anull'},asplit=2${T('dl')}${T('dr')}`);
  g.push(`${T('dl')}${earL}${T('el')}`);
  g.push(`${T('dr')}${earR}${T('er')}`);
  g.push(`${T('el')}${T('er')}join=inputs=2:channel_layout=stereo${T('direct')}`);

  if (hasRoom) {
    // room level is roughly distance-independent; turned-away / occluded speakers sound more "roomy"
    const wet = env.wet * db(p.reverbDb) * (1 + face * 0.15) * (1 - occl * 0.4) * (d < 0.6 ? 0.7 : 1);
    g.push(`${T('w')}pan=stereo|c0=c0|c1=c0${T('ws')}`);
    g.push(`${irInputLabel}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${T('ir')}`);
    g.push(`${T('ws')}${T('ir')}afir=irnorm=-1:irgain=1,` +
      `highpass=f=110,volume=${r3(wet)}${occl > 0.02 ? `,lowpass=f=${Math.round(9000 - occl * 6000)}` : ''}${T('room')}`);
    g.push(`${T('direct')}${T('room')}amix=inputs=2:duration=longest:normalize=0,volume=${r3(db(p.gainDb))},alimiter=limit=0.95:level=disabled${outputLabel}`);
  } else {
    g.push(`${T('w')}anullsink`);
    g.push(`${T('direct')}volume=${r3(db(p.gainDb))},alimiter=limit=0.95:level=disabled${outputLabel}`);
  }
  return g.join(';');
}

// Render a file (or part of it) through Voice Space -> WAV. Used for Inspector preview and CLI.
function renderVoiceSpace({ input, output, params, startSec = 0, durationSec = null, ffmpeg = 'ffmpeg' }) {
  const p = normalizeParams(params);
  const ir = ensureIR(p);
  const args = ['-hide_banner', '-v', 'error', '-y'];
  if (startSec > 0) args.push('-ss', String(r3(startSec)));
  if (durationSec) args.push('-t', String(r3(durationSec)));
  args.push('-i', input);
  if (ir) args.push('-i', ir);
  const graph = buildVoiceSpaceGraph({ params: p, inputLabel: '[0:a]', irInputLabel: '[1:a]', outputLabel: '[out]', tag: 'vs' });
  args.push('-filter_complex', graph, '-map', '[out]', '-ar', '48000', '-c:a', 'pcm_s16le', output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => {
      if (err) return resolve({ ok: false, error: String(stderr || err.message).trim().slice(-600), graph });
      resolve({ ok: true, path: output, params: p, ir });
    });
  });
}

function listEnvironments() {
  return Object.entries(ENVIRONMENTS).map(([id, e]) => ({ id, label: e.label, icon: e.icon, rt60: e.rt60, outdoor: Boolean(e.sparse) }));
}
function listVoiceFx() {
  return Object.entries(VOICE_FX).map(([id, f]) => ({ id, label: f.label }));
}

module.exports = {
  ENVIRONMENTS, VOICE_FX, DEFAULTS, PRESETS, normalizeParams, synthIR, ensureIR,
  buildVoiceSpaceGraph, renderVoiceSpace, listEnvironments, listVoiceFx,
};
