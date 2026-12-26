// Runs a MiniMax H3 generation job on the Zaude laptop GPU worker from the Electron main process.
// Emits the same ai:job event shapes as the other backends so the editor/media pipeline is unchanged.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const workerClient = require('./worker-client.cjs');
const workerRouter = require('./worker-router.cjs');

const MAX_REFERENCE_BYTES = 9 * 1024 * 1024; // worker limit is 10 MB; leave headroom
const MAGIC = [
  [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png', '.png'],
  [Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg', '.jpg'],
];

function detectImage(buffer) {
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  for (const [magic, mime, ext] of MAGIC) {
    if (buffer.length >= magic.length && buffer.subarray(0, magic.length).equals(magic)) return { mime, ext };
  }
  return null;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function transcodeReference(filePath, workDir, role) {
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, `${role}_${Date.now()}.jpg`);
  const attempt = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', filePath,
    '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease",
    '-frames:v', '1', '-q:v', '3', out,
  ], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (attempt.status !== 0 || !fs.existsSync(out)) return null;
  return out;
}

function prepareReference(entry, workDir) {
  const original = String(entry.path || '').trim();
  if (!original) return null;
  if (!fs.existsSync(original)) throw new Error(`${entry.role === 'first_frame' ? 'First' : 'Last'} frame not found: ${original}`);
  let buffer = fs.readFileSync(original);
  let filename = path.basename(original);
  let format = detectImage(buffer);
  if (!format || buffer.length > MAX_REFERENCE_BYTES) {
    const converted = transcodeReference(original, workDir, entry.role);
    if (!converted) throw new Error(`Could not prepare ${entry.role} image for upload (unsupported format or too large).`);
    buffer = fs.readFileSync(converted);
    filename = path.basename(converted);
    format = detectImage(buffer);
    if (!format) throw new Error(`Converted ${entry.role} image is not a valid JPEG.`);
  }
  if (buffer.length > MAX_REFERENCE_BYTES) {
    throw new Error(`${entry.role === 'first_frame' ? 'First' : 'Last'} frame is ${(buffer.length / 1048576).toFixed(1)} MB; worker upload limit is ${(MAX_REFERENCE_BYTES / 1048576).toFixed(0)} MB.`);
  }
  const stem = path.basename(filename, path.extname(filename)).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || entry.role;
  return {
    role: entry.role,
    filename: `${stem}${format.ext}`,
    mime: format.mime,
    sha256: sha256(buffer),
    data_base64: buffer.toString('base64'),
    size_bytes: buffer.length,
  };
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve();
    let timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(); }
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

function isCancelled(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function runWorkerJob({ worker, requirements, input, previewDir, outDir, jobId = '', onEvent = () => {} }) {
  const emit = (payload) => { try { onEvent(payload); } catch { /* UI listener must not kill the job */ } };
  const abort = new AbortController();
  let cancelled = false;
  let workerJobId = null;
  let cancelSent = false;

  const cancel = () => {
    cancelled = true;
    if (!abort.signal.aborted) abort.abort();
    if (workerJobId && !cancelSent) {
      cancelSent = true;
      workerClient.cancelJob(worker, workerJobId).catch(() => {});
    }
  };

  const promise = (async () => {
    if (!requirements || !worker) return { ok: false, error: 'Worker job requirements are missing.' };
    fs.mkdirSync(outDir, { recursive: true });
    const refWork = path.join(previewDir || outDir, 'worker-refs');
    const payload = workerRouter.buildWorkerPayload(requirements);
    try {
      for (const entry of requirements.reference_files || []) {
        const prepared = prepareReference(entry, refWork);
        if (prepared) payload.references.push({ role: prepared.role, filename: prepared.filename, mime: prepared.mime, sha256: prepared.sha256, data_base64: prepared.data_base64 });
      }
    } catch (error) {
      return { ok: false, error: error.message || String(error), code: 'reference_prepare_failed' };
    }
    if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };

    emit({ type: 'cmd', cmd: `POST ${worker.url}/jobs · minimax-h3 FL2VA ${requirements.width}x${requirements.height} · ${requirements.frames}f · ${requirements.steps} steps · seed ${requirements.seed ?? 'auto'} · worker ${worker.name || worker.id}` });
    emit({ type: 'progress', progress: null, label: `Submitting to ${worker.name || 'RTX 2070 worker'}…`, totalSteps: requirements.steps });

    let job;
    try {
      job = await workerClient.submitJob(worker, payload);
    } catch (error) {
      return { ok: false, error: error.message || String(error), code: error.code || 'worker_submit_failed' };
    }
    workerJobId = job.id;
    emit({ type: 'stdout', text: `worker job ${workerJobId} accepted (status ${job.status}, priority ${job.priority})` });
    emit({ type: 'progress', progress: null, label: `Queued on ${worker.name || 'worker'} (${workerJobId})`, totalSteps: requirements.steps, etaSec: workerRouter.estimateWorkerSeconds(input || requirements) });

    let failures = 0;
    let lastProgressKey = '';
    let lastStep = 0;
    let finalJob = null;
    while (true) {
      if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
      try {
        const current = await workerClient.getJob(worker, workerJobId);
        failures = 0;
        if (current.status === 'failed') {
          const e = current.error || {};
          const msg = `${e.message || 'Worker job failed'}${e.code ? ` [${e.code}]` : ''}`;
          return { ok: false, error: msg, code: e.code || 'worker_failed', workerJobId };
        }
        if (current.status === 'cancelled') {
          return { ok: false, cancelled: true, error: (current.error && current.error.message) || 'Cancelled', workerJobId };
        }
        if (current.status === 'completed') {
          finalJob = current;
          break;
        }
        const prog = current.progress || {};
        const step = Number(prog.step) || 0;
        const total = Number(prog.total_steps) || requirements.steps;
        if (step > lastStep) lastStep = step;
        const fraction = typeof prog.fraction === 'number' ? Math.min(0.99, Math.max(0, prog.fraction)) : null;
        const eta = typeof prog.eta_sec === 'number' && prog.eta_sec >= 0 ? Math.ceil(prog.eta_sec) : null;
        const label = `${prog.label || 'Worker working'}${prog.eta_basis === 'measured_steps' && eta !== null ? ` · ~${Math.round(eta / 60)}m left` : ''}`;
        const key = `${current.status}|${prog.phase}|${step}/${total}|${label}|${eta}`;
        if (key !== lastProgressKey) {
          lastProgressKey = key;
          emit({ type: 'progress', progress: fraction, step: lastStep, totalSteps: total, etaSec: eta, label });
        }
      } catch (error) {
        failures += 1;
        if (failures >= 10) {
          return { ok: false, error: `Lost connection to worker while tracking ${workerJobId}: ${error.message || error}`, code: 'worker_connection_lost', workerJobId };
        }
      }
      await sleep(1200, abort.signal);
    }

    if (!finalJob || !finalJob.result) {
      return { ok: false, error: 'Worker reported completion without result metadata.', code: 'missing_result', workerJobId };
    }
    const result = finalJob.result;
    emit({ type: 'progress', progress: 0.98, step: requirements.steps, totalSteps: requirements.steps, label: 'Downloading result from worker…' });
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const safeId = String(workerJobId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-8);
    const filename = `h3_worker_${stamp}_${safeId}.mp4`;
    const outPath = path.join(outDir, filename);
    const tmpPath = path.join(outDir, `.${filename}.part`);
    try {
      const size = await workerClient.downloadResult(worker, workerJobId, tmpPath);
      if (!size || size < 1024) throw new Error(`Downloaded file is too small (${size} bytes).`);
      if (fs.existsSync(outPath)) fs.rmSync(outPath, { force: true });
      fs.renameSync(tmpPath, outPath);
    } catch (error) {
      try { if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
      return { ok: false, error: `Downloading worker result failed: ${error.message || error}`, code: 'worker_download_failed', workerJobId };
    }

    const workerMeta = {
      worker_id: result.worker_id || worker.id,
      worker_name: worker.name || worker.id,
      worker_url: worker.url,
      worker_job_id: workerJobId,
      model_family: result.model_family || 'minimax-h3',
      conditioning: result.conditioning || 'fl2va',
      checkpoint: result.checkpoint || null,
      quantization: result.quantization || null,
      text_encoder: result.text_encoder || null,
      text_encoder_quantization: result.text_encoder_quantization || null,
      lora: result.lora || null,
      lora_strength: result.lora_strength ?? null,
      sampling_profile: result.sampling_profile || null,
      seed: result.seed ?? requirements.seed ?? null,
      prompt: result.prompt || requirements.prompt,
      negative_prompt: result.negative_prompt ?? null,
      width: result.width || requirements.width,
      height: result.height || requirements.height,
      frames: result.frames || requirements.frames,
      duration_seconds: result.duration_seconds || requirements.duration_seconds,
      fps: result.fps || 24,
      steps: result.steps || requirements.steps,
      sampler: result.sampler || null,
      scheduler: result.scheduler || null,
      shift_video: result.shift_video ?? null,
      shift_audio: result.shift_audio ?? null,
      cfg: result.cfg ?? null,
      reference_assets: result.reference_assets || [],
      adjustments: result.adjustments || [],
      worker_generation_seconds: result.generation_seconds ?? null,
      video: result.video || null,
      sha256: result.sha256 || null,
      downloaded_at: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(`${outPath}.worker.json`, JSON.stringify(workerMeta, null, 2), 'utf8');
    } catch { /* sidecar metadata is best effort */ }
    emit({ type: 'stdout', text: `worker job ${workerJobId} saved → ${filename} (${workerMeta.video ? `${workerMeta.video.width}x${workerMeta.video.height} ${workerMeta.video.duration_seconds}s @${workerMeta.video.fps}fps` : 'validated'}${result.generation_seconds ? `, generated in ${result.generation_seconds}s` : ''})` });
    emit({ type: 'progress', progress: 1, step: requirements.steps, totalSteps: requirements.steps, label: 'Saved from RTX 2070 worker' });
    return { ok: true, path: outPath, workerMeta, workerJobId, frames: workerMeta.frames };
  })().catch((error) => ({ ok: false, error: error.message || String(error), code: 'worker_internal_error' }));

  return { promise, cancel };
}

module.exports = {
  MAX_REFERENCE_BYTES,
  detectImage,
  prepareReference,
  runWorkerJob,
};
