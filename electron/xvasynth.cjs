// xVASynth integration & Microphone Voice Cloning manager for Zaude.
// Supports xVASynth v2/v3 local HTTP server (default http://127.0.0.1:8008),
// scanning installed character voice models from xVASynth's models directory,
// voice profile conversion (Speech-to-Speech / VC), and saving mic-recorded
// voice clone profiles directly into Zaude's xVASynth character list.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const DEFAULT_SETTINGS = {
  serverUrl: 'http://127.0.0.1:8008',
  installDir: '',
  device: 'cuda', // cuda | cpu
  baseLang: 'en',
  pace: 1.0,
  pitch: 0.0,
  energy: 1.0,
  useSR: false,
  useCleanup: true,
  customCharacters: [], // [{ id, name, game, audioPath, createdAt, isClone: true }]
};

function settingsPath(configDir) {
  return path.join(configDir || path.join(os.homedir(), '.config', 'Zaude'), 'xvasynth-settings.json');
}

function detectInstallDirs() {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'share', 'Steam', 'steamapps', 'common', 'xVASynth'),
    path.join(home, '.steam', 'steam', 'steamapps', 'common', 'xVASynth'),
    path.join(home, 'Games', 'xVASynth'),
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\xVASynth',
    'D:\\SteamLibrary\\steamapps\\common\\xVASynth',
    'E:\\SteamLibrary\\steamapps\\common\\xVASynth',
    'F:\\SteamLibrary\\steamapps\\common\\xVASynth',
  ];
  return candidates.filter((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
}

function loadSettings(configDir) {
  const file = settingsPath(configDir);
  let saved = {};
  try {
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch { saved = {}; }
  const merged = {
    ...DEFAULT_SETTINGS,
    ...saved,
    customCharacters: Array.isArray(saved.customCharacters) ? saved.customCharacters : [],
  };
  if (!merged.installDir) {
    const found = detectInstallDirs();
    if (found.length) merged.installDir = found[0];
  }
  return merged;
}

function saveSettings(patch, configDir) {
  const cur = loadSettings(configDir);
  const next = {
    ...cur,
    ...(patch || {}),
    pace: Math.max(0.5, Math.min(2.0, Number((patch && patch.pace != null) ? patch.pace : cur.pace) || 1.0)),
    pitch: Math.max(-12, Math.min(12, Number((patch && patch.pitch != null) ? patch.pitch : cur.pitch) || 0.0)),
    energy: Math.max(0.2, Math.min(2.0, Number((patch && patch.energy != null) ? patch.energy : cur.energy) || 1.0)),
    useSR: Boolean((patch && patch.useSR != null) ? patch.useSR : cur.useSR),
    useCleanup: Boolean((patch && patch.useCleanup != null) ? patch.useCleanup : cur.useCleanup),
    customCharacters: Array.isArray(patch && patch.customCharacters) ? patch.customCharacters : cur.customCharacters,
  };
  const file = settingsPath(configDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function httpRequestJson(urlStr, method = 'GET', payload = null, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new Error(`Invalid URL: ${urlStr}`)); }
    const lib = u.protocol === 'https:' ? https : http;
    const body = payload != null ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
        }
        try { resolve(JSON.parse(text)); }
        catch { resolve({ ok: true, raw: text }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`xVASynth request timed out (${urlStr})`)));
    if (body) req.write(body);
    req.end();
  });
}

function scanDiskCharacters(installDir) {
  if (!installDir || !fs.existsSync(installDir)) return [];
  const roots = [
    path.join(installDir, 'resources', 'app', 'models'),
    path.join(installDir, 'models'),
    installDir,
  ].filter((p) => { try { return fs.existsSync(p) && fs.statSync(p).isDirectory(); } catch { return false; } });

  const seen = new Set();
  const chars = [];
  const modelsRoot = roots[0];
  if (!modelsRoot) return [];

  let gameDirs = [];
  try {
    gameDirs = fs.readdirSync(modelsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch { return []; }

  for (const gd of gameDirs) {
    const gPath = path.join(modelsRoot, gd.name);
    let files = [];
    try { files = fs.readdirSync(gPath); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const fullJson = path.join(gPath, f);
      try {
        const meta = JSON.parse(fs.readFileSync(fullJson, 'utf8'));
        const game = String(meta.game || gd.name);
        const gamesList = Array.isArray(meta.games) ? meta.games : [{ gameId: game, voiceId: meta.voiceId || f.replace(/\.json$/i, ''), voiceName: meta.voiceName || meta.name || f.replace(/\.json$/i, '') }];
        for (const entry of gamesList) {
          const voiceId = String(entry.voiceId || f.replace(/\.json$/i, ''));
          const voiceName = String(entry.voiceName || voiceId);
          const key = `${game}::${voiceId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          chars.push({
            id: key,
            voiceId,
            name: voiceName,
            game: String(entry.gameId || game),
            modelType: String(meta.modelType || 'xVAPitch'),
            modelPath: fullJson.replace(/\.json$/i, ''),
            source: 'disk',
            isClone: false,
          });
        }
      } catch { /* skip malformed json */ }
    }
  }
  return chars.sort((a, b) => a.name.localeCompare(b.name));
}

async function testConnection(serverUrl, { requestFn = httpRequestJson } = {}) {
  const base = String(serverUrl || DEFAULT_SETTINGS.serverUrl).replace(/\/+$/, '');
  try {
    await requestFn(`${base}/`, 'GET', null, 4000);
    return { ok: true, serverUrl: base, online: true };
  } catch (err) {
    // xVASynth returns 404/405 on '/' when running — any HTTP response means the server IS online!
    if (/HTTP \d{3}/.test(String(err.message || ''))) {
      return { ok: true, serverUrl: base, online: true };
    }
    return { ok: false, serverUrl: base, online: false, error: err.message || 'xVASynth server not reachable' };
  }
}

async function listCharacters(settings, { requestFn = httpRequestJson } = {}) {
  const cfg = settings || loadSettings();
  const diskChars = scanDiskCharacters(cfg.installDir);
  const customChars = (cfg.customCharacters || []).map((c) => ({
    ...c,
    source: 'mic-clone',
    isClone: true,
  }));

  let serverOnline = false;
  const serverChars = [];
  const base = String(cfg.serverUrl || '').replace(/\/+$/, '');
  if (base) {
    try {
      const data = await requestFn(`${base}/getAvailableVoices`, 'GET', null, 3500);
      serverOnline = true;
      if (data && typeof data === 'object') {
        for (const [game, list] of Object.entries(data)) {
          if (!Array.isArray(list)) continue;
          for (const v of list) {
            const voiceId = String(v.voiceId || v.id || v.name || '');
            if (!voiceId) continue;
            serverChars.push({
              id: `${game}::${voiceId}`,
              voiceId,
              name: String(v.voiceName || v.name || voiceId),
              game,
              modelType: String(v.modelType || 'xVAPitch'),
              modelPath: String(v.modelPath || ''),
              source: 'server',
              isClone: false,
            });
          }
        }
      }
    } catch (err) {
      if (/HTTP \d{3}/.test(String(err.message || ''))) serverOnline = true;
    }
  }

  const byId = new Map();
  for (const c of [...customChars, ...serverChars, ...diskChars]) {
    if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return {
    ok: true,
    serverOnline,
    installDir: cfg.installDir || '',
    characters: Array.from(byId.values()),
  };
}

function cloneVoiceFromMic({ name, game = 'Mic Clones', audioPath, outDir, configDir }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return { ok: false, error: 'Give your cloned voice profile a character name.' };
  if (!audioPath || !fs.existsSync(audioPath)) return { ok: false, error: 'Record or select a microphone audio clip first.' };

  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'voice';
  const clonesDir = path.join(outDir || path.join(os.homedir(), 'Videos', 'Zaude'), 'xvasynth_clones');
  fs.mkdirSync(clonesDir, { recursive: true });
  const normalizedWav = path.join(clonesDir, `${slug}_${Date.now().toString(36)}.wav`);

  // Trim leading/trailing silence and normalize to clean 22.05kHz mono WAV (xVASynth VC / voice clone ideal format)
  const ff = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', audioPath,
    '-af', 'highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11',
    '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', normalizedWav,
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const finalAudio = (ff.status === 0 && fs.existsSync(normalizedWav)) ? normalizedWav : audioPath;

  const cfg = loadSettings(configDir);
  const entry = {
    id: `clone::${slug}_${Date.now().toString(36)}`,
    voiceId: slug,
    name: cleanName,
    game: String(game || 'Mic Clones').trim(),
    modelType: 'MicClone',
    modelPath: finalAudio,
    audioPath: finalAudio,
    isClone: true,
    createdAt: new Date().toISOString(),
  };
  const next = saveSettings({
    customCharacters: [entry, ...(cfg.customCharacters || []).filter((c) => c.name.toLowerCase() !== cleanName.toLowerCase())],
  }, configDir);
  return { ok: true, character: entry, settings: next };
}

function createCustomVoice({ name, game = 'Custom RVC', audioPath, imagePath = '', pitchShift = 0, outDir, configDir }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return { ok: false, error: 'Enter a character name first.' };
  if (!audioPath || !fs.existsSync(audioPath)) return { ok: false, error: 'Pick a .wav voice file for this character.' };

  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'voice';
  const stamp = Date.now().toString(36);
  const clonesDir = path.join(outDir || path.join(os.homedir(), 'Videos', 'Zaude'), 'xvasynth_clones');
  fs.mkdirSync(clonesDir, { recursive: true });

  const normalizedWav = path.join(clonesDir, `${slug}_${stamp}.wav`);
  // Normalize to clean studio 48kHz mono 16-bit PCM WAV (ideal for RVC & voice cloning)
  const ff = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', audioPath,
    '-af', 'highpass=f=70,loudnorm=I=-16:TP=-1.5:LRA=11',
    '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', normalizedWav,
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  let finalAudio = (ff.status === 0 && fs.existsSync(normalizedWav)) ? normalizedWav : null;
  if (!finalAudio) {
    // Fallback copy if ffmpeg is unavailable
    const ext = path.extname(audioPath) || '.wav';
    const copied = path.join(clonesDir, `${slug}_${stamp}${ext}`);
    fs.copyFileSync(audioPath, copied);
    finalAudio = copied;
  }

  let finalImage = '';
  if (imagePath && fs.existsSync(imagePath)) {
    const imgExt = path.extname(imagePath).toLowerCase() || '.png';
    const destImg = path.join(clonesDir, `${slug}_${stamp}_face${imgExt}`);
    fs.copyFileSync(imagePath, destImg);
    finalImage = destImg;
  }

  const pitch = Math.max(-12, Math.min(12, Math.round(Number(pitchShift) || 0)));
  const cfg = loadSettings(configDir);
  const entry = {
    id: `rvc::${slug}_${stamp}`,
    voiceId: slug,
    name: cleanName,
    game: String(game || 'Custom RVC').trim(),
    modelType: 'RVCVoice',
    modelPath: finalAudio,
    audioPath: finalAudio,
    imagePath: finalImage || null,
    pitchShift: pitch,
    isClone: true,
    isRvc: true,
    createdAt: new Date().toISOString(),
  };
  const next = saveSettings({
    customCharacters: [entry, ...(cfg.customCharacters || []).filter((c) => c.name.toLowerCase() !== cleanName.toLowerCase())],
  }, configDir);
  return { ok: true, character: entry, settings: next };
}

function deleteClonedVoice(id, configDir) {
  const cfg = loadSettings(configDir);
  const next = saveSettings({
    customCharacters: (cfg.customCharacters || []).filter((c) => c.id !== id),
  }, configDir);
  return { ok: true, settings: next };
}

async function convertAudioProfile({
  audioPath,
  character,
  transcript = '',
  settings,
  outDir,
  requestFn = httpRequestJson,
} = {}) {
  if (!audioPath || !fs.existsSync(audioPath)) {
    return { ok: false, error: 'Source audio file not found.' };
  }
  if (!character || !character.name) {
    return { ok: false, error: 'Select an xVASynth character voice profile first.' };
  }
  const cfg = settings || loadSettings();
  const base = String(cfg.serverUrl || DEFAULT_SETTINGS.serverUrl).replace(/\/+$/, '');
  const targetDir = path.join(outDir || path.join(os.homedir(), 'Videos', 'Zaude'), 'xvasynth_out');
  fs.mkdirSync(targetDir, { recursive: true });
  const slug = String(character.voiceId || character.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) || 'voice';
  const outPath = path.join(targetDir, `xva_${slug}_${Date.now().toString(36)}.wav`);

  try {
    // Step 1: Load target character model in xVASynth server (when modelPath is present)
    if (character.modelPath && !character.isClone) {
      await requestFn(`${base}/loadModel`, 'POST', {
        outputs: null,
        version: '3.0',
        model: character.modelPath,
        modelType: character.modelType || 'xVAPitch',
        base_lang: cfg.baseLang || 'en',
        pluginsContext: '{}',
      }, 30000);
    }

    // Step 2: Synthesize / Voice-Convert using the recorded audio as Speech-to-Speech input
    const synthPayload = {
      pluginsContext: '{}',
      modelType: character.modelType || 'xVAPitch',
      sequence: String(transcript || '').trim() || ' ',
      pace: Number(cfg.pace) || 1.0,
      outfile: outPath,
      vocoder: 'n/a',
      base_lang: cfg.baseLang || 'en',
      base_emb: '[]',
      useSR: Boolean(cfg.useSR),
      useCleanup: Boolean(cfg.useCleanup),
      vc_audio_path: audioPath,
      ...(character.isClone && character.audioPath ? { speaker_ref_audio: character.audioPath } : {}),
    };
    await requestFn(`${base}/synthesize`, 'POST', synthPayload, 120000);

    if (!fs.existsSync(outPath)) {
      return { ok: false, error: `xVASynth completed but did not write ${outPath}. Make sure xVASynth v3 server is running on ${base}.` };
    }
    return { ok: true, path: outPath, name: `${character.name} (xVA).wav`, character };
  } catch (err) {
    return {
      ok: false,
      error: `xVASynth conversion failed (${err.message || err}). Ensure xVASynth is running with HTTP server enabled at ${base}.`,
    };
  }
}

module.exports = {
  DEFAULT_SETTINGS,
  settingsPath,
  detectInstallDirs,
  loadSettings,
  saveSettings,
  scanDiskCharacters,
  testConnection,
  listCharacters,
  cloneVoiceFromMic,
  createCustomVoice,
  deleteClonedVoice,
  convertAudioProfile,
};
