// AI Subject Cutout backend for Zaude (runs mask_video.py with rembg to produce
// transparent VP9 WebM videos or RGBA PNG images with alpha channels).
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT_PATH = path.join(__dirname, 'mask_video.py');
const MODELS = [
  { id: 'birefnet-general', label: 'BiRefNet HD (Best AI Cutout)' },
  { id: 'bria-rmbg', label: 'BRIA RMBG-2.0 (Clean Edges)' },
  { id: 'birefnet-general-lite', label: 'BiRefNet Fast (Lite)' },
  { id: 'isnet-general-use', label: 'IS-Net General' },
  { id: 'u2net_human_seg', label: 'Human Only (u2net)' },
];
const ALLOWED_MODELS = new Set(MODELS.map((m) => m.id));
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);

function findRembgPython(check = spawnSync) {
  const home = os.homedir();
  const candidates = [
    process.env.ZAUDE_REMBG_PYTHON,
    path.join(home, 'rembg-venv', 'bin', 'python'),
    path.join(home, 'rembg-venv', 'Scripts', 'python.exe'),
    'python3',
    'python',
  ].filter(Boolean);

  for (const py of candidates) {
    if (path.isAbsolute(py) && !fs.existsSync(py)) continue;
    try {
      const res = check(py, ['-c', 'import rembg'], { encoding: 'utf8', timeout: 8000 });
      if (res && res.status === 0) return py;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function sanitizeModel(model) {
  const m = String(model || 'birefnet-general').trim();
  return ALLOWED_MODELS.has(m) ? m : 'birefnet-general';
}

function buildMaskCommand({ pythonPath, inputPath, outputPath, model = 'birefnet-general', feather = 1, erode = 0 }) {
  const f = Math.max(0, Math.min(20, Number(feather) || 0));
  const e = Math.max(-10, Math.min(10, Math.round(Number(erode) || 0)));
  return {
    cmd: pythonPath,
    args: [
      SCRIPT_PATH,
      '--input', inputPath,
      '--output', outputPath,
      '--model', sanitizeModel(model),
      '--feather', String(f),
      '--erode', String(e),
    ],
  };
}

function getMaskCapabilities() {
  const pythonPath = findRembgPython();
  return {
    available: Boolean(pythonPath),
    pythonPath,
    models: MODELS,
  };
}

function cutoutSubject({ inputPath, outputDir, model = 'birefnet-general', feather = 1, erode = 0, onProgress = null }) {
  return new Promise((resolve) => {
    if (!inputPath || !fs.existsSync(inputPath)) {
      return resolve({ ok: false, error: 'Source file not found.' });
    }
    const pythonPath = findRembgPython();
    if (!pythonPath) {
      return resolve({ ok: false, error: 'rembg Python environment not found (expected ~/rembg-venv or python3 with rembg).' });
    }
    const ext = path.extname(inputPath).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    const outExt = isImage ? '.png' : '.webm';
    const base = path.basename(inputPath, ext).replace(/[^A-Za-z0-9._ -]/g, '_');
    const dir = outputDir || path.dirname(inputPath);
    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, `${base}_masked_${Date.now()}${outExt}`);

    const { cmd, args } = buildMaskCommand({ pythonPath, inputPath, outputPath: outPath, model, feather, erode });
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdoutBuf = '';
    let stderrBuf = '';

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (typeof onProgress === 'function') onProgress(msg);
        } catch {
          // ignore non-JSON output
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 8000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => {
      resolve({ ok: false, error: err.message || String(err) });
    });

    child.on('close', (code) => {
      if (code === 0 && fs.existsSync(outPath)) {
        resolve({ ok: true, path: outPath, isImage });
      } else {
        resolve({ ok: false, error: stderrBuf.trim().split('\n').slice(-3).join(' ') || `Masking failed (exit ${code})` });
      }
    });
  });
}

module.exports = {
  MODELS,
  findRembgPython,
  sanitizeModel,
  buildMaskCommand,
  getMaskCapabilities,
  cutoutSubject,
};
