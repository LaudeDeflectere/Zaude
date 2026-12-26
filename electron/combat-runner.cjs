// Native Node.js MiniMax H3 Multi-LoRA + Configurable Sampler/Scheduler ComfyUI Runner.
// Connects directly to the local/tunneled ComfyUI instance (default http://127.0.0.1:8189)
// so Zaude can run multi-LoRA combat stacks (M1-M4, Boss Fight, custom mixes) and custom
// samplers/schedulers (res_multistep/beta57, er_sde/beta, etc.) without single-LoRA CLI limits.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { URL } = require('node:url');

const DEFAULT_HOST = process.env.ZAUDE_COMFY_URL || require('./comfy-live.cjs').comfyBaseUrl();
const CLIP_NAME = 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors';
const VIDEO_VAE = 'minimax_h3_video_vae_int8_convrot.safetensors';
const AUDIO_VAE = 'minimax_h3_audio_vae_fp32.safetensors';

const QUALITY_MAP = {
  '320': { w: 576, h: 320, label: 'custom' },
  '480': { w: 864, h: 480, label: '480P' },
  '540': { w: 960, h: 544, label: '540P' },
  '640': { w: 1152, h: 640, label: '640P' },
  '720': { w: 1280, h: 720, label: '720P' },
};

function resolveQuality(quality, aspect = '16:9') {
  const key = String(quality || '640').replace(/[^0-9]/g, '') || '640';
  const base = QUALITY_MAP[key] || QUALITY_MAP['640'];
  if (aspect === '9:16') return { w: base.h, h: base.w, label: base.label };
  if (aspect === '1:1') return { w: base.h, h: base.h, label: base.label };
  return base;
}

function normalizeLoras(loras) {
  if (!Array.isArray(loras)) return [];
  return loras
    .map((item) => {
      if (!item) return null;
      if (typeof item === 'string') {
        const parts = item.split('|');
        const name = parts[0].trim();
        const strength = parts[1] != null ? Number(parts[1]) : 1.0;
        return name ? { name, strength: Number.isFinite(strength) ? strength : 1.0 } : null;
      }
      const name = String(item.name || item.file || '').trim();
      const strength = Number(item.strength != null ? item.strength : 1.0);
      return name ? { name, strength: Number.isFinite(strength) ? strength : 1.0 } : null;
    })
    .filter(Boolean);
}

function normalizeRefmods(refmods) {
  if (!Array.isArray(refmods)) return [];
  return refmods
    .map((r) => {
      if (!r) return null;
      if (typeof r === 'string') return { mod: r.trim(), name: r.trim(), strength: 1.0, audioStrength: 0.0 };
      const mod = String(r.mod || r.id || r.name || '').trim();
      if (!mod || mod === '(none)') return null;
      return {
        mod,
        name: String(r.label || r.name || mod).trim(),
        strength: Number.isFinite(Number(r.strength)) ? Number(r.strength) : 1.0,
        audioStrength: Number.isFinite(Number(r.audioStrength)) ? Number(r.audioStrength) : 0.0,
      };
    })
    .filter(Boolean);
}

function buildCombatGraph({
  prompt,
  model = 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
  loras = [],
  refmods = [],
  quality = '640',
  aspect = '16:9',
  seconds = 3.05,
  fps = 24,
  steps = 20,
  sampler = 'res_multistep',
  scheduler = 'beta57',
  shiftVideo = 12.0,
  shiftAudio = 3.0,
  seed = Math.floor(Math.random() * 1e9),
  filenamePrefix = 'ZaudeCombat/shot',
}) {
  const { w, h, label } = resolveQuality(quality, aspect);
  const cleanLoras = normalizeLoras(loras);
  const cleanRefs = normalizeRefmods(refmods);

  const g = {};
  g['1'] = { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } };
  g['2'] = { class_type: 'CLIPLoader', inputs: { clip_name: CLIP_NAME, type: 'minimax', device: 'default' } };
  g['3'] = { class_type: 'VAELoader', inputs: { vae_name: VIDEO_VAE } };
  g['4'] = { class_type: 'VAELoader', inputs: { vae_name: AUDIO_VAE } };

  let modelRef = ['1', 0];
  cleanLoras.forEach((l, idx) => {
    const nid = String(50 + idx);
    g[nid] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: modelRef,
        lora_name: l.name,
        strength_model: l.strength,
      },
    };
    modelRef = [nid, 0];
  });

  if (cleanRefs.length > 0) {
    const rmInputs = { show_info: false };
    for (let slot = 1; slot <= 8; slot++) {
      if (slot <= cleanRefs.length) {
        const r = cleanRefs[slot - 1];
        rmInputs[`mod_${slot}`] = r.mod;
        rmInputs[`strength_${slot}`] = r.strength;
        rmInputs[`copies_${slot}`] = 1;
        rmInputs[`audio_strength_${slot}`] = r.audioStrength;
      } else {
        rmInputs[`mod_${slot}`] = '(none)';
        rmInputs[`strength_${slot}`] = 1.0;
        rmInputs[`copies_${slot}`] = 1;
      }
    }
    g['10'] = { class_type: 'MiniMaxH3RefModsLoader', inputs: rmInputs };
    g['11'] = {
      class_type: 'MiniMaxH3RefModContinuumBridge',
      inputs: {
        model: modelRef,
        mods: ['10', 0],
        enable: true,
        retention: 1.0,
        curve_direction: 'constant',
        curve_shape: 'linear',
        curve_value: 1.0,
        scramble_seed: -1,
      },
    };
    modelRef = ['11', 0];
  }

  g['12'] = {
    class_type: 'MiniMaxH3EasyModelAdapter_SatoDive',
    inputs: {
      text_encoder: ['2', 0],
      video_vae: ['3', 0],
      audio_vae: ['4', 0],
      ref2va_model: modelRef,
    },
  };
  g['13'] = {
    class_type: 'MiniMaxH3Easy_SatoDive',
    inputs: {
      h3_bundle: ['12', 0],
      mode: cleanRefs.length > 0 ? 'reference' : 't2v',
      prompt: String(prompt || ''),
      resolution: label,
      aspect_ratio: aspect || '16:9',
      custom_ratio: aspect || '16:9',
      width: w,
      height: h,
      seconds: Number(seconds) || 3.05,
      advanced: false,
      fps: Number(fps) || 24,
      keyframe_role: 'first',
      ref_image_size: 'match',
      reference_mention_mode: 'index',
      prompt_optimizer_settings: false,
      prompt_optimizer_scene_guide: 'none',
      enable_detail_daemon: false,
      detail_strength: 0.0,
    },
  };
  g['14'] = { class_type: 'MiniMaxH3EasyOutput_SatoDive', inputs: { h3_context: ['13', 1] } };
  g['15'] = {
    class_type: 'MiniMaxH3DualClockSamplerT8',
    inputs: {
      model: ['13', 0],
      av_latent: ['14', 1],
      steps: Math.max(1, Number(steps) || 20),
      shift_video: Number(shiftVideo) || 12.0,
      shift_audio: Number(shiftAudio) || 3.0,
      sampler_name: String(sampler || 'res_multistep'),
      scheduler: String(scheduler || 'beta57'),
    },
  };
  g['16'] = { class_type: 'RandomNoise', inputs: { noise_seed: Number(seed) || 70001 } };
  g['17'] = { class_type: 'BasicGuider', inputs: { model: ['15', 0], conditioning: ['14', 0] } };
  g['18'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['16', 0],
      guider: ['17', 0],
      sampler: ['15', 1],
      sigmas: ['15', 2],
      latent_image: ['14', 1],
    },
  };
  g['19'] = { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } };
  g['20'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['18', 1], vae: ['4', 0] } };
  g['21'] = { class_type: 'CreateVideo', inputs: { images: ['19', 0], audio: ['20', 0], fps: Number(fps) || 24 } };
  g['22'] = {
    class_type: 'SaveVideo',
    inputs: { video: ['21', 0], filename_prefix: filenamePrefix, format: 'auto', codec: 'auto' },
  };
  return g;
}

function httpJson(urlStr, payload = null, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const body = payload != null ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 300)}`));
        }
        try { resolve(JSON.parse(text)); }
        catch (err) { reject(new Error(`Invalid JSON from ${urlStr}: ${err.message}`)); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`Request timed out: ${urlStr}`)); });
    if (body) req.write(body);
    req.end();
  });
}

function downloadFile(urlStr, dstPath) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    const req = lib.get(urlStr, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return reject(new Error(`Download HTTP ${res.statusCode}`));
      }
      const ws = fs.createWriteStream(dstPath);
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(dstPath)));
      ws.on('error', reject);
    });
    req.on('error', reject);
  });
}

function trimVideo(src, dst, durationSec, fps = 24) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y', '-i', src,
      '-t', Number(durationSec).toFixed(4),
      '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(fps),
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
      dst,
    ];
    const p = spawn('ffmpeg', args, { windowsHide: true });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(dst) : reject(new Error(`ffmpeg trim failed (${code})`))));
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runCombatJob({
  request = {},
  outDir,
  jobId = `combat_${Date.now()}`,
  host = DEFAULT_HOST,
  onEvent = () => {},
}) {
  let cancelled = false;
  let activePromptId = null;

  const cancel = () => {
    cancelled = true;
    if (activePromptId) {
      httpJson(`${host}/interrupt`, {}, 5000).catch(() => {});
    }
  };

  const promise = (async () => {
    const req = request || {};
    const fps = Number(req.fps) || 24;
    const reqSec = Number(req.seconds || req.duration || 3.0);
    const genSec = reqSec + 0.05; // H3 native 4k+5 frame grid padding
    const prefix = String(req.promptPrefix || '').trim();
    const rawPrompt = String(req.prompt || '').trim();
    const finalPrompt = prefix && !rawPrompt.toLowerCase().startsWith(prefix.toLowerCase())
      ? `${prefix} ${rawPrompt}`.trim()
      : rawPrompt;

    const loras = normalizeLoras(req.multiLoras || req.loras || []);
    const refmods = normalizeRefmods(req.refmods || (req.refmod ? [req.refmod] : []));
    const seed = req.seed != null && req.seed !== '' ? Number(req.seed) : Math.floor(Math.random() * 1e8);

    const graph = buildCombatGraph({
      prompt: finalPrompt,
      model: req.model || 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
      loras,
      refmods,
      quality: req.quality || req.resolution || '640',
      aspect: req.aspect || '16:9',
      seconds: genSec,
      fps,
      steps: Number(req.steps) || 20,
      sampler: req.sampler || 'res_multistep',
      scheduler: req.scheduler || 'beta57',
      shiftVideo: Number(req.shiftVideo) || 12.0,
      shiftAudio: Number(req.shiftAudio) || 3.0,
      seed,
      filenamePrefix: `ZaudeCombat/${jobId}`,
    });

    onEvent({ type: 'progress', progress: 0.05, label: `Submitting Combat H3 (${req.steps || 20}s, ${req.sampler || 'res_multistep'}/${req.scheduler || 'beta57'}, ${loras.length} LoRAs)…` });
    const submitted = await httpJson(`${host}/prompt`, { prompt: await require('./comfy-live.cjs').useInstalledTextModel(graph, host) });
    activePromptId = submitted && submitted.prompt_id;
    if (!activePromptId) throw new Error('ComfyUI did not return prompt_id');

    const t0 = Date.now();
    const estMs = ((Number(req.steps) || 20) <= 10 ? 150 : 340) * 1000 * Math.max(1, reqSec / 3.0);
    let outputItem = null;

    while (!cancelled) {
      await sleep(3500);
      const elapsed = Date.now() - t0;
      const pct = Math.min(0.92, 0.08 + 0.84 * (elapsed / estMs));
      onEvent({ type: 'progress', progress: pct, label: `Rendering Combat H3 (${Math.round(elapsed / 1000)}s)…` });

      const hist = await httpJson(`${host}/history/${activePromptId}`, null, 15000);
      if (hist && hist[activePromptId]) {
        const entry = hist[activePromptId];
        if (entry.status && entry.status.status_str === 'error') {
          throw new Error(`ComfyUI error: ${JSON.stringify(entry.status).slice(0, 300)}`);
        }
        const out22 = entry.outputs && entry.outputs['22'];
        if (out22) {
          const items = out22.images || out22.videos || out22.gifs || [];
          if (items.length) {
            outputItem = items[0];
            break;
          }
        }
      }
      if (elapsed > 2400 * 1000) throw new Error('Combat H3 render timed out');
    }

    if (cancelled) return { ok: false, cancelled: true };
    if (!outputItem) throw new Error('No output video produced by ComfyUI node 22');

    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const rawPath = path.join(outDir, `${jobId}_raw.mp4`);
    const finalPath = path.join(outDir, `combat_${req.combatMethod || 'custom'}_${stamp}.mp4`);

    onEvent({ type: 'progress', progress: 0.94, label: 'Downloading & trimming Combat H3 video…' });
    const qs = new URLSearchParams({
      filename: outputItem.filename,
      subfolder: outputItem.subfolder || '',
      type: outputItem.type || 'output',
    });
    await downloadFile(`${host}/view?${qs.toString()}`, rawPath);
    try {
      await trimVideo(rawPath, finalPath, reqSec, fps);
      fs.unlinkSync(rawPath);
    } catch {
      fs.renameSync(rawPath, finalPath);
    }

    const meta = {
      kind: 'combat_h3',
      prompt: finalPrompt,
      rawPrompt,
      combatMethod: req.combatMethod || '',
      moveId: req.moveId || '',
      angle: req.angle || '',
      direction: req.direction || '',
      model: req.model || 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
      loras,
      refmods,
      steps: Number(req.steps) || 20,
      sampler: req.sampler || 'res_multistep',
      scheduler: req.scheduler || 'beta57',
      seed,
      fps,
      seconds: reqSec,
      quality: req.quality || '640',
      elapsedSec: Math.round((Date.now() - t0) / 1000),
      createdAt: new Date().toISOString(),
    };
    const sidecarPath = finalPath.replace(/\.mp4$/i, '.json');
    fs.writeFileSync(sidecarPath, JSON.stringify(meta, null, 2), 'utf8');

    onEvent({ type: 'progress', progress: 1.0, label: 'Combat H3 render complete' });
    return { ok: true, path: finalPath, sidecarPath, meta };
  })();

  return { promise, cancel };
}

module.exports = {
  DEFAULT_HOST,
  resolveQuality,
  normalizeLoras,
  normalizeRefmods,
  buildCombatGraph,
  runCombatJob,
};
