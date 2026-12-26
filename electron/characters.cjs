// The characters of a project: name, voice sample, picture, description. Everything they need lies in the project folder.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { loadProject, probeFile } = require('./project.cjs');

const plain = (s) => String(s || '').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'voice';
const stamp = () => Date.now().toString(36);

// Copies the first 30 seconds of speech as a WAV; silence at the start is cut off and the loudness is made even.
async function importVoice(file, dir, id, probe = probeFile) {
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'The file was not found.' };
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${plain(id)}_${stamp()}.wav`); // a new name each time, so an older voice is never lost
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,loudnorm=I=-19:TP=-2', '-t', '30', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', target], { timeout: 60000, windowsHide: true });
  if (r.status !== 0) return { ok: false, error: 'There is no readable sound in this file.' };
  const info = await probe(target); const seconds = (info && info.duration) || 0;
  if (seconds < 3) { try { fs.unlinkSync(target); } catch { /* gone */ } return { ok: false, error: `Only ${seconds.toFixed(1)} seconds of speech were found. About 15 seconds are ideal, 3 are the minimum.` }; }
  return { ok: true, path: target, seconds, note: seconds < 8 ? 'This sample is short. About 15 seconds sound better.' : '' };
}

function copyCharacters(fromFolder, dir) {
  const loaded = loadProject(fromFolder);
  if (!loaded.ok) return loaded;
  const cast = (loaded.data && loaded.data.cast) || [];
  if (!cast.length) return { ok: false, error: 'There is no Zaude project with characters in this folder.' };
  fs.mkdirSync(dir, { recursive: true });
  const copy = (file, tag) => {
    if (!file || !fs.existsSync(file)) return undefined;
    const target = path.join(dir, `${tag}_${stamp()}${path.extname(file)}`); fs.copyFileSync(file, target); return target;
  };
  return { ok: true, name: loaded.data.name || path.basename(fromFolder), refmods: loaded.data.refmods || [], cast: cast.map((c) => ({ ...c, voice: copy(c.voice, plain(c.id)), picture: copy(c.picture, `${plain(c.id)}_picture`) })) };
}

// Another voice sample gives another file, so a changed voice is always heard and never mixed up with the old one.
function voiceTarget(source, voice, name, test = false) {
  const key = crypto.createHash('sha1').update(String(voice)).digest('hex').slice(0, 6);
  const file = `${path.basename(source).replace(/\.wav$/i, '')}_${name}_${key}.wav`;
  return test ? path.join(path.dirname(source), 'tests', file) : path.join(path.dirname(source), file);
}

module.exports = { importVoice, copyCharacters, voiceTarget };
