// Multi-Shot (ZIDF) backend: inspect a .zidf definition, check the ComfyUI server,
// then render every shot, apply edits and assemble the episode via timing_engine/zidf.
'use strict';

const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const remoteRunner = require('./tranklena-runner.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(__dirname, 'zidf_studio.py');
const EVENT_PREFIX = '@@ZIDF@@';
const DEFAULT_URL = require('./comfy-live.cjs').comfyBaseUrl();
const MAX_LOGS = 400;

let active = null; // running job
let last = null; // last job snapshot (kept for panel re-open / post-run status)

function pythonBin(explicit) {
  return String(explicit || process.env.ZAUDE_PYTHON || process.env.ZAUDE_PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3')).trim() || 'python3';
}

function parseEventLine(line) {
  const s = String(line || '');
  if (!s.startsWith(EVENT_PREFIX)) return null;
  try {
    const ev = JSON.parse(s.slice(EVENT_PREFIX.length));
    return ev && typeof ev === 'object' && typeof ev.event === 'string' ? ev : null;
  } catch {
    return null;
  }
}

function runJson(args, { python = '', timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    execFile(pythonBin(python), [SCRIPT, ...args], {
      cwd: ROOT,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    }, (err, stdout, stderr) => {
      const text = String(stdout || '').trim();
      const lines = text.split(/\r?\n/).filter(Boolean);
      let parsed = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try { parsed = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
      }
      if (parsed && typeof parsed === 'object') {
        resolve(parsed);
        return;
      }
      const msg = String(stderr || '').trim() || String(err && err.message || '').trim() || 'zidf_studio returned no JSON';
      resolve({ ok: false, error: msg.slice(0, 1200) });
    });
  });
}

function normalizeFile(filePath) {
  return typeof filePath === 'string' ? filePath.trim() : '';
}

async function inspect(filePath, opts = {}) {
  const file = normalizeFile(filePath);
  if (!file) return { ok: false, error: 'No .zidf file selected.' };
  let st;
  try { st = fs.statSync(file); } catch { return { ok: false, error: `File not found: ${file}` }; }
  if (!st.isFile()) return { ok: false, error: `Not a file: ${file}` };
  const res = await runJson(['info', file], { python: opts.python, timeoutMs: 60000 });
  if (res && res.path) {
    return { ...res, ok: res.ok !== false, filePath: res.path, fileName: path.basename(res.path), folder: path.dirname(res.path) };
  }
  return { ok: false, error: res.error || 'Could not read this .zidf file.' };
}

function defaultOutDir(videosDir, filePath) {
  const base = path.basename(String(filePath || 'episode')).replace(/\.(zidf|zdif)$/i, '') || 'episode';
  return path.join(String(videosDir || ''), 'Zaude Multi-Shot', base);
}

async function storyboardList(filePath, outDir, opts = {}) {
  const file = normalizeFile(filePath);
  const out = String(outDir || '').trim();
  if (!file) return { ok: false, error: 'No .zidf file selected.' };
  if (!out) return { ok: false, error: 'No output folder selected.' };
  return runJson(['storyboard', file, '--out', out, '--list'], { python: opts.python, timeoutMs: 30000 });
}

async function recast(input = {}, opts = {}) {
  const file = normalizeFile(input.file);
  const out = String(input.out || '').trim();
  const edits = Array.isArray(input.edits) ? input.edits : [];
  if (!file) return { ok: false, error: 'No .zidf file selected.' };
  if (!out) return { ok: false, error: 'No recast output path selected.' };
  if (!edits.length) return { ok: false, error: 'No character changes to apply.' };
  if (!fs.existsSync(file)) return { ok: false, error: `File not found: ${file}` };
  const args = ['recast', file, '--out', out];
  for (const ed of edits) args.push('--edit', JSON.stringify(ed));
  return runJson(args, { python: opts.python, timeoutMs: 300000 });
}

async function check(input = {}) {
  const file = normalizeFile(input.file);
  if (!file) return { ok: false, error: 'No .zidf file selected.' };
  if (!fs.existsSync(file)) return { ok: false, error: `File not found: ${file}` };
  const url = String(input.url || '').trim() || DEFAULT_URL;
  const args = ['check', file, '--url', url];
  if (input.tier) args.push('--tier', String(input.tier));
  return runJson(args, { python: input.python, timeoutMs: 150000 });
}

function snapshot(job) {
  if (!job) return { active: false };
  return {
    active: !!job.active,
    busy: !!job.busy,
    done: !!job.done,
    kind: job.kind || 'render',
    cancelled: !!job.cancelled,
    file: job.file,
    outDir: job.outDir,
    tier: job.tier,
    url: job.url,
    dryRun: !!job.dryRun,
    assemble: job.assemble !== false,
    project: job.project || null,
    title: job.title || null,
    episode: job.episode || null,
    planned: job.planned || 0,
    index: job.index || 0,
    current: job.current || null,
    counts: job.counts || null,
    check: job.check || null,
    result: job.result || null,
    storyboard: job.storyboard || null,
    error: job.error || null,
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
    logs: (job.logs || []).slice(-MAX_LOGS),
  };
}

function status() {
  if (active) return snapshot(active);
  if (last) return snapshot(last);
  return { active: false };
}

function pushLog(job, text, stream) {
  const line = String(text == null ? '' : text);
  if (!line.trim()) return null;
  const row = { type: 'log', text: line, ...(stream && stream !== 'stdout' ? { stream } : {}) };
  job.logs.push({ text: line, stream: stream || 'stdout' });
  if (job.logs.length > MAX_LOGS) job.logs.splice(0, job.logs.length - MAX_LOGS);
  return row;
}

function handleEvent(job, ev, onEvent) {
  const { event, ...rest } = ev;
  switch (event) {
    case 'doc':
      job.project = rest.project || null;
      job.title = rest.title || null;
      job.episode = rest.episode || null;
      if (rest.storyboard) job.kind = 'storyboard';
      if (rest.settings) job.storyboardSettings = rest.settings;
      break;
    case 'storyboard_done':
      job.storyboard = {
        count: Number(rest.count) || 0,
        manifest: rest.manifest || null,
        contact_sheet: rest.contact_sheet || null,
        settings: rest.settings || job.storyboardSettings || null,
      };
      job.result = { out: rest.contact_sheet || null, parts: Number(rest.count) || 0 };
      break;
    case 'planned':
      job.planned = Number(rest.total) || 0;
      break;
    case 'job':
      job.index = Number(rest.index) || job.index;
      job.planned = Number(rest.total) || job.planned;
      job.current = rest.key || job.current;
      break;
    case 'render_done':
      job.counts = rest.counts || null;
      break;
    case 'check':
      job.check = rest;
      break;
    case 'assembled':
      job.result = { out: rest.out || null, parts: rest.parts || 0 };
      break;
    case 'done':
      job.done = true;
      if (rest.out) job.result = { ...(job.result || {}), out: rest.out };
      break;
    case 'error':
      job.error = rest.message || 'Unknown error';
      break;
    default:
      break;
  }
  if (typeof onEvent === 'function') {
    onEvent({ type: event, ...rest });
  }
}

function safeEmit(onEvent, payload) {
  try { if (typeof onEvent === 'function') onEvent(payload); } catch { /* listener gone */ }
}

function start(input = {}, onEvent = null) {
  if (active && active.busy) return { ok: false, error: 'A Multi-Shot job is already running.' };
  const file = normalizeFile(input.file);
  if (!file) return { ok: false, error: 'Choose a .zidf file first.' };
  if (!fs.existsSync(file)) return { ok: false, error: `File not found: ${file}` };
  const outDir = String(input.outDir || '').trim();
  if (!outDir) return { ok: false, error: 'Choose an output folder first.' };
  const url = String(input.url || '').trim() || DEFAULT_URL;
  try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) { return { ok: false, error: `Cannot create output folder: ${e.message}` }; }

  const storyboard = input.mode === 'storyboard' || input.action === 'storyboard' || input.kind === 'storyboard';
  const flags = [];
  if (storyboard) {
    if (input.skipCheck) flags.push('--skip-check');
    if (input.dryRun) flags.push('--dry-run');
    if (input.steps) flags.push('--steps', String(Math.max(1, Math.round(Number(input.steps) || 4))));
    if (input.seconds) flags.push('--seconds', String(Number(input.seconds)));
    if (input.maxChars) flags.push('--max-chars', String(Math.round(Number(input.maxChars))));
    if (input.noContactSheet) flags.push('--no-contact-sheet');
  } else {
    if (input.tier) flags.push('--tier', String(input.tier));
    if (input.skipCheck) flags.push('--skip-check');
    if (input.dryRun) flags.push('--dry-run');
    if (input.assemble === false) flags.push('--no-assemble');
    if (input.edits === false) flags.push('--no-edits');
  }
  const localArgs = storyboard
    ? ['storyboard', file, '--out', outDir, '--url', url, ...flags]
    : ['render', file, '--out', outDir, '--url', url, ...flags];

  const job = {
    active: true,
    busy: true,
    done: false,
    kind: storyboard ? 'storyboard' : 'render',
    cancelled: false,
    file,
    outDir,
    tier: input.tier ? String(input.tier) : null,
    url,
    dryRun: !!input.dryRun,
    assemble: input.assemble !== false,
    logs: [],
    planned: 0,
    index: 0,
    current: null,
    counts: null,
    check: null,
    result: null,
    storyboard: null,
    startedAt: Date.now(),
    finishedAt: null,
    child: null,
    remote: null,
  };

  let finished = false;
  const finish = (code, signal, spawnError) => {
    if (finished) return;
    finished = true;
    job.busy = false;
    job.active = false;
    job.done = true;
    job.finishedAt = Date.now();
    job.child = null;
    job.remote = null;
    if (spawnError && !job.error) job.error = `Could not run Python (${pythonBin(input.python)}): ${spawnError.message}`;
    if (!job.error && !job.cancelled && code !== 0) job.error = `Multi-Shot render exited with code ${code}${signal ? ` (${signal})` : ''}.`;
    if (job.cancelled && !job.error) job.error = 'Cancelled.';
    if (job.error) safeEmit(onEvent, { type: 'error', message: job.error });
    safeEmit(onEvent, { type: 'exit', code: code == null ? -1 : code, signal: signal || null, ok: code === 0 && !job.error });
    if (active === job) active = null;
  };
  const handleOutLine = (line) => {
    const ev = parseEventLine(line);
    if (ev) {
      handleEvent(job, ev, onEvent);
      return;
    }
    const row = pushLog(job, line, 'stdout');
    if (row) safeEmit(onEvent, row);
  };
  const handleErrLine = (line) => {
    const row = pushLog(job, line, 'stderr');
    if (row) safeEmit(onEvent, row);
  };

  // Tranklena detached runner: upload the .zidf, execute on the GPU box, stream events
  // as the laptop stays connected, and collect outputs once the job completes.
  if (remoteRunner.enabled() && !input.localOnly) {
    const remoteHandle = remoteRunner.runZidfJob({
      jobId: `zidf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      localOutDir: outDir,
      kind: storyboard ? 'storyboard' : 'render',
      flags,
      python: input.python,
      onStdoutLine: handleOutLine,
      onStderrLine: handleErrLine,
    });
    if (!remoteHandle || remoteHandle.ok === false) return { ok: false, error: (remoteHandle && remoteHandle.error) || 'Could not start remote Multi-Shot job.' };
    job.remote = remoteHandle;
    active = job;
    last = job;
    safeEmit(onEvent, { type: 'log', text: `Queued Multi-Shot ${job.kind} on Tranklena remote runner (${remoteHandle.jobId}); safe to close the laptop while it renders.`, stream: 'stdout' });
    remoteHandle.promise.then((res) => {
      if (res && res.ok) { finish(0, null, null); return; }
      if (res && res.cancelled) { job.cancelled = true; finish(-1, null, null); return; }
      job.error = (res && res.error) || 'Remote Multi-Shot job failed.';
      finish(1, null, null);
    }).catch((err) => {
      job.error = (err && err.message) || 'Remote Multi-Shot job failed.';
      finish(1, null, null);
    });
    return {
      ok: true,
      pid: null,
      remote: true,
      jobId: remoteHandle.jobId,
      file,
      outDir,
      tier: job.tier,
      url: 'tranklena remote runner',
      startedAt: job.startedAt,
    };
  }

  let child;
  try {
    child = spawn(pythonBin(input.python), [SCRIPT, ...localArgs], {
      cwd: ROOT,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
  } catch (e) {
    return { ok: false, error: `Could not start Python: ${e.message}` };
  }
  job.child = child;
  active = job;
  last = job;

  const outRl = createInterface({ input: child.stdout });
  outRl.on('line', handleOutLine);
  const errRl = createInterface({ input: child.stderr });
  errRl.on('line', handleErrLine);
  child.on('error', (err) => finish(null, null, err));
  child.on('close', (code, signal) => finish(code, signal, null));

  return {
    ok: true,
    pid: child.pid,
    file,
    outDir,
    tier: job.tier,
    url,
    startedAt: job.startedAt,
  };
}
function cancel() {
  const job = active;
  if (!job || !job.busy) return { ok: false, error: 'No Multi-Shot render is running.' };
  job.cancelled = true;
  if (job.remote) {
    try { job.remote.cancel(); } catch { /* ignore */ }
    return { ok: true };
  }
  if (!job.child) return { ok: false, error: 'No Multi-Shot render is running.' };
  const child = job.child;
  const kill = (sig) => {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try { child.kill(sig); } catch { /* already gone */ }
    }
  };
  kill('SIGTERM');
  const timer = setTimeout(() => { if (active === job && job.busy) kill('SIGKILL'); }, 4000);
  if (timer.unref) timer.unref();
  return { ok: true };
}

module.exports = {
  ROOT,
  SCRIPT,
  EVENT_PREFIX,
  DEFAULT_URL,
  pythonBin,
  parseEventLine,
  inspect,
  check,
  defaultOutDir,
  storyboardList,
  recast,
  start,
  cancel,
  status,
};
