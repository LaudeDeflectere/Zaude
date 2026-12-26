// Pure worker eligibility + routing logic for the Zaude laptop H3 worker.
// Never silently swaps a workflow: unsupported requests return explicit errors
// and an explicit Tranklena fallback option.
const FPS = 24;
const FRAME_STEP = 17;
const FRAME_OFFSET = 5;

function snapFrameCount(frames) {
  let n = Math.max(5, Math.round(Number(frames) || 0));
  while (n % FRAME_STEP !== FRAME_OFFSET) n += 1;
  return n;
}

function framesForDuration(seconds, maximum = 107) {
  const target = (Number(seconds) || 2) * FPS;
  const candidates = [];
  for (let n = FRAME_OFFSET; n <= Math.max(Number(maximum) || 107, FRAME_OFFSET); n += FRAME_STEP) candidates.push(n);
  let best = candidates[0];
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(c - target);
    if (diff < bestDiff || (diff === bestDiff && c < best)) {
      best = c;
      bestDiff = diff;
    }
  }
  return best;
}

function dimsForResolution(resolution, aspect = '16:9') {
  const q = Number(resolution);
  if (q !== 320) return null;
  if (aspect === '1:1') return { width: 320, height: 320 };
  if (aspect === '9:16') return { width: 320, height: 576 };
  return { width: 576, height: 320 };
}

function isFl2vRefmodRequest(input) {
  return Boolean(input && input.mode === 'refmod' && input.refmodMode !== 'continue' && (input.firstFrame || input.lastFrame));
}

// Builds the normalized worker requirements + explicit list of unsupported reasons.
function buildRequirements(input) {
  const errors = [];
  const notes = [];
  const add = (code, message) => errors.push({ code, message });
  if (!input || typeof input !== 'object') {
    add('invalid_request', 'No generation request provided.');
    return { ok: false, errors, notes, requirements: null };
  }
  const mode = String(input.mode || 'text-render');
  const fl2vMode = isFl2vRefmodRequest(input);
  if (mode !== 'text-render' && !fl2vMode) {
    if (mode === 'refmod') {
      add('unsupported_workflow', 'RefMod / character-reference generation needs the Ref2VA checkpoint and RefMod nodes, which are not installed on the RTX 2070 worker. Use Tranklena · Draft for RefMod shots.');
    } else if (mode === 'auto' || mode === 'stylize') {
      add('unsupported_workflow', 'Video restyle (RV2V) needs Ref2VA/Motion-Director support that the RTX 2070 worker does not have. Use Tranklena · Draft.');
    } else if (mode === 'coverage') {
      add('unsupported_workflow', 'Multishot coverage needs Ref2VA, which is not installed on the RTX 2070 worker. Use Tranklena · Draft.');
    } else {
      add('unsupported_workflow', `Mode "${mode}" is not supported by the RTX 2070 worker (FL2VA previews only). Use Tranklena · Draft.`);
    }
  }
  if (fl2vMode && Array.isArray(input.refmods) && input.refmods.length) {
    add('unsupported_workflow', 'First/Last Frame shots with RefMod characters need the RefMod conditioning nodes, which are not installed on the RTX 2070 worker. Unselect RefMod characters or use Tranklena · Draft.');
  }
  if (input.dialogueCheck || input.dialogueAudio) {
    add('unsupported_workflow', 'Dialogue-check rendering needs the Mannimmate dialogue/ASR pipeline on Tranklena; the laptop worker runs plain FL2VA only.');
  }
  if (input.ref || input.backgroundImage) {
    add('unsupported_reference', 'A background/reference picture in text-render mode is not supported by the laptop FL2VA worker. Use First/Last Frame slots or Tranklena · Draft.');
  }
  const prompt = String(input.prompt || '').trim();
  if (!prompt) add('missing_prompt', 'Write a prompt describing the clip.');

  const resolution = Number(input.resolution || input.quality || (mode === 'text-render' || fl2vMode ? 320 : 0));
  const aspect = String(input.aspect || '16:9');
  if (!['16:9', '1:1', '9:16'].includes(aspect)) add('unsupported_geometry', `Aspect ${aspect} is not supported by the worker.`);
  const dims = dimsForResolution(resolution, aspect);
  if (!dims) {
    add('geometry_exceeds_worker_budget', `The RTX 2070 worker is validated for 320p previews only (requested ${resolution || '?'}p). Use 320p or Tranklena · Draft.`);
  }
  const width = dims ? dims.width : 0;
  const height = dims ? dims.height : 0;
  const seconds = Number(input.seconds || 2);
  if (!Number.isFinite(seconds) || seconds <= 0) add('invalid_duration', 'Length must be a positive number of seconds.');
  const maxFrames = 107; // validated worker window (~4.46s)
  const frames = framesForDuration(seconds, maxFrames);
  const effectiveSeconds = frames / FPS;
  if (seconds > (maxFrames / FPS) + 0.5) {
    add('duration_exceeds_worker_budget', `The RTX 2070 worker is validated for short 2–4 s previews (max ~${(maxFrames / FPS).toFixed(2)} s). Requested ${seconds}s is too long; use Tranklena · Draft.`);
  }
  if (Math.abs(effectiveSeconds - seconds) > 0.02) notes.push(`Duration ${seconds}s snaps to the H3 17k+5 frame grid: ${frames} frames (${effectiveSeconds.toFixed(2)}s).`);

  let steps = input.steps === '' || input.steps === null || input.steps === undefined ? null : Number(input.steps);
  if (steps !== null && (!Number.isInteger(steps) || steps < 1 || steps > 100)) add('unsupported_sampling', 'Steps must be a whole number from 1 to 100.');
  if (steps !== null && !(steps === 4 || (steps >= 8 && steps <= 100))) {
    add('unsupported_sampling', `steps=${steps} is not supported by the worker's verified samplers: use 4 (4-step FL2VA Turbo LoRA) or 8+ (8-step Turbo LoRA).`);
  }
  const lora = String(input.lora || '').trim();
  if (lora && !/^(auto|none)$/i.test(lora)) notes.push(`LoRA ${lora}`);

  let seed = input.seed;
  if (seed === '' || seed === null || seed === undefined) seed = null;
  else {
    const n = Number(seed);
    if (!Number.isInteger(n) || n < 0) add('invalid_seed', 'Seed must be a non-negative whole number.');
    else seed = n;
  }

  const references = [];
  for (const [role, key] of [['first_frame', 'firstFrame'], ['last_frame', 'lastFrame']]) {
    const p = String(input[key] || '').trim();
    if (p) references.push({ role, source: key, path: p });
  }
  const priority = ['preview', 'normal', 'high', 'low'].includes(String(input.priority || '')) ? String(input.priority) : 'preview';

  const requirements = {
    model_family: 'minimax-h3',
    conditioning: 'fl2va',
    width,
    height,
    frames,
    fps: FPS,
    duration_seconds: Number((frames / FPS).toFixed(4)),
    requested_seconds: seconds,
    steps: steps === null ? 4 : steps,
    steps_explicit: steps !== null,
    seed,
    priority,
    prompt,
    aspect,
    resolution,
    lora: lora && !/^(auto|none)$/i.test(lora) ? lora : '',
    disable_lora: /^none$/i.test(lora),
    references: references.map(({ role, source, path: p }) => ({ role, source, filename: p.split(/[\\/]/).pop() })),
    reference_files: references,
    mode: fl2vMode ? 'refmod-fl2v' : 'text-render',
  };
  return { ok: errors.length === 0, errors, notes, requirements };
}

// Checks the normalized requirements against live capabilities + health snapshots.
function checkSupport(requirements, capabilities, health) {
  const errors = [];
  const notes = [];
  const add = (code, message) => errors.push({ code, message });
  if (!requirements) return { ok: false, errors: [{ code: 'invalid_request', message: 'No requirements to check.' }], notes };
  if (!capabilities) add('worker_offline', 'Worker capabilities are unavailable — the worker may be offline.');
  if (capabilities) {
    if (!capabilities.conditioning || capabilities.conditioning.fl2va !== true) {
      add('conditioning_not_supported', 'The worker does not report FL2VA support.');
    }
    const geo = capabilities.geometry || {};
    const maxPixels = Number(geo.max_pixels || 0);
    const w = requirements.width;
    const h = requirements.height;
    if (!w || !h || w % 32 !== 0 || h % 32 !== 0) add('unsupported_geometry', `Canvas ${w}x${h} is not a multiple of 32.`);
    if (maxPixels && w * h > maxPixels) add('geometry_exceeds_worker_budget', `Canvas ${w}x${h} exceeds the worker pixel budget (${maxPixels}).`);
    if (geo.width && (w < (geo.width.min || 32) || w > (geo.width.max || 1024))) add('unsupported_geometry', `Width ${w} is outside the worker range.`);
    if (geo.height && (h < (geo.height.min || 32) || h > (geo.height.max || 1024))) add('unsupported_geometry', `Height ${h} is outside the worker range.`);
    const validFrames = (geo.frame_grid && geo.frame_grid.valid_frames) || [];
    if (validFrames.length && !validFrames.includes(requirements.frames)) {
      add('unsupported_geometry', `Frame count ${requirements.frames} is not on the worker's H3 frame grid (max ${geo.frame_grid.max || validFrames[validFrames.length - 1]}).`);
    }
    const sampling = capabilities.sampling || {};
    const allowed = sampling.steps_allowed || [];
    if (allowed.length && !allowed.includes(requirements.steps)) {
      add('unsupported_sampling', `The worker does not allow steps=${requirements.steps}. Allowed: ${allowed.slice(0, 4).join(', ')}${allowed.length > 4 ? '…' : ''}.`);
    }
    if (requirements.steps === 4 && sampling.profiles && sampling.profiles['4step'] && sampling.profiles['4step'].installed === false) {
      add('unsupported_sampling', 'The 4-step FL2VA Turbo LoRA is not installed on the worker.');
    }
    if (requirements.disable_lora) {
      const baseMin = sampling.profiles && sampling.profiles.base_no_lora && sampling.profiles.base_no_lora.min_steps;
      if (baseMin && requirements.steps < baseMin) add('unsupported_sampling', `Disabling the Turbo LoRA needs at least ${baseMin} steps.`);
    }
    if (requirements.lora) {
      const names = new Set((capabilities.loras || []).map((l) => (typeof l === 'string' ? l : l.name)));
      if (!names.has(requirements.lora)) add('model_not_installed', `Requested LoRA ${requirements.lora} is not installed on the worker.`);
    }
    const refs = capabilities.conditioning.references || {};
    const counts = {};
    for (const ref of requirements.references || []) counts[ref.role] = (counts[ref.role] || 0) + 1;
    for (const [role, count] of Object.entries(counts)) {
      const max = refs[role] && typeof refs[role].max === 'number' ? refs[role].max : 0;
      if (count > max) add('unsupported_reference', `Reference role ${role} is not supported by the worker (max ${max}).`);
    }
  }
  if (health) {
    if (health.service_online === false) add('worker_offline', 'Worker reports it is not online.');
    if (health.enabled === false) add('worker_disabled', 'Worker is disabled. Enable it in GPU Management or on the worker.');
    const checks = health.checks || {};
    if (checks.gpu && checks.gpu.ok === false) add('gpu_unavailable', checks.gpu.error || 'Worker GPU unavailable.');
    if (checks.models && checks.models.ok === false) add('models_not_ready', `Worker model files are not ready: ${(checks.models.problems || []).join('; ')}`);
    if (checks.sampling && checks.sampling.ok === false) add('unsupported_sampling', 'Worker has no Turbo LoRA installed.');
    if (checks.battery && checks.battery.ok === false) add('worker_battery_paused', checks.battery.reason || 'Worker is paused on battery until plugged in.');
    if (checks.memory_preflight) {
      const pf = checks.memory_preflight;
      if (pf.ok === false && pf.fatal) add(pf.code || 'memory_preflight_failed', pf.message || 'Worker memory preflight failed.');
      else if (pf.ok === false) notes.push(pf.message || 'Worker memory preflight is temporarily waiting.');
    }
    const comfy = checks.comfyui || {};
    if (comfy.installed === false) add('backend_not_installed', comfy.installed_message || 'ComfyUI backend not installed on worker.');
    if (comfy.running && Array.isArray(comfy.required_nodes_missing) && comfy.required_nodes_missing.length) {
      add('missing_nodes', `Worker ComfyUI is missing required nodes: ${comfy.required_nodes_missing.join(', ')}.`);
    }
    if (comfy.running === false && comfy.auto_start === false) add('backend_unavailable', 'Worker ComfyUI is not running and auto-start is disabled.');
    if (comfy.running === false && comfy.auto_start !== false && errors.length === 0) notes.push('ComfyUI is cold on the worker and will auto-start on the first job (model load takes time).');
    const activeJob = health.active_job && health.active_job.id ? health.active_job : null;
    const preflightWaiting = Boolean(checks.memory_preflight && checks.memory_preflight.ok === false && !checks.memory_preflight.fatal);
    if (health.ready_for_generation === false && errors.length === 0) {
      if (activeJob && preflightWaiting) {
        // A job is running and the transient memory preflight for a second concurrent load is not met.
        // The worker still accepts the job and runs it from the queue when memory frees up.
        notes.push(`Worker is busy with ${activeJob.id}; the new job will queue and start automatically when the active job finishes.`);
      } else {
        add('worker_not_ready', (health.errors && health.errors[0]) || 'Worker is not ready for generation.');
      }
    }
  }
  return { ok: errors.length === 0, errors, notes };
}

function evaluateWorkerRoute(input, snapshot) {
  const built = buildRequirements(input);
  const errors = [...built.errors];
  const notes = [...built.notes];
  if (!snapshot) {
    errors.push({ code: 'worker_offline', message: 'Selected worker is not configured or unavailable.' });
    return { ok: false, errors, notes, requirements: built.requirements, worker: null, fallback_available: true };
  }
  if (!snapshot.online) {
    errors.push({ code: 'worker_offline', message: `Worker ${snapshot.name || snapshot.url} is offline: ${snapshot.error || 'unreachable'}` });
  } else if (!snapshot.capabilities) {
    errors.push({ code: 'worker_offline', message: `Worker capabilities unavailable: ${snapshot.capabilities_error || 'not reported'}` });
  }
  const support = checkSupport(built.requirements, snapshot.capabilities, snapshot.health);
  if (built.ok && snapshot.online) {
    errors.push(...support.errors);
    notes.push(...support.notes);
  }
  return {
    ok: errors.length === 0,
    errors,
    notes,
    requirements: built.requirements,
    worker: { id: snapshot.id, name: snapshot.name, url: snapshot.url, gpu_label: snapshot.gpu_label || '' },
    fallback_available: true,
    fallback_backend: 'remote',
  };
}

function shouldAutoRoute(input, snapshot, routing = {}) {
  const prefs = { prefer_worker_for_preview: true, auto_route_preview: false, auto_max_resolution: 320, auto_max_seconds: 4, ...(routing || {}) };
  if (!prefs.prefer_worker_for_preview || !prefs.auto_route_preview) {
    return { route: false, reason: 'Auto preview routing is off.' };
  }
  if (!input || input.backend === 'local' || input.backend === 'modal' || input.backend === 'worker') {
    return { route: false, reason: 'Backend is explicit.' };
  }
  const resolution = Number(input.resolution || 0);
  const seconds = Number(input.seconds || 0);
  if (!(resolution > 0) || resolution > Number(prefs.auto_max_resolution || 320)) return { route: false, reason: `Resolution ${resolution}p is above the ${prefs.auto_max_resolution}p auto-route limit.` };
  if (!(seconds > 0) || seconds > Number(prefs.auto_max_seconds || 4)) return { route: false, reason: `Length ${seconds}s is above the ${prefs.auto_max_seconds}s auto-route limit.` };
  const evaluation = evaluateWorkerRoute(input, snapshot);
  if (!evaluation.ok) {
    const first = evaluation.errors[0];
    return { route: false, reason: first ? first.message : 'Worker not eligible.' };
  }
  return { route: true, worker: evaluation.worker, requirements: evaluation.requirements, notes: evaluation.notes, reason: 'Eligible low-res preview routed to laptop worker.' };
}

// Estimate calibrated against the measured 320p FL2VA benchmark on the RTX 2070 Super:
// ~300 s fixed load (CPU text-encode + lowvram diffusion load) + ~45 s per denoise step at 56 frames.
function estimateWorkerSeconds(input) {
  const loadSec = Number(process.env.ZAUDE_WORKER_LOAD_SEC || 0) || 300;
  const perStep = Number(process.env.ZAUDE_WORKER_SEC_PER_STEP || 0) || 45;
  const frames = framesForDuration(Number(input && input.seconds) || 2, 107);
  const steps = Math.max(1, Number(input && input.steps) || 4);
  return Math.round(loadSec + perStep * steps * (frames / 56));
}

function buildWorkerPayload(requirements) {
  if (!requirements) return null;
  const payload = {
    model_family: 'minimax-h3',
    conditioning: 'fl2va',
    prompt: requirements.prompt,
    width: requirements.width,
    height: requirements.height,
    frames: requirements.frames,
    duration_seconds: requirements.duration_seconds,
    steps: requirements.steps,
    seed: requirements.seed,
    priority: requirements.priority,
    references: [],
  };
  if (requirements.disable_lora) payload.lora = 'none';
  else if (requirements.lora) payload.lora = requirements.lora;
  return payload;
}

module.exports = {
  FPS,
  FRAME_STEP,
  FRAME_OFFSET,
  snapFrameCount,
  framesForDuration,
  dimsForResolution,
  buildRequirements,
  checkSupport,
  evaluateWorkerRoute,
  shouldAutoRoute,
  estimateWorkerSeconds,
  buildWorkerPayload,
};
