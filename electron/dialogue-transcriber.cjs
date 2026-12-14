// Local, offline speech transcription for dialogue workflows.
// The Python helper is read from the app bundle and passed via -c so it also
// works when Electron packages the application into app.asar.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const HELPER_PATH = path.join(__dirname, 'dialogue-transcribe.py');
const CHECK_TIMEOUT_MS = 30000;
const TRANSCRIBE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function resolvePython(python) {
  return String(python || process.env.ZAUDE_ASR_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')).trim();
}

function resolveModel(model) {
  return String(model || process.env.ZAUDE_ASR_MODEL || 'small').trim();
}

function errorResult(code, message) {
  return { ok: false, error: { code, message } };
}

function parseOutput(stdout) {
  try {
    const parsed = JSON.parse(String(stdout || '').trim());
    if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') return null;
    return parsed;
  } catch {
    return null;
  }
}

function safeErrorFromProcess(error) {
  if (!error) return errorResult('transcription_failed', 'Transcription did not return a result.');
  if (error.name === 'AbortError' || error.code === 'ABORT_ERR') {
    return errorResult('cancelled', 'Transcription was cancelled.');
  }
  if (error.killed && error.code === 'ETIMEDOUT') {
    return errorResult('timeout', 'Transcription took too long. Try a shorter clip or a smaller cached model.');
  }
  if (error.code === 'ENOENT') {
    return errorResult('python_not_found', 'Python could not be started. Install Python or set ZAUDE_ASR_PYTHON to its executable.');
  }
  return errorResult('transcription_failed', 'The local transcription process failed. Check the selected Python environment and media file.');
}

function invoke({ operation, python, model, mediaPath = '', language = '', signal, timeoutMs }) {
  let source;
  try {
    source = fs.readFileSync(HELPER_PATH, 'utf8');
  } catch {
    return Promise.resolve(errorResult('helper_unavailable', 'The bundled transcription helper could not be read. Reinstall or repair Zaude.'));
  }

  const py = resolvePython(python);
  const modelName = resolveModel(model);
  const candidates = process.platform === 'win32' && !python && !process.env.ZAUDE_ASR_PYTHON
    ? [{ executable: py, prefix: [] }, { executable: 'py', prefix: ['-3'] }]
    : [{ executable: py, prefix: [] }];
  const args = (prefix) => [...prefix, '-c', source, operation, modelName, ...(operation === 'transcribe' ? [mediaPath, language] : [])];
  const boundedTimeout = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Number(timeoutMs) || (operation === 'check' ? CHECK_TIMEOUT_MS : TRANSCRIBE_TIMEOUT_MS)));

  return new Promise((resolve) => {
    let candidateIndex = 0;
    const run = () => {
      if (signal && signal.aborted) return resolve(errorResult('cancelled', 'Transcription was cancelled.'));
      const candidate = candidates[candidateIndex];
      execFile(candidate.executable, args(candidate.prefix), {
        encoding: 'utf8',
        timeout: boundedTimeout,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      }, (error, stdout) => {
        const result = parseOutput(stdout);
        // The helper uses a non-zero exit code for structured, actionable
        // failures. Preserve that payload while keeping stderr private.
        if (result) return resolve(result);
        if (error && error.code === 'ENOENT' && candidateIndex + 1 < candidates.length) {
          candidateIndex += 1;
          return run();
        }
        if (error) return resolve(safeErrorFromProcess(error));
        resolve(errorResult('invalid_response', 'The local transcription process returned an invalid response.'));
      });
    };
    run();
  });
}

function validateTranscript(result) {
  if (!result || result.ok !== true) return result || errorResult('invalid_response', 'The local transcription process returned an invalid response.');
  if (!Array.isArray(result.segments) || typeof result.text !== 'string') {
    return errorResult('invalid_response', 'The local transcription process returned an invalid transcript.');
  }
  const segments = [];
  for (const segment of result.segments) {
    const start = Number(segment && segment.start);
    const end = Number(segment && segment.end);
    const text = String((segment && segment.text) || '').replace(/\s+/g, ' ').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || !text || !Array.isArray(segment.words)) {
      return errorResult('invalid_response', 'The local transcription process returned invalid timing data.');
    }
    const words = [];
    for (const word of segment.words) {
      const wordStart = Number(word && word.start);
      const wordEnd = Number(word && word.end);
      const wordText = String((word && word.text) || '').replace(/\s+/g, ' ').trim();
      if (!Number.isFinite(wordStart) || !Number.isFinite(wordEnd) || wordStart < 0 || wordEnd < wordStart || !wordText) {
        return errorResult('invalid_response', 'The local transcription process returned invalid word timing data.');
      }
      words.push({ start: wordStart, end: wordEnd, text: wordText });
    }
    segments.push({ start, end, text, words });
  }
  const language = result.language == null ? null : String(result.language);
  const duration = result.duration == null
    ? (segments.length ? Math.max(...segments.map((segment) => segment.end)) : 0)
    : Number(result.duration);
  if (!Number.isFinite(duration) || duration < 0) return errorResult('invalid_response', 'The local transcription process returned invalid duration data.');
  return {
    ok: true,
    language,
    duration,
    segments,
    text: segments.map((segment) => segment.text).join(' '),
  };
}

async function checkTranscriber({ python, model, signal } = {}) {
  const py = resolvePython(python);
  const modelName = resolveModel(model);
  if (!modelName || modelName.length > 200) return errorResult('invalid_model', 'Choose a valid faster-whisper model name.');
  const result = await invoke({ operation: 'check', python, model: modelName, signal, timeoutMs: CHECK_TIMEOUT_MS });
  if (!result.ok) return result;
  return { ok: true, python: py, model: modelName, device: 'cpu', computeType: 'int8' };
}

async function transcribeDialogue({ mediaPath, language = null, python, model, signal, timeoutMs } = {}) {
  if (signal && signal.aborted) return errorResult('cancelled', 'Transcription was cancelled.');
  const filePath = String(mediaPath || '').trim();
  if (!filePath || !path.isAbsolute(filePath)) return errorResult('invalid_media_path', 'Choose a valid audio or video file.');
  try {
    if (!fs.statSync(filePath).isFile()) return errorResult('media_not_found', 'The selected audio or video file could not be found.');
  } catch {
    return errorResult('media_not_found', 'The selected audio or video file could not be found.');
  }
  const lang = language == null ? '' : String(language).trim();
  if (lang.length > 20 || /[\0\r\n]/.test(lang)) return errorResult('invalid_language', 'Choose a valid language code or leave language on Auto.');
  const result = await invoke({
    operation: 'transcribe',
    python,
    model,
    mediaPath: filePath,
    language: lang,
    signal,
    timeoutMs,
  });
  return validateTranscript(result);
}

module.exports = {
  checkTranscriber,
  transcribeDialogue,
  resolvePython,
  resolveModel,
};
