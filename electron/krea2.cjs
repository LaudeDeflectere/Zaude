// Krea 2 image generation backend for Zaude.
// Wraps electron/krea2_cli.py (stdlib Python, talks to ComfyUI on tranklena through the
// 127.0.0.1:8189 tunnel) so the UI (IPC) and the MCP server share one validated code path.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI_PATH = path.join(__dirname, 'krea2_cli.py');
const MODELS = ['turbo', 'raw', 'raw-turbo'];
const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '2.35:1'];
const STYLES = {
  darkbrush: 'monochrome ink wash style',
  dotmatrix: 'monochrome stippling style',
  kidsdrawing: 'naive expressive sketch style',
  neondrip: 'textured abstract style',
  rainywindow: 'rainy window style',
  retroanime: 'purple retro anime style',
  softwatercolor: 'art deco watercolor style',
  sunsetblur: 'ethereal motion blur style',
  vintagetarot: 'vintage tarot style',
};

let cachedPython = null;
function findPython(check = spawnSync) {
  if (cachedPython) return cachedPython;
  const candidates = [process.env.ZAUDE_KREA2_PYTHON, process.platform === 'win32' ? 'python' : 'python3', 'python'].filter(Boolean);
  for (const py of candidates) {
    try {
      const r = check(py, ['-c', 'import sys; assert sys.version_info >= (3, 9)'], { encoding: 'utf8', timeout: 8000 });
      if (r && r.status === 0) { cachedPython = py; return py; }
    } catch { /* next */ }
  }
  return null;
}

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const isNum = (v) => v !== null && Number.isFinite(v);

// Turns a UI/MCP option object into validated CLI arguments. Throws on invalid input.
function buildGenerateArgs(o = {}) {
  const prompt = String(o.prompt || '').trim();
  if (!prompt) throw new Error('A prompt is required.');
  const args = ['--json', 'gen', prompt];
  const model = o.model ? String(o.model) : 'turbo';
  if (!MODELS.includes(model)) throw new Error(`Unknown model "${model}" (use ${MODELS.join(', ')}).`);
  args.push('--model', model);
  const width = num(o.width), height = num(o.height);
  if (isNum(width) && isNum(height)) {
    if (width < 256 || height < 256 || width > 4096 || height > 4096) throw new Error('Width/height must be 256-4096.');
    args.push('--width', String(Math.round(width)), '--height', String(Math.round(height)));
  } else {
    if (o.aspect) {
      const a = String(o.aspect);
      if (!ASPECTS.includes(a) && !/^\d+(\.\d+)?[:x]\d+(\.\d+)?$/.test(a)) throw new Error(`Unknown aspect "${a}".`);
      args.push('--aspect', a);
    }
    const mp = num(o.megapixels ?? o.mp);
    if (isNum(mp)) {
      if (mp < 0.1 || mp > 6) throw new Error('megapixels must be 0.1-6.');
      args.push('--mp', String(mp));
    }
  }
  const seed = num(o.seed);
  if (isNum(seed) && seed >= 0) args.push('--seed', String(Math.floor(seed)));
  const steps = num(o.steps);
  if (isNum(steps)) { if (steps < 1 || steps > 150) throw new Error('steps must be 1-150.'); args.push('--steps', String(Math.round(steps))); }
  const cfg = num(o.cfg);
  if (isNum(cfg)) { if (cfg < 0 || cfg > 20) throw new Error('cfg must be 0-20.'); args.push('--cfg', String(cfg)); }
  if (o.sampler) args.push('--sampler', String(o.sampler));
  if (o.scheduler) args.push('--scheduler', String(o.scheduler));
  const mu = num(o.mu);
  if (isNum(mu)) args.push('--mu', String(mu));
  if (o.negative) args.push('--negative', String(o.negative));
  for (const s of [].concat(o.styles || [])) {
    const name = typeof s === 'string' ? s : s && s.name;
    if (!name) continue;
    const key = String(name).toLowerCase().replace(/^krea2_/, '').replace(/\.safetensors$/, '');
    if (!STYLES[key]) throw new Error(`Unknown style "${name}" (use ${Object.keys(STYLES).join(', ')}).`);
    const st = typeof s === 'object' && isNum(num(s.strength)) ? `:${num(s.strength)}` : '';
    args.push('--style', key + st);
  }
  for (const l of [].concat(o.loras || [])) {
    const name = typeof l === 'string' ? l : l && l.name;
    if (!name) continue;
    if (/[\\/]\.\.|^\.\./.test(name)) throw new Error('Invalid LoRA name.');
    const st = typeof l === 'object' && isNum(num(l.strength)) ? `:${num(l.strength)}` : '';
    args.push('--lora', name + st);
  }
  if (o.noTrigger) args.push('--no-trigger');
  if (o.enhance) args.push('--enhance');
  if (o.think) args.push('--think');
  const et = num(o.enhanceTokens);
  if (isNum(et)) args.push('--enhance-tokens', String(Math.round(et)));
  if (o.initImage) {
    if (!fs.existsSync(o.initImage)) throw new Error(`Init image not found: ${o.initImage}`);
    args.push('--init', String(o.initImage));
    const dn = num(o.denoise);
    if (isNum(dn)) { if (dn <= 0 || dn > 1) throw new Error('denoise must be >0 and <=1.'); args.push('--denoise', String(dn)); }
  }
  const refs = [].concat(o.styleRefs || o.styleReferences || []).filter(Boolean);
  if (refs.length > 3) throw new Error('At most 3 style reference images.');
  if (refs.length && o.initImage) throw new Error('Use either an init image (img2img) or style references, not both.');
  for (const r of refs) {
    if (!fs.existsSync(r)) throw new Error(`Style reference not found: ${r}`);
    args.push('--style-ref', String(r));
  }
  const rs = num(o.refStrength);
  if (refs.length && isNum(rs)) args.push('--ref-strength', String(rs));
  const count = num(o.count);
  if (isNum(count)) { if (count < 1 || count > 16) throw new Error('count must be 1-16.'); args.push('--count', String(Math.round(count))); }
  const batch = num(o.batch);
  if (isNum(batch) && batch > 1) { if (batch > 4) throw new Error('batch must be 1-4.'); args.push('--batch', String(Math.round(batch))); }
  if (o.upscale) args.push('--upscale', String(o.upscale));
  if (o.outDir) args.push('--out', String(o.outDir));
  if (o.name) args.push('--name', String(o.name));
  if (o.noLease) args.push('--no-lease');
  if (o.dryRun) args.push('--dry-run');
  return args;
}

function lastJsonLine(text) {
  const lines = String(text || '').trim().split(/\r?\n/).reverse();
  for (const l of lines) {
    const t = l.trim();
    if (t.startsWith('{')) { try { return JSON.parse(t); } catch { /* keep looking */ } }
  }
  return null;
}

// Runs the CLI; resolves with its JSON result. onProgress({message, promptId}) gets stderr lines.
function runCli(args, { onProgress, timeoutMs = 45 * 60 * 1000, spawnFn = spawn, env } = {}) {
  const py = findPython();
  if (!py) return { promise: Promise.resolve({ ok: false, error: 'Python 3.9+ not found (set ZAUDE_KREA2_PYTHON).' }), cancel() {} };
  let child;
  let promptId = null;
  const promise = new Promise((resolve) => {
    child = spawnFn(py, [CLI_PATH, ...args], { env: { ...process.env, ...(env || {}) }, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill('SIGINT'); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => {
      err += d;
      for (const line of String(d).split(/\r?\n/)) {
        const msg = line.replace(/^krea2:\s*/, '').trim();
        if (!msg) continue;
        const m = msg.match(/queued prompt ([0-9a-f-]{8,})/i);
        if (m) promptId = m[1];
        if (onProgress) onProgress({ message: msg, promptId });
      }
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const parsed = lastJsonLine(out);
      if (parsed) return resolve({ ...parsed, log: err.trim().split(/\r?\n/).slice(-30) });
      resolve({ ok: false, error: (err || out || `krea2 exited with ${code}`).trim().slice(-1500), exitCode: code });
    });
  });
  return {
    promise,
    cancel() {
      // Stop the client first so it cannot enqueue more images, then interrupt only our own prompt.
      try { child && child.kill('SIGINT'); } catch { /* gone */ }
      if (promptId) runCli(['--json', 'interrupt', promptId]).promise.catch(() => {});
    },
  };
}

function generate(options = {}, runOpts = {}) {
  let args;
  try { args = buildGenerateArgs(options); } catch (e) { return { promise: Promise.resolve({ ok: false, error: e.message }), cancel() {} }; }
  return runCli(args, runOpts);
}

const simple = (args, timeoutMs = 120000) => runCli(['--json', ...args], { timeoutMs }).promise;

function enhance({ prompt, think = false, tokens, seed, noLease } = {}) {
  if (!String(prompt || '').trim()) return Promise.resolve({ ok: false, error: 'A prompt is required.' });
  const a = ['enhance', String(prompt)];
  if (think) a.push('--think');
  if (tokens) a.push('--tokens', String(Math.round(Number(tokens))));
  if (seed !== undefined && seed !== null && seed !== '') a.push('--seed', String(Math.floor(Number(seed))));
  if (noLease) a.push('--no-lease');
  return simple(a, 15 * 60 * 1000);
}

async function info() {
  const [models, styles] = await Promise.all([simple(['models']), simple(['styles'])]);
  return { ok: Boolean(models.ok && styles.ok), models, styles: styles.styles || [], aspects: ASPECTS, presets: MODELS, error: models.error || styles.error };
}

const doctor = () => simple(['doctor'], 90000);
const history = (n = 10) => simple(['history', '-n', String(Math.max(1, Math.min(200, Number(n) || 10)))]);
const status = () => simple(['status']);

function defaultOutDir() {
  return path.join(os.homedir(), 'Pictures', 'krea2');
}

module.exports = { CLI_PATH, MODELS, ASPECTS, STYLES, findPython, buildGenerateArgs, lastJsonLine, runCli, generate, enhance, info, doctor, history, status, defaultOutDir };
