const path = require('node:path');
const {
  parseTaggedDialogue, compareDialogue, planDialogueShot, extendShotPrompt, MAX_SHOT_SECONDS,
} = require('./dialogue-plan.cjs');

const RETRY_EXTRA_SECONDS = 1.5;

function prepareDialogueShot(request) {
  if (!['remote', 'tranklena', undefined].includes(request.backend) || request.mode !== 'refmod' ||
      request.refmodMode === 'continue' || request.firstFrame || request.lastFrame) {
    return { ok: false, error: 'Strict dialogue currently requires a fresh Tranklena RefMod shot.' };
  }

  const dialogue = parseTaggedDialogue(request.prompt);
  if (!dialogue.ok) return dialogue;
  if (!dialogue.lines.length) return { ok: false, error: 'Strict dialogue requires at least one <d>…</d> line.' };
  if (![6, 12, 24].includes(Number(request.fps))) {
    return { ok: false, error: 'Tranklena RefMod dialogue supports 6, 12, or 24 fps.' };
  }
  const reference = String(request.dialogueAudio || '').trim();
  if (reference && (!path.isAbsolute(reference) || !/\.(wav|flac|mp3|ogg|m4a)$/i.test(reference))) {
    return { ok: false, error: 'dialogue_audio must be an absolute path to a WAV, FLAC, MP3, OGG, or M4A file.' };
  }
  // Measured speech can fit even when the text estimate is too long.
  const timing = reference ? null : planDialogueShot({ ...request, lines: dialogue.lines });
  if (timing && !timing.ok) return timing;
  return { ok: true, lines: dialogue.lines, language: dialogue.language, timing, reference };
}

function startDialogueRender({
  request, prepared, checkTranscriber, transcribe, render, probeVideo,
  onProgress = () => {}, onInspection = () => {},
}) {
  const abort = new AbortController();
  const { signal } = abort;
  let current = null;
  const cancelled = () => ({ ok: false, cancelled: true, error: 'Cancelled.' });

  async function run() {
    let { timing } = prepared;
    let speechSeconds = null;

    if (!request.dryRun) {
      onProgress('Checking local speech recognition…');
      const ready = await checkTranscriber({ signal });
      if (signal.aborted) return cancelled();
      if (!ready.ok) return { ok: false, error: ready.error.message };
    }
    if (prepared.reference) {
      onProgress('Measuring reference dialogue…');
      const reference = await transcribe({ mediaPath: prepared.reference, language: prepared.language, signal });
      if (signal.aborted) return cancelled();
      if (!reference.ok) return { ok: false, error: `Reference audio: ${reference.error.message}` };
      const comparison = compareDialogue(prepared.lines, reference.text);
      if (!comparison.ok) return { ok: false, error: `Reference audio does not match the script (${comparison.classification}).` };
      const timedWords = reference.segments.flatMap((segment) => segment.words);
      speechSeconds = Math.min(timedWords.at(-1)?.end, reference.duration || Infinity) - timedWords[0]?.start;
      if (!Number.isFinite(speechSeconds) || speechSeconds <= 0) {
        return { ok: false, error: 'Reference audio did not yield valid speech timestamps.' };
      }
      timing = planDialogueShot({ ...request, lines: prepared.lines, measuredSeconds: speechSeconds });
      if (!timing.ok) return timing;
    }

    const seed = request.seed ?? 1001;
    let seconds = timing.seconds;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (signal.aborted) return cancelled();
      const plannedRequest = {
        ...request, seed, seconds, prompt: extendShotPrompt(request.prompt, seconds, request.fps),
      };
      current = render(plannedRequest, attempt);
      const rendered = await current.promise;
      current = null;
      if (signal.aborted) return cancelled();
      if (!rendered.ok || rendered.dryRun) return rendered;
      if (!rendered.path) return { ok: false, error: 'The renderer did not return a video for dialogue verification.' };
      const clip = probeVideo ? await probeVideo(rendered.path) : null;
      if (signal.aborted) return cancelled();
      if (probeVideo && (!clip?.videoDuration || !clip.hasAudio || !clip.hasVideo)) {
        return { ok: false, error: 'The rendered shot requires readable video timing and an audio track.' };
      }

      onProgress(`Checking generated dialogue (attempt ${attempt})…`);
      const transcript = await transcribe({ mediaPath: rendered.path, language: prepared.language, signal });
      if (signal.aborted) return cancelled();
      if (!transcript.ok) return { ok: false, error: transcript.error.message };
      const comparison = compareDialogue(prepared.lines, transcript.text);
      const words = transcript.segments.flatMap((segment) => segment.words);
      const lastWord = words.at(-1);
      if (comparison.ok && clip && !lastWord) {
        return { ok: false, error: 'The dialogue matched but the last word could not be timed.' };
      }
      // ASR can report a word past the end of the decoded audio. Bound its
      // prediction by the actual stream duration when ffprobe provides it.
      const speechEnd = Math.min(lastWord?.end ?? Infinity, clip?.audioDuration ?? Infinity);
      if (comparison.ok && clip && speechEnd > clip.videoDuration + 1 / request.fps) {
        comparison.ok = false;
        comparison.classification = 'speech-outlasts-picture';
      }
      const dialogue = {
        ...comparison, attempts: attempt, plannedSeconds: seconds, measuredReferenceSeconds: speechSeconds,
        firstWordSeconds: words[0]?.start, lastWordSeconds: Number.isFinite(speechEnd) ? speechEnd : undefined,
        pictureSeconds: clip?.videoDuration,
      };
      await onInspection(dialogue, plannedRequest, attempt);
      if (signal.aborted) return cancelled();
      if (comparison.ok) return { ...rendered, dialogue, clip };

      const retrySeconds = Math.min(MAX_SHOT_SECONDS, Math.ceil((seconds + RETRY_EXTRA_SECONDS) * request.fps) / request.fps);
      const timingFailure = ['missing-ending', 'speech-outlasts-picture'].includes(comparison.classification);
      if (attempt === 1 && timingFailure && retrySeconds > seconds) {
        onProgress(`Dialogue timing failed. Retrying once at ${retrySeconds.toFixed(2)}s…`);
        seconds = retrySeconds;
        continue;
      }
      return {
        ok: false,
        error: `Dialogue rejected (${comparison.classification}, ${comparison.sharedPrefix}/${comparison.expectedWords} initial words matched).`,
        dialogue,
      };
    }
  }

  return {
    promise: run(),
    cancel() {
      abort.abort();
      current?.cancel();
    },
  };
}

module.exports = { prepareDialogueShot, startDialogueRender };
