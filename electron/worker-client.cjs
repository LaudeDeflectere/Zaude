// Zaude remote GPU worker client + persistent worker configuration.
// Pure HTTP/config helpers are testable with an injected fetch; no Electron imports here.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.config', 'zaude');
const DEFAULT_CONFIG_FILE = path.join(DEFAULT_CONFIG_DIR, 'workers.json');
const DEFAULT_TOKEN_FILE = path.join(os.homedir(), '.config', 'zaude', 'worker-token');
const DEFAULT_WORKER_URL = 'http://127.0.0.1:8788';

const DEFAULT_ROUTING = {
  prefer_worker_for_preview: true,
  auto_route_preview: false,
  auto_max_resolution: 320,
  auto_max_seconds: 4,
};

function expandHome(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text === '~') return os.homedir();
  if (text.startsWith('~/')) return path.join(os.homedir(), text.slice(2));
  return text;
}

function defaultWorkersConfig(tokenFile = DEFAULT_TOKEN_FILE) {
  const workers = [];
  if (fs.existsSync(expandHome(tokenFile))) {
    workers.push({
      id: 'rizzar-rtx2070s',
      name: 'Razer Blade 15',
      gpu_label: 'RTX 2070 Super Max-Q',
      url: DEFAULT_WORKER_URL,
      token_file: '~/.config/zaude/worker-token',
      token: '',
      enabled: true,
      priority: 50,
      kind: 'h3-worker',
      notes: 'Laptop MiniMax H3 FL2VA Q3_K_M / Q2_K text encoder / 4-step Turbo LoRA',
    });
  }
  return { version: 1, routing: { ...DEFAULT_ROUTING }, workers };
}

function isValidWorkerUrl(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeWorker(entry) {
  const id = String(entry && entry.id || '').trim().replace(/[^a-zA-Z0-9_.-]+/g, '-').slice(0, 64) || `worker-${Date.now().toString(36)}`;
  const url = String(entry && entry.url || '').trim().replace(/\/+$/, '');
  return {
    id,
    name: String(entry && entry.name || id).trim().slice(0, 80),
    gpu_label: String(entry && entry.gpu_label || '').trim().slice(0, 80),
    url,
    token_file: String(entry && entry.token_file || '').trim(),
    token: String(entry && entry.token || '').trim(),
    enabled: entry && entry.enabled !== false,
    priority: Number.isFinite(Number(entry && entry.priority)) ? Math.max(0, Math.min(100, Math.round(Number(entry.priority)))) : 50,
    kind: String(entry && entry.kind || 'h3-worker').trim() || 'h3-worker',
    notes: String(entry && entry.notes || '').trim().slice(0, 240),
  };
}

function loadWorkersConfig(filePath = DEFAULT_CONFIG_FILE, { seedIfMissing = true } = {}) {
  const file = expandHome(filePath) || DEFAULT_CONFIG_FILE;
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    saved = null;
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    const fresh = defaultWorkersConfig();
    if (seedIfMissing) {
      try { saveWorkersConfig(fresh, file); } catch { /* read-only home in tests */ }
    }
    return fresh;
  }
  const routing = { ...DEFAULT_ROUTING, ...(saved.routing && typeof saved.routing === 'object' ? saved.routing : {}) };
  const workers = Array.isArray(saved.workers) ? saved.workers.map(normalizeWorker).filter((w) => w.url && isValidWorkerUrl(w.url)) : [];
  return { version: 1, routing, workers };
}

function saveWorkersConfig(config, filePath = DEFAULT_CONFIG_FILE) {
  const file = expandHome(filePath) || DEFAULT_CONFIG_FILE;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const payload = { version: 1, routing: { ...DEFAULT_ROUTING, ...(config.routing || {}) }, workers: (config.workers || []).map(normalizeWorker) };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return payload;
}

function updateWorkersConfig(filePath, mutator) {
  const config = loadWorkersConfig(filePath, { seedIfMissing: false });
  const next = mutator(config) || config;
  return saveWorkersConfig(next, filePath);
}

function resolveToken(worker, { explicitTokenFile = '' } = {}) {
  if (worker && worker.token) return String(worker.token).trim();
  const candidates = [worker && worker.token_file, explicitTokenFile, insufficientTokenPath()].filter(Boolean);
  for (const candidate of candidates) {
    const file = expandHome(candidate);
    if (!file) continue;
    try {
      const token = fs.readFileSync(file, 'utf8').trim();
      if (token) return token;
    } catch { /* try next */ }
  }
  return '';
}

function insufficientTokenPath() {
  return DEFAULT_TOKEN_FILE;
}

class WorkerHttpError extends Error {
  constructor(message, { status = 0, code = 'worker_error', details = null } = {}) {
    super(message);
    this.name = 'WorkerHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

async function workerRequest(worker, method, pathname, { body = null, timeoutMs = 15000, fetchImpl = fetch, expect = 'json' } = {}) {
  const base = normalizeBaseUrl(worker && worker.url);
  if (!base || !isValidWorkerUrl(base)) throw new WorkerHttpError('Worker URL is invalid.', { code: 'invalid_url' });
  const token = resolveToken(worker);
  if (!token) throw new WorkerHttpError('Worker token is missing (set token or token_file).', { code: 'missing_token' });
  const headers = { Authorization: `Bearer ${token}`, Accept: expect === 'stream' ? '*/*' : 'application/json' };
  let payload = null;
  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), Math.max(500, Number(timeoutMs) || 15000));
  let res;
  try {
    res = await fetchImpl(`${base}${pathname}`, { method, headers, body: payload, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    const msg = error && error.message === 'timeout' ? `Worker request timed out after ${timeoutMs} ms.` : `Cannot reach worker at ${base}: ${error.message || error}`;
    throw new WorkerHttpError(msg, { code: 'unreachable' });
  }
  if (expect === 'stream') {
    if (!res.ok) {
      clearTimeout(timer);
      let errBody = null;
      try { errBody = await res.json(); } catch { /* ignore */ }
      const e = errBody && errBody.error ? errBody.error : {};
      throw new WorkerHttpError(e.message || `Worker returned HTTP ${res.status}`, { status: res.status, code: e.code || 'http_error', details: e.details || null });
    }
    return { res, clearTimer: () => clearTimeout(timer) };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const e = data && data.error ? data.error : {};
    throw new WorkerHttpError(e.message || `Worker returned HTTP ${res.status}`, { status: res.status, code: e.code || 'http_error', details: e.details || null });
  }
  return data;
}

async function probeWorker(worker, { full = true, fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const started = Date.now();
  try {
    const health = await workerRequest(worker, 'GET', '/health', { timeoutMs, fetchImpl });
    const result = {
      ok: true,
      online: true,
      latency_ms: Date.now() - started,
      health,
      error: null,
    };
    if (full) {
      try {
        result.system = await workerRequest(worker, 'GET', '/system', { timeoutMs, fetchImpl });
      } catch (error) {
        result.system_error = error.message || String(error);
      }
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      online: false,
      latency_ms: Date.now() - started,
      health: null,
      error: error.message || String(error),
      error_code: error.code || 'unreachable',
      status: error.status || 0,
    };
  }
}

const capabilitiesCache = new Map(); // key -> { at, capabilities }

async function fetchCapabilities(worker, { fetchImpl = fetch, timeoutMs = 8000, force = false } = {}) {
  const key = `${normalizeBaseUrl(worker.url)}|${resolveToken(worker).slice(0, 8)}`;
  const cached = capabilitiesCache.get(key);
  if (!force && cached && Date.now() - cached.at < 60_000) return cached.capabilities;
  const capabilities = await workerRequest(worker, 'GET', '/capabilities', { timeoutMs, fetchImpl });
  capabilitiesCache.set(key, { at: Date.now(), capabilities });
  return capabilities;
}

function clearCapabilitiesCache() {
  capabilitiesCache.clear();
}

async function testWorker(worker, { fetchImpl = fetch } = {}) {
  const steps = [];
  const started = Date.now();
  let health = null;
  let capabilities = null;
  let models = null;
  let preflight = null;
  try {
    health = await workerRequest(worker, 'GET', '/health', { timeoutMs: 6000, fetchImpl });
    steps.push({ name: 'connection + auth', ok: true, detail: `${worker.url} answered /health in ${Date.now() - started} ms` });
  } catch (error) {
    steps.push({ name: 'connection + auth', ok: false, detail: error.message || String(error) });
    return { ok: false, steps, latency_ms: Date.now() - started, error: error.message || String(error), error_code: error.code || 'unreachable' };
  }
  steps.push({ name: 'gpu available', ok: Boolean(health.gpu_available), detail: health.gpu ? `${health.gpu.name} · ${health.gpu.vram_used_mb}/${health.gpu.vram_total_mb} MB · ${health.gpu.temperature_c}°C` : 'no GPU telemetry' });
  const comfy = (health.checks && health.checks.comfyui) || {};
  steps.push({ name: 'backend installed', ok: Boolean(comfy.installed), detail: comfy.installed ? `ComfyUI ${comfy.version || '(version unknown)'} installed` : (comfy.installed_message || 'not installed') });
  steps.push({ name: 'backend ready', ok: Boolean(health.backend_ready), detail: comfy.running ? (comfy.required_nodes_missing && comfy.required_nodes_missing.length ? `missing nodes: ${comfy.required_nodes_missing.join(', ')}` : 'ComfyUI running with all H3/GGUF nodes') : (comfy.auto_start ? 'ComfyUI cold — auto-starts on first job' : 'ComfyUI not running and auto_start is disabled') });
  const modelCheck = (health.checks && health.checks.models) || {};
  steps.push({ name: 'model files', ok: Boolean(modelCheck.ok), detail: modelCheck.ok ? 'FL2VA Q3_K_M, Qwen3-VL Q2_K, video/audio VAE present' : (modelCheck.problems || []).join('; ') || 'model files invalid' });
  const sampling = (health.checks && health.checks.sampling) || {};
  steps.push({ name: 'turbo LoRA', ok: Boolean(sampling.ok), detail: `4-step ${sampling.turbo_lora_4step ? 'installed' : 'missing'}, 8-step ${sampling.turbo_lora_8step ? 'installed' : 'missing'}` });
  const battery = (health.checks && health.checks.battery) || {};
  steps.push({ name: 'battery policy', ok: Boolean(battery.ok), detail: battery.ok ? (battery.on_battery ? 'on battery (allowed by config)' : 'AC power') : (battery.reason || 'paused on battery') });
  steps.push({ name: 'worker enabled', ok: Boolean(health.enabled), detail: health.enabled ? 'enabled' : 'disabled' });
  try {
    capabilities = await fetchCapabilities(worker, { fetchImpl, force: true });
    steps.push({ name: 'capabilities', ok: true, detail: `${capabilities.model_family} · ${capabilities.quantization.diffusion} · conditioning ${Object.keys(capabilities.conditioning).filter((k) => capabilities.conditioning[k] === true).join(', ')}` });
  } catch (error) {
    steps.push({ name: 'capabilities', ok: false, detail: error.message || String(error) });
  }
  try {
    models = await workerRequest(worker, 'GET', '/models', { timeoutMs: 6000, fetchImpl });
    const invalid = (models.models || []).filter((m) => m.exists && !m.valid);
    steps.push({ name: 'model integrity', ok: invalid.length === 0, detail: invalid.length ? invalid.map((m) => `${m.role}: ${m.reason}`).join('; ') : 'all present files match expected sizes/magic' });
  } catch (error) {
    steps.push({ name: 'model integrity', ok: false, detail: error.message || String(error) });
  }
  try {
    preflight = await workerRequest(worker, 'GET', '/preflight', { timeoutMs: 8000, fetchImpl });
    const pf = preflight.preflight || {};
    steps.push({ name: 'memory preflight', ok: Boolean(pf.ok), detail: pf.message || (pf.ok ? 'ok' : 'failed') });
  } catch (error) {
    steps.push({ name: 'memory preflight', ok: false, detail: error.message || String(error) });
  }
  const ok = Boolean(health.ready_for_generation) && steps.filter((s) => !['backend ready', 'worker enabled'].includes(s.name)).every((s) => s.ok);
  return {
    ok,
    steps,
    latency_ms: Date.now() - started,
    health_summary: {
      worker_id: health.worker_id, worker_name: health.worker_name, version: health.version,
      levels: health.levels, enabled: health.enabled, ready_for_generation: health.ready_for_generation,
      errors: health.errors || [],
    },
    worker: { id: worker.id, name: worker.name, url: worker.url },
  };
}

async function getWorkerSnapshot(worker, { fetchImpl = fetch, forceCapabilities = false } = {}) {
  const probe = await probeWorker(worker, { full: true, fetchImpl });
  let capabilities = null;
  let capabilities_error = null;
  if (probe.online) {
    try {
      capabilities = await fetchCapabilities(worker, { fetchImpl, force: forceCapabilities });
    } catch (error) {
      capabilities_error = error.message || String(error);
    }
  }
  if (probe.online && probe.system) {
    const gpu = probe.system.gpu || {};
    if (gpu.name && !worker.gpu_label) worker = { ...worker, gpu_label: gpu.name };
  }
  return {
    id: worker.id,
    name: worker.name,
    url: worker.url,
    kind: worker.kind || 'h3-worker',
    gpu_label: worker.gpu_label || (probe.system && probe.system.gpu && probe.system.gpu.name) || '',
    enabled: worker.enabled,
    priority: worker.priority,
    token_file: worker.token_file ? 'configured' : '',
    token_set: Boolean(resolveToken(worker)),
    online: probe.online,
    latency_ms: probe.latency_ms,
    error: probe.error || null,
    error_code: probe.error_code || null,
    health: probe.health,
    system: probe.system || null,
    capabilities,
    capabilities_error,
    probed_at: new Date().toISOString(),
  };
}

async function submitJob(worker, payload, { fetchImpl = fetch } = {}) {
  const res = await workerRequest(worker, 'POST', '/jobs', { body: payload, timeoutMs: 20000, fetchImpl });
  return res.job;
}

async function getJob(worker, jobId, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const res = await workerRequest(worker, 'GET', `/jobs/${encodeURIComponent(jobId)}`, { timeoutMs, fetchImpl });
  return res.job;
}

async function cancelJob(worker, jobId, { fetchImpl = fetch } = {}) {
  const res = await workerRequest(worker, 'POST', `/jobs/${encodeURIComponent(jobId)}/cancel`, { timeoutMs: 10000, fetchImpl });
  return res.job;
}

async function getJobLogs(worker, jobId, { fetchImpl = fetch, tail = 100 } = {}) {
  return workerRequest(worker, 'GET', `/jobs/${encodeURIComponent(jobId)}/logs?tail=${tail}`, { timeoutMs: 10000, fetchImpl });
}

async function downloadResult(worker, jobId, destPath, { fetchImpl = fetch, timeoutMs = 300000 } = {}) {
  const { res, clearTimer } = await workerRequest(worker, 'GET', `/jobs/${encodeURIComponent(jobId)}/download`, { timeoutMs, fetchImpl, expect: 'stream' });
  try {
    const { Readable } = require('node:stream');
    const { pipeline } = require('node:stream/promises');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.part`;
    if (!res.body) throw new WorkerHttpError('Worker returned an empty result stream.', { code: 'download_failed' });
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    fs.renameSync(tmp, destPath);
    return fs.statSync(destPath).size;
  } finally {
    clearTimer();
  }
}

async function controlWorker(worker, action, extra = {}, { fetchImpl = fetch } = {}) {
  return workerRequest(worker, 'POST', '/control', { body: { action, ...extra }, timeoutMs: 15000, fetchImpl });
}

module.exports = {
  DEFAULT_ROUTING,
  DEFAULT_CONFIG_FILE,
  DEFAULT_TOKEN_FILE,
  DEFAULT_WORKER_URL,
  WorkerHttpError,
  expandHome,
  defaultWorkersConfig,
  isValidWorkerUrl,
  normalizeWorker,
  loadWorkersConfig,
  saveWorkersConfig,
  updateWorkersConfig,
  resolveToken,
  workerRequest,
  probeWorker,
  fetchCapabilities,
  clearCapabilitiesCache,
  testWorker,
  getWorkerSnapshot,
  submitJob,
  getJob,
  cancelJob,
  getJobLogs,
  downloadResult,
  controlWorker,
};
