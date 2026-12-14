import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as T from '../src/timeline.js';
import { buildAudioConstraints, formatMicDevices, openSelectedMicStream } from '../src/voice-record-xva.js';

const require = createRequire(import.meta.url);
const xva = require('../electron/xvasynth.cjs');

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
  assert.deepEqual(buildAudioConstraints(''), { audio: true });
  assert.deepEqual(buildAudioConstraints('default'), { audio: true });
  assert.deepEqual(buildAudioConstraints('usb-mic-1'), { audio: { deviceId: { exact: 'usb-mic-1' } } });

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

  // Exact device selection passes deviceId constraint
  const calls = [];
  const fakeStream = { getTracks: () => [] };
  const stream1 = await openSelectedMicStream('usb-mic-1', {
    getUserMedia: async (c) => { calls.push(c); return fakeStream; },
  });
  assert.equal(stream1, fakeStream);
  assert.deepEqual(calls[0], { audio: { deviceId: { exact: 'usb-mic-1' } } });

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
