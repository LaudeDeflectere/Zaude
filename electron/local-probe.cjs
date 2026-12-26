// Telemetry for the local Zaude host GPU/RAM and the existing Tranklena RTX 3090 device.
// Read-only; cached briefly so GPU Management polling never floods ssh/nvidia-smi.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const GPU_QUERY = 'index,name,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu,power.draw,power.limit,driver_version,pstate,compute_cap';

function num(text) {
  const cleaned = String(text ?? '').trim().replace(/[%WC]/g, '').replace(/MiB/g, '');
  if (!cleaned || /^\[?N\/A\]?$/i.test(cleaned) || /not supported/i.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function parseGpuCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return null;
  const parts = lines[0].split(',').map((s) => s.trim());
  if (parts.length < 11) return null;
  return {
    index: Number(parts[0]) || 0,
    name: parts[1],
    vram_total_mb: num(parts[2]),
    vram_used_mb: num(parts[3]),
    vram_free_mb: num(parts[4]),
    utilization_pct: num(parts[5]),
    temperature_c: num(parts[6]),
    power_draw_w: num(parts[7]),
    power_limit_w: num(parts[8]),
    driver_version: parts[9] || null,
    pstate: parts[10] || null,
    compute_capability: parts[11] || null,
  };
}

function readMeminfo() {
  const out = {};
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    for (const line of raw.split('\n')) {
      const m = /^([A-Za-z_()]+):\s+(\d+)\s+kB/.exec(line);
      if (m) out[m[1]] = Number(m[2]) / 1024;
    }
  } catch { /* non-Linux */ }
  return out;
}

function localSystem() {
  const totalMb = os.totalmem() / 1048576;
  const meminfo = readMeminfo();
  const available = Number.isFinite(meminfo.MemAvailable) ? meminfo.MemAvailable : os.freemem() / 1048576;
  return {
    ram_total_mb: Math.round(totalMb * 10) / 10,
    ram_available_mb: Math.round(available * 10) / 10,
    ram_used_mb: Math.round((totalMb - available) * 10) / 10,
    swap_total_mb: Number.isFinite(meminfo.SwapTotal) ? Math.round(meminfo.SwapTotal * 10) / 10 : null,
    swap_used_mb: Number.isFinite(meminfo.SwapTotal) && Number.isFinite(meminfo.SwapFree) ? Math.round((meminfo.SwapTotal - meminfo.SwapFree) * 10) / 10 : null,
    cpu: (os.cpus()[0] && os.cpus()[0].model) || '',
    cores: os.cpus().length,
    platform: `${os.platform()} ${os.release()}`,
    hostname: os.hostname(),
  };
}

function localGpu() {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('nvidia-smi', [`--query-gpu=${GPU_QUERY}`, '--format=csv,noheader,nounits'], { windowsHide: true });
    } catch (error) {
      return resolve({ available: false, error: error.message });
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve({ available: false, error: 'nvidia-smi timed out' }); }, 4000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (error) => { clearTimeout(timer); resolve({ available: false, error: error.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ available: false, error: (err || 'nvidia-smi failed').trim().slice(0, 300) });
      const gpu = parseGpuCsv(out);
      if (!gpu) return resolve({ available: false, error: 'nvidia-smi returned no GPU rows' });
      resolve({ available: true, ...gpu });
    });
  });
}

let tranklenaCache = null;
let tranklenaCacheAt = 0;

function probeTranklenaOnce() {
  return new Promise((resolve) => {
    const url = process.env.ZAUDE_COMFY_URL || require('./comfy-live.cjs').comfyBaseUrl();
    const result = {
      id: 'tranklena-rtx3090',
      name: 'Tranklena',
      kind: 'tranklena',
      gpu_label: 'RTX 3090',
      url,
      online: false,
      backend_label: 'MiniMax H3 (Tranklena · Draft)',
      gpu: null,
      ram: null,
      comfy: null,
      error: null,
      probed_at: new Date().toISOString(),
    };
    const finish = () => resolve(result);
    const fetchStats = async () => {
      try {
        const res = await fetch(`${url.replace(/\/+$/, '')}/system_stats`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const stats = await res.json();
        const dev = Array.isArray(stats.devices) ? stats.devices[0] : null;
        const sys = stats.system || {};
        result.online = true;
        result.comfy = { version: sys.comfyui_version || null, os: sys.os || null };
        result.ram = { total_mb: sys.ram_total ? sys.ram_total / 1048576 : null, free_mb: sys.ram_free ? sys.ram_free / 1048576 : null };
        if (dev) {
          result.gpu = {
            name: String(dev.name || '').replace(/^cuda:\d+\s*/i, '').replace(/\s*:\s*cuda.*$/i, '') || 'NVIDIA GPU',
            vram_total_mb: dev.vram_total ? dev.vram_total / 1048576 : null,
            vram_free_mb: dev.vram_free ? dev.vram_free / 1048576 : null,
            vram_used_mb: dev.vram_total && dev.vram_free ? (dev.vram_total - dev.vram_free) / 1048576 : null,
          };
        }
      } catch (error) {
        result.error = `ComfyUI tunnel ${url}: ${error.message || error}`;
      }
      // Best-effort ssh telemetry for utilization/temperature (cached with the rest).
      const ssh = new Promise((resolveSsh) => {
        let child;
        try {
          child = spawn('ssh', ['-o', 'ConnectTimeout=4', '-o', 'BatchMode=yes', 'tranklena', `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits`], { windowsHide: true });
        } catch { return resolveSsh(); }
        let out = '';
        const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolveSsh(); }, 5000);
        child.stdout.on('data', (d) => { out += d.toString('utf8'); });
        child.on('error', () => { clearTimeout(t); resolveSsh(); });
        child.on('close', (code) => {
          clearTimeout(t);
          if (code !== 0) return resolveSsh();
          const parts = out.trim().split(/\r?\n/)[0]?.split(',').map((s) => num(s)) || [];
          if (parts.length >= 5) {
            result.online = true;
            result.gpu = {
              ...(result.gpu || { name: 'NVIDIA GeForce RTX 3090' }),
              utilization_pct: parts[0],
              vram_used_mb: parts[1],
              vram_total_mb: parts[2],
              vram_free_mb: parts[1] != null && parts[2] != null ? Math.max(0, parts[2] - parts[1]) : null,
              temperature_c: parts[3],
              power_draw_w: parts[4],
            };
            result.gpu_label = (result.gpu && /3090/i.test(result.gpu.name)) ? 'RTX 3090' : result.gpu_label;
          }
          resolveSsh();
        });
      });
      await ssh;
      finish();
    };
    fetchStats();
  });
}

async function probeTranklena({ maxAgeMs = 8000 } = {}) {
  const now = Date.now();
  if (tranklenaCache && now - tranklenaCacheAt < maxAgeMs) return { ...tranklenaCache, cached: true };
  const result = await probeTranklenaOnce();
  tranklenaCache = result;
  tranklenaCacheAt = now;
  return { ...result, cached: false };
}

async function localDevice({ activeJob = null } = {}) {
  const [gpu, system] = await Promise.all([localGpu(), Promise.resolve(localSystem())]);
  return {
    id: 'local',
    name: system.hostname,
    kind: 'local',
    online: true,
    gpu_label: gpu.available ? gpu.name : 'No NVIDIA GPU detected',
    gpu: gpu.available ? gpu : null,
    gpu_error: gpu.available ? null : gpu.error || 'GPU unavailable',
    ram: system,
    backend_label: activeJob ? `${activeJob.backend || 'local'} render` : 'Zaude host',
    active_job: activeJob ? { id: activeJob.id, backend: activeJob.backend || 'local', est_sec: activeJob.estSec || null } : null,
    probed_at: new Date().toISOString(),
  };
}

module.exports = {
  parseGpuCsv,
  localGpu,
  localSystem,
  localDevice,
  probeTranklena,
  probeTranklenaOnce,
};
