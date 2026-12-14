import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareDialogue, planDialogueShot } = require('../electron/dialogue-plan.cjs');
const { prepareDialogueShot, startDialogueRender } = require('../electron/dialogue-render.cjs');
const { parseMultiShotScript } = require('../electron/script-parser.cjs');
const { buildCadenceVoicePrompt } = require('../electron/audio-tts.cjs');

const baseRequest = (overrides = {}) => ({
  backend: 'remote',
  mode: 'refmod',
  prompt: '[Shot 1] lasting 00:00.000–00:04.000\n<d>[English] Don\'t go yet.</d>',
  seconds: 4,
  fps: 24,
  seed: 0,
  ...overrides,
});

const transcript = (text, words = []) => ({
  ok: true,
  text,
  language: 'en',
  duration: words.length ? words.at(-1).end : 0,
  segments: [{ start: words[0]?.start ?? 0, end: words.at(-1)?.end ?? 0, text, words }],
});

test('dialogue comparison accepts exact words despite punctuation and contractions', () => {
  const lines = [{ text: "Don’t, go—now! I'm here." }];
  const result = compareDialogue(lines, "dont go now im, here");
  assert.equal(result.ok, true);
  assert.equal(result.classification, 'match');
  assert.equal(result.expectedWords, 5);
  assert.equal(result.recognizedWords, 5);
});

test('missing ending retries once with more frames and preserves seed 0', async () => {
  const request = baseRequest();
  const prepared = prepareDialogueShot(request);
  assert.equal(prepared.ok, true);
  const attempts = [];
  let call = 0;
  const job = startDialogueRender({
    request,
    prepared,
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => transcript(++call === 1 ? "don't go" : "don't go yet"),
    render: (renderRequest, attempt) => {
      attempts.push({ seconds: renderRequest.seconds, seed: renderRequest.seed, attempt });
      return { promise: Promise.resolve({ ok: true, path: `/tmp/render-${attempt}.mp4` }), cancel() {} };
    },
  });
  const result = await job.promise;
  assert.equal(result.ok, true);
  assert.equal(result.dialogue.attempts, 2);
  assert.deepEqual(attempts.map((item) => item.attempt), [1, 2]);
  assert.ok(attempts[1].seconds > attempts[0].seconds);
  assert.deepEqual(attempts.map((item) => item.seed), [0, 0]);
});

test('a second missing ending fails without a third render', async () => {
  const request = baseRequest();
  const prepared = prepareDialogueShot(request);
  let calls = 0;
  const job = startDialogueRender({
    request,
    prepared,
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => { calls += 1; return transcript("don't go"); },
    render: (_renderRequest, attempt) => ({ promise: Promise.resolve({ ok: true, path: `/tmp/render-${attempt}.mp4` }), cancel() {} }),
  });
  const result = await job.promise;
  assert.equal(result.ok, false);
  assert.match(result.error, /missing-ending/);
  assert.equal(calls, 2);
});

test('timing validation separates audio that exceeds the picture from ASR overshoot', async () => {
  const request = baseRequest();
  const attempt = (audioDuration) => startDialogueRender({
    request,
    prepared: prepareDialogueShot(request),
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => transcript("don't go yet", [{ start: 3.7, end: 4.3, text: "yet" }]),
    probeVideo: async () => ({ videoDuration: 4, audioDuration, hasAudio: true, hasVideo: true }),
    render: () => ({ promise: Promise.resolve({ ok: true, path: '/tmp/timed.mp4' }), cancel() {} }),
  }).promise;
  assert.equal((await attempt(4)).ok, true);
  const rejection = await attempt(4.5);
  assert.equal(rejection.ok, false);
  assert.equal(rejection.dialogue.classification, 'speech-outlasts-picture');
  assert.equal(rejection.dialogue.attempts, 2);
});

test('mismatched reference dialogue blocks rendering', async () => {
  const request = baseRequest({ dialogueAudio: '/tmp/reference.wav' });
  const prepared = prepareDialogueShot(request);
  assert.equal(prepared.ok, true);
  let renders = 0;
  const job = startDialogueRender({
    request,
    prepared,
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => transcript('something different'),
    render: () => { renders += 1; return { promise: Promise.resolve({ ok: true, path: '/tmp/unused.mp4' }), cancel() {} }; },
  });
  const result = await job.promise;
  assert.equal(result.ok, false);
  assert.match(result.error, /does not match the script/);
  assert.equal(renders, 0);
});

test('measured reference word span shortens planned shot compared with text estimate', async () => {
  const request = baseRequest({
    prompt: '[Shot 1] lasting 00:00.000–00:01.000\n<d>[English] We should probably leave before the rain begins.</d>',
    seconds: 1,
    dialogueAudio: '/tmp/reference.wav',
  });
  const prepared = prepareDialogueShot(request);
  assert.equal(prepared.ok, true);
  let renderSeconds;
  const words = [
    { start: 0.5, end: 0.7, text: 'We' },
    { start: 0.72, end: 0.9, text: 'should' },
    { start: 0.92, end: 1.1, text: 'probably' },
    { start: 1.12, end: 1.3, text: 'leave' },
    { start: 1.32, end: 1.5, text: 'before' },
    { start: 1.52, end: 1.7, text: 'the' },
    { start: 1.72, end: 1.9, text: 'rain' },
    { start: 1.92, end: 2.1, text: 'begins' },
  ];
  const expected = planDialogueShot({ ...request, lines: prepared.lines, measuredSeconds: 1.6 });
  const estimated = planDialogueShot({ ...request, lines: prepared.lines });
  assert.ok(expected.seconds < estimated.seconds);
  const job = startDialogueRender({
    request,
    prepared,
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => transcript('we should probably leave before the rain begins', words),
    render: (renderRequest) => {
      renderSeconds = renderRequest.seconds;
      return { promise: Promise.resolve({ ok: true, path: '/tmp/reference-match.mp4' }), cancel() {} };
    },
  });
  const result = await job.promise;
  assert.equal(result.ok, true);
  assert.equal(renderSeconds, expected.seconds);
  assert.ok(renderSeconds < estimated.seconds);
});

test('cancelling during transcription preflight prevents rendering', async () => {
  let finishCheck;
  let renders = 0;
  const request = baseRequest();
  const job = startDialogueRender({
    request,
    prepared: prepareDialogueShot(request),
    checkTranscriber: () => new Promise((resolve) => { finishCheck = resolve; }),
    transcribe: async () => transcript("don't go yet"),
    render: () => { renders += 1; return { promise: Promise.resolve({ ok: true, path: '/tmp/no.mp4' }), cancel() {} }; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  job.cancel();
  finishCheck({ ok: true });
  assert.equal((await job.promise).cancelled, true);
  assert.equal(renders, 0);
});

test('cancelling a render cancels its handle and returns cancelled', async () => {
  let finishRender;
  let renderCancelled = false;
  const request = baseRequest();
  const job = startDialogueRender({
    request,
    prepared: prepareDialogueShot(request),
    checkTranscriber: async () => ({ ok: true }),
    transcribe: async () => transcript("don't go yet"),
    render: () => ({
      promise: new Promise((resolve) => { finishRender = resolve; }),
      cancel() { renderCancelled = true; },
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  job.cancel();
  finishRender({ ok: false, cancelled: true });
  assert.equal((await job.promise).cancelled, true);
  assert.equal(renderCancelled, true);
});

test('strict dialogue preparation rejects unsupported routes and continuation shots', () => {
  const prompt = baseRequest().prompt;
  assert.equal(prepareDialogueShot({ ...baseRequest(), backend: 'local', prompt }).ok, false);
  assert.equal(prepareDialogueShot({ ...baseRequest(), refmodMode: 'continue', prompt }).ok, false);
  assert.equal(prepareDialogueShot({ ...baseRequest(), firstFrame: '/tmp/start.png', prompt }).ok, false);
  assert.equal(prepareDialogueShot({ ...baseRequest(), mode: 'text-render', prompt }).ok, false);
});

test('script strict config and zero seed survive parsing', () => {
  const script = `[Shot 1] lasting 00:00.000–00:05.000 — A quiet close-up.
zaude_shot_config:
  engine: tranklena
  mode: refmod
  dialogue_check: strict
  settings: 640p, 24 fps, 5s, seed=0
detailed_description:
<d>[English] Don't leave yet.</d>`;
  const parsed = parseMultiShotScript(script);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.shots[0].dialogueCheck, true);
  assert.equal(parsed.shots[0].seed, 0);
});

test('explicit pauses affect voice timing and over-limit dialogue is rejected', () => {
  const withPause = buildCadenceVoicePrompt({ text: 'Wait here. [pause 800ms] Come back.' });
  assert.equal(withPause.estimate.pauseSec, 0.8);
  assert.equal(withPause.estimate.segments.length, 2);
  assert.ok(withPause.estimate.segments[1].start >= withPause.estimate.segments[0].start + withPause.estimate.segments[0].dur + 0.79);
  assert.match(withPause.prompt, /Come back/);

  const tooLong = buildCadenceVoicePrompt({ text: Array(100).fill('extraordinary').join(' ') });
  assert.equal(tooLong.estimate.overLimit, true);
  assert.equal(tooLong.prompt, '');
});
