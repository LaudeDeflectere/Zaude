// The script provides the words and the first available speech beat.
// The estimate is a planning fallback when a measured reference is unavailable.
const { estimateSpeechDuration } = require('./audio-tts.cjs');

const LEAD_SECONDS = 0.25;
const TAIL_SECONDS = 0.5;
const TURN_GAP_SECONDS = 0.2;
const MAX_SHOT_SECONDS = 15;
const LANGUAGE_CODES = { english: 'en', german: 'de', french: 'fr', spanish: 'es', italian: 'it' };

function wordsOf(text) {
  return String(text || '').normalize('NFKC').toLowerCase()
    .replace(/['’ʼ]/gu, '')
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

function parseTaggedDialogue(prompt) {
  const source = String(prompt || '');
  const blocks = [...source.matchAll(/<d>\s*(?:\[([^\]\n]+)\]\s*)?([\s\S]*?)<\/d>/gi)];
  const openCount = [...source.matchAll(/<d>/gi)].length;
  const closeCount = [...source.matchAll(/<\/d>/gi)].length;
  if (openCount !== blocks.length || closeCount !== blocks.length ||
      blocks.some(([, , text]) => !wordsOf(text).length || /<\/?d>/i.test(text))) {
    return { ok: false, error: 'Each dialogue line needs a nonempty <d>…</d> block.' };
  }

  const beats = [...source.matchAll(/^\s*(\d+):(\d+(?:\.\d+)?)\s*[–—-]\s*\d+:\d+(?:\.\d+)?\s*:\s*$/gm)];
  let nextBeat = 0;
  let start = LEAD_SECONDS;
  const lines = blocks.map((block) => {
    while (nextBeat < beats.length && beats[nextBeat].index < block.index) {
      start = Math.max(LEAD_SECONDS, 60 * Number(beats[nextBeat][1]) + Number(beats[nextBeat][2]));
      nextBeat += 1;
    }
    return { text: block[2].trim(), start };
  });
  const languages = new Set(blocks.map(([, label]) => LANGUAGE_CODES[label?.trim().toLowerCase()]));
  const language = languages.size === 1 ? [...languages][0] || null : null;
  return { ok: true, lines, language };
}

function compareDialogue(lines, transcript) {
  const expected = wordsOf(lines.map((line) => line.text).join(' '));
  const actual = wordsOf(transcript);
  let sharedPrefix = 0;
  while (sharedPrefix < expected.length && expected[sharedPrefix] === actual[sharedPrefix]) {
    sharedPrefix += 1;
  }
  const ok = expected.length > 0 && sharedPrefix === expected.length && actual.length === expected.length;
  let classification = 'word-mismatch';
  if (ok) classification = 'match';
  else if (!actual.length) classification = 'no-speech';
  else if (sharedPrefix === actual.length && actual.length < expected.length) classification = 'missing-ending';
  return { ok, classification, expectedWords: expected.length, recognizedWords: actual.length, sharedPrefix };
}

function planDialogueShot({ lines, seconds, fps, measuredSeconds }) {
  const duration = Number(seconds);
  const rate = Number(fps);
  if (!Number.isFinite(duration) || duration <= 0 || ![6, 12, 24].includes(rate)) {
    return { ok: false, error: 'Dialogue planning requires a positive shot duration at 6, 12, or 24 fps.' };
  }

  let end = LEAD_SECONDS - TURN_GAP_SECONDS;
  for (const line of lines) {
    const estimate = estimateSpeechDuration(line.text);
    const speechSeconds = estimate.segments.reduce((sum, segment) => sum + segment.dur, 0);
    end = Math.max(line.start, end + TURN_GAP_SECONDS) + speechSeconds;
  }
  // A reference track measures the entire spoken span, including pauses between lines.
  // Keep the estimated deadline when the script has a later timed action/speech beat.
  if (Number.isFinite(measuredSeconds) && measuredSeconds > 0) {
    const measuredEnd = (lines[0]?.start ?? LEAD_SECONDS) + measuredSeconds;
    const explicitLaterBeat = lines.some((line) => line.start > lines[0].start);
    end = explicitLaterBeat ? Math.max(end, measuredEnd) : measuredEnd;
  }

  const minimumSeconds = end + TAIL_SECONDS;
  const frames = Math.ceil(Math.max(1, duration, minimumSeconds) * rate - 1e-9);
  if (frames > MAX_SHOT_SECONDS * rate) {
    return { ok: false, error: `Dialogue needs ${minimumSeconds.toFixed(2)}s or the requested shot exceeds ${MAX_SHOT_SECONDS}s. Split it at a dialogue boundary.` };
  }
  return { ok: true, seconds: frames / rate, minimumSeconds, frames };
}

function extendShotPrompt(prompt, seconds, fps) {
  // Extend a shot's outer window when its audio needs more room. Keep inner
  // action windows and the original spoken text intact.
  return String(prompt).replace(/^(\[Shot \d+\][^\n]*?\blasting\s+\d+:\d+(?:\.\d+)?\s*[–—-]\s*)(\d+):(\d+(?:\.\d+)?)/im,
    (match, prefix, mins, secs) => {
      const end = Number(mins) * 60 + Number(secs);
      if (seconds - end <= 0.5 / fps) return match;
      return `${prefix}00:${seconds.toFixed(3).padStart(6, '0')}`;
    });
}

module.exports = { parseTaggedDialogue, compareDialogue, planDialogueShot, extendShotPrompt, MAX_SHOT_SECONDS };
