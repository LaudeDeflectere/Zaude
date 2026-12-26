// Append privacy-conscious generation records to a JSONL file.
// Only the fields listed below are ever copied from the caller's request.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;
const MAX_TEXT = 160;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).trim();
  if (!text || /[\u0000-\u001f\\/@]/.test(text) || text.includes('://')) return undefined;
  return text.slice(0, MAX_TEXT);
}

function finiteNumber(value, { integer = false, min = -Infinity, max = Infinity } = {}) {
  if (value === '' || value === null || value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    return undefined;
  }
  return number;
}

function assetBasename(value) {
  if (typeof value !== 'string' || !value.trim() || /[?#]|:\/\//.test(value)) return undefined;
  const name = path.posix.basename(value.trim().replace(/\\/g, '/'));
  return name !== '.' && name !== '..' ? cleanText(name) : undefined;
}

function projectRefAssets(request) {
  const values = [];
  const add = (value) => {
    const name = assetBasename(value);
    if (name && !values.includes(name)) values.push(name);
  };

  for (const key of ['ref', 'refmod', 'refmod2', 'backgroundImage', 'backgroundRefmod', 'firstFrame', 'lastFrame', 'video', 'dialogueAudio', 'latent', 'seedVideo']) {
    add(request[key]);
  }
  for (const ref of Array.isArray(request.refmods) ? request.refmods.slice(0, 32) : []) {
    if (isRecord(ref)) add(ref.file);
  }
  return values.length ? values : undefined;
}

function projectRequest(request) {
  if (!isRecord(request)) throw new TypeError('request must be an object');
  const out = {};
  const textFields = ['mode', 'backend', 'quality', 'resolution', 'aspect', 'refmodMode', 'model', 'modelId', 'preset'];
  for (const key of textFields) {
    const value = cleanText(request[key]);
    if (value === undefined) continue;
    if (key === 'mode' && !['text-render', 'refmod', 'auto', 'stylize', 'coverage', 'continue', 'upscale-esrgan', 'upscale-seedvr2', 'upscale-refmod', 'upscale-deno'].includes(value)) continue;
    if (key === 'backend' && !['local', 'modal', 'tranklena', 'remote', 'mannimmate', 'worker'].includes(value)) continue;
    if (key === 'refmodMode' && !['generate', 'continue'].includes(value)) continue;
    out[key] = value;
  }
  const numericFields = {
    seed: { integer: true },
    width: { integer: true, min: 1 },
    height: { integer: true, min: 1 },
    fps: { min: 0 },
    seconds: { min: 0 },
    steps: { integer: true, min: 1 },
    identityStrength: { min: 0, max: 1 },
    voiceStrength: { min: 0, max: 1 },
  };
  for (const [key, bounds] of Object.entries(numericFields)) {
    const value = finiteNumber(request[key], bounds);
    if (value !== undefined) out[key] = value;
  }
  const assets = projectRefAssets(request);
  if (assets) out.refAssetBasenames = assets;
  for (const key of ['model', 'lora', 'localLora']) {
    const name = assetBasename(request[key]);
    if (name) out[key] = name;
  }
  const cast = (Array.isArray(request.refmods) ? request.refmods : []).slice(0, 8).flatMap((ref) => {
    const file = assetBasename(ref?.file);
    if (!file) return [];
    const identityStrength = finiteNumber(ref.identityStrength, { min: 0, max: 1 });
    const voiceStrength = finiteNumber(ref.voiceStrength, { min: 0, max: 1 });
    return [{ file, identityStrength, voiceStrength }];
  });
  if (cast.length) out.refmods = cast;
  return out;
}

function promptHash(request) {
  const prompt = typeof request.prompt === 'string'
    ? request.prompt
    : (typeof request.objectPrompt === 'string' ? request.objectPrompt : '');
  return crypto.createHash('sha256').update(prompt, 'utf8').digest('hex');
}

// Backend text is untrusted and may contain private data. Redaction is best effort.
function diagnosticText(text, request, limit, tail = false) {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  // Redact before truncating so a boundary cannot expose part of a credential.
  let value = text;
  for (const key of ['prompt', 'objectPrompt', 'negativePrompt']) {
    if (typeof request[key] === 'string' && request[key].length) value = value.split(request[key]).join('[REDACTED]');
  }
  value = value
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [REDACTED]')
    .replace(/(["']?(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|credential|prompt|negative[_-]?prompt)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&]+)/gi, '$1[REDACTED]')
    .replace(/\b(?:sk|hf|ghp|github_pat)_[A-Za-z0-9_-]+\b/g, '[REDACTED]');
  return tail ? value.slice(-limit) : value.slice(0, limit);
}

function failureDiagnostics(result, request) {
  const diagnostics = {};
  if (Number.isInteger(result.code)) diagnostics.exitCode = result.code;
  const error = diagnosticText(result.error, request, 2048);
  const stderr = diagnosticText(result.stderr, request, 4096, true);
  if (error) diagnostics.error = error;
  if (stderr) diagnostics.stderr = stderr;
  return diagnostics;
}

function buildRecord(input, now = () => new Date()) {
  if (!isRecord(input)) throw new TypeError('record input must be an object');
  const event = input.event;
  if (!['start', 'end', 'inspection'].includes(event)) throw new TypeError('event must be "start", "end", or "inspection"');
  if (!isRecord(input.request)) throw new TypeError('request must be an object');

  const timestamp = now();
  const record = {
    schemaVersion: SCHEMA_VERSION,
    event,
    timestamp: timestamp instanceof Date ? timestamp.toISOString() : new Date(timestamp).toISOString(),
  };
  const jobId = cleanText(input.jobId);
  if (jobId !== undefined) record.jobId = jobId;
  record.parameters = projectRequest(input.request);
  record.promptSha256 = promptHash(input.request);

  if (event === 'end') {
    const result = isRecord(input.result) ? input.result : {};
    record.outcome = result.cancelled === true ? 'cancelled' : (result.dryRun === true ? 'dry-run' : (result.ok === true ? 'success' : 'failure'));
    if (record.outcome === 'failure') record.diagnostics = failureDiagnostics(result, input.request);
    const output = assetBasename(result.path);
    if (output) record.outputBasename = output;
    const durationMs = finiteNumber(input.durationMs, { integer: true, min: 0 });
    if (durationMs !== undefined) record.durationMs = durationMs;
  }
  if (event === 'inspection') {
    const { classification, expectedWords, recognizedWords, sharedPrefix, measuredReferenceSeconds,
      firstWordSeconds, lastWordSeconds, pictureSeconds } = input.result || {};
    if (!['match', 'no-speech', 'missing-ending', 'word-mismatch', 'speech-outlasts-picture'].includes(classification)) {
      throw new TypeError('inspection requires a recognized dialogue classification');
    }
    record.inspection = {
      classification,
      expectedWords: finiteNumber(expectedWords, { integer: true, min: 0 }),
      recognizedWords: finiteNumber(recognizedWords, { integer: true, min: 0 }),
      sharedPrefix: finiteNumber(sharedPrefix, { integer: true, min: 0 }),
      measuredReferenceSeconds: finiteNumber(measuredReferenceSeconds, { min: 0 }),
      firstWordSeconds: finiteNumber(firstWordSeconds, { min: 0 }),
      lastWordSeconds: finiteNumber(lastWordSeconds, { min: 0 }),
      pictureSeconds: finiteNumber(pictureSeconds, { min: 0 }),
    };
  }
  return record;
}

// Appends one schema-versioned JSON record. Errors intentionally reject to the caller.
async function appendGenerationRecord(filePath, input, { now } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new TypeError('filePath must be a non-empty string');
  const destination = path.resolve(filePath);
  const record = buildRecord(input, now || (() => new Date()));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const file = await fs.open(destination, 'a', 0o600);
  try {
    await file.chmod(0o600);
    await file.appendFile(`${JSON.stringify(record)}\n`, { encoding: 'utf8' });
  } finally {
    await file.close();
  }
  return record;
}

function createGenerationRecorder(filePath, warn = () => console.warn('Zaude could not write its generation history.')) {
  return async (data) => {
    try { await appendGenerationRecord(filePath, data); }
    catch { try { warn(); } catch { /* diagnostics must not stop a job */ } }
  };
}

module.exports = { SCHEMA_VERSION, projectRequest, buildRecord, appendGenerationRecord, createGenerationRecorder };
