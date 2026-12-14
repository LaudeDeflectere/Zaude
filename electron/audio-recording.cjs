// Saves microphone recordings (WebM/Opus/Ogg/WAV bytes from MediaRecorder) to 48 kHz mono PCM WAV on disk.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function saveMicRecordingToWav({
  bytes,
  name = 'mic_recording',
  outDir,
  ffmpeg = 'ffmpeg',
  probeDuration = null,
} = {}) {
  const buf = bytes && bytes.length ? Buffer.from(bytes) : null;
  if (!buf || !buf.length) return { ok: false, error: 'Empty recording (no audio data captured from microphone).' };
  if (!outDir) return { ok: false, error: 'Output directory is required.' };

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = Date.now().toString(36);
  const clean = String(name || 'mic').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 40) || 'mic';
  const isWav = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE';
  const rawExt = isWav ? '.wav' : '.webm';
  const rawPath = path.join(outDir, `${clean}_${stamp}_raw${rawExt}`);
  const wavPath = path.join(outDir, `${clean}_${stamp}.wav`);

  fs.writeFileSync(rawPath, buf);
  const conv = spawnSync(
    ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-y', '-i', rawPath, '-vn', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
    { windowsHide: true, timeout: 25000, encoding: 'utf8' },
  );
  try { fs.unlinkSync(rawPath); } catch { /* ignore */ }

  if (conv.status !== 0 || !fs.existsSync(wavPath) || fs.statSync(wavPath).size <= 44) {
    const detail = (conv.stderr || '').trim().slice(-240);
    return { ok: false, error: `Could not convert microphone recording to WAV.${detail ? ` (${detail})` : ''}` };
  }

  let dur = null;
  if (typeof probeDuration === 'function') {
    try { dur = probeDuration(wavPath); } catch { dur = null; }
  }
  return { ok: true, path: wavPath, name: path.basename(wavPath), dur };
}

module.exports = { saveMicRecordingToWav };
