// Acoustic Engine bridge: renders a listener-centric scene (zaude-voice/acoustic_engine)
// on the Xeon CPU server (or a local Python with numpy/scipy/soundfile/h5py).
//
// Scene JSON is documented in zaude-voice/acoustic_engine/README.md. Voice files given as
// local paths are uploaded automatically; the rendered binaural WAV is copied back.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENGINE_SRC = process.env.ZAUDE_ACOUSTIC_ENGINE_SRC
  || path.join(os.homedir(), 'Documents', 'MeineProgramme', 'zaude-voice', 'acoustic_engine');
const XEON_HOST = process.env.ZAUDE_ACOUSTIC_HOST || 'laude@xeon.local';
const XEON_KEY = process.env.ZAUDE_ACOUSTIC_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519_xeon');
const REMOTE_ROOT = 'compute/jobs/acoustic';
const REMOTE_PY = '/home/laude/compute/.venv/bin/python';
const SSH_OPTS = ['-i', XEON_KEY, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=10'];

function run(cmd, args, { timeoutMs = 600000, input = null } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); err += `\ntimeout after ${timeoutMs} ms`; }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e) }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

const ssh = (cmd, opts) => run('ssh', [...SSH_OPTS, XEON_HOST, cmd], opts);
const scpTo = (local, remote) => run('scp', ['-q', ...SSH_OPTS, local, `${XEON_HOST}:${remote}`]);
const scpFrom = (remote, local) => run('scp', ['-q', ...SSH_OPTS, `${XEON_HOST}:${remote}`, local]);

async function syncEngine() {
  if (!fs.existsSync(ENGINE_SRC)) return { ok: false, error: `engine source not found: ${ENGINE_SRC}` };
  const r = await run('rsync', ['-az', '--delete', '--exclude', '__pycache__', '-e', `ssh ${SSH_OPTS.join(' ')}`,
    `${ENGINE_SRC}/`, `${XEON_HOST}:${REMOTE_ROOT}/acoustic_engine/`], { timeoutMs: 120000 });
  return r.code === 0 ? { ok: true } : { ok: false, error: r.err.slice(-600) };
}

function speakersOf(scene) {
  if (Array.isArray(scene.speakers)) return scene.speakers;
  return scene.speaker ? [scene.speaker] : [];
}

/**
 * Render a scene. Returns { ok, path, peakDbfs, wallS, cpuS } or { ok:false, error }.
 * gainDb is one fixed gain (no normalisation, so distance differences survive).
 */
async function renderScene({ scene, outPath, gainDb = 0 } = {}) {
  if (!scene || typeof scene !== 'object') return { ok: false, error: 'scene object required' };
  const sc = JSON.parse(JSON.stringify(scene));
  const id = `z${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rdir = `${REMOTE_ROOT}/runs/${id}`;
  const out = outPath || path.join(os.homedir(), 'Videos', 'Zaude', 'acoustic', `${id}.wav`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const sync = await syncEngine();
  if (!sync.ok) return sync;
  let r = await ssh(`mkdir -p ${rdir}`);
  if (r.code !== 0) return { ok: false, error: `Xeon not reachable: ${r.err.slice(-300)}` };
  let n = 0;
  for (const spk of speakersOf(sc)) {
    if (!spk.voice_file) continue;
    const local = path.resolve(spk.voice_file);
    if (!fs.existsSync(local)) return { ok: false, error: `voice file not found: ${local}` };
    const rname = `voice_${n++}${path.extname(local) || '.wav'}`;
    r = await scpTo(local, `${rdir}/${rname}`);
    if (r.code !== 0) return { ok: false, error: `upload failed: ${r.err.slice(-300)}` };
    spk.voice_file = rname;
  }
  const tmp = path.join(os.tmpdir(), `${id}.json`);
  fs.writeFileSync(tmp, JSON.stringify(sc));
  r = await scpTo(tmp, `${rdir}/scene.json`);
  fs.rmSync(tmp, { force: true });
  if (r.code !== 0) return { ok: false, error: `upload failed: ${r.err.slice(-300)}` };
  r = await ssh(`cd ${REMOTE_ROOT} && OMP_NUM_THREADS=10 PYTHONPATH=. ${REMOTE_PY} -m acoustic_engine render runs/${id}/scene.json -o runs/${id}/out.wav --gain-db ${Number(gainDb) || 0}`,
    { timeoutMs: 1800000 });
  if (r.code !== 0) return { ok: false, error: (r.err || r.out).slice(-1200) };
  let info = {};
  try { info = JSON.parse(r.out.trim().split('\n').pop()); } catch { /* keep empty */ }
  r = await scpFrom(`${rdir}/out.wav`, out);
  if (r.code !== 0) return { ok: false, error: `download failed: ${r.err.slice(-300)}` };
  ssh(`rm -rf ${rdir}`); // fire and forget
  return { ok: true, path: out, peakDbfs: info.peak_dbfs, warning: info.warning, wallS: info.wall_s, cpuS: info.cpu_s, hrtf: info.hrtf };
}

const ENVIRONMENTS = ['furnished_room', 'closet', 'office', 'stone_hall', 'cave', 'tavern', 'corridor', 'car',
  'forest', 'open_field', 'town_street'];

module.exports = { renderScene, syncEngine, ENVIRONMENTS, ENGINE_SRC };
