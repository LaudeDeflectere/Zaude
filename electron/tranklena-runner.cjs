// Durable remote job client for the Tranklena job runner service.
//
// Uploads the job inputs to tranklena, starts a detached job there, then follows its events
// and downloads outputs. Network failures, sleep/suspend, or a closed laptop lid never fail
// the job: the runner on tranklena keeps executing and this client resumes polling when the
// connection returns. Only explicit cancellation cancels the remote job.
//
// Pure Node.js helper (no Electron imports) so it can be unit tested and reused by
// mannimmate.cjs / multishot.cjs / text-to-video.cjs callers.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const mannimmate = require('./mannimmate.cjs');
const textToVideo = require('./text-to-video.cjs');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'zaude');
const DEFAULT_CONFIG_FILE = path.join(CONFIG_DIR, 'remote-runner.json');
const DEFAULT_PENDING_FILE = path.join(CONFIG_DIR, 'remote-jobs.json');
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const activeJobs = new Map();

function configFile() {
  return process.env.ZAUDE_REMOTE_RUNNER_CONFIG || DEFAULT_CONFIG_FILE;
}

function pendingFile() {
  const cfg = configFile();
  return process.env.ZAUDE_REMOTE_JOBS_FILE || path.join(path.dirname(cfg), 'remote-jobs.json');
}

function testGuardActive() {
  // Keep `node --test` deterministic; remote runner tests opt in explicitly.
  return Boolean(process.env.NODE_TEST_CONTEXT) && process.env.ZAUDE_REMOTE_RUNNER_TEST !== '1';
}

function normalizeMachine(entry, fallbackToken = '') {
  const e = entry || {};
  const url = String(e.url || '').trim().replace(/\/+$/, '');
  const token = String(e.token || fallbackToken || '').trim();
  const id = String(e.id || e.machine_id || e.name || url || 'machine').trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64) || 'machine';
  return {
    id,
    name: String(e.name || e.host_name || id).trim(),
    url,
    token,
    enabled: e.enabled !== false,
    priority: Number.isFinite(Number(e.priority)) ? Number(e.priority) : 50,
    capabilities: Array.isArray(e.capabilities) ? e.capabilities.map(String) : null,
  };
}

function parseRunnerConfig(fileConfig = {}, env = process.env) {
  const fallbackToken = String(env.ZAUDE_REMOTE_RUNNER_TOKEN || fileConfig.token || '').trim();
  let machines = [];
  if (Array.isArray(fileConfig.machines)) machines = fileConfig.machines.map((m) => normalizeMachine(m, fallbackToken));
  const envUrl = String(env.ZAUDE_REMOTE_RUNNER_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) {
    machines = [normalizeMachine({ id: fileConfig.default_machine || 'env', name: 'Remote', url: envUrl, token: fallbackToken, priority: 100, capabilities: null }, fallbackToken)];
  } else if (!machines.length && String(fileConfig.url || '').trim()) {
    machines = [normalizeMachine({
      id: fileConfig.id || fileConfig.machine_id || 'default',
      name: fileConfig.name || fileConfig.host_name || 'Remote',
      url: fileConfig.url,
      token: fallbackToken,
      priority: 100,
      capabilities: fileConfig.capabilities || null,
    }, fallbackToken)];
  }
  machines = machines.filter((m) => m.enabled && m.url && m.token);
  let enabled = machines.length > 0 && fileConfig.enabled !== false;
  if (env.ZAUDE_REMOTE_RUNNER_DISABLE === '1') enabled = false;
  if (testGuardActive()) enabled = false;
  if (env.ZAUDE_REMOTE_RUNNER_FORCE === '1') enabled = machines.length > 0;
  const primary = machines[0] || { url: '', token: '', id: '' };
  return {
    enabled,
    url: primary.url,
    token: primary.token,
    machineId: primary.id,
    machines,
    connectTimeoutMs: Math.max(1000, Number(fileConfig.connect_timeout_ms) || 15000),
    pollWaitSec: Math.max(0, Math.min(30, Number(fileConfig.poll_wait_sec) || 20)),
    maxBackoffMs: Math.max(1000, Number(fileConfig.max_backoff_ms) || 10000),
  };
}

function loadRunnerConfig() {
  let saved = {};
  try {
    const p = configFile();
    if (fs.existsSync(p)) saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    saved = {};
  }
  return parseRunnerConfig(saved);
}

function machineEffectiveCapabilities(machine, health) {
  if (health && Array.isArray(health.capabilities)) return health.capabilities.map(String);
  if (machine && Array.isArray(machine.capabilities)) return machine.capabilities.map(String);
  return ['mannimmate', 'zidf', 'comfy']; // legacy runner capabilities
}

function machineSupports(machine, requirements = []) {
  const reqs = (Array.isArray(requirements) ? requirements : [requirements]).filter(Boolean);
  const caps = machineEffectiveCapabilities(machine, null);
  return reqs.every((r) => caps.includes(r));
}

function hasMachineFor(requirements = []) {
  const cfg = loadRunnerConfig();
  if (!cfg.enabled) return false;
  return cfg.machines.some((m) => m.enabled && machineSupports(m, requirements));
}

function enabled(requirements = null) {
  const cfg = loadRunnerConfig();
  if (!cfg.enabled) return false;
  if (requirements != null) return hasMachineFor(requirements);
  return true;
}

function withMachineConfig(cfg, machine) {
  return {
    ...cfg,
    url: machine.url,
    token: machine.token,
    machineId: machine.id,
    machineName: machine.name,
    machines: cfg.machines || [machine],
  };
}

async function selectRunnerConfig(requirements = [], { preferredId = '' } = {}) {
  const cfg = loadRunnerConfig();
  if (!cfg.enabled) return null;
  const reqs = (Array.isArray(requirements) ? requirements : [requirements]).filter(Boolean);
  const list = (cfg.machines || []).filter((m) => m.enabled);
  if (!list.length) return null;
  const probed = [];
  for (let order = 0; order < list.length; order += 1) {
    const m = list[order];
    let health = null;
    try {
      health = await requestJson(withMachineConfig(cfg, m), 'GET', '/health', undefined, { timeoutMs: 3500 });
    } catch { health = null; }
    const caps = machineEffectiveCapabilities(m, health);
    const online = Boolean(health && health.ok);
    const capable = reqs.every((r) => caps.includes(r));
    probed.push({ m, health, caps, online, capable, order });
  }
  probed.sort((a, b) => {
    const pa = preferredId && a.m.id === preferredId ? 1 : 0;
    const pb = preferredId && b.m.id === preferredId ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.m.priority !== b.m.priority) return b.m.priority - a.m.priority;
    return a.order - b.order;
  });
  const chosen = probed.find((x) => x.online && x.capable)
    || probed.find((x) => x.capable)
    || null;
  return chosen ? withMachineConfig(cfg, chosen.m) : null;
}

function configForPendingRecord(cfg, rec) {
  if (!rec) return cfg;
  const machineId = rec.machineId || rec.machine_id;
  if (machineId && Array.isArray(cfg.machines)) {
    const m = cfg.machines.find((x) => x.id === machineId);
    if (m && m.url) return withMachineConfig(cfg, m);
  }
  if (rec.runnerUrl && String(rec.runnerUrl).trim()) {
    return { ...cfg, url: String(rec.runnerUrl).trim().replace(/\/+$/, ''), token: rec.runnerToken || cfg.token, machineId: machineId || 'recorded' };
  }
  return cfg;
}

function sanitizeJobId(id) {
  const clean = String(id || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+/, '').slice(0, 90);
  return clean || `job-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function isTransientError(error) {
  if (!error) return true;
  if (error.fatal) return false;
  const status = Number(error.status || 0);
  if (status) return status >= 500 || status === 408 || status === 429;
  return true; // connection reset, timeout, refused, DNS, EHOSTUNREACH, socket hang up, etc.
}

function sleep(ms, state) {
  return new Promise((resolve) => {
    if (state && state.cancelled) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (state && state.cancelWaiters) state.cancelWaiters.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(10, ms));
    if (state && state.cancelWaiters) state.cancelWaiters.add(finish);
  });
}

function abortableState() {
  const state = {
    cancelled: false,
    cancelWaiters: new Set(),
    wake() {
      for (const fn of Array.from(this.cancelWaiters || [])) fn();
    },
    cancel() {
      this.cancelled = true;
      this.wake();
    },
  };
  return state;
}

function requestJson(cfg, method, route, body, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(cfg.url + route); } catch (e) { e.fatal = true; reject(e); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body !== undefined && body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
        if (res.statusCode >= 200 && res.statusCode < 300) return finish(resolve, data);
        const err = new Error((data && data.error) || `Remote runner HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        err.data = data;
        if (res.statusCode === 401 || res.statusCode === 403) err.fatal = true;
        finish(reject, err);
      });
      res.on('error', (e) => finish(reject, e));
    });
    req.setTimeout(Math.max(500, timeoutMs), () => {
      const e = new Error('Remote runner request timed out');
      e.code = 'ETIMEDOUT';
      try { req.destroy(e); } catch { /* ignore */ }
    });
    req.on('error', (e) => finish(reject, e));
    if (payload) req.write(payload);
    req.end();
  });
}

async function withRetry(cfg, state, fn, { onRetry, timeoutMs = 30000 } = {}) {
  let attempt = 0;
  let warned = false;
  while (true) {
    if (state && state.cancelled) throw Object.assign(new Error('Cancelled'), { cancelled: true, fatal: true });
    try {
      const out = await fn(attempt);
      if (warned) {
        warned = false;
        if (onRetry) onRetry({ reconnected: true, attempt });
      }
      return out;
    } catch (e) {
      if (!isTransientError(e)) throw e;
      attempt += 1;
      if (!warned) {
        warned = true;
        if (onRetry) onRetry({ reconnected: false, attempt, error: e });
      }
      const delay = Math.min(cfg.maxBackoffMs, 500 * Math.pow(2, Math.min(attempt - 1, 5)));
      await sleep(delay, state);
    }
  }
}

// ---------- uploads / downloads ----------

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => h.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

function uploadFileOnce(cfg, jobId, file) {
  return new Promise((resolve, reject) => {
    const route = `/uploads/${encodeURIComponent(jobId)}/${encodeURIComponent(file.key)}?name=${encodeURIComponent(file.name)}`;
    const u = new URL(cfg.url + route);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/octet-stream',
      'Content-Length': file.size,
      'X-Content-Sha256': file.sha256,
    };
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      method: 'POST',
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { /* ignore */ }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(data);
        const err = new Error((data && data.error) || `Upload failed: HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 408 && res.statusCode !== 429) err.fatal = true;
        reject(err);
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (Buffer.isBuffer(file.buffer)) {
      req.end(file.buffer);
    } else {
      const stream = fs.createReadStream(file.path);
      stream.on('error', (e) => { try { req.destroy(e); } catch { /* ignore */ } reject(e); });
      stream.pipe(req);
    }
  });
}

async function uploadFile(cfg, state, jobId, file) {
  if (!file.sha256) {
    file.sha256 = Buffer.isBuffer(file.buffer) ? crypto.createHash('sha256').update(file.buffer).digest('hex') : await hashFile(file.path);
  }
  return withRetry(cfg, state, () => uploadFileOnce(cfg, jobId, file), {
    onRetry: ({ reconnected, error }) => {
      if (!reconnected) {
        // keep quiet unless a connection failure lasts; caller can log submit retries
      }
    },
  });
}

function httpGetBuffer(cfg, route, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(cfg.url + route); } catch (e) { e.fatal = true; reject(e); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: '*/*' },
    }, (res) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), contentType: res.headers['content-type'] || '' }));
        res.on('error', reject);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const err = new Error(`Download failed: HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 408) err.fatal = true;
        reject(err);
      });
    });
    req.setTimeout(Math.max(1000, timeoutMs), () => {
      const e = new Error('Download timed out');
      e.code = 'ETIMEDOUT';
      try { req.destroy(e); } catch { /* ignore */ }
    });
    req.on('error', reject);
    req.end();
  });
}

function downloadFileOnce(cfg, state, route, destPath, { timeoutMs = 1800000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(cfg.url + route);
    const lib = u.protocol === 'https:' ? https : http;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.part.${process.pid}.${Date.now()}`;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: '*/*' },
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        const err = new Error(`Download failed: HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 408) err.fatal = true;
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        reject(err);
        return;
      }
      const out = fs.createWriteStream(tmp);
      let size = 0;
      res.on('data', (c) => { size += c.length; });
      res.pipe(out);
      out.on('error', (e) => { try { res.destroy(); } catch { /* ignore */ } fs.rmSync(tmp, { force: true }); reject(e); });
      out.on('finish', () => {
        out.close((err) => {
          if (err) { fs.rmSync(tmp, { force: true }); reject(err); return; }
          try {
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true });
            fs.renameSync(tmp, destPath);
            resolve({ size, path: destPath });
          } catch (e) {
            try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
            reject(e);
          }
        });
      });
      res.on('error', (e) => { try { out.destroy(); } catch { /* ignore */ } fs.rmSync(tmp, { force: true }); reject(e); });
    });
    req.setTimeout(timeoutMs, () => {
      const e = new Error('Download timed out');
      e.code = 'ETIMEDOUT';
      try { req.destroy(e); } catch { /* ignore */ }
    });
    req.on('error', reject);
    req.end();
  });
}

async function downloadFile(cfg, state, route, destPath, opts = {}) {
  return withRetry(cfg, state, () => downloadFileOnce(cfg, state, route, destPath, opts), {
    onRetry: ({ reconnected, attempt, error }) => {
      if (opts.onStatus && !reconnected && attempt === 1) {
        opts.onStatus({ type: 'stdout', text: `Connection lost while downloading ${path.basename(destPath)} (${error.message}); will resume when Tranklena is reachable…` });
      }
    },
  });
}

// ---------- pending job journal ----------

function readPending() {
  try {
    const raw = fs.readFileSync(pendingFile(), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writePending(data) {
  try {
    const file = pendingFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* non-fatal */ }
}

function rememberPending(rec) {
  const data = readPending();
  data[rec.id] = rec;
  writePending(data);
}

function updatePending(id, patch) {
  const data = readPending();
  if (!data[id]) return;
  data[id] = { ...data[id], ...patch };
  writePending(data);
}

function forgetPending(id) {
  const data = readPending();
  if (data[id]) {
    delete data[id];
    writePending(data);
  }
}

// ---------- mannimmate request preparation ----------

function addFile(files, key, filePath, nameHint) {
  if (filePath && Buffer.isBuffer(filePath)) {
    files.push({ key, name: nameHint || `${key}.txt`, buffer: filePath, size: filePath.length });
    return;
  }
  const st = fs.statSync(filePath);
  files.push({ key, name: nameHint || path.basename(filePath), path: filePath, size: st.size });
}

function buildMannimmateRemoteSpec({ request }) {
  const built = mannimmate.buildCommand(request, { promptFile: '{{file:prompt}}', outDir: '' });
  if (!built.ok) return built;
  const files = [];
  const args = built.args.slice();
  if (built.promptContent !== undefined) {
    const buf = Buffer.from(built.promptContent, 'utf8');
    files.push({ key: 'prompt', name: 'prompt.txt', buffer: buf, size: buf.length });
  }
  const pathFlags = new Set(['--ref', '--background', '--video', '--image', '--latent', '--seed-video']);
  let fileNo = 0;
  const addPathRef = (value) => {
    if (!value || value.startsWith('{{file:')) return { ok: true, value };
    let p = value;
    try { if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1)); } catch { /* ignore */ }
    if (p && fs.existsSync(p) && fs.statSync(p).isFile()) {
      const key = `file${++fileNo}`;
      addFile(files, key, p);
      return { ok: true, value: `{{file:${key}}}` };
    }
    return { ok: false, missing: value };
  };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--prompt-file' && args[i + 1] === '{{file:prompt}}') continue;
    if (a === '--refmod' && i + 1 < args.length) {
      const parts = String(args[i + 1]).split('|');
      const res = addPathRef(parts[0]);
      if (res.ok && res.value !== parts[0]) {
        parts[0] = res.value;
        args[i + 1] = parts.join('|');
      }
      // A bare name/slug stays unchanged so the remote Mannimmate can resolve its installed RefMod.
      continue;
    }
    if (pathFlags.has(a) && i + 1 < args.length) {
      const original = args[i + 1];
      const res = addPathRef(original);
      if (res.ok) {
        if (res.value !== original) args[i + 1] = res.value;
      } else if (a === '--latent') {
        // A saved latent may live in the remote ComfyUI latent library by name.
      } else if (original && (/^[A-Za-z]:[\\/]/.test(original) || original.startsWith('/') || original.startsWith('~'))) {
        return { ok: false, error: `Input file not found for ${a}: ${original}` };
      }
    }
  }
  return { ok: true, args, files, mode: built.mode, dryRun: Boolean(request && request.dryRun), promptContent: built.promptContent };
}

function buildZidfRemoteSpec({ file, localOutDir, kind, flags }) {
  const isStoryboard = kind === 'storyboard';
  const args = [
    isStoryboard ? 'storyboard' : 'render',
    '{{file:zidf}}',
    '--out', '{{out_dir}}',
    '--url', '{{comfy_url}}',
    ...(Array.isArray(flags) ? flags : []),
  ];
  const files = [];
  if (!file || !fs.existsSync(file)) return { ok: false, error: `File not found: ${file || '(missing)'}` };
  addFile(files, 'zidf', file, path.basename(file));
  return { ok: true, args, files, kind: isStoryboard ? 'storyboard' : 'render', localOutDir };
}

async function submitRemoteJob(cfg, state, spec, { onEvent } = {}) {
  const jobId = spec.id;
  const files = spec.files || [];
  // If this job already exists remotely (e.g. retry after a reconnection), skip uploads.
  let existing = false;
  try {
    const probe = await withRetry(cfg, state, () => requestJson(cfg, 'GET', `/jobs/${encodeURIComponent(jobId)}?since=999999999&wait=0`, undefined, { timeoutMs: cfg.connectTimeoutMs }), {
      onRetry: ({ reconnected, error }) => {
        if (onEvent && !reconnected) onEvent({ type: 'stdout', text: `Cannot reach Tranklena job runner (${error.message}); retrying…` });
        if (onEvent && reconnected) onEvent({ type: 'stdout', text: 'Tranklena job runner reachable again.' });
      },
    });
    if (probe && probe.job) existing = true;
  } catch (e) {
    if (e && e.status === 404) existing = false;
    else if (e && e.fatal) throw e;
    else {
      // probe network retry already waited; continue to upload (which will retry)
    }
  }
  if (!existing) {
    for (const f of files) {
      await uploadFile(cfg, state, jobId, f);
    }
    const payload = {
      id: jobId,
      kind: spec.kind,
      label: spec.label || spec.kind,
      args: spec.args,
      files: files.map((f) => ({ key: f.key, name: f.name, size: f.size, sha256: f.sha256 })),
      timeout_sec: spec.timeout_sec || undefined,
    };
    if (spec.task !== undefined) payload.task = spec.task;
    if (spec.runtime !== undefined) payload.runtime = spec.runtime;
    if (spec.env !== undefined) payload.env = spec.env;
    await withRetry(cfg, state, async () => {
      try {
        return await requestJson(cfg, 'POST', '/jobs', payload, { timeoutMs: 30000 });
      } catch (e) {
        if (e && e.status === 409) return { ok: true, existing: true };
        throw e;
      }
    }, {
      onRetry: ({ reconnected, error }) => {
        if (onEvent && !reconnected) onEvent({ type: 'stdout', text: `Cannot submit to Tranklena job runner (${error.message}); retrying…` });
      },
    });
  }
  return { jobId, existing };
}

// ---------- polling / event handling ----------

function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

function mapRemoteToLocal(remotePath, outputRoot, localOutDir) {
  if (!remotePath || !outputRoot || !localOutDir) return null;
  const rp = normalizePath(remotePath);
  const root = normalizePath(outputRoot);
  if (rp === root) return localOutDir;
  if (root && rp.toLowerCase().startsWith(root.toLowerCase() + '/')) {
    const rel = rp.slice(root.length + 1);
    const safe = safeJoin(localOutDir, rel);
    return safe;
  }
  return null;
}

function safeJoin(baseDir, rel) {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, ...String(rel).split('/').filter(Boolean));
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`Unsafe output path: ${rel}`);
  return target;
}

function mapRemoteFile(remotePath, job, localOutDir, outputs) {
  const direct = mapRemoteToLocal(remotePath, job && job.output_root, localOutDir);
  if (direct) return direct;
  const rp = normalizePath(remotePath);
  const list = outputs || [];
  const bySuffix = list.find((o) => rp.toLowerCase().endsWith('/' + String(o.rel).toLowerCase()) || rp.toLowerCase() === String(o.rel).toLowerCase());
  if (bySuffix) return safeJoin(localOutDir, bySuffix.rel);
  const base = path.basename(rp);
  const byName = list.find((o) => path.basename(String(o.rel)) === base);
  if (byName) return safeJoin(localOutDir, byName.rel);
  return null;
}

function rewriteRemoteTextPaths(text, outputRoot, localOutDir) {
  if (!text || !outputRoot || !localOutDir) return text;
  const root = normalizePath(outputRoot);
  const rootLower = root.toLowerCase();
  const rewrite = (val) => {
    if (typeof val === 'string') {
      const n = normalizePath(val);
      if (root && n.toLowerCase().startsWith(rootLower + '/')) {
        const rel = n.slice(root.length + 1);
        try { return safeJoin(localOutDir, rel); } catch { return val; }
      }
      return val;
    }
    if (Array.isArray(val)) return val.map(rewrite);
    if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) val[k] = rewrite(val[k]);
      return val;
    }
    return val;
  };
  if (text.startsWith('@@ZIDF@@')) {
    try {
      const obj = JSON.parse(text.slice('@@ZIDF@@'.length));
      return '@@ZIDF@@' + JSON.stringify(rewrite(obj));
    } catch { return text; }
  }
  return text;
}

async function pollJob({ cfg, state, jobId, lastSeq = 0, onJob, onEvent, onStatus, onPreview, outputRoot = '' }) {
  let seq = Number(lastSeq) || 0;
  let disconnected = false;
  const waitSec = cfg.pollWaitSec;
  while (true) {
    if (state.cancelled) {
      try { await requestJson(cfg, 'POST', `/jobs/${encodeURIComponent(jobId)}/cancel`, {}, { timeoutMs: 8000 }); } catch { /* retry on next loop if still running */ }
    }
    try {
      const route = `/jobs/${encodeURIComponent(jobId)}?since=${seq}&wait=${waitSec}`;
      const res = await requestJson(cfg, 'GET', route, undefined, { timeoutMs: Math.max(15000, (waitSec + 15) * 1000) });
      if (disconnected) {
        disconnected = false;
        if (onEvent) onEvent({ type: 'stdout', text: 'Reconnected to Tranklena; remote job is still running there.' });
      }
      const job = (res && res.job) || {};
      if (job.output_root) outputRoot = job.output_root;
      const events = Array.isArray(res && res.events) ? res.events : [];
      for (const ev of events) {
        if (ev.seq > seq) seq = ev.seq;
        if (onJob) onJob(job);
        if (onEvent) onEvent({ type: 'remote-event', event: ev, job });
      }
      if (onStatus) onStatus(job, { seq, outputRoot });
      if (onPreview && Number(job.preview_seq || 0) > Number(state.lastPreviewSeq || 0)) {
        const n = Number(job.preview_seq || 0);
        try {
          const buf = await httpGetBuffer(cfg, `/jobs/${encodeURIComponent(jobId)}/preview?seq=${n}`, { timeoutMs: 20000 });
          state.lastPreviewSeq = n;
          onPreview({ buffer: buf.buffer, contentType: buf.contentType, job });
        } catch { /* preview is best-effort; keep polling */ }
      }
      if (job.status && TERMINAL.has(job.status)) {
        return { job, lastSeq: seq, outputRoot };
      }
    } catch (e) {
      if (e && e.fatal && !state.cancelled) throw e;
      if (e && e.status === 404 && !state.cancelled) {
        const err = new Error('Remote job was not found on Tranklena (runner storage may have been cleared).');
        err.fatal = true;
        throw err;
      }
      if (!disconnected) {
        disconnected = true;
        const msg = state.cancelled
          ? 'Tranklena is unreachable while cancelling; the cancellation will be sent when the connection returns.'
          : 'Connection to Tranklena lost — the job keeps running on the remote GPU; Zaude will reconnect automatically.';
        if (onEvent) onEvent({ type: 'stdout', text: `${msg} (${(e && e.message) || e})` });
      }
      await sleep(Math.min(8000, 1000 * Math.pow(1.5, Math.min(5, Number(state.retryCount = (state.retryCount || 0) + 1)))), state);
      if (state.cancelled) {
        // Keep trying to deliver cancel request even if poll connection is down.
        try { await requestJson(cfg, 'POST', `/jobs/${encodeURIComponent(jobId)}/cancel`, {}, { timeoutMs: 8000 }); } catch { /* next loop */ }
        return { job: { id: jobId, status: 'cancelled', error: 'Cancelled on request' }, lastSeq: seq, outputRoot, localCancel: true };
      }
      continue;
    }
  }
}

async function downloadOutputs({ cfg, state, jobId, job, outputRoot, outDir, onEvent, onProgress }) {
  const outputs = Array.isArray(job.outputs) ? job.outputs : [];
  const downloaded = [];
  const localMap = new Map();
  for (const o of outputs) {
    const rel = String(o.rel || '');
    if (!rel) continue;
    const dst = safeJoin(outDir, rel);
    // Progressive sync may already have fetched this file. Trust a matching size to avoid re-downloading large takes.
    let skip = false;
    try {
      if (fs.existsSync(dst)) {
        const st = fs.statSync(dst);
        if (st.isFile() && Number(o.size) > 0 && st.size === Number(o.size)) skip = true;
      }
    } catch { /* re-download */ }
    if (!skip) {
      await downloadFile(cfg, state, `/jobs/${encodeURIComponent(jobId)}/file?rel=${encodeURIComponent(rel)}`, dst, {
        onStatus: onEvent,
      });
    }
    downloaded.push({ rel, path: dst, size: o.size });
    localMap.set(rel, dst);
    if (onProgress) onProgress(rel);
  }
  return { downloaded, localMap };
}

function startLiveOutputSync({ cfg, state, jobId, outDir, intervalMs = 8000, onEvent = null }) {
  let stopped = false;
  let busy = false;
  let timer = null;
  const signatures = new Map();
  const syncOnce = async () => {
    if (busy || stopped || state.cancelled) return;
    busy = true;
    try {
      let res;
      try {
        res = await requestJson(cfg, 'GET', `/jobs/${encodeURIComponent(jobId)}/outputs`, undefined, { timeoutMs: 12000 });
      } catch (e) {
        if (e && e.status === 404) { // older runner has no live-output listing endpoint
          stopped = true;
          if (timer) { clearInterval(timer); timer = null; }
        }
        return;
      }
      const list = Array.isArray(res && res.outputs) ? res.outputs : [];
      for (const item of list) {
        if (!item || !item.rel) continue;
        const rel = normalizePath(item.rel);
        let local;
        try { local = safeJoin(outDir, rel); } catch { continue; }
        let st = null;
        try { if (fs.existsSync(local)) st = fs.statSync(local); } catch { st = null; }
        if (st && st.isFile() && Number(item.size) > 0 && st.size === Number(item.size)) continue;
        const sig = `${Number(item.size)}:${Number(item.mtime_ms || 0)}`;
        if (signatures.get(rel) !== sig) {
          // File may still be written; wait for one unchanged poll before downloading.
          signatures.set(rel, sig);
          continue;
        }
        const tmp = `${local}.live.${process.pid}.part`;
        try {
          await downloadFile(cfg, state, `/jobs/${encodeURIComponent(jobId)}/file?rel=${encodeURIComponent(rel)}`, tmp, { timeoutMs: 600000 });
          let good = true;
          try {
            if (Number(item.size) > 0 && fs.statSync(tmp).size !== Number(item.size)) good = false;
          } catch { good = false; }
          if (!good) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } continue; }
          fs.mkdirSync(path.dirname(local), { recursive: true });
          if (fs.existsSync(local)) fs.rmSync(local, { force: true });
          fs.renameSync(tmp, local);
          if (onEvent) { try { onEvent({ type: 'synced', rel, path: local }); } catch { /* ignore */ } }
        } catch {
          try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        }
      }
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => { syncOnce().catch(() => {}); }, intervalMs);
  return {
    stop() {
      stopped = true;
      if (timer) { clearInterval(timer); timer = null; }
    },
    async flush() {
      for (let i = 0; i < 80 && busy; i += 1) await sleep(100, state);
    },
    syncOnce,
  };
}

function mapObjectPaths(value, job, outDir, outputs) {
  if (typeof value === 'string') {
    const mapped = mapRemoteFile(value, job, outDir, outputs);
    return mapped || value;
  }
  if (Array.isArray(value)) return value.map((v) => mapObjectPaths(v, job, outDir, outputs));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapObjectPaths(v, job, outDir, outputs);
    return out;
  }
  return value;
}

function scanTaskForFiles(value, addLocalFile, seen, skipKeys = null) {
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw || raw.length > 4096) return value;
    let expanded = raw;
    try { if (expanded.startsWith('~')) expanded = path.join(os.homedir(), expanded.slice(1)); } catch { /* ignore */ }
    let st = null;
    try { st = fs.statSync(expanded); } catch { st = null; }
    if (st && st.isFile()) {
      const key = addLocalFile(expanded, st.size, seen);
      return `{{file:${key}}}`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => scanTaskForFiles(v, addLocalFile, seen, skipKeys));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (skipKeys && skipKeys.has(k)) { out[k] = v; continue; }
      out[k] = scanTaskForFiles(v, addLocalFile, seen, skipKeys);
    }
    return out;
  }
  return value;
}

function runNodeTask({
  handler,
  request = {},
  options = {},
  outDir,
  previewDir = '',
  jobId = '',
  machineId = '',
  requirements = ['zaude_task', 'node', 'comfy'],
  onEvent = () => {},
}) {
  const emit = (payload) => { try { onEvent && onEvent(payload); } catch { /* UI listener must not kill job */ } };
  const cfg0 = loadRunnerConfig();
  if (!cfg0.enabled) {
    return { promise: Promise.resolve({ ok: false, error: 'Remote runner is disabled or not configured.' }), cancel: () => {} };
  }
  if (!handler) return { promise: Promise.resolve({ ok: false, error: 'Remote task handler is missing.' }), cancel: () => {} };
  const id = sanitizeJobId(jobId || `task-${handler}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
  const state = abortableState();
  const files = [];
  const seenPaths = new Map();
  let fileNo = 0;
  const addLocalFile = (filePath, size, seen) => {
    if (seen.has(filePath)) return seen.get(filePath);
    const key = `in${++fileNo}`;
    const existing = files.find((f) => f.path === filePath);
    if (existing) { seen.set(filePath, existing.key); return existing.key; }
    files.push({ key, name: path.basename(filePath), path: filePath, size });
    seen.set(filePath, key);
    return key;
  };
  // Remote RefMods live in the GPU machine's ComfyUI refmod library; never upload their names as local paths.
  const skipKeys = new Set(['refmods', 'refmod', 'refmod2', 'backgroundRefmod', 'refmodName', 'refmod2Name']);
  const rewrittenRequest = scanTaskForFiles(request || {}, addLocalFile, seenPaths, skipKeys);
  const rewrittenOptions = scanTaskForFiles(options || {}, addLocalFile, seenPaths, skipKeys);
  const task = { handler, request: rewrittenRequest, options: rewrittenOptions };
  const pending = {
    id,
    kind: 'zaude_task',
    handler,
    label: `${handler} remote task`,
    createdAt: new Date().toISOString(),
    outDir,
    previewDir,
    submitted: false,
    lastSeq: 0,
    jobId: id,
  };
  rememberPending(pending);
  activeJobs.set(id, {
    cancel: () => {
      state.cancel();
      const c = state.cfg;
      if (c) requestJson(c, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {});
    },
  });
  const promise = (async () => {
    let liveSync = null;
    try {
      fs.mkdirSync(outDir, { recursive: true });
      const cfg = await selectRunnerConfig(requirements, { preferredId: machineId });
      if (!cfg) return { ok: false, error: `No connected remote machine supports this job (${requirements.join(' + ')}).` };
      state.cfg = cfg;
      updatePending(id, { runnerUrl: cfg.url, machineId: cfg.machineId || '', submitted: false });
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled' }; }
      const spec = { id, kind: 'zaude_task', label: pending.label, args: [], task, files };
      await submitRemoteJob(cfg, state, spec, {
        onEvent: (ev) => {
          if (ev && ev.type === 'stdout') emit({ type: 'stdout', text: ev.text });
        },
      });
      updatePending(id, { submitted: true, runnerUrl: cfg.url, machineId: cfg.machineId || '' });
      const target = cfg.machineName || cfg.machineId || 'remote machine';
      emit({ type: 'stdout', text: `Queued ${handler} as packet ${id} on ${target}; safe to close the laptop while it runs.` });
      liveSync = startLiveOutputSync({
        cfg, state, jobId: id, outDir,
        onEvent: (synced) => emit({ type: 'stdout', text: `Downloaded ${synced.rel} from ${target}` }),
      });
      let lastProgress = null;
      const result = await pollJob({
        cfg, state, jobId: id, lastSeq: 0,
        onJob: () => {},
        onEvent: (rm) => {
          if (!rm || rm.type !== 'remote-event') return;
          const ev = rm.event;
          const job = rm.job || {};
          if (ev.stream === 'stderr') {
            emit({ type: 'stderr', text: ev.text });
            return;
          }
          const text = String(ev.text || '');
          if (text.startsWith('@@ZAUDE@@')) {
            try {
              const obj = JSON.parse(text.slice('@@ZAUDE@@'.length));
              if (obj && obj.type === 'preview') return; // preview frames arrive through /preview
              if (obj && typeof obj.progress === 'number' && obj.progress > 0 && obj.progress < 1) lastProgress = obj.progress;
              emit(obj);
            } catch { emit({ type: 'stdout', text }); }
          } else if (text.trim()) {
            emit({ type: 'stdout', text });
            if (job.progress_label && Number(job.step || 0) !== Number(lastProgress?.step || -1)) {
              lastProgress = { step: job.step, progress: job.progress };
              emit({
                type: 'progress',
                progress: typeof job.progress === 'number' ? job.progress : null,
                step: Number(job.step || 0),
                totalSteps: Number(job.total_steps || 0) || 1,
                label: job.progress_label || 'Working remotely…',
              });
            }
          }
        },
        onStatus: (job, meta) => {
          if (Number(job.event_count || 0) > Number(state.lastSavedSeq || 0) && meta.seq) {
            state.lastSavedSeq = Number(job.event_count || 0);
            updatePending(id, { lastSeq: Number(meta.seq || 0), submitted: true });
          }
        },
        onPreview: ({ buffer, contentType, job }) => {
          try {
            if (!previewDir) return;
            fs.mkdirSync(previewDir, { recursive: true });
            const ext = /png/i.test(contentType || '') || (buffer[0] === 0x89 && buffer[1] === 0x50) ? '.png' : '.jpg';
            const out = path.join(previewDir, `live-${id}${ext}`);
            const tmp = `${out}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buffer);
            fs.renameSync(tmp, out);
            emit({
              type: 'preview',
              previewPath: out,
              step: Math.max(1, Number(job.step || 1)),
              totalSteps: Number(job.total_steps || 1),
              progress: typeof job.progress === 'number' ? Math.min(0.99, job.progress) : null,
              etaSec: typeof job.eta_sec === 'number' ? Math.round(job.eta_sec) : null,
            });
          } catch { /* preview best effort */ }
        },
      });
      if (liveSync) { liveSync.stop(); await liveSync.flush(); }
      const job = result.job;
      if (result.localCancel || state.cancelled || job.status === 'cancelled') {
        forgetPending(id);
        return { ok: false, cancelled: true, error: 'Cancelled' };
      }
      if (job.status !== 'completed') {
        forgetPending(id);
        const msg = (job.result && job.result.error) || job.error || `${handler} failed on remote machine`;
        return { ok: false, error: msg, remoteJobId: id };
      }
      emit({ type: 'progress', progress: 0.99, label: `Collecting ${handler} outputs from ${target}…` });
      const { downloaded } = await downloadOutputs({ cfg, state, jobId: id, job, outputRoot: result.outputRoot, outDir, onEvent: emit });
      const outputList = (job.outputs && job.outputs.length) ? job.outputs : downloaded.map((d) => ({ rel: d.rel, size: d.size }));
      const rawResult = job.result || { ok: true };
      const mapped = mapObjectPaths(rawResult, job, outDir, outputList);
      forgetPending(id);
      const ok = mapped && mapped.ok !== false;
      return {
        ...(mapped && typeof mapped === 'object' ? mapped : { result: mapped }),
        ok,
        ...(ok ? {} : { error: (mapped && mapped.error) || `${handler} failed` }),
        remoteJobId: id,
        remoteOutputs: downloaded.map((d) => d.path),
        machineId: cfg.machineId || '',
      };
    } catch (e) {
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled' }; }
      return { ok: false, error: (e && e.message) || String(e), remoteJobId: id };
    } finally {
      if (liveSync) liveSync.stop();
      activeJobs.delete(id);
    }
  })();
  return { promise, cancel: () => {
    state.cancel();
    const c = state.cfg;
    if (c) requestJson(c, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {});
  } };
}

function emitMannimmateProgress(emit, ev, job, state, calcEta) {
  let prog = typeof ev.progress === 'number' ? Math.max(0, Math.min(1, ev.progress)) : null;
  let step = Number.isFinite(Number(ev.step)) ? Number(ev.step) : null;
  const evTotal = Number.isFinite(Number(ev.total_steps || ev.steps)) ? Number(ev.total_steps || ev.steps) : Number(job.total_steps || 0) || 0;
  if (step === null && prog !== null && evTotal > 0) step = Math.min(evTotal, Math.floor(prog * evTotal));
  if (prog === null && step !== null && evTotal > 0) prog = Math.max(0, Math.min(1, step / evTotal));
  const etaSec = typeof ev.eta_sec === 'number' ? Math.round(ev.eta_sec) : (typeof ev.etaSec === 'number' ? Math.round(ev.etaSec) : (Number.isFinite(Number(job.eta_sec)) ? Math.round(Number(job.eta_sec)) : calcEta(prog)));
  const eventName = ev.event || '';
  const label = ev.label || ev.stage || ev.message || (step !== null && evTotal > 0 ? `Step ${step}/${evTotal}` : (eventName ? `${eventName}…` : 'Working…'));
  emit({
    type: 'progress',
    progress: prog,
    step: step === null ? 0 : Math.max(0, step),
    totalSteps: evTotal || 1,
    etaSec,
    label,
  });
  if (eventName === 'error' && typeof ev.message === 'string') state.cliError = ev.message.trim();
  if (typeof ev.prompt_id === 'string' && ev.prompt_id) state.promptId = ev.prompt_id;
  const p = ev.path || ev.output || ev.video || ev.contact_sheet || null;
  if ((eventName === 'saved' || eventName === 'done' || eventName === 'refmod_saved' || eventName === 'coverage_saved') && p) state.savedPath = p;
  if (typeof ev.saved_latent === 'string') state.savedLatent = ev.saved_latent;
  else if (typeof ev.latent === 'string') state.savedLatent = ev.latent;
  else if (typeof ev.latent_file === 'string') state.savedLatent = ev.latent_file;
}

function trimSeedVideoContinuation(request, savedPath, spawnSyncImpl = spawnSync) {
  const usedSeedVideo = Boolean(
    request && request.mode === 'refmod' && request.refmodMode === 'continue'
    && !request.latent && request.seedVideo && !request.dryRun && savedPath && fs.existsSync(savedPath),
  );
  if (!usedSeedVideo || !fs.existsSync(request.seedVideo)) return savedPath;
  const probeDur = (p) => {
    const r = spawnSyncImpl('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', p], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    try {
      const probe = JSON.parse(String(r.stdout || '{}'));
      const video = Array.isArray(probe.streams) ? probe.streams.find((s) => s && s.codec_type === 'video') : null;
      const vd = Number(video && video.duration);
      const fd = Number(probe.format && probe.format.duration);
      return Number.isFinite(vd) && vd > 0 ? vd : (Number.isFinite(fd) && fd > 0 ? fd : 0);
    } catch { return 0; }
  };
  try {
    const srcDur = probeDur(request.seedVideo);
    const outDur = probeDur(savedPath);
    if (!(srcDur > 0.5 && outDur > srcDur + 0.5)) return savedPath;
    const parsed = path.parse(savedPath);
    const trimmedPath = path.join(parsed.dir, `${parsed.name}_next.mp4`);
    const res = spawnSyncImpl('ffmpeg', [
      '-y', '-ss', srcDur.toFixed(3), '-i', savedPath,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', trimmedPath,
    ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    if (res.status === 0 && fs.existsSync(trimmedPath) && fs.statSync(trimmedPath).size > 1024) {
      const origSidecar = path.join(parsed.dir, `${parsed.name}.json`);
      const nextSidecar = path.join(parsed.dir, `${parsed.name}_next.json`);
      if (fs.existsSync(origSidecar)) { try { fs.copyFileSync(origSidecar, nextSidecar); } catch { /* ignore */ } }
      return trimmedPath;
    }
  } catch { /* keep stitched output */ }
  return savedPath;
}

// ---------- public APIs ----------

function runMannimmateJob({ mannimmateDir, python, request, promptDir, previewDir, jobId, outDir, machineId = '', onEvent = () => {} }) {
  const cfg0 = loadRunnerConfig();
  if (!cfg0.enabled) {
    return mannimmate.runJob({ mannimmateDir, python, request, promptDir, previewDir, jobId, outDir, onEvent });
  }
  const emit = (payload) => { try { onEvent && onEvent(payload); } catch { /* UI listener must not kill job */ } };
  const built = buildMannimmateRemoteSpec({ request });
  if (!built.ok) return { promise: Promise.resolve(built), cancel: () => {} };
  const id = sanitizeJobId(jobId || `mm-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
  const state = abortableState();
  const startedAt = Date.now();
  let activeRef = { cancelSent: false };
  const cancel = () => {
    state.cancel();
    activeRef.cancelSent = true;
    if (state.cfg) requestJson(state.cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {});
  };
  activeJobs.set(id, { cancel });
  const pending = {
    id,
    kind: 'mannimmate',
    label: `${(request && request.mode) || 'render'} remote job`,
    createdAt: new Date().toISOString(),
    outDir,
    previewDir,
    request: request || {},
    submitted: false,
    lastSeq: 0,
    jobId: id,
  };
  rememberPending(pending);
  const spec = {
    id,
    kind: 'mannimmate',
    label: pending.label,
    args: built.args,
    files: built.files,
    timeout_sec: request && request.timeoutSec ? Number(request.timeoutSec) : undefined,
  };
  const baseEstSec = mannimmate.estimateJobSeconds(request);
  const calcEta = (prog) => {
    const elapsed = (Date.now() - startedAt) / 1000;
    if (typeof prog === 'number' && prog > 0.04 && prog < 1) return Math.max(1, Math.round((elapsed / prog) * (1 - prog)));
    return Math.max(1, Math.round(baseEstSec - elapsed));
  };
  const promise = (async () => {
    let liveSync = null;
    try {
      fs.mkdirSync(outDir, { recursive: true });
      const cfg = await selectRunnerConfig(['mannimmate', 'comfy'], { preferredId: machineId });
      if (!cfg) return { ok: false, error: 'No connected remote machine supports this job (requires mannimmate + comfy).' };
      state.cfg = cfg;
      const target = cfg.machineName || cfg.machineId || 'remote machine';
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled', remoteJobId: id }; }
      updatePending(id, { runnerUrl: cfg.url, machineId: cfg.machineId || '', submitted: false });
      emit({ type: 'cmd', cmd: `remote mannimmate job ${id} (${built.mode || 'render'}) on ${target}`, mode: built.mode });
      emit({ type: 'stdout', text: `Uploading job to ${target} remote runner (${id})…` });
      await submitRemoteJob(cfg, state, spec, { onEvent: emit });
      updatePending(id, { submitted: true, runnerUrl: cfg.url, machineId: cfg.machineId || '' });
      liveSync = startLiveOutputSync({ cfg, state, jobId: id, outDir });
      emit({ type: 'stdout', text: `Queued/running remotely as ${id} on ${target} — safe to close Zaude or the laptop lid while it renders.` });
      let savedPathRaw = null;
      const jobState = { lastPreviewSeq: 0, cliError: '', promptId: '', savedPath: null, savedLatent: null, outputRoot: '' };
      const result = await pollJob({
        cfg, state, jobId: id, lastSeq: 0, outputRoot: '',
        onJob: () => {},
        onEvent: (rm) => {
          if (!rm || rm.type !== 'remote-event') return;
          const ev = rm.event;
          const job = rm.job || {};
          if (ev.stream === 'stderr') {
            emit({ type: 'stderr', text: ev.text });
            return;
          }
          emit({ type: 'stdout', text: ev.text });
          let obj = null;
          try { obj = String(ev.text || '').trim().startsWith('{') ? JSON.parse(String(ev.text).trim()) : null; } catch { obj = null; }
          if (obj && typeof obj === 'object') {
            // Use job summary for ETA fallback
            emitMannimmateProgress(emit, obj, job, jobState, calcEta);
            if (obj.event === 'saved' || obj.event === 'refmod_saved' || obj.event === 'done' || obj.event === 'coverage_saved') {
              if (obj.path) jobState.savedPath = obj.path;
            }
            if (obj.saved_latent) jobState.savedLatent = obj.saved_latent;
            else if (obj.latent && typeof obj.latent === 'string') jobState.savedLatent = obj.latent;
          } else if (job.progress_label || typeof job.progress === 'number') {
            emit({
              type: 'progress',
              progress: typeof job.progress === 'number' ? job.progress : null,
              step: Number(job.step || 0),
              totalSteps: Number(job.total_steps || 0) || 1,
              etaSec: typeof job.eta_sec === 'number' ? Math.round(job.eta_sec) : calcEta(job.progress),
              label: job.progress_label || 'Working remotely…',
            });
          }
        },
        onStatus: (job, meta) => {
          jobState.outputRoot = meta.outputRoot || jobState.outputRoot;
          if (Number(job.event_count || 0) > Number(state.lastSavedSeq || 0)) {
            state.lastSavedSeq = Number(job.event_count || 0);
            updatePending(id, { lastSeq: Number(meta.seq || 0), submitted: true });
          }
          if (job.error && !jobState.cliError && job.status === 'failed') jobState.cliError = job.error;
        },
        onPreview: ({ buffer, contentType, job }) => {
          if (!previewDir) return;
          try {
            fs.mkdirSync(previewDir, { recursive: true });
            const ext = /png/i.test(contentType || '') || (buffer[0] === 0x89 && buffer[1] === 0x50) ? '.png' : '.jpg';
            const out = path.join(previewDir, `live-${id}${ext}`);
            const tmp = `${out}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buffer);
            fs.renameSync(tmp, out);
            emit({
              type: 'preview',
              previewPath: out,
              step: Math.max(1, Number(job.step || job.progress_seq || 1)),
              totalSteps: Number(job.total_steps || 1),
              progress: typeof job.progress === 'number' ? Math.min(0.99, job.progress) : null,
              etaSec: typeof job.eta_sec === 'number' ? Math.round(job.eta_sec) : calcEta(job.progress),
            });
          } catch { /* preview best effort */ }
        },
      });
      if (liveSync) { liveSync.stop(); await liveSync.flush(); }
      const job = result.job;
      if (result.localCancel || state.cancelled || job.status === 'cancelled') {
        forgetPending(id);
        return { ok: false, cancelled: true, error: 'Cancelled', remoteJobId: id };
      }
      if (job.status !== 'completed') {
        forgetPending(id);
        const msg = jobState.cliError || job.error || `Remote job ${job.status}`;
        return { ok: false, code: job.exit_code, error: msg, remoteJobId: id };
      }
      emit({ type: 'progress', progress: 0.99, step: Number(job.total_steps || 0), totalSteps: Number(job.total_steps || 0), label: 'Downloading result from Tranklena…' });
      const { downloaded } = await downloadOutputs({ cfg, state, jobId: id, job, outputRoot: result.outputRoot, outDir, onEvent: emit });
      // Determine local path from the saved event; fall back to a video output.
      let localPath = null;
      if (jobState.savedPath) localPath = mapRemoteFile(jobState.savedPath, job, outDir, job.outputs || []);
      const videoOuts = downloaded.filter((d) => /\.(mp4|mov|webm|mkv|wav|mp3|png|jpg|jpeg)$/i.test(d.rel));
      if (!localPath && videoOuts.length) {
        const mp4s = videoOuts.filter((d) => /\.mp4$/i.test(d.rel));
        localPath = (mp4s.length ? mp4s[mp4s.length - 1] : videoOuts[videoOuts.length - 1]).path;
      }
      let savedLatent = jobState.savedLatent;
      if (!savedLatent && localPath) {
        try {
          const fromSidecar = require('./latents.cjs').findClipLatent(localPath);
          if (fromSidecar && fromSidecar.latent) savedLatent = fromSidecar.latent;
        } catch { /* non-fatal */ }
      }
      if (localPath) localPath = trimSeedVideoContinuation(request, localPath);
      forgetPending(id);
      return {
        ok: true,
        code: 0,
        path: localPath,
        latent: savedLatent,
        dryRun: Boolean(request && request.dryRun),
        remoteJobId: id,
        remoteOutputs: downloaded.map((d) => d.path),
      };
    } catch (e) {
      if (state.cancelled) {
        forgetPending(id);
        return { ok: false, cancelled: true, error: 'Cancelled', remoteJobId: id };
      }
      // Do not forget a submitted job on ordinary network errors? withRetry loops until terminal,
      // so reaching here means a fatal 4xx/auth error or local disk failure.
      const fatalJob = e && (e.status === 404);
      if (fatalJob) forgetPending(id);
      return { ok: false, error: (e && e.message) || String(e), remoteJobId: id };
    } finally {
      if (liveSync) liveSync.stop();
      activeJobs.delete(id);
    }
  })();
  return { promise, cancel };
}

function runTextToVideo({ mannimmateDir, python, request, promptDir, outDir, machineId = '', onEvent = () => {} }) {
  const cfg0 = loadRunnerConfig();
  if (!cfg0.enabled) {
    return textToVideo.runTextToVideo({ mannimmateDir, python, request, promptDir, outDir, onEvent });
  }
  const emit = (payload) => { try { onEvent && onEvent(payload); } catch { /* UI listener must not kill job */ } };
  const id = sanitizeJobId(`t2v-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
  const state = abortableState();
  const promptContent = textToVideo.buildPromptFile(request.prompt, request.seconds);
  const args = textToVideo.buildArgs({
    promptFile: '{{file:prompt}}',
    resolution: request.resolution,
    quality: request.quality,
    steps: request.steps,
    outDir: '{{out_dir}}',
  });
  const files = [{ key: 'prompt', name: 'prompt.txt', buffer: Buffer.from(promptContent, 'utf8'), size: Buffer.byteLength(promptContent, 'utf8') }];
  const pending = {
    id, kind: 'text-to-video', label: 'text-render remote job', createdAt: new Date().toISOString(),
    outDir, request, submitted: false, lastSeq: 0, jobId: id,
  };
  rememberPending(pending);
  activeJobs.set(id, { cancel: () => { state.cancel(); if (state.cfg) requestJson(state.cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {}); } });
  const spec = { id, kind: 'mannimmate', label: 'text-render', args, files };
  const startedAt = Date.now();
  const calcEta = (prog) => {
    if (typeof prog === 'number' && prog > 0.04 && prog < 1) {
      const elapsed = (Date.now() - startedAt) / 1000;
      return Math.max(1, Math.round((elapsed / prog) * (1 - prog)));
    }
    return null;
  };
  const promise = (async () => {
    let liveSync = null;
    try {
      fs.mkdirSync(outDir, { recursive: true });
      const cfg = await selectRunnerConfig(['mannimmate', 'comfy'], { preferredId: machineId });
      if (!cfg) return { ok: false, error: 'No connected remote machine supports this job (requires mannimmate + comfy).' };
      state.cfg = cfg;
      const target = cfg.machineName || cfg.machineId || 'remote machine';
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled.' }; }
      updatePending(id, { runnerUrl: cfg.url, machineId: cfg.machineId || '', submitted: false });
      emit({ type: 'progress', progress: null, label: `Uploading T2V job to ${target} remote runner (${id})…` });
      await submitRemoteJob(cfg, state, spec, { onEvent: emit });
      updatePending(id, { submitted: true, runnerUrl: cfg.url, machineId: cfg.machineId || '' });
      liveSync = startLiveOutputSync({ cfg, state, jobId: id, outDir });
      emit({ type: 'progress', progress: null, label: `Queued on ${target} — safe to close the laptop; Zaude will collect the clip when reconnected.` });
      let savedPathRaw = null;
      const jobState = { cliError: '', savedPath: null };
      const result = await pollJob({
        cfg, state, jobId: id, lastSeq: 0,
        onEvent: (rm) => {
          if (!rm || rm.type !== 'remote-event') return;
          const ev = rm.event;
          const job = rm.job || {};
          if (ev.stream === 'stderr') { emit({ type: 'log', text: ev.text }); return; }
          const parsed = textToVideo.parseEventLine(ev.text);
          if (parsed) {
            if (parsed.event === 'saved' && parsed.path) { savedPathRaw = parsed.path; jobState.savedPath = parsed.path; }
            if (parsed.event === 'error' && parsed.message) jobState.cliError = parsed.message;
            const shown = textToVideo.describeEvent(parsed);
            if (shown && shown.type !== 'done') emit(shown);
            else if (parsed.event === 'saved') emit({ type: 'progress', progress: 1, label: 'Clip saved on Tranklena; downloading…' });
            return;
          }
          if (String(ev.text || '').trim()) emit({ type: 'log', text: ev.text });
        },
        onStatus: (job, meta) => {
          if (Number(job.event_count || 0) > Number(state.lastSavedSeq || 0)) {
            state.lastSavedSeq = Number(job.event_count || 0);
            updatePending(id, { lastSeq: Number(meta.seq || 0), submitted: true });
          }
          if (typeof job.progress === 'number' || job.progress_label) {
            emit({
              type: 'progress',
              progress: typeof job.progress === 'number' ? job.progress : null,
              label: job.progress_label || 'Working on Tranklena…',
              etaSec: typeof job.eta_sec === 'number' ? Math.round(job.eta_sec) : null,
            });
          }
        },
      });
      if (liveSync) { liveSync.stop(); await liveSync.flush(); }
      const job = result.job;
      if (result.localCancel || state.cancelled || job.status === 'cancelled') {
        forgetPending(id);
        return { ok: false, cancelled: true, error: 'Cancelled.' };
      }
      if (job.status !== 'completed') {
        forgetPending(id);
        return { ok: false, error: jobState.cliError || job.error || 'Remote text-to-video failed.' };
      }
      emit({ type: 'progress', progress: 0.99, label: 'Downloading clip from Tranklena…' });
      const { downloaded } = await downloadOutputs({ cfg, state, jobId: id, job, outputRoot: result.outputRoot, outDir, onEvent: emit });
      let localPath = jobState.savedPath ? mapRemoteFile(jobState.savedPath, job, outDir, job.outputs || []) : null;
      if (!localPath) {
        const vids = downloaded.filter((d) => /\.mp4$/i.test(d.rel));
        localPath = (vids.length ? vids[vids.length - 1] : downloaded[downloaded.length - 1] || {}).path || null;
      }
      forgetPending(id);
      return { ok: true, code: 0, path: localPath, remoteJobId: id };
    } catch (e) {
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled.' }; }
      return { ok: false, error: (e && e.message) || String(e) };
    } finally {
      if (liveSync) liveSync.stop();
      activeJobs.delete(id);
    }
  })();
  return { promise, cancel: () => { state.cancel(); if (state.cfg) requestJson(state.cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {}); } };
}

function runZidfJob({ jobId, file, localOutDir, kind = 'render', flags = [], python, machineId = '', onStdoutLine = () => {}, onStderrLine = () => {} }) {
  const cfg0 = loadRunnerConfig();
  if (!cfg0.enabled) {
    const err = new Error('Remote runner is not configured.');
    err.code = 'remote_disabled';
    return { ok: false, error: err.message, promise: Promise.resolve({ ok: false, error: err.message }), cancel: () => {} };
  }
  const built = buildZidfRemoteSpec({ file, localOutDir, kind, flags });
  if (!built.ok) return { ok: false, error: built.error, promise: Promise.resolve({ ok: false, error: built.error }), cancel: () => {} };
  const id = sanitizeJobId(jobId || `zidf-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
  const state = abortableState();
  const pending = {
    id, kind: 'zidf', mode: built.kind, label: `Multi-Shot ${built.kind}`, createdAt: new Date().toISOString(),
    outDir: localOutDir, localOutDir, inputFile: file, submitted: false, lastSeq: 0, jobId: id,
  };
  rememberPending(pending);
  activeJobs.set(id, { cancel: () => { state.cancel(); if (state.cfg) requestJson(state.cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {}); } });
  const spec = { id, kind: 'zidf', label: pending.label, args: built.args, files: built.files };
  const promise = (async () => {
    let liveTimer = null;
    let genericLive = null;
    try {
      fs.mkdirSync(localOutDir, { recursive: true });
      const cfg = await selectRunnerConfig(['zidf', 'comfy'], { preferredId: machineId });
      if (!cfg) return { ok: false, error: 'No connected remote machine supports this job (requires zidf + comfy).' };
      state.cfg = cfg;
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled.' }; }
      updatePending(id, { runnerUrl: cfg.url, machineId: cfg.machineId || '', submitted: false });
      await submitRemoteJob(cfg, state, spec, {
        onEvent: (ev) => {
          if (ev && ev.type === 'stdout') onStderrLine(`[remote] ${ev.text}`);
        },
      });
      updatePending(id, { submitted: true, runnerUrl: cfg.url, machineId: cfg.machineId || '' });
      genericLive = startLiveOutputSync({ cfg, state, jobId: id, outDir: localOutDir });
      let lastOutputRoot = '';
      let liveTier = '';
      let liveBusy = false;
      const syncLiveOutputs = async () => {
        if (liveBusy || state.cancelled || !liveTier) return;
        liveBusy = true;
        try {
          const relLog = `${liveTier}/render_log.jsonl`;
          let got;
          try {
            got = await httpGetBuffer(cfg, `/jobs/${encodeURIComponent(id)}/file?rel=${encodeURIComponent(relLog)}`, { timeoutMs: 20000 });
          } catch { return; }
          const text = got.buffer.toString('utf8');
          const lines = text.split(/\r?\n/).filter((l) => l.trim());
          const records = [];
          for (const line of lines) {
            try {
              const r = JSON.parse(line);
              if (r && r.status === 'ok' && r.path) records.push(r);
            } catch { /* ignore malformed partial log line */ }
          }
          // Fetch each completed take as soon as it appears in render_log.jsonl.
          for (const rec of records) {
            const rel = normalizePath(`${liveTier}/${rec.path}`);
            const local = safeJoin(localOutDir, rel);
            let need = true;
            if (fs.existsSync(local)) {
              try {
                if (rec.sha256) need = (await hashFile(local)) !== rec.sha256;
                else need = fs.statSync(local).size === 0;
              } catch { need = true; }
            }
            if (!need) continue;
            const tmp = `${local}.remote-sync.${process.pid}.part`;
            try {
              await downloadFile(cfg, state, `/jobs/${encodeURIComponent(id)}/file?rel=${encodeURIComponent(rel)}`, tmp, { timeoutMs: 600000 });
              if (rec.sha256) {
                const h = await hashFile(tmp);
                if (h !== rec.sha256) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } continue; }
              }
              fs.mkdirSync(path.dirname(local), { recursive: true });
              if (fs.existsSync(local)) fs.rmSync(local, { force: true });
              fs.renameSync(tmp, local);
            } catch {
              try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
            }
          }
          // Update the local render_log.jsonl only after its takes are present locally.
          if (!state.cancelled) {
            try {
              const logLocal = safeJoin(localOutDir, relLog);
              fs.mkdirSync(path.dirname(logLocal), { recursive: true });
              const logTmp = `${logLocal}.${process.pid}.part`;
              fs.writeFileSync(logTmp, text, 'utf8');
              fs.renameSync(logTmp, logLocal);
            } catch { /* ignore */ }
          }
        } finally {
          liveBusy = false;
        }
      };
      liveTimer = setInterval(() => { syncLiveOutputs().catch(() => {}); }, 8000);
      const result = await pollJob({
        cfg, state, jobId: id, lastSeq: 0,
        onEvent: (rm) => {
          if (!rm || rm.type !== 'remote-event') return;
          const ev = rm.event;
          const job = rm.job || {};
          if (job.output_root) lastOutputRoot = job.output_root;
          if (ev.stream === 'stderr') {
            try { onStderrLine(String(ev.text || '')); } catch { /* ignore */ }
            return;
          }
          const rawText = String(ev.text || '');
          if (rawText.startsWith('@@ZIDF@@')) {
            try {
              const obj = JSON.parse(rawText.slice(8));
              if (obj && obj.event === 'doc' && obj.tier) {
                liveTier = String(obj.tier);
                syncLiveOutputs().catch(() => {});
              }
            } catch { /* ignore */ }
          }
          const rewritten = rewriteRemoteTextPaths(rawText, job.output_root || lastOutputRoot, localOutDir);
          try { onStdoutLine(rewritten); } catch { /* ignore */ }
        },
        onStatus: (job, meta) => {
          if (job.output_root) lastOutputRoot = job.output_root;
          if (Number(job.event_count || 0) > Number(state.lastSavedSeq || 0)) {
            state.lastSavedSeq = Number(job.event_count || 0);
            updatePending(id, { lastSeq: Number(meta.seq || 0), submitted: true });
          }
        },
      });
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
      if (genericLive) { genericLive.stop(); await genericLive.flush(); }
      // wait for any in-flight progressive sync before final full output collection
      for (let i = 0; i < 100 && liveBusy; i += 1) await sleep(100, state);
      const job = result.job;
      if (result.localCancel || state.cancelled || job.status === 'cancelled') {
        forgetPending(id);
        return { ok: false, cancelled: true, error: 'Cancelled.' };
      }
      if (job.status !== 'completed') {
        forgetPending(id);
        return { ok: false, error: job.error || 'Remote Multi-Shot job failed.' };
      }
      await downloadOutputs({ cfg, state, jobId: id, job, outputRoot: result.outputRoot || lastOutputRoot, outDir: localOutDir });
      forgetPending(id);
      return { ok: true, code: 0, out: localOutDir, remoteJobId: id };
    } catch (e) {
      if (state.cancelled) { forgetPending(id); return { ok: false, cancelled: true, error: 'Cancelled.' }; }
      return { ok: false, error: (e && e.message) || String(e) };
    } finally {
      if (liveTimer) clearInterval(liveTimer);
      if (genericLive) genericLive.stop();
      activeJobs.delete(id);
    }
  })();
  return { ok: true, jobId: id, promise, cancel: () => { state.cancel(); if (state.cfg) requestJson(state.cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }).catch(() => {}); } };
}
// Re-attach pending remote jobs after Zaude restarts or long sleep/network outage.
function resumePending({ onComplete, log = () => {} } = {}) {
  const baseCfg = loadRunnerConfig();
  if (!baseCfg.enabled) return { ok: false, error: 'Remote runner disabled' };
  const data = readPending();
  for (const [id, rec] of Object.entries(data)) {
    if (activeJobs.has(id)) continue;
    if (rec.helperPid) {
      let alive = false;
      try { process.kill(Number(rec.helperPid), 0); alive = true; } catch { alive = false; }
      if (alive) continue; // a detached helper process is already tracking this job
    }
    const cfg = configForPendingRecord(baseCfg, rec);
    if (!cfg.url) continue;
    activeJobs.set(id, { resumed: true, cancel: () => { try { requestJson(cfg, 'POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}, { timeoutMs: 8000 }); } catch { /* ignore */ } } });
    (async () => {
      try {
        const state = abortableState();
        state.cfg = cfg;
        let pendingRec = rec;
        if (!pendingRec.submitted && pendingRec.kind === 'mannimmate' && pendingRec.request) {
          const built = buildMannimmateRemoteSpec({ request: pendingRec.request });
          if (built.ok) {
            const spec = { id, kind: 'mannimmate', label: pendingRec.label, args: built.args, files: built.files };
            await submitRemoteJob(cfg, state, spec, { onEvent: () => {} });
            updatePending(id, { submitted: true });
          }
        }
        const res = await pollJob({ cfg, state, jobId: id, lastSeq: Number(pendingRec.lastSeq || 0) });
        const job = res.job;
        if (job.status === 'completed') {
          const outDir = pendingRec.outDir || pendingRec.localOutDir;
          const { downloaded } = await downloadOutputs({ cfg, state, jobId: id, job, outputRoot: res.outputRoot, outDir });
          let localPath = null;
          const matches = downloaded.filter((d) => /\.mp4$/i.test(d.rel));
          if (matches.length) {
            // Prefer the file named in the last saved event if available.
            const events = await requestJson(cfg, 'GET', `/jobs/${encodeURIComponent(id)}?since=0&wait=0`).catch(() => null);
            const lines = (events && events.events) || [];
            for (let i = lines.length - 1; i >= 0 && !localPath; i -= 1) {
              try {
                const obj = JSON.parse(String(lines[i].text || '').trim());
                const p = obj && (obj.path || obj.video || obj.out);
                if (p) localPath = mapRemoteFile(p, job, outDir, job.outputs || []);
              } catch { /* ignore */ }
            }
            if (!localPath) localPath = matches[matches.length - 1].path;
          }
          log(`Remote job ${id} finished while Zaude was away: ${localPath || outDir}`);
          if (onComplete) { try { onComplete({ id, record: pendingRec, job, path: localPath, outputs: downloaded }); } catch { /* ignore */ } }
        } else if (job.status === 'failed') {
          log(`Remote job ${id} failed while Zaude was away: ${job.error || 'unknown error'}`);
          if (onComplete) { try { onComplete({ id, record: pendingRec, job, error: job.error || 'Remote job failed' }); } catch { /* ignore */ } }
        }
        forgetPending(id);
      } catch (e) {
        log(`Could not resume remote job ${id}: ${(e && e.message) || e}`);
      } finally {
        activeJobs.delete(id);
      }
    })();
  }
  return { ok: true, count: Object.keys(data).length };
}

async function health(timeoutMs = 5000) {
  const cfg = loadRunnerConfig();
  if (!cfg.url) return { ok: false, enabled: cfg.enabled, error: 'Remote runner URL is not configured.' };
  try {
    const data = await requestJson(cfg, 'GET', '/health', undefined, { timeoutMs });
    return { ok: true, enabled: cfg.enabled, ...data };
  } catch (e) {
    return { ok: false, enabled: cfg.enabled, url: cfg.url, error: e.message || String(e) };
  }
}

module.exports = {
  loadRunnerConfig,
  parseRunnerConfig,
  enabled,
  health,
  sanitizeJobId,
  buildMannimmateRemoteSpec,
  buildZidfRemoteSpec,
  mapRemoteToLocal,
  mapRemoteFile,
  rewriteRemoteTextPaths,
  trimSeedVideoContinuation,
  runMannimmateJob,
  runTextToVideo,
  runZidfJob,
  runNodeTask,
  hasMachineFor,
  selectRunnerConfig,
  startLiveOutputSync,
  resumePending,
  readPending,
  forgetPending,
};
