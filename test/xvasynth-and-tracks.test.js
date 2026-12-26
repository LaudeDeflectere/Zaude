import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import * as T from '../src/timeline.js';
import { buildAudioConstraints, formatMicDevices, openSelectedMicStream, mergeVoiceCharacters } from '../src/voice-record-xva.js';
import { buildTailscaleAgentPrompt } from '../src/remote-setup-prompt.js';

const require = createRequire(import.meta.url);
const xva = require('../electron/xvasynth.cjs');
const { saveMicRecordingToWav } = require('../electron/audio-recording.cjs');

test('ensureSpareTracks automatically creates a 3rd video/audio track once 2 channels are used', () => {
  const base = T.defaultTracks(); // V2, V1, A1, A2

  // Only V1 and A1 used -> no extra tracks created yet
  const t1 = T.ensureSpareTracks(base, [
    { id: 'c1', track: 'V1', kind: 'video' },
    { id: 'c2', track: 'A1', kind: 'audio' },
  ]);
  assert.deepEqual(t1.map((t) => t.id), ['V2', 'V1', 'A1', 'A2']);

  // Both V1 & V2 used AND both A1 & A2 used -> V3 and A3 automatically appear!
  const t2 = T.ensureSpareTracks(base, [
    { id: 'c1', track: 'V1', kind: 'video' },
    { id: 'c2', track: 'V2', kind: 'video' },
    { id: 'c3', track: 'A1', kind: 'audio' },
    { id: 'c4', track: 'A2', kind: 'audio' },
  ]);
  assert.ok(t2.some((t) => t.id === 'V3' && t.kind === 'video'), 'expected V3 to be auto-created');
  assert.ok(t2.some((t) => t.id === 'A3' && t.kind === 'audio'), 'expected A3 to be auto-created');

  // Calling again when V3 & A3 are still empty does not spam V4/A4
  const t3 = T.ensureSpareTracks(t2, [
    { id: 'c1', track: 'V1', kind: 'video' },
    { id: 'c2', track: 'V2', kind: 'video' },
    { id: 'c3', track: 'A1', kind: 'audio' },
    { id: 'c4', track: 'A2', kind: 'audio' },
  ]);
  assert.equal(t3.some((t) => t.id === 'V4'), false);
  assert.equal(t3.some((t) => t.id === 'A4'), false);
});

test('xvasynth settings, disk character scanning, mic voice cloning, and audio profile conversion work cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-xva-'));
  const cfgDir = path.join(tmpDir, 'cfg');
  const installDir = path.join(tmpDir, 'xVASynth');
  const skyrimDir = path.join(installDir, 'resources', 'app', 'models', 'skyrim');
  fs.mkdirSync(skyrimDir, { recursive: true });
  fs.writeFileSync(path.join(skyrimDir, 'sk_ulfric.json'), JSON.stringify({
    game: 'skyrim',
    modelType: 'xVAPitch',
    games: [{ gameId: 'skyrim', voiceId: 'sk_ulfric', voiceName: 'Ulfric Stormcloak' }],
  }), 'utf8');

  const saved = xva.saveSettings({
    serverUrl: 'http://127.0.0.1:8008',
    installDir,
    pace: 1.1,
    pitch: 2,
    useSR: true,
    useCleanup: true,
  }, cfgDir);
  assert.equal(saved.pace, 1.1);
  assert.equal(saved.pitch, 2);
  assert.equal(saved.useSR, true);

  // Clone a voice from a dummy mic WAV file
  const micWav = path.join(tmpDir, 'mic_sample.wav');
  fs.writeFileSync(micWav, Buffer.alloc(64, 0));
  const cloned = xva.cloneVoiceFromMic({
    name: 'My Custom Narrator',
    game: 'Mic Clones',
    audioPath: micWav,
    outDir: tmpDir,
    configDir: cfgDir,
  });
  assert.equal(cloned.ok, true);
  assert.equal(cloned.character.isClone, true);

  // listCharacters merges disk xVASynth models + mic clones
  const listed = await xva.listCharacters(xva.loadSettings(cfgDir), {
    requestFn: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(listed.ok, true);
  assert.ok(listed.characters.some((c) => c.name === 'Ulfric Stormcloak' && c.game === 'skyrim'));
  assert.ok(listed.characters.some((c) => c.name === 'My Custom Narrator' && c.isClone));

  // convertAudioProfile calls /loadModel and /synthesize with vc_audio_path
  const calls = [];
  const ulfric = listed.characters.find((c) => c.name === 'Ulfric Stormcloak');
  const conv = await xva.convertAudioProfile({
    audioPath: micWav,
    character: ulfric,
    transcript: 'For Skyrim!',
    settings: xva.loadSettings(cfgDir),
    outDir: tmpDir,
    requestFn: async (url, method, payload) => {
      calls.push({ url, method, payload });
      if (url.endsWith('/synthesize') && payload && payload.outfile) {
        fs.writeFileSync(payload.outfile, Buffer.from('RIFF....WAVE'));
      }
      return { ok: true };
    },
  });
  assert.equal(conv.ok, true);
  assert.ok(fs.existsSync(conv.path));
  assert.ok(calls.some((c) => c.url.endsWith('/loadModel')));
  assert.ok(calls.some((c) => c.url.endsWith('/synthesize') && c.payload.vc_audio_path === micWav));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('microphone picker builds exact device constraints, formats audio inputs, and falls back if unplugged', async () => {
  const rawAudio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  assert.deepEqual(buildAudioConstraints(''), { audio: rawAudio });
  assert.deepEqual(buildAudioConstraints('default'), { audio: rawAudio });
  assert.deepEqual(buildAudioConstraints('usb-mic-1'), { audio: { ...rawAudio, deviceId: { exact: 'usb-mic-1' } } });

  const formatted = formatMicDevices([
    { kind: 'videoinput', deviceId: 'cam-1', label: 'Webcam' },
    { kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' },
    { kind: 'audioinput', deviceId: 'default', label: '' },
    { kind: 'audioinput', deviceId: 'usb-mic-1', label: 'DJI Mic Mini' },
    { kind: 'audioinput', deviceId: 'usb-mic-1', label: 'DJI Mic Mini (dup)' },
    { kind: 'audioinput', deviceId: 'mic-2', label: '' },
  ]);
  assert.deepEqual(formatted, [
    { deviceId: 'default', label: 'System Default Microphone' },
    { deviceId: 'usb-mic-1', label: 'DJI Mic Mini' },
    { deviceId: 'mic-2', label: 'Microphone 3' },
  ]);

  // Exact device selection passes deviceId constraint with raw audio flags
  const calls = [];
  const fakeStream = { getTracks: () => [] };
  const stream1 = await openSelectedMicStream('usb-mic-1', {
    getUserMedia: async (c) => { calls.push(c); return fakeStream; },
  });
  assert.equal(stream1, fakeStream);
  assert.deepEqual(calls[0], { audio: { ...rawAudio, deviceId: { exact: 'usb-mic-1' } } });

  // Unplugged device (OverconstrainedError) falls back cleanly to default mic
  const fallbackCalls = [];
  const stream2 = await openSelectedMicStream('gone-mic', {
    getUserMedia: async (c) => {
      fallbackCalls.push(c);
      if (c.audio && c.audio.deviceId) {
        const err = new Error('Device disconnected');
        err.name = 'OverconstrainedError';
        throw err;
      }
      return fakeStream;
    },
  });
  assert.equal(stream2, fakeStream);
  assert.equal(fallbackCalls.length, 2);
  assert.deepEqual(fallbackCalls[1], { audio: true });
});

test('saveMicRecordingToWav converts WebM/Opus bytes to 48kHz mono WAV and preload/main wire mic IPC & permissions', () => {
  // Reject empty recordings cleanly
  assert.equal(saveMicRecordingToWav({ bytes: [], outDir: os.tmpdir() }).ok, false);

  // Verify preload exposes saveMicRecording & saveAudioRecording -> ai:audio:saveRecording
  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.match(preloadSrc, /saveAudioRecording:\s*\([^)]*\)\s*=>\s*ipcRenderer\.invoke\('ai:audio:saveRecording'/);
  assert.match(preloadSrc, /saveMicRecording:\s*\([^)]*\)\s*=>\s*ipcRenderer\.invoke\('ai:audio:saveRecording'/);

  // Verify Electron main grants local media/audioCapture permission for mic capture
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /setPermissionRequestHandler/);
  assert.match(mainSrc, /setPermissionCheckHandler/);

  // Real FFmpeg WebM/Opus -> 48kHz mono WAV round-trip (skip only if ffmpeg unavailable)
  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!hasFfmpeg) return;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-mic-'));
  try {
    const webmPath = path.join(tmpDir, 'sample.webm');
    const gen = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000',
      '-c:a', 'libopus', webmPath,
    ]);
    assert.equal(gen.status, 0, 'failed to synthesize test webm');
    const bytes = Array.from(fs.readFileSync(webmPath));
    const saved = saveMicRecordingToWav({ bytes, name: 'mic_A1_test', outDir: tmpDir });
    assert.equal(saved.ok, true, saved.error);
    assert.ok(fs.existsSync(saved.path));
    assert.match(saved.name, /^mic_A1_test_.*\.wav$/);
    const header = fs.readFileSync(saved.path).subarray(0, 12).toString('ascii');
    assert.ok(header.startsWith('RIFF') && header.endsWith('WAVE'));
    assert.ok(fs.statSync(saved.path).size > 80000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR lip-sync recording pre-buffers video during 3-2-1, rolls playhead, mutes video audio, and keeps extra audio tracks audible', () => {
  const engineSrc = fs.readFileSync(path.resolve('src/engine.js'), 'utf8');
  assert.match(engineSrc, /async function prebufferAt\(/);
  assert.match(engineSrc, /setGain\(videoGain, video, vc, t, mustBeSilent\(vc, Boolean\(s\.recordingMic\)\)\)/);
  assert.match(engineSrc, /setGain\(entry\.gain, entry\.videoEl, oc, t, mustBeSilent\(oc, Boolean\(s\.recordingMic\)\)\)/);
  assert.match(engineSrc, /c\.kind === 'video' && vsOn\(c\) && !s\.recordingMic/);
  assert.match(engineSrc, /prebufferAt,\s*sync/);

  const recSrc = fs.readFileSync(path.resolve('src/voice-record-xva.js'), 'utf8');
  assert.match(recSrc, /engine\.prebufferAt\(recordStartPlayhead/);
  assert.match(recSrc, /recordingMic:\s*true/);
  assert.match(recSrc, /liveRecording:\s*\{\s*track:\s*recordTargetTrack/);
  assert.match(recSrc, /engine\.play\(\)/);
  assert.match(recSrc, /recordingMic:\s*false,\s*liveRecording:\s*null/);

  const panelsSrc = fs.readFileSync(path.resolve('src/panels.js'), 'utf8');
  assert.match(panelsSrc, /function syncLiveRecordingBlock\(s\)/);
  assert.match(panelsSrc, /blk-live-rec/);
  assert.match(panelsSrc, /blk-live-wave/);

  const mainSrc = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
  assert.match(mainSrc, /initVoiceRecordAndXva\(\{\s*store,\s*actions,\s*engine\s*\}\)/);
});

test('Change Voice purple menu button and square character face picker merge RefMods + xVASynth voices cleanly', () => {
  const cards = mergeVoiceCharacters(
    [
      { file: 'hero.safetensors', name: 'Hero', category: 'character', hasVoice: true, headshotUrl: 'http://127.0.0.1/hero.png', voiceUrl: 'http://127.0.0.1/hero.wav' },
      { file: 'castle.safetensors', name: 'Castle', category: 'location', hasVoice: false, headshotUrl: 'http://127.0.0.1/castle.png' },
      { file: 'mage.safetensors', name: 'Mage', category: 'character', hasVoice: false, headshotUrl: 'http://127.0.0.1/mage.png' },
    ],
    [
      { id: 'clone_1', name: 'My Clone', game: 'Mic Clones', isClone: true, voiceUrl: 'http://127.0.0.1/clone.wav' },
      { id: 'sk_ulfric', name: 'Ulfric', game: 'skyrim', isClone: false },
    ],
  );
  // Location-only RefMod without voice is excluded; Hero (face + voice) comes first
  assert.equal(cards.some((c) => c.name === 'Castle'), false);
  assert.equal(cards[0].name, 'Hero');
  assert.equal(cards[0].imageUrl, 'http://127.0.0.1/hero.png');
  assert.equal(cards[0].voiceUrl, 'http://127.0.0.1/hero.wav');
  assert.ok(cards.some((c) => c.name === 'My Clone' && c.voiceUrl === 'http://127.0.0.1/clone.wav'));

  // Verify purple right-click Change Voice button & square face grid markup/styles
  const panelsSrc = fs.readFileSync(path.resolve('src/panels.js'), 'utf8');
  assert.match(panelsSrc, /data-ctx="change-voice" class="menu-voice-purple"/);
  const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(htmlSrc, /id="vc-char-grid"/);
  assert.match(htmlSrc, /id="xva-convert-replace" class="btn-purple"/);
  const cssSrc = fs.readFileSync(path.resolve('styles.css'), 'utf8');
  assert.match(cssSrc, /\.vc-card\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/);
  assert.match(cssSrc, /\.vc-play-btn\s*\{[^}]*top:\s*6px;[^}]*right:\s*6px;/);
});

test('createCustomVoice saves a character with .wav + face image for Qwen3-TTS cloning and renders the + Create Character tile', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-custom-voice-'));
  try {
    const wavIn = path.join(tmpDir, 'hero_sample.wav');
    const imgIn = path.join(tmpDir, 'hero_face.png');
    fs.writeFileSync(wavIn, Buffer.from('RIFF....WAVE'));
    fs.writeFileSync(imgIn, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const res = xva.createCustomVoice({
      name: 'Dark Knight',
      audioPath: wavIn,
      imagePath: imgIn,
      pitchShift: -3,
      outDir: path.join(tmpDir, 'out'),
      configDir: path.join(tmpDir, 'cfg'),
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.character.name, 'Dark Knight');
    assert.equal(res.character.pitchShift, -3);
    assert.equal(res.character.isRvc, true);
    assert.ok(fs.existsSync(res.character.audioPath));
    assert.ok(fs.existsSync(res.character.imagePath));

    // Verify UI has the empty + Create Character last square & creator panel
    const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(htmlSrc, /id="vc-create-panel"/);
    assert.match(htmlSrc, /id="vc-create-wav-btn"/);
    assert.match(htmlSrc, /id="vc-create-img-btn"/);
    const uiSrc = fs.readFileSync(path.resolve('src/voice-record-xva.js'), 'utf8');
    assert.match(uiSrc, /vc-card-add/);
    assert.match(uiSrc, /Create Character/);
    const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
    assert.match(mainSrc, /castVoice\.qwenCloneConvert/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Tailscale agent setup prompt includes Tranklena blueprint and voice generation loading screen is wired', () => {
  const prompt = buildTailscaleAgentPrompt();
  assert.match(prompt, /tranklena/i);
  assert.match(prompt, /100\.73\.136\.36/);
  assert.match(prompt, /8796/);
  assert.match(prompt, /\/qwen\/clone_convert/);
  assert.match(prompt, /tailscale status/i);
  assert.match(prompt, /8188/);

  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(html, /id="rm-copy-agent-prompt"/);
  assert.match(html, /id="vc-loading-overlay"/);
  assert.match(html, /id="vc-loading-timer"/);
});
