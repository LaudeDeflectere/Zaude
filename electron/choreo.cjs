// Choreo Edit: runs the song and clip analysis, labels shots with a local vision model when one is
// installed (Ollama), and hands everything to the planner. Results are cached per file.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const music = require('./music.cjs');
const { planChoreo } = require('./choreo-plan.cjs');

const VERSION = 4; // raise when an analysis changes, so old cache files are ignored
const OLLAMA = 'http://127.0.0.1:11434';
const MAX_CLIPS = 80;
const CATEGORIES = ['fight', 'run', 'walk', 'closeup', 'crowd', 'scenery', 'dialogue'];

function cacheFile(dir, kind, filePath, extra = '') {
  const st = fs.statSync(filePath);
  const key = crypto.createHash('sha1').update([VERSION, kind, filePath, st.size, st.mtimeMs, extra].join('|')).digest('hex');
  return path.join(dir, `${kind}-${key}.json`);
}

function readCache(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch { /* the cache is only an optimisation */ }
}

const parseLine = (line) => { try { return JSON.parse(line); } catch { return null; } };

async function analyzeMusic(filePath, { python, cacheDir }) {
  const file = cacheFile(cacheDir, 'music', filePath);
  const hit = readCache(file);
  if (hit) return hit;
  const res = await music.run(python, [music.scriptPath('choreo-music.py'), filePath], { timeout: 300000, maxOutput: 20_000_000 });
  if (!res.ok) return { ok: false, error: `Song analysis failed: ${res.error}` };
  const data = parseLine(res.stdout.trim().split(/\r?\n/).at(-1));
  if (!data) return { ok: false, error: 'Song analysis returned an invalid answer.' };
  if (data.ok) writeCache(file, data);
  return data;
}

async function analyzeClips(paths, { python, cacheDir, onProgress = () => {} }) {
  const results = new Map();
  const todo = [];
  for (const p of paths) {
    const hit = readCache(cacheFile(cacheDir, 'clip', p));
    if (hit) results.set(p, hit); else todo.push(p);
  }
  let done = results.size;
  const queue = [...todo];
  const worker = async () => {
    while (queue.length) {
      const p = queue.shift();
      const res = await music.run(python, [music.scriptPath('choreo-clips.py'), p], { timeout: 300000, maxOutput: 20_000_000 });
      const data = res.ok ? parseLine(res.stdout.trim()) : null;
      if (data && data.ok) writeCache(cacheFile(cacheDir, 'clip', p), data);
      results.set(p, data || { ok: false, path: p, error: res.error || 'Invalid answer.' });
      done += 1;
      onProgress({ stage: 'clips', done, total: paths.length });
    }
  };
  const workers = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 3)));
  await Promise.all(Array.from({ length: workers }, worker));
  return paths.map((p) => results.get(p));
}

// Smallest installed Ollama model that can see images, or null.
async function visionModel(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const list = ((await res.json()).models || []).filter((m) => (m.capabilities || []).includes('vision')
      || /vl|llava|vision|moondream|minicpm|gemma3/i.test(m.name));
    return list.sort((a, b) => (a.size || 0) - (b.size || 0))[0]?.name || null;
  } catch { return null; }
}

function filmstrip(clip, shot) {
  const span = (shot.to - shot.from) / clip.fps;
  return jpeg(['-ss', (shot.from / clip.fps).toFixed(3), '-t', span.toFixed(3), '-i', clip.path, '-vf', `fps=${(6 / span).toFixed(4)},scale=320:-2,tile=3x2`]);
}

function jpeg(input, ffmpeg = 'ffmpeg') {
  return new Promise((resolve) => {
    const chunks = [];
    let child;
    try {
      child = spawn(ffmpeg, ['-v', 'error', ...input, '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { windowsHide: true });
    } catch { return resolve(null); }
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(chunks.length ? Buffer.concat(chunks) : null));
  });
}

const LABEL_PROMPT = 'These are 6 frames in time order (left to right, top to bottom) from one video shot. Reply with JSON only: '
  + `{"category": one of ${CATEGORIES.map((c) => `"${c}"`).join(', ')}, "emotion": "one word", "energy": 0-10 how violent or fast the movement is, `
  + '"eerie": 0-10 how uneasy, lonely or unresolved it feels, "face": true if a face fills much of the frame, '
  + '"text": true if title text or a logo is written on the picture, "summary": "at most 10 words"}';

function cleanLabel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(10, Number(v))) : null);
  return {
    category: CATEGORIES.includes(raw.category) ? raw.category : null,
    emotion: String(raw.emotion || '').slice(0, 24),
    energy: num(raw.energy),
    eerie: num(raw.eerie),
    face: raw.face === true,
    text: raw.text === true,
    summary: String(raw.summary || '').slice(0, 120),
  };
}

async function labelShot(clip, shot, model, cacheDir, fetchImpl = fetch) {
  const file = cacheFile(cacheDir, 'label', clip.path, `${shot.from}-${shot.to}|${model}`);
  const hit = readCache(file);
  if (hit) return hit;
  const jpg = await filmstrip(clip, shot);
  if (!jpg) return null;
  const res = await fetchImpl(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt: LABEL_PROMPT, images: [jpg.toString('base64')], stream: false, think: false, format: 'json', options: { num_predict: 200, temperature: 0 } }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) return null;
  const label = cleanLabel(parseLine((await res.json()).response));
  if (label) writeCache(file, label);
  return label;
}

// What a viewer reads from a single frame: how close we are, where the person looks, who it is.
const SIZES = ['wide', 'full', 'medium', 'close', 'extreme'];
const GAZES = ['camera', 'left', 'right', 'down', 'away', 'none'];
const HAIR = ['black', 'brown', 'blond', 'white', 'red', 'blue', 'green', 'pink', 'purple', 'unclear'];
const SEXES = ['male', 'female', 'unclear'];
const VIEW_STEP = 16; // frames between looks
const pickFrom = (list) => ({ type: 'string', enum: list });
const VIEW_SCHEMA = {
  type: 'object',
  properties: {
    size: pickFrom(SIZES), gaze: pickFrom(GAZES),
    people: { type: 'array', maxItems: 3, items: { type: 'object', properties: { hair: pickFrom(HAIR), sex: pickFrom(SEXES) }, required: ['hair', 'sex'] } },
  },
  required: ['size', 'gaze', 'people'],
};
const VIEW_PROMPT = `Describe this film frame. JSON only.
size = how big the main person is: "wide" tiny in a landscape, "full" whole body, "medium" waist up, "close" the face or head and shoulders fill the picture, "extreme" only eyes or part of a face.
gaze = where the main person's eyes point: "camera" both eyes look straight at the viewer, "left"/"right" towards that side of the picture, "down" head lowered or eyes hidden, "away" we see the back of the head, "none" nobody or too small to tell.
people = up to 3 clearly visible people, main person first.`;

function cleanView(raw, f) {
  if (!raw || !SIZES.includes(raw.size) || !GAZES.includes(raw.gaze)) return null;
  const people = (Array.isArray(raw.people) ? raw.people : []).filter((p) => p && HAIR.includes(p.hair) && p.hair !== 'unclear')
    .map((p) => `${p.hair === 'pink' ? 'red' : p.hair} ${p.sex}`);
  return { f, size: SIZES.indexOf(raw.size), gaze: raw.gaze, people: people.slice(0, 3) };
}

const viewFrames = (n) => {
  const count = Math.max(2, Math.round(n / VIEW_STEP) + 1);
  return Array.from({ length: count }, (_, i) => Math.round(2 + ((n - 5) * i) / (count - 1)));
};

async function viewClip(clip, model, cacheDir, fetchImpl = fetch) {
  const file = cacheFile(cacheDir, 'views', clip.path, model);
  const hit = readCache(file);
  if (hit) return hit;
  const views = [];
  for (const f of viewFrames(clip.frames)) {
    const jpg = await jpeg(['-ss', (f / clip.fps).toFixed(3), '-i', clip.path, '-vf', 'scale=512:-2']);
    if (!jpg) continue;
    const res = await fetchImpl(`${OLLAMA}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: VIEW_PROMPT, images: [jpg.toString('base64')], stream: false, think: false, format: VIEW_SCHEMA, options: { num_predict: 160, temperature: 0 } }),
      signal: AbortSignal.timeout(120000),
    });
    const view = res.ok ? cleanView(parseLine((await res.json()).response), f) : null;
    if (view) views.push(view);
  }
  if (views.length < 2) return null;
  writeCache(file, views);
  return views;
}

async function labelClips(clips, { cacheDir, onProgress = () => {}, fetchImpl = fetch }) {
  const model = await visionModel(fetchImpl);
  if (!model) return { model: null, labelled: 0 };
  const jobs = clips.filter((c) => c.ok).flatMap((c) => c.shots.map((s) => [c, s]));
  let labelled = 0;
  let failures = 0;
  for (const [i, [clip, shot]] of jobs.entries()) {
    try { shot.label = await labelShot(clip, shot, model, cacheDir, fetchImpl); } catch { shot.label = null; }
    if (shot.label) { labelled += 1; failures = 0; } else failures += 1;
    onProgress({ stage: 'labels', done: i + 1, total: jobs.length });
    if (failures >= 3) break; // the model is not usable here; motion analysis alone still works
  }
  const usable = clips.filter((c) => c.ok);
  let seen = 0;
  failures = 0;
  for (const [i, clip] of usable.entries()) {
    if (failures >= 2) break;
    try { clip.views = await viewClip(clip, model, cacheDir, fetchImpl); } catch { clip.views = null; }
    if (clip.views) { seen += 1; failures = 0; } else failures += 1;
    onProgress({ stage: 'views', done: i + 1, total: usable.length });
  }
  return { model, labelled, seen };
}

async function build({ musicPath, clipPaths, duration, start, lead, delayMs, useAi = true }, { python, cacheDir, onProgress = () => {} }) {
  const files = [...new Set(clipPaths || [])];
  if (!musicPath || !fs.existsSync(musicPath)) return { ok: false, error: 'Choose a song first.' };
  const present = files.filter((p) => fs.existsSync(p)).slice(0, MAX_CLIPS);
  if (!present.length) return { ok: false, error: 'Choose some video clips first.' };
  onProgress({ stage: 'music', done: 0, total: 1 });
  const song = await analyzeMusic(musicPath, { python, cacheDir });
  if (!song.ok) return song;
  const clips = await analyzeClips(present, { python, cacheDir, onProgress });
  const ai = useAi ? await labelClips(clips, { cacheDir, onProgress }) : { model: null, labelled: 0 };
  const plan = planChoreo({ music: song, clips, duration, start, lead, delay: delayMs == null ? undefined : Number(delayMs) / 1000 });
  if (!plan.ok) return plan;
  const rate = song.path.rate;
  const cut = (v) => v.slice(Math.floor(plan.from * rate), Math.ceil((plan.from + plan.duration) * rate));
  const info = new Map(clips.filter((c) => c.ok).map((c) => [c.path, c]));
  return {
    ...plan,
    musicPath,
    musicDuration: song.duration,
    segments: plan.segments.map((s) => ({ ...s, srcDur: info.get(s.path).frames / info.get(s.path).fps })),
    beats: song.beats.filter((b) => b >= plan.from && b < plan.from + plan.duration).map((b) => b - plan.from),
    path: { rate, x: cut(song.path.x), y: cut(song.path.y), z: cut(song.path.z), astray: cut(song.path.astray) },
    ai,
    skipped: clips.filter((c) => !c.ok).map((c) => ({ path: c.path, error: c.error }))
      .concat(files.length > present.length ? [{ path: '', error: `${files.length - present.length} missing or over the ${MAX_CLIPS} clip limit` }] : []),
  };
}

module.exports = { build, analyzeMusic, analyzeClips, labelClips, visionModel, cleanLabel, cleanView };
