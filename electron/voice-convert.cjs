// Turns a recording into the voice of a character and keeps the acting (timing, loudness, melody).
// Runs voice-server/voice_convert.py on Tranklena over SSH; the process stays open between lines, so only the first line has to wait for loading.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const tranklena = require('./on-tranklena.cjs');

const HOST = process.env.ZAUDE_VOICE_SSH || 'tranklena';
const REMOTE = process.env.ZAUDE_VOICE_CMD || 'E:\\AI-Workspace\\zaude-voice\\.venv\\Scripts\\python.exe -u E:\\AI-Workspace\\zaude-voice\\voice_convert.py --serve';
const FREE_AFTER = 4 * 60e3;  // quiet minutes until the graphics card is given back
const CLOSE_AFTER = 20 * 60e3; // quiet minutes until the connection is closed

function startConverter() {
  if (tranklena.here()) return spawn(tranklena.VOICE_PYTHON, ['-u', tranklena.VOICE_SCRIPT, '--serve'], { windowsHide: true });
  return spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=20', HOST, REMOTE], { windowsHide: true });
}

function createVoiceConverter({ launch = startConverter, timeoutMs = 180000 } = {}) {
  let child = null; let seq = 0; let buffer = ''; let tail = ''; let timers = [];
  const waiting = new Map();

  function stop(reason = 'The voice converter was closed.') {
    timers.forEach(clearTimeout); timers = [];
    const c = child; child = null; buffer = '';
    for (const w of waiting.values()) w({ ok: false, error: reason });
    waiting.clear();
    if (c) { try { c.stdin.end(); } catch { /* already closed */ } setTimeout(() => { try { c.kill(); } catch { /* gone */ } }, 8000).unref(); }
  }

  function start() {
    if (child) return;
    const c = launch(); child = c; tail = '';
    c.stdout.on('data', (chunk) => {
      buffer += chunk; let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
        if (!line.startsWith('@@')) continue;
        let msg; try { msg = JSON.parse(line.slice(2)); } catch { continue; }
        const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); w(msg); }
      }
    });
    c.stderr.on('data', (chunk) => { tail = (tail + chunk).slice(-600); });
    c.stdin.on('error', () => {});
    const gone = (why) => { if (child === c) stop(`Tranklena did not answer (${why}). ${tail.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('**')).slice(-1)[0] || ''}`.trim()); };
    c.on('error', (e) => gone(e.message)); c.on('close', (code) => gone(`ended with ${code}`));
  }

  function ask(msg, ms) {
    start(); const id = `q${++seq}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiting.delete(id); resolve({ ok: false, error: 'The voice converter took too long.' }); stop(); }, ms);
      waiting.set(id, (r) => { clearTimeout(t); resolve(r); });
      child.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
    });
  }

  function rest() {
    timers.forEach(clearTimeout);
    timers = [setTimeout(() => { if (child && !waiting.size) ask({ cmd: 'forget' }, 60000); }, FREE_AFTER), setTimeout(() => { if (!waiting.size) stop(); }, CLOSE_AFTER)];
    timers.forEach((t) => t.unref && t.unref());
  }

  async function convert({ source, voice, target, melody = true }) {
    timers.forEach(clearTimeout); timers = [];
    const b64 = (wav) => fs.readFileSync(wav).toString('base64');
    const res = await ask({ source: b64(source), voice: b64(voice), melody }, timeoutMs);
    rest();
    if (!res.ok) return { ok: false, error: res.error || 'Unknown error' };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(res.wav, 'base64'));
    return { ok: true, path: target, seconds: res.seconds, device: res.device, like: res.like_character };
  }
  // What is said in a recording (for talking to the Claude circle).
  async function transcribe(wav) { timers.forEach(clearTimeout); timers = []; const res = await ask({ cmd: 'transcribe', source: fs.readFileSync(wav).toString('base64') }, 300000); rest(); return res; }
  // Gets the speech recognition ready while the user is still talking.
  function listen() { timers.forEach(clearTimeout); timers = []; ask({ cmd: 'listen' }, 90000).then(() => { if (!waiting.size && child) rest(); }); }
  // Loads the voices while the user still counts down.
  function warm() { if (waiting.size) return; timers.forEach(clearTimeout); timers = []; ask({ cmd: 'warm' }, timeoutMs).then(() => { if (!waiting.size && child) rest(); }); }
  // Pictures need the whole graphics card: the voices leave it when a render begins.
  function release() { if (child && !waiting.size) ask({ cmd: 'forget' }, 60000); }
  return { convert, transcribe, listen, warm, release, stop, running: () => Boolean(child) };
}

// Brings a voice file to the loudness of the episode with one fixed gain, so loud and quiet words keep their distance.
function levelVoice(file, target = -19, ffmpeg = 'ffmpeg') {
  const m = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  const text = m.stderr || ''; const sum = text.slice(text.lastIndexOf('Summary:'));
  const loud = Number((/I:\s+(-?[\d.]+) LUFS/.exec(sum) || [])[1]); const peak = Number((/Peak:\s+(-?[\d.]+) dBFS/.exec(sum) || [])[1]);
  if (!Number.isFinite(loud) || loud < -60) return { ok: false, silent: true };
  const gain = Math.max(-20, Math.min(30, target - loud));
  const tmp = `${file}.level.wav`;
  const limit = Number.isFinite(peak) && peak + gain > -1.5 ? ',alimiter=limit=0.84:level=false' : '';
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-i', file, '-af', `volume=${gain.toFixed(2)}dB${limit}`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', tmp], { timeout: 20000, windowsHide: true });
  if (r.status !== 0) { try { fs.unlinkSync(tmp); } catch { /* none */ } return { ok: false }; }
  fs.renameSync(tmp, file);
  return { ok: true, gain };
}

module.exports = { createVoiceConverter, levelVoice };
