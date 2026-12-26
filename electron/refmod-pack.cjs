// Resolve a Zaude RefMod pack name (or explicit .safetensors path) to a local .safetensors file.
// Lookup order: explicit file path -> local RefMod library folders -> cache -> (optional) tranklena over SSH.
'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function packStem(nameOrPath) {
  const raw = String(nameOrPath || '').trim().replace(/\\/g, '/');
  const base = raw.split('/').pop() || '';
  return base.replace(/\.safetensors$/i, '');
}

function isSafetensorsFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 10) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(Math.min(8, st.size));
      fs.readSync(fd, head, 0, head.length, 0);
      const n = Number(head.readBigUInt64LE(0));
      if (!Number.isFinite(n) || n <= 0 || 8 + n > st.size) return false;
      const hdr = Buffer.alloc(Math.min(n, 65536));
      fs.readSync(fd, hdr, 0, hdr.length, 8);
      const parsed = JSON.parse(hdr.toString('utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function localCandidates(nameOrPath, opts = {}) {
  const raw = String(nameOrPath || '').trim();
  const stem = packStem(raw);
  const root = opts.root || ROOT;
  const home = opts.home || os.homedir();
  const out = [];
  const add = (p) => { if (p && !out.includes(p)) out.push(p); };
  const addDir = (dir) => {
    add(path.join(dir, `${stem}.safetensors`));
    try {
      for (const f of fs.readdirSync(dir)) {
        if (/\.safetensors$/i.test(f)) add(path.join(dir, f));
      }
    } catch { /* ignore */ }
  };
  if (raw && fs.existsSync(raw)) add(path.resolve(raw));
  const extra = String(process.env.ZAUDE_REFMOD_DIRS || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  for (const dir of extra) {
    addDir(dir);
    add(path.join(dir, `${stem}.safetensors`));
  }
  addDir(path.join(root, 'refmods', stem));
  add(path.join(home, 'ComfyUI', 'models', 'refmods', `${stem}.safetensors`));
  add(path.join(home, 'Documents', 'comfyui-shared', 'models', 'refmods', `${stem}.safetensors`));
  addDir(path.join(home, 'Videos', 'Mannimmate', 'RefMod Packs', stem));
  add(path.join(home, 'Videos', 'Mannimmate', 'refmod', `${stem}.safetensors`));
  return out;
}

function remoteScript(stem) {
  const safe = String(stem).replace(/'/g, "''");
  return [
    "$roots = @(",
    "  (Join-Path $env:LOCALAPPDATA 'Comfy-Desktop\\ComfyUI-Installs\\ComfyUI\\ComfyUI\\models\\refmods'),",
    "  (Join-Path $env:LOCALAPPDATA 'Comfy-Desktop\\ComfyUI-Installs\\Tranklena\\ComfyUI\\models\\refmods'),",
    "  (Join-Path $env:LOCALAPPDATA 'Comfy-Desktop\\ComfyUI-Shared\\models\\refmods')",
    ");",
    `$name = '${safe}.safetensors';`,
    "foreach ($d in $roots) {",
    "  $f = Join-Path $d $name;",
    "  if (Test-Path -LiteralPath $f) {",
    "    [Console]::Out.Write([Convert]::ToBase64String([IO.File]::ReadAllBytes($f)));",
    "    return",
    "  }",
    "}",
    "[Console]::Out.Write('MISSING')",
  ].join('\n');
}

function fetchRemoteRefmod(stem, dest, opts = {}) {
  return new Promise((resolve) => {
    const host = opts.host || process.env.ZAUDE_REFMOD_SSH_HOST || 'tranklena';
    const timeout = Number(opts.timeoutMs) || 30000;
    const ps = remoteScript(stem);
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'powershell', '-NoProfile', '-EncodedCommand', enc], {
      encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PATH: process.env.PATH || '' },
    }, (err, stdout) => {
      if (err) {
        const code = err.code != null ? err.code : '?';
        resolve({ ok: false, error: `SSH lookup on ${host} failed (exit ${code}).` });
        return;
      }
      const b64 = String(stdout || '').replace(/\s+/g, '');
      if (!b64 || b64 === 'MISSING') {
        resolve({ ok: false, error: `RefMod pack ${stem}.safetensors was not found in the server's models/refmods folder.` });
        return;
      }
      let data;
      try { data = Buffer.from(b64, 'base64'); } catch { resolve({ ok: false, error: 'Could not decode RefMod pack from server.' }); return; }
      if (data.length < 10) { resolve({ ok: false, error: 'Server returned an empty RefMod pack.' }); return; }
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = `${dest}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, dest);
      } catch (e) {
        resolve({ ok: false, error: `Could not save fetched RefMod pack: ${e.message}` });
        return;
      }
      if (!isSafetensorsFile(dest)) {
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        resolve({ ok: false, error: 'Server file is not a valid safetensors RefMod pack.' });
        return;
      }
      resolve({ ok: true, path: dest, source: 'remote', host });
    });
  });
}

async function resolveRefmodPack(nameOrPath, opts = {}) {
  const raw = String(nameOrPath || '').trim();
  if (!raw) return { ok: false, error: 'No RefMod name or path supplied.' };
  const stem = packStem(raw);
  if (!stem || !/^[A-Za-z0-9._-]+$/.test(stem)) return { ok: false, error: `Invalid RefMod name: ${raw}` };
  const explicit = raw.replace(/\.safetensors$/i, '') !== stem ? raw : '';
  if (explicit && fs.existsSync(explicit)) {
    if (!isSafetensorsFile(explicit)) return { ok: false, error: `Not a valid safetensors RefMod pack: ${explicit}` };
    return { ok: true, path: path.resolve(explicit), source: 'file', name: stem };
  }
  const candidates = localCandidates(raw, opts);
  for (const p of candidates) {
    if (fs.existsSync(p) && isSafetensorsFile(p)) return { ok: true, path: path.resolve(p), source: 'local', name: stem };
  }
  const cacheDir = opts.cacheDir || path.join(opts.home || os.homedir(), '.cache', 'zaude', 'refmods');
  const cached = path.join(cacheDir, `${stem}.safetensors`);
  if (fs.existsSync(cached) && isSafetensorsFile(cached)) {
    return { ok: true, path: cached, source: 'cache', name: stem };
  }
  const allowRemote = opts.allowRemote !== false && process.env.ZAUDE_NO_REMOTE_REFMOD !== '1';
  if (allowRemote) {
    const res = await fetchRemoteRefmod(stem, cached, opts);
    if (res.ok) return { ...res, name: stem };
    if (opts.requireRemote !== false) {
      // fall through to a clear error including the remote mismatch, plus local hint
      return {
        ok: false,
        error: `${res.error} Pick the .safetensors file directly or copy ${stem}.safetensors into ${path.join(opts.root || ROOT, 'refmods', stem)}/.`,
      };
    }
  }
  return {
    ok: false,
    error: `RefMod pack ${stem}.safetensors was not found locally (checked ${path.join(opts.root || ROOT, 'refmods', stem)} and ComfyUI caches). Pick the .safetensors file or make the server reachable.`,
  };
}

module.exports = { packStem, isSafetensorsFile, localCandidates, resolveRefmodPack, fetchRemoteRefmod, ROOT };
