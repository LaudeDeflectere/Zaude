// DENO Two-Stage MiniMax H3 latent upscale + refinement runner for Zaude.
// Profile: `deno-two-stage` v1.0 (reference: Ep49 Deno_MiniMax_H3_R2V_Turbo_8plus2.json).
//
// Preserves Zaude's existing MiniMax H3 generation defaults and RefMod workflows.
// Reuses saved `.h3latent.safetensors` intermediate latents so Stage 1 NEVER re-runs
// when upscaling/refining a compatible take at different multipliers (1.2x..2.0x).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const comfyLive = require('./comfy-live.cjs');

const PROFILE_ID = 'deno-two-stage';
const PROFILE_VERSION = '1.0';
const ALLOWED_MULTIPLIERS = [1.2, 1.4, 1.6, 1.8, 2.0];

// Defaults matching Zaude's currently installed Tranklena stack (never silently replaces checkpoints).
const DEFAULT_MODEL = 'Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors';
const DEFAULT_CLIP = 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors';
const DEFAULT_VIDEO_VAE = 'minimax_h3_video_vae_int8_convrot.safetensors';
const DEFAULT_AUDIO_VAE = 'minimax_h3_audio_vae_fp32.safetensors';
const DEFAULT_UPSCALER_MODEL = 'minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors';
const DEFAULT_STAGE1_LORA = 'H3\\Minimax-h3_Acc-8Step_lora_fp16.safetensors';

// Reference DENO weights (detected and used only if actually installed on the server).
const DENO_REF_CHECKPOINT = 'H3\\MiniMax-H3_DenoMix_ref2va_pruned_int8_v3.safetensors';
const DENO_REF_SOL_VAE = 'minimax_h3_sol_vae_int8_convrot.safetensors';
const DENO_REF_UPSCALER = 'minimax_h3_latent_upscaler_3d_bf16.safetensors';
const DENO_REF_DMD_LORA = 'H3\\minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors';
const DENO_REF_REFINER_LORA = 'H3\\minimax_h3_open_regenerate_2k_refiner_rank_16_bf16.safetensors';

const DEFAULT_STAGE1_STEPS = 8;
const DEFAULT_STAGE2_STEPS = 2;
const DEFAULT_ALIGN = 32;

const REQUIRED_STAGE2_NODES = [
  'UNETLoader',
  'CLIPLoader',
  'VAELoader',
  'LTXVSeparateAVLatent',
  'LTXVConcatAVLatent',
  'MinimaxH3LatentUpscaler3D',
  'SolidMask',
  'SetLatentNoiseMask',
  'MiniMaxH3SigmaShift',
  'BasicScheduler',
  'SplitSigmas',
  'KSamplerSelect',
  'BasicGuider',
  'RandomNoise',
  'SamplerCustomAdvanced',
  'VAEDecode',
  'VAEDecodeAudio',
  'CreateVideo',
  'SaveVideo',
  'MiniMaxH3EasyLoadLatent_SatoDive',
  'MiniMaxH3EasyModelAdapter_SatoDive',
  'MiniMaxH3Easy_SatoDive',
  'MiniMaxH3EasyOutput_SatoDive',
];

function extractComboOptions(inputSpec) {
  if (!Array.isArray(inputSpec)) return [];
  if (Array.isArray(inputSpec[0])) return inputSpec[0].map(String);
  if (inputSpec[0] === 'COMBO' && inputSpec[1] && Array.isArray(inputSpec[1].options)) {
    return inputSpec[1].options.map(String);
  }
  return [];
}

function alignDim(value, align = DEFAULT_ALIGN) {
  const a = Math.max(1, Math.round(Number(align) || DEFAULT_ALIGN));
  return Math.max(a, Math.round(Number(value) / a) * a);
}

function computeUpscaledDimensions(width, height, multiplier = 1.2, align = DEFAULT_ALIGN) {
  const w0 = Math.max(align, Math.round(Number(width) || 576));
  const h0 = Math.max(align, Math.round(Number(height) || 320));
  const m = Number(multiplier);
  if (!Number.isFinite(m) || m < 1.0 || m > 4.0) {
    throw new Error(`Upscale multiplier must be between 1.0 and 4.0 (got ${multiplier})`);
  }
  const outputWidth = alignDim(w0 * m, align);
  const outputHeight = alignDim(h0 * m, align);
  return {
    inputWidth: w0,
    inputHeight: h0,
    outputWidth,
    outputHeight,
    requestedMultiplier: m,
    effectiveMultiplierX: Math.round((outputWidth / w0) * 10000) / 10000,
    effectiveMultiplierY: Math.round((outputHeight / h0) * 10000) / 10000,
    align,
    latentWidth: Math.floor(outputWidth / 16),
    latentHeight: Math.floor(outputHeight / 16),
  };
}

function estimateDenoVram({ width = 576, height = 320, seconds = 5, fps = 24, multiplier = 1.2, vramBudgetGb = 24 } = {}) {
  const dims = computeUpscaledDimensions(width, height, multiplier);
  const frames = Math.max(5, Math.round(Math.max(0.5, Number(seconds) || 5) * Math.max(1, Number(fps) || 24)));
  const megapixels = (dims.outputWidth * dims.outputHeight) / 1_000_000;
  const volumeFactor = megapixels * (frames / 120);
  const estimatedGb = Math.round(Math.min(48, 12.8 + 4.8 * volumeFactor + (multiplier >= 1.8 ? 1.6 : 0.6)) * 10) / 10;
  let warning = null;
  if (estimatedGb >= vramBudgetGb - 1.5) {
    warning = 'Tight VRAM budget for 24 GB GPU; temporal chunking enabled — consider a lower multiplier if OOM occurs.';
  } else if (estimatedGb >= vramBudgetGb - 3.5) {
    warning = 'Moderate-high VRAM usage on RTX 3090 24 GB.';
  }
  return {
    estimatedGb,
    budgetGb: vramBudgetGb,
    fits: estimatedGb <= vramBudgetGb,
    warning,
    frames,
    outputWidth: dims.outputWidth,
    outputHeight: dims.outputHeight,
  };
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

// Stage-1 cache key: hashes ONLY first-stage inputs/dependencies/latent hash.
// Changing multiplier, stage2Steps, stage2Loras, or keepOriginalAudio NEVER invalidates this key.
function computeStage1CacheKey(spec = {}) {
  const refmods = (Array.isArray(spec.refmods) ? spec.refmods : [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      file: String(r.file || r.mod || '').trim(),
      name: String(r.name || '').trim(),
      strength: Number(r.strength ?? r.identityStrength ?? 1.0),
    }));
  const canonical = {
    profile: PROFILE_ID,
    profile_version: PROFILE_VERSION,
    prompt: String(spec.prompt || '').trim(),
    seed: Math.round(Number(spec.seed) || 0),
    width: Math.round(Number(spec.width) || 576),
    height: Math.round(Number(spec.height) || 320),
    seconds: Math.round((Number(spec.seconds) || 5) * 1000) / 1000,
    fps: Math.round((Number(spec.fps) || 24) * 1000) / 1000,
    stage1_steps: Math.round(Number(spec.stage1Steps ?? spec.stage1_steps ?? DEFAULT_STAGE1_STEPS)),
    model: String(spec.model || DEFAULT_MODEL).trim(),
    model_sha256: String(spec.modelSha256 || spec.model_sha256 || '').trim() || null,
    clip: String(spec.clip || DEFAULT_CLIP).trim(),
    video_vae: String(spec.videoVae || spec.video_vae || DEFAULT_VIDEO_VAE).trim(),
    audio_vae: String(spec.audioVae || spec.audio_vae || DEFAULT_AUDIO_VAE).trim(),
    stage1_lora: String(spec.stage1Lora || spec.stage1_lora || '').trim() || null,
    stage1_lora_strength: Number(spec.stage1LoraStrength ?? spec.stage1_lora_strength ?? 1.0),
    refmods,
    conditioning_digests: [...new Set((Array.isArray(spec.conditioningDigests) ? spec.conditioningDigests : []).filter(Boolean).map(String))].sort(),
    latent_sha256: String(spec.latentSha256 || spec.latent_sha256 || '').trim() || null,
  };
  return crypto.createHash('sha256').update(stableJson(canonical), 'utf8').digest('hex');
}

function detectDenoCapabilities(objectInfo = {}) {
  const missingRequired = REQUIRED_STAGE2_NODES.filter((n) => !objectInfo[n]);
  const optionalNodes = ['ModelAttentionBackend', 'BlockSparseAttention', 'VRAM_Debug', 'MolmoH3EncoderLoader', 'DialsLoadDial', 'DialsApplyDial'];
  const missingOptional = optionalNodes.filter((n) => !objectInfo[n]);

  const unets = extractComboOptions(objectInfo.UNETLoader?.input?.required?.unet_name);
  const vaes = extractComboOptions(objectInfo.VAELoader?.input?.required?.vae_name);
  const loras = extractComboOptions(objectInfo.LoraLoaderModelOnly?.input?.required?.lora_name);
  const upscalers = extractComboOptions(objectInfo.MinimaxH3LatentUpscaler3D?.input?.required?.model_name);
  const savedLatents = extractComboOptions(objectInfo.MiniMaxH3EasyLoadLatent_SatoDive?.input?.required?.latent_file);

  const pickByNorm = (list, target) => {
    const t = String(target || '').replace(/\\/g, '/').toLowerCase();
    return list.find((item) => String(item).replace(/\\/g, '/').toLowerCase() === t) || null;
  };

  const denoCheckpoint = pickByNorm(unets, DENO_REF_CHECKPOINT);
  const solVae = pickByNorm(vaes, DENO_REF_SOL_VAE);
  const refUpscaler = pickByNorm(upscalers, DENO_REF_UPSCALER);
  const dmdLora = pickByNorm(loras, DENO_REF_DMD_LORA);
  const refinerLora = pickByNorm(loras, DENO_REF_REFINER_LORA);
  const acc8Lora = pickByNorm(loras, DEFAULT_STAGE1_LORA);

  const chosenUpscaler = refUpscaler || upscalers[0] || null;
  const chosenModel = pickByNorm(unets, DEFAULT_MODEL) || denoCheckpoint || unets.find((u) => /minimax|h3/i.test(u)) || null;
  const chosenVideoVae = pickByNorm(vaes, DEFAULT_VIDEO_VAE) || solVae || vaes.find((v) => /minimax_h3_video/i.test(v)) || null;
  const chosenAudioVae = pickByNorm(vaes, DEFAULT_AUDIO_VAE) || vaes.find((v) => /minimax_h3_audio/i.test(v)) || null;

  const missingModels = [];
  if (!denoCheckpoint) missingModels.push(DENO_REF_CHECKPOINT);
  if (!solVae) missingModels.push(DENO_REF_SOL_VAE);
  if (!refUpscaler) missingModels.push(DENO_REF_UPSCALER);
  if (!dmdLora) missingModels.push(DENO_REF_DMD_LORA);
  if (!refinerLora) missingModels.push(DENO_REF_REFINER_LORA);

  const stage2Loras = [];
  if (dmdLora) stage2Loras.push({ name: dmdLora, strength: 1.0, role: 'dmd' });
  if (refinerLora) stage2Loras.push({ name: refinerLora, strength: 1.0, role: 'open-h3-refiner' });
  if (!stage2Loras.length && acc8Lora) stage2Loras.push({ name: acc8Lora, strength: 1.0, role: 'acc-8step-fallback' });

  const available = missingRequired.length === 0 && Boolean(chosenUpscaler) && Boolean(chosenModel) && Boolean(chosenVideoVae) && Boolean(chosenAudioVae);

  return {
    ok: true,
    profile: PROFILE_ID,
    profileVersion: PROFILE_VERSION,
    available,
    missingRequired,
    missingOptional,
    missingModels,
    upscalerModel: chosenUpscaler,
    upscalerPrecision: chosenUpscaler && /bf16/i.test(chosenUpscaler) ? 'bf16' : 'fp16',
    model: chosenModel,
    videoVae: chosenVideoVae,
    audioVae: chosenAudioVae,
    stage2Loras,
    hasExactDenoLoras: Boolean(dmdLora && refinerLora),
    hasAttentionBackend: Boolean(objectInfo.ModelAttentionBackend),
    hasBlockSparse: Boolean(objectInfo.BlockSparseAttention),
    hasVramDebug: Boolean(objectInfo.VRAM_Debug),
    savedLatentCount: savedLatents.length,
    savedLatents,
    allowedMultipliers: [...ALLOWED_MULTIPLIERS],
  };
}

async function checkDenoCapabilities(baseUrl = comfyLive.comfyBaseUrl()) {
  const base = String(baseUrl || comfyLive.comfyBaseUrl()).replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/object_info`, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { ok: false, available: false, error: `ComfyUI returned HTTP ${res.status}` };
    return detectDenoCapabilities(await res.json());
  } catch (err) {
    return { ok: false, available: false, error: err.message || String(err) };
  }
}

function probeVideoMeta(videoPath) {
  const out = { width: 0, height: 0, fps: 24, duration: 0, hasAudio: false };
  if (!videoPath || !fs.existsSync(videoPath)) return out;
  try {
    const r = spawnSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration',
      '-of', 'json',
      videoPath,
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    if (r.status !== 0) return out;
    const data = JSON.parse(String(r.stdout || '{}'));
    for (const s of data.streams || []) {
      if (s.codec_type === 'video' && !out.width) {
        out.width = Number(s.width) || 0;
        out.height = Number(s.height) || 0;
        if (typeof s.r_frame_rate === 'string' && s.r_frame_rate.includes('/')) {
          const [num, den] = s.r_frame_rate.split('/').map(Number);
          if (num > 0 && den > 0) out.fps = Math.round((num / den) * 100) / 100;
        }
      } else if (s.codec_type === 'audio') {
        out.hasAudio = true;
      }
    }
    const d = Number(data.format && data.format.duration);
    if (d > 0) out.duration = Math.round(d * 1000) / 1000;
  } catch { /* ignore */ }
  return out;
}

// Strict latent resolver: NEVER treats a bare exported MP4 as a reusable first-stage latent.
function resolveTakeLatent(videoPath) {
  const result = {
    videoPath,
    exists: Boolean(videoPath && fs.existsSync(videoPath)),
    hasLatent: false,
    latentFile: null,
    latentSha256: null,
    sidecarPath: null,
    prompt: '',
    seed: 0,
    refmods: [],
    model: null,
    width: 0,
    height: 0,
    fps: 24,
    duration: 0,
    hasAudio: false,
    stage1CacheKey: null,
    reason: null,
  };
  if (!result.exists) {
    result.reason = 'Video file not found on disk.';
    return result;
  }

  const probed = probeVideoMeta(videoPath);
  result.width = probed.width;
  result.height = probed.height;
  result.fps = probed.fps || 24;
  result.duration = probed.duration || 5;
  result.hasAudio = probed.hasAudio;

  const parsed = path.parse(videoPath);
  const sidecarPath = path.join(parsed.dir, `${parsed.name}.json`);
  if (fs.existsSync(sidecarPath)) {
    result.sidecarPath = sidecarPath;
    try {
      const data = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
      const latent = data.saved_latent || data.latent || data.latent_file || null;
      if (latent && typeof latent === 'string' && latent.trim()) {
        result.hasLatent = true;
        result.latentFile = latent.trim();
      }
      if (data.latent_sha256) result.latentSha256 = String(data.latent_sha256);
      if (data.prompt) result.prompt = String(data.prompt);
      if (data.seed != null) result.seed = Number(data.seed) || 0;
      if (data.model) result.model = String(data.model);
      if (Number(data.width) > 0 && !result.width) result.width = Number(data.width);
      if (Number(data.height) > 0 && !result.height) result.height = Number(data.height);
      if (Number(data.seconds) > 0 && !result.duration) result.duration = Number(data.seconds);
      const rawChars = Array.isArray(data.refmods)
        ? data.refmods
        : (Array.isArray(data.characters) ? data.characters.map((c) => ({ file: c && c.mod, name: c && c.name, strength: c && c.strength })) : []);
      result.refmods = rawChars
        .filter((r) => r && (r.file || r.mod))
        .map((r, i) => ({
          file: String(r.file || r.mod),
          name: String(r.name || `Subject ${i + 1}`),
          strength: Number(r.strength ?? r.identityStrength ?? 1.0),
        }));
      if (data.stage1CacheKey) result.stage1CacheKey = String(data.stage1CacheKey);
    } catch { /* ignore malformed sidecar */ }
  }

  if (!result.hasLatent) {
    result.reason = 'No saved first-stage latent (.h3latent.safetensors) sidecar found. An exported MP4 alone cannot be reused as a latent; use Fast 2× Upscale (SPAN/RealESRGAN) or RefMod Face-Fix V2V instead.';
    return result;
  }

  if (!result.stage1CacheKey) {
    result.stage1CacheKey = computeStage1CacheKey({
      prompt: result.prompt,
      seed: result.seed,
      width: result.width,
      height: result.height,
      seconds: result.duration,
      fps: result.fps,
      model: result.model || DEFAULT_MODEL,
      refmods: result.refmods,
      latentSha256: result.latentSha256,
    });
  }
  return result;
}

function cacheIndexPath(outDir) {
  return path.join(outDir, 'deno-cache.json');
}

function loadDenoCache(outDir) {
  try {
    const p = cacheIndexPath(outDir);
    if (!fs.existsSync(p)) return { version: 1, entries: {} };
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return data && typeof data.entries === 'object' ? data : { version: 1, entries: {} };
  } catch {
    return { version: 1, entries: {} };
  }
}

function recordDenoCacheEntry(outDir, cacheKey, entry) {
  fs.mkdirSync(outDir, { recursive: true });
  const cache = loadDenoCache(outDir);
  const existing = cache.entries[cacheKey] || { upscales: {} };
  cache.entries[cacheKey] = {
    ...existing,
    ...entry,
    upscales: { ...(existing.upscales || {}), ...(entry.upscales || {}) },
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(cacheIndexPath(outDir), JSON.stringify(cache, null, 2), 'utf8');
  return cache.entries[cacheKey];
}

function refmodLoaderInputs(rows = []) {
  const picked = rows.filter((r) => r && (r.file || r.mod) && String(r.file || r.mod) !== '(none)').slice(0, 8);
  const inputs = { show_info: false };
  for (let slot = 1; slot <= 8; slot++) {
    const r = picked[slot - 1];
    let mod = r ? String(r.file || r.mod).trim() : '(none)';
    if (mod.toLowerCase().endsWith('.safetensors')) mod = mod.slice(0, -'.safetensors'.length);
    inputs[`mod_${slot}`] = mod;
    inputs[`strength_${slot}`] = r ? Number(r.strength ?? r.identityStrength ?? 1.0) : 1.0;
    inputs[`copies_${slot}`] = r ? Math.max(1, Math.round(Number(r.copies) || 1)) : 1;
  }
  return inputs;
}

// Stage-2-only ComfyUI API graph. NEVER includes the Stage-1 sampler.
function buildDenoStage2Graph({
  latentFile,
  prompt,
  width,
  height,
  multiplier = 1.2,
  stage2Steps = DEFAULT_STAGE2_STEPS,
  totalSteps = DEFAULT_STAGE1_STEPS,
  seed = 0,
  fps = 24,
  seconds = 5,
  refmods = [],
  model = DEFAULT_MODEL,
  clip = DEFAULT_CLIP,
  videoVae = DEFAULT_VIDEO_VAE,
  audioVae = DEFAULT_AUDIO_VAE,
  upscalerModel = DEFAULT_UPSCALER_MODEL,
  upscalerPrecision = 'fp16',
  stage2Loras = [],
  shiftVideo = 12.0,
  shiftAudio = 3.0,
  keepOriginalAudio = true,
  useAttentionBackend = true,
  useBlockSparse = true,
  useVramDebug = true,
  enableTemporalChunking = true,
  forceUnloadUpscaler = true,
  align = DEFAULT_ALIGN,
  filenamePrefix = 'Zaude/deno_stage2',
} = {}) {
  if (!latentFile || !String(latentFile).trim()) {
    throw new Error('Stage-2 DENO upscale requires a saved first-stage latentFile.');
  }
  if (!prompt || !String(prompt).trim()) {
    throw new Error('Stage-2 DENO upscale requires a prompt for conditioning.');
  }
  const total = Math.max(2, Math.round(Number(totalSteps) || DEFAULT_STAGE1_STEPS));
  const s2 = Math.max(1, Math.min(total - 1, Math.round(Number(stage2Steps) || DEFAULT_STAGE2_STEPS)));
  const splitAt = total - s2;
  const dims = computeUpscaledDimensions(width, height, multiplier, align);

  const g = {};
  g['1'] = { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } };
  g['2'] = { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'minimax', device: 'default' } };
  g['3'] = { class_type: 'VAELoader', inputs: { vae_name: videoVae } };
  g['4'] = { class_type: 'VAELoader', inputs: { vae_name: audioVae } };

  let modelRef = ['1', 0];
  if (useAttentionBackend) {
    g['5'] = { class_type: 'ModelAttentionBackend', inputs: { model: modelRef, attention: 'comfy kitchen attention' } };
    modelRef = ['5', 0];
  }

  let nextLoraId = 60;
  for (const lora of Array.isArray(stage2Loras) ? stage2Loras : []) {
    const loraName = typeof lora === 'string' ? lora : (lora && lora.name);
    const loraStrength = typeof lora === 'object' && lora && lora.strength != null ? Number(lora.strength) : 1.0;
    if (!loraName) continue;
    const nid = String(nextLoraId++);
    g[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelRef, lora_name: loraName, strength_model: loraStrength } };
    modelRef = [nid, 0];
  }

  const pickedRefs = (Array.isArray(refmods) ? refmods : []).filter((r) => r && (r.file || r.mod));
  if (pickedRefs.length) {
    g['10'] = { class_type: 'MiniMaxH3RefModsLoader', inputs: refmodLoaderInputs(pickedRefs) };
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

  g['6'] = { class_type: 'MiniMaxH3SigmaShift', inputs: { model: modelRef, shift_video: Number(shiftVideo), shift_audio: Number(shiftAudio) } };
  let stage2ModelRef = ['6', 0];
  if (useBlockSparse) {
    g['7'] = {
      class_type: 'BlockSparseAttention',
      inputs: {
        model: stage2ModelRef,
        selection: 'sol-attn',
        'selection.tau': 1.3, // threshold; a choice with own settings is sent as "name.setting"
        start_percent: 0.2,
        end_percent: 1.0,
        dense_blocks: '',
        min_tokens: 12288,
        extra_tokens: 256,
        sink_conditioning: 'exact_kv_and_rows',
        verbose: false,
      },
    };
    stage2ModelRef = ['7', 0];
  }

  g['12'] = {
    class_type: 'MiniMaxH3EasyModelAdapter_SatoDive',
    inputs: { text_encoder: ['2', 0], video_vae: ['3', 0], audio_vae: ['4', 0], ref2va_model: stage2ModelRef },
  };
  g['13'] = {
    class_type: 'MiniMaxH3Easy_SatoDive',
    inputs: {
      h3_bundle: ['12', 0],
      mode: 'reference',
      prompt,
      resolution: 'custom',
      aspect_ratio: '16:9',
      custom_ratio: `${dims.outputWidth}:${dims.outputHeight}`,
      width: dims.outputWidth,
      height: dims.outputHeight,
      seconds: Number(seconds) || 5,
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

  // Saved Stage-1 AV latent -> separate -> upscale video -> lock audio -> concat
  g['30'] = { class_type: 'MiniMaxH3EasyLoadLatent_SatoDive', inputs: { latent_file: latentFile } };
  g['31'] = { class_type: 'LTXVSeparateAVLatent', inputs: { av_latent: ['30', 0] } };
  g['32'] = {
    class_type: 'MinimaxH3LatentUpscaler3D',
    inputs: {
      latent: ['31', 0],
      model_name: upscalerModel,
      mode: 'scale by multiplier',
      'mode.scale': Number(multiplier),
      align: Number(align) || DEFAULT_ALIGN,
      enable_temporal_chunking: Boolean(enableTemporalChunking),
      force_unload: Boolean(forceUnloadUpscaler),
      device: 'cuda',
      precision: upscalerPrecision,
    },
  };
  g['33'] = { class_type: 'SolidMask', inputs: { value: 0.0, width: 64, height: 64 } };
  g['34'] = { class_type: 'SetLatentNoiseMask', inputs: { samples: ['31', 1], mask: ['33', 0] } };
  g['35'] = { class_type: 'LTXVConcatAVLatent', inputs: { video_latent: ['32', 0], audio_latent: ['34', 0] } };

  // Short Stage-2 refinement pass (e.g., final 2 of 8 steps)
  g['40'] = { class_type: 'BasicScheduler', inputs: { model: stage2ModelRef, scheduler: 'simple', steps: total, denoise: 1.0 } };
  g['41'] = { class_type: 'SplitSigmas', inputs: { sigmas: ['40', 0], step: splitAt } };
  g['42'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } };
  g['43'] = { class_type: 'RandomNoise', inputs: { noise_seed: Math.round(Number(seed) || 0) } };
  g['44'] = { class_type: 'BasicGuider', inputs: { model: stage2ModelRef, conditioning: ['14', 0] } };
  g['45'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['43', 0],
      guider: ['44', 0],
      sampler: ['42', 0],
      sigmas: ['41', 1],
      latent_image: ['35', 0],
    },
  };

  let decodeLatentRef = ['45', 1];
  if (useVramDebug) {
    g['46'] = { class_type: 'VRAM_Debug', inputs: { any_input: ['45', 1], empty_cache: true, gc_collect: true, unload_all_models: false } };
    decodeLatentRef = ['46', 0];
  }

  // Decode video from refined latent; audio from preserved original Stage-1 audio latent by default
  const audioLatentRef = keepOriginalAudio ? ['31', 1] : decodeLatentRef;
  g['50'] = { class_type: 'VAEDecode', inputs: { samples: decodeLatentRef, vae: ['3', 0] } };
  g['51'] = { class_type: 'VAEDecodeAudio', inputs: { samples: audioLatentRef, vae: ['4', 0] } };
  g['52'] = { class_type: 'CreateVideo', inputs: { images: ['50', 0], audio: ['51', 0], fps: Number(fps) || 24 } };
  g['53'] = { class_type: 'SaveVideo', inputs: { video: ['52', 0], filename_prefix: filenamePrefix, format: 'mp4', codec: 'h264' } };
  return { graph: g, dimensions: dims, totalSteps: total, stage2Steps: s2, splitAt };
}

async function samplePeakVramGb(base) {
  try {
    const res = await fetch(`${base}/system_stats`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return 0;
    const stats = await res.json();
    const dev = Array.isArray(stats.devices) && stats.devices[0];
    if (!dev || !dev.vram_total || dev.vram_free == null) return 0;
    return Math.round(((dev.vram_total - dev.vram_free) / (1024 ** 3)) * 100) / 100;
  } catch {
    return 0;
  }
}

function runDenoStage2Upscale({
  videoPath,
  latentFile = null,
  multiplier = 1.2,
  stage2Steps = DEFAULT_STAGE2_STEPS,
  totalSteps = DEFAULT_STAGE1_STEPS,
  keepOriginalAudio = true,
  prompt = '',
  seed = null,
  refmods = null,
  baseUrl = comfyLive.comfyBaseUrl(),
  outDir,
  previewDir = '',
  jobId = 'deno',
  onEvent = () => {},
} = {}) {
  let cancelled = false;
  let promptId = null;
  let watcher = null;
  const base = String(baseUrl || comfyLive.comfyBaseUrl()).replace(/\/+$/, '');

  const cancel = async () => {
    cancelled = true;
    try { if (watcher) watcher.close(); } catch { /* ignore */ }
    await comfyLive.cancelComfyPrompt({ baseUrl: base, promptId }).catch(() => {});
  };

  const promise = (async () => {
    const t0 = Date.now();
    let peakVramGb = 0;
    try {
      const take = resolveTakeLatent(videoPath);
      const effectiveLatent = (latentFile && String(latentFile).trim()) || take.latentFile;
      if (!effectiveLatent) {
        return {
          ok: false,
          error: take.reason || 'No saved first-stage latent available for this clip. Exported MP4s without a saved latent cannot use DENO latent reuse.',
        };
      }

      onEvent({ type: 'progress', progress: 0.05, label: 'Probing ComfyUI DENO Two-Stage capabilities…' });
      const caps = await checkDenoCapabilities(base);
      if (!caps.ok || !caps.available) {
        const missing = [
          ...(caps.missingRequired || []).map((n) => `node:${n}`),
          ...(caps.upscalerModel ? [] : ['model:MinimaxH3LatentUpscaler3D weights']),
        ];
        return {
          ok: false,
          error: `DENO Two-Stage unavailable on ComfyUI: ${caps.error || `missing ${missing.join(', ')}`}`,
        };
      }
      if (!caps.savedLatents.includes(effectiveLatent)) {
        return {
          ok: false,
          error: `Saved latent "${effectiveLatent}" was not found on ComfyUI (${caps.savedLatentCount} latent(s) available).`,
        };
      }

      const effPrompt = String(prompt || take.prompt || 'High detail video refinement preserving exact composition, identity, and motion.').trim();
      const effSeed = seed != null ? Number(seed) : take.seed;
      const effRefmods = Array.isArray(refmods) ? refmods : take.refmods;
      const mult = Number(multiplier) || 1.2;

      const built = buildDenoStage2Graph({
        latentFile: effectiveLatent,
        prompt: effPrompt,
        width: take.width || 576,
        height: take.height || 320,
        multiplier: mult,
        stage2Steps,
        totalSteps,
        seed: effSeed,
        fps: take.fps || 24,
        seconds: take.duration || 5,
        refmods: effRefmods,
        model: caps.model,
        clip: DEFAULT_CLIP,
        videoVae: caps.videoVae,
        audioVae: caps.audioVae,
        upscalerModel: caps.upscalerModel,
        upscalerPrecision: caps.upscalerPrecision,
        stage2Loras: caps.stage2Loras,
        keepOriginalAudio,
        useAttentionBackend: caps.hasAttentionBackend,
        useBlockSparse: caps.hasBlockSparse,
        useVramDebug: caps.hasVramDebug,
        filenamePrefix: `Zaude/deno_${String(mult).replace('.', 'p')}x_${Date.now()}`,
      });

      const dims = built.dimensions;
      onEvent({
        type: 'progress',
        progress: 0.12,
        label: `DENO Stage 2: ${dims.inputWidth}×${dims.inputHeight} → ${dims.outputWidth}×${dims.outputHeight} (${mult}×, ${built.stage2Steps} steps, reusing latent)…`,
      });

      const clientId = `zaude-deno-${jobId || Date.now()}`;
      watcher = comfyLive.watchComfyJob({
        baseUrl: base,
        clientId,
        previewDir: previewDir || outDir,
        jobId,
        onStep: ({ step, totalSteps: ts, progress }) => {
          onEvent({ type: 'progress', progress: Math.max(0.15, Math.min(0.95, progress)), step, totalSteps: ts, label: `DENO refine step ${step}/${ts}…` });
        },
        onPreview: ({ previewPath, step, totalSteps: ts }) => onEvent({ type: 'preview', previewPath, step, totalSteps: ts }),
      });

      const submitRes = await fetch(`${base}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: await comfyLive.useInstalledTextModel(built.graph, base), client_id: clientId }),
      });
      if (!submitRes.ok) {
        return { ok: false, error: `ComfyUI rejected DENO Stage-2 graph (${submitRes.status}): ${(await submitRes.text()).slice(0, 900)}` };
      }
      const subData = await submitRes.json();
      promptId = subData.prompt_id;
      if (!promptId) return { ok: false, error: 'ComfyUI did not return a prompt_id.' };
      if (watcher) watcher.setPromptId(promptId);

      let fileEntry = null;
      while (!cancelled) {
        await new Promise((r) => setTimeout(r, 1500));
        const v = await samplePeakVramGb(base);
        if (v > peakVramGb) peakVramGb = v;
        const hRes = await fetch(`${base}/history/${encodeURIComponent(promptId)}`);
        if (!hRes.ok) continue;
        const hist = await hRes.json();
        const item = hist[promptId];
        if (!item) continue;
        if (item.status && item.status.status_str === 'error') {
          return { ok: false, error: `ComfyUI DENO Stage-2 error: ${JSON.stringify(item.status.messages || '').slice(0, 360)}` };
        }
        if (item.outputs) {
          const orderedOuts = item.outputs['53'] ? [item.outputs['53'], ...Object.values(item.outputs)] : Object.values(item.outputs);
          for (const nodeOut of orderedOuts) {
            const list = nodeOut && (nodeOut.videos || nodeOut.gifs || nodeOut.images);
            const outItem = Array.isArray(list) ? list.find((e) => e && e.type !== 'input') : null;
            if (outItem) { fileEntry = outItem; break; }
          }
          if (fileEntry) break;
        }
      }
      try { if (watcher) watcher.close(); } catch { /* ignore */ }
      if (cancelled || !fileEntry) return { ok: false, cancelled: true, error: 'Cancelled' };

      fs.mkdirSync(outDir, { recursive: true });
      const dlUrl = `${base}/view?filename=${encodeURIComponent(fileEntry.filename)}&subfolder=${encodeURIComponent(fileEntry.subfolder || '')}&type=${encodeURIComponent(fileEntry.type || 'output')}`;
      const dlRes = await fetch(dlUrl);
      if (!dlRes.ok) return { ok: false, error: `Failed to download DENO upscaled video (${dlRes.status})` };

      const parsed = path.parse(videoPath);
      const multTag = String(mult).replace('.', 'p');
      const outPath = path.join(outDir, `${parsed.name}_deno_${multTag}x_${built.stage2Steps}s_${Date.now()}.mp4`);
      fs.writeFileSync(outPath, Buffer.from(await dlRes.arrayBuffer()));

      const stage2Sec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;
      const sidecarPath = outPath.replace(/\.mp4$/i, '.json');
      const cacheKey = take.stage1CacheKey || computeStage1CacheKey({
        prompt: effPrompt, seed: effSeed, width: take.width, height: take.height,
        seconds: take.duration, fps: take.fps, model: caps.model, refmods: effRefmods,
      });

      const sidecar = {
        profile: PROFILE_ID,
        profileVersion: PROFILE_VERSION,
        saved_latent: effectiveLatent,
        parentTake: videoPath,
        stage1CacheKey: cacheKey,
        stage1Ran: false,
        reusedLatent: true,
        prompt: effPrompt,
        seed: effSeed,
        refmods: effRefmods,
        model: caps.model,
        upscalerModel: caps.upscalerModel,
        stage2Loras: caps.stage2Loras,
        multiplier: mult,
        stage2Steps: built.stage2Steps,
        totalSteps: built.totalSteps,
        keepOriginalAudio: Boolean(keepOriginalAudio),
        width: dims.outputWidth,
        height: dims.outputHeight,
        inputDimensions: { width: dims.inputWidth, height: dims.inputHeight },
        outputDimensions: { width: dims.outputWidth, height: dims.outputHeight },
        fps: take.fps,
        seconds: take.duration,
        stage2Sec,
        peakVramGb,
        promptId,
        createdAt: new Date().toISOString(),
      };
      fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf8');

      recordDenoCacheEntry(outDir, cacheKey, {
        latentFile: effectiveLatent,
        sourceTake: videoPath,
        width: dims.inputWidth,
        height: dims.inputHeight,
        upscales: {
          [`${mult}x_${built.stage2Steps}s_${keepOriginalAudio ? 'origA' : 'refA'}`]: {
            path: outPath,
            sidecarPath,
            multiplier: mult,
            stage2Steps: built.stage2Steps,
            keepOriginalAudio: Boolean(keepOriginalAudio),
            stage2Sec,
            peakVramGb,
            outputDimensions: { width: dims.outputWidth, height: dims.outputHeight },
          },
        },
      });

      onEvent({ type: 'progress', progress: 1, label: `DENO ${mult}× upscale complete (${stage2Sec}s, peak ${peakVramGb} GB VRAM)` });
      return {
        ok: true,
        path: outPath,
        sidecarPath,
        profile: PROFILE_ID,
        reusedLatent: true,
        stage1Ran: false,
        stage1CacheKey: cacheKey,
        stage2Sec,
        peakVramGb,
        multiplier: mult,
        stage2Steps: built.stage2Steps,
        keepOriginalAudio: Boolean(keepOriginalAudio),
        inputDimensions: { width: dims.inputWidth, height: dims.inputHeight },
        outputDimensions: { width: dims.outputWidth, height: dims.outputHeight },
        missingModels: caps.missingModels,
        hasExactDenoLoras: caps.hasExactDenoLoras,
      };
    } catch (err) {
      try { if (watcher) watcher.close(); } catch { /* ignore */ }
      if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
      return { ok: false, error: err.message || String(err) };
    }
  })();

  return { promise, cancel };
}

module.exports = {
  PROFILE_ID,
  PROFILE_VERSION,
  ALLOWED_MULTIPLIERS,
  DEFAULT_MODEL,
  DEFAULT_CLIP,
  DEFAULT_VIDEO_VAE,
  DEFAULT_AUDIO_VAE,
  DEFAULT_UPSCALER_MODEL,
  DEFAULT_STAGE1_LORA,
  DEFAULT_STAGE1_STEPS,
  DEFAULT_STAGE2_STEPS,
  REQUIRED_STAGE2_NODES,
  alignDim,
  computeUpscaledDimensions,
  estimateDenoVram,
  computeStage1CacheKey,
  detectDenoCapabilities,
  checkDenoCapabilities,
  probeVideoMeta,
  resolveTakeLatent,
  loadDenoCache,
  recordDenoCacheEntry,
  buildDenoStage2Graph,
  runDenoStage2Upscale,
};
