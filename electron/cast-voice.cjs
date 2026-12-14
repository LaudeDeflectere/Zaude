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

// Zero-shot Qwen3-TTS voice conversion from any local character reference .wav + source audio clip.
async function qwenCloneConvert({
  refAudioPath,
  sourceAudioPath = '',
  text = '',
  characterName = 'Character',
  language = '',
  pitchShift = 0,
  takes = 2,
  seed = 1,
  outDir,
} = {}) {
  if (!refAudioPath || !fs.existsSync(refAudioPath)) {
    return { ok: false, error: 'Character reference .wav file is missing.' };
  }
  const hasText = Boolean(String(text || '').trim());
  const hasSrc = Boolean(sourceAudioPath && fs.existsSync(sourceAudioPath));
  if (!hasText && !hasSrc) {
    return { ok: false, error: 'Provide either a source audio clip or a transcript.' };
  }
  const payload = {
    ref_audio_b64: fs.readFileSync(refAudioPath).toString('base64'),
    source_audio_b64: hasSrc ? fs.readFileSync(sourceAudioPath).toString('base64') : null,
    text: String(text || '').trim(),
    character_name: String(characterName || 'Character').trim(),
    language: String(language || '').trim(),
    pitch_shift: Number(pitchShift) || 0,
    takes: Math.max(1, Math.min(3, Number(takes) || 2)),
    seed: Number(seed) || 1,
  };
  const res = await call('POST', '/qwen/clone_convert', payload, 600000);
  if (!res || !res.ok || !res.best) return res || { ok: false, error: 'Qwen3-TTS voice conversion failed.' };

  const slug = String(characterName || 'voice').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'voice';
  const dir = outDir || path.join(os.homedir(), 'Videos', 'Zaude', 'voice-lines', 'qwen_custom');
  const dst = path.join(dir, `${slug}_qwen_${Date.now().toString(36)}.wav`);
  await download(res.best, dst);
  const bestMeta = Array.isArray(res.takes) ? res.takes.find((t) => t.file === res.best) : null;
  return {
    ok: true,
    path: dst,
    name: `${characterName} (Qwen3).wav`,
    text: res.text || payload.text,
    language: res.language || '',
    dur: bestMeta && Number.isFinite(Number(bestMeta.dur)) ? Number(bestMeta.dur) : null,
    seconds: res.seconds,
  };
}

module.exports = { baseUrl, health, listVoices, voiceLine, download, qwenCast, qwenSpeak, qwenCloneConvert };
