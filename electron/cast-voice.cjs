// Cloned cast voices for Zaude: client for the Zaude Voice Server on Tranklena (RTX 3090).
// Server: E:\AI-Workspace\zaude-voice\server.py (Qwen3-TTS Base x-vector voice blends + DSP colour,
// ASR-verified takes). Voices live in the server's cast_clone.yaml: each character has variants
// A/B/C = weighted mixes of reference clips (refs/*.mp3) + pitch/formant/EQ. Nothing is trained.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DEFAULT_URL = 'http://100.73.136.36:8796';
const baseUrl = () => String(process.env.ZAUDE_VOICE_URL || DEFAULT_URL).replace(/\/$/, '');

async function call(method, route, body, timeoutMs = 600000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl() + route, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (!res.ok) return { ok: false, status: res.status, error: (data && data.detail) || text.slice(0, 600) };
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: `Voice server ${baseUrl()} unreachable: ${err.message}` };
  } finally {
    clearTimeout(t);
  }
}

async function download(remotePath, localPath) {
  const res = await fetch(`${baseUrl()}/file?path=${encodeURIComponent(remotePath)}`);
  if (!res.ok) throw new Error(`download ${remotePath} -> ${res.status}`);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, Buffer.from(await res.arrayBuffer()));
  return localPath;
}

const health = () => call('GET', '/health', null, 15000);
const listVoices = () => call('GET', '/voices', null, 15000);

// Generate `takes` versions of one line in a character's voice variant and copy them locally.
async function voiceLine({ character, variant = 'A', text, takes = 3, seed = 1, outDir } = {}) {
  if (!character || !text) return { ok: false, error: 'character and text are required' };
  const res = await call('POST', '/line', { character, variant, text, takes, seed });
  if (!res.ok) return res;
  const dir = outDir || path.join(os.homedir(), 'Videos', 'Zaude', 'voice-lines', character, variant);
  const slug = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40).replace(/^_|_$/g, '');
  const local = [];
  for (let i = 0; i < res.takes.length; i += 1) {
    const tk = res.takes[i];
    const dst = path.join(dir, `${slug}_take${i + 1}.wav`);
    await download(tk.file, dst);
    local.push({ ...tk, local: dst });
  }
  const best = local.reduce((a, b) => (b.score > a.score ? b : a), local[0]);
  return { ok: true, character, variant, text, mix: res.mix, transform: res.transform, takes: local, best: best && best.local, seconds: res.seconds };
}

// Qwen3 cast (the Episode 1 character voices). mode 'clone' = exact cast voice (no acting
// direction); mode 'emotion' = Qwen3 VoiceDesign from the character's voice description + delivery.
const qwenCast = () => call('GET', '/qwen/cast', null, 15000);

async function qwenSpeak({ character, text, mode = 'clone', delivery = '', takes = 3, seed = 1, outDir } = {}) {
  if (!character || !String(text || '').trim()) return { ok: false, error: 'Pick a character and type a line.' };
  const res = await call('POST', '/qwen/speak', {
    character, text: String(text).trim(), mode: mode === 'emotion' ? 'emotion' : 'clone',
    delivery: mode === 'emotion' ? String(delivery || '') : '', takes, seed,
  });
  if (!res.ok) return res;
  const dir = outDir || path.join(os.homedir(), 'Videos', 'Zaude', 'voice-lines', 'qwen', character);
  const slug = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32).replace(/^_|_$/g, '') || 'line';
  const stamp = Date.now().toString(36);
  const local = [];
  for (let i = 0; i < res.takes.length; i += 1) {
    const tk = res.takes[i];
    const dst = path.join(dir, `${slug}_${res.mode}_${stamp}_take${i + 1}.wav`);
    await download(tk.file, dst);
    local.push({ ...tk, local: dst, best: tk.file === res.best });
  }
  fs.writeFileSync(path.join(dir, `${slug}_${res.mode}_${stamp}.json`), JSON.stringify({ ...res, takes: local }, null, 1));
  const best = local.find((t) => t.best) || local[0];
  return { ok: true, character, name: res.name, mode: res.mode, text: res.text, instruct: res.instruct, takes: local, best: best && best.local, seconds: res.seconds };
}

module.exports = { baseUrl, health, listVoices, voiceLine, download, qwenCast, qwenSpeak };
