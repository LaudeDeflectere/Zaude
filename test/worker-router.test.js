import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const router = require('../electron/worker-router.cjs');
const client = require('../electron/worker-client.cjs');
const runner = require('../electron/worker-runner.cjs');

function caps(overrides = {}) {
  const frameGrid = [5, 22, 39, 56, 73, 90, 107];
  return {
    model_family: 'minimax-h3',
    conditioning: { fl2va: true, ref2va: false, text_to_video: true, first_frame: true, last_frame: true, references: { first_frame: { max: 1 }, last_frame: { max: 1 }, ref_images: { max: 0 } } },
    quantization: { diffusion: 'Q3_K_M', text_encoder: 'Q2_K', turbo_lora_4step_installed: true, turbo_lora_8step_installed: true },
    geometry: {
      fps: 24, width: { min: 32, max: 1024, multiple_of: 32 }, height: { min: 32, max: 1024, multiple_of: 32 },
      max_pixels: 184320, frame_grid: { formula: '17k+5', valid_frames: frameGrid, min: 5, max: 107 },
    },
    sampling: { steps_allowed: [4, 8, 9, 10], recommended_steps: 4, profiles: { '4step': { steps: 4, installed: true }, '8step': { steps: [8, 100], installed: true }, base_no_lora: { min_steps: 12 } } },
    loras: [{ name: 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors' }, { name: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors' }],
    ...overrides,
  };
}

function health(overrides = {}) {
  return {
    service_online: true,
    enabled: true,
    ready_for_generation: true,
    checks: {
      gpu: { ok: true }, models: { ok: true, problems: [] }, sampling: { ok: true },
      battery: { ok: true, on_battery: false }, memory_preflight: { ok: true },
      comfyui: { installed: true, running: false, auto_start: true, required_nodes_missing: [] },
    },
    errors: [],
    ...overrides,
  };
}

function snapshot({ capsOverride, healthOverride, online = true } = {}) {
  return { id: 'rizzar-rtx2070s', name: 'Razer Blade 15', url: 'http://127.0.0.1:8788', gpu_label: 'RTX 2070 Super Max-Q', online, capabilities: caps(capsOverride), health: health(healthOverride) };
}

const baseRequest = { backend: 'worker', mode: 'text-render', prompt: 'A paper boat drifting across a calm puddle.', resolution: 320, seconds: 2, steps: 4, seed: 12345, aspect: '16:9' };

test('worker-router maps 320p geometry and snaps frames on the H3 17k+5 grid', () => {
  assert.deepEqual(router.dimsForResolution(320, '16:9'), { width: 576, height: 320 });
  assert.deepEqual(router.dimsForResolution(320, '9:16'), { width: 320, height: 576 });
  assert.deepEqual(router.dimsForResolution(320, '1:1'), { width: 320, height: 320 });
  assert.equal(router.dimsForResolution(640, '16:9'), null);
  assert.equal(router.framesForDuration(2), 56);
  assert.equal(router.framesForDuration(3), 73);
  assert.equal(router.framesForDuration(4), 90);
  const built = router.buildRequirements(baseRequest);
  assert.equal(built.ok, true);
  assert.equal(built.requirements.width, 576);
  assert.equal(built.requirements.height, 320);
  assert.equal(built.requirements.frames, 56);
  assert.equal(built.requirements.steps, 4);
  assert.equal(built.requirements.conditioning, 'fl2va');
});

test('worker-router rejects unsupported workflows, resolutions, durations and steps explicitly (no silent swap)', () => {
  for (const mode of ['auto', 'coverage']) {
    const res = router.buildRequirements({ ...baseRequest, mode, video: '/tmp/x.mp4', image: '/tmp/x.png' });
    assert.equal(res.ok, false);
    assert.equal(res.errors[0].code, 'unsupported_workflow');
  }
  const refmod = router.buildRequirements({ ...baseRequest, mode: 'refmod', refmodMode: 'generate', refmods: [{ file: 'hero.png', name: 'Hero' }], firstFrame: '/tmp/f.png', prompt: 'x' });
  assert.equal(refmod.ok, false);
  assert.ok(refmod.errors.some((e) => e.code === 'unsupported_workflow' && /RefMod/.test(e.message)));
  const hd = router.buildRequirements({ ...baseRequest, resolution: 640 });
  assert.equal(hd.ok, false);
  assert.ok(hd.errors.some((e) => e.code === 'geometry_exceeds_worker_budget'));
  const long = router.buildRequirements({ ...baseRequest, seconds: 7 });
  assert.equal(long.ok, false);
  assert.ok(long.errors.some((e) => e.code === 'duration_exceeds_worker_budget'));
  const badSteps = router.buildRequirements({ ...baseRequest, steps: 6 });
  assert.equal(badSteps.ok, false);
  assert.ok(badSteps.errors.some((e) => e.code === 'unsupported_sampling'));
  const dialogue = router.buildRequirements({ ...baseRequest, dialogueCheck: true });
  assert.equal(dialogue.ok, false);
  assert.ok(dialogue.errors.some((e) => e.code === 'unsupported_workflow'));
  const bg = router.buildRequirements({ ...baseRequest, backgroundImage: '/tmp/bg.png' });
  assert.equal(bg.ok, false);
  assert.ok(bg.errors.some((e) => e.code === 'unsupported_reference'));
});

test('worker-router accepts eligible FL2VA previews and checks live capabilities/health', () => {
  const okEval = router.evaluateWorkerRoute(baseRequest, snapshot());
  assert.equal(okEval.ok, true);
  assert.equal(okEval.requirements.frames, 56);
  assert.deepEqual(okEval.errors, []);
  const payload = router.buildWorkerPayload(okEval.requirements);
  assert.deepEqual({ w: payload.width, h: payload.height, f: payload.frames, s: payload.steps, c: payload.conditioning, p: payload.prompt }, { w: 576, h: 320, f: 56, s: 4, c: 'fl2va', p: baseRequest.prompt });
  assert.equal(payload.lora, undefined);
  const firstLast = router.evaluateWorkerRoute({ ...baseRequest, firstFrame: '/tmp/a.png', lastFrame: '/tmp/b.png' }, snapshot());
  assert.equal(firstLast.ok, true);
  assert.equal(firstLast.requirements.references.length, 2);
  assert.deepEqual(firstLast.requirements.references.map((r) => r.role), ['first_frame', 'last_frame']);
  const cold = router.evaluateWorkerRoute(baseRequest, snapshot());
  assert.equal(cold.ok, true);
  assert.ok(cold.notes.some((n) => /auto-start/.test(n)));
});

test('worker-router surfaces offline, battery, memory, model and missing-node failures', () => {
  const offline = router.evaluateWorkerRoute(baseRequest, { ...snapshot(), online: false, error: 'connection refused' });
  assert.equal(offline.ok, false);
  assert.ok(offline.errors.some((e) => e.code === 'worker_offline'));
  const battery = router.evaluateWorkerRoute(baseRequest, snapshot({ healthOverride: { checks: { ...health().checks, battery: { ok: false, reason: 'On battery — plug in to resume.' } }, ready_for_generation: false, errors: ['On battery — plug in to resume.'] } }));
  assert.equal(battery.ok, false);
  assert.ok(battery.errors.some((e) => e.code === 'worker_battery_paused'));
  const mem = router.evaluateWorkerRoute(baseRequest, snapshot({ healthOverride: { checks: { ...health().checks, memory_preflight: { ok: false, fatal: true, code: 'memory_budget_exceeded', message: 'too much RAM' } }, ready_for_generation: false, errors: ['too much RAM'] } }));
  assert.equal(mem.ok, false);
  assert.ok(mem.errors.some((e) => e.code === 'memory_budget_exceeded'));
  const missing = router.evaluateWorkerRoute(baseRequest, snapshot({ healthOverride: { checks: { ...health().checks, comfyui: { installed: true, running: true, auto_start: true, required_nodes_missing: ['MiniMaxH3ImageToVideo'] } }, ready_for_generation: false, errors: ['missing nodes'] } }));
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => e.code === 'missing_nodes'));
  const noLora = router.evaluateWorkerRoute(baseRequest, snapshot({ healthOverride: { checks: { ...health().checks, sampling: { ok: false, turbo_lora_4step: false } }, ready_for_generation: false, errors: ['No Turbo LoRA'] } }));
  assert.equal(noLora.ok, false);
  assert.ok(noLora.errors.some((e) => e.code === 'unsupported_sampling'));
});

test('auto-route is off by default and only routes eligible low-res previews when enabled', () => {
  const off = router.shouldAutoRoute({ ...baseRequest, backend: 'remote' }, snapshot(), {});
  assert.equal(off.route, false);
  const routing = { prefer_worker_for_preview: true, auto_route_preview: true, auto_max_resolution: 320, auto_max_seconds: 4 };
  const on = router.shouldAutoRoute({ ...baseRequest, backend: 'remote' }, snapshot(), routing);
  assert.equal(on.route, true);
  assert.equal(on.worker.id, 'rizzar-rtx2070s');
  const hd = router.shouldAutoRoute({ ...baseRequest, backend: 'remote', resolution: 640 }, snapshot(), routing);
  assert.equal(hd.route, false);
  const long = router.shouldAutoRoute({ ...baseRequest, backend: 'remote', seconds: 7 }, snapshot(), routing);
  assert.equal(long.route, false);
  const explicit = router.shouldAutoRoute({ ...baseRequest, backend: 'worker' }, snapshot(), routing);
  assert.equal(explicit.route, false);
});

test('worker estimate is calibrated to the measured 320p benchmark (~475 s for 2 s / 4 steps)', () => {
  const estimate = router.estimateWorkerSeconds({ seconds: 2, steps: 4 });
  assert.ok(estimate >= 420 && estimate <= 540, `estimate ${estimate}`);
  assert.ok(router.estimateWorkerSeconds({ seconds: 3, steps: 4 }) > estimate);
});

test('worker-client persists config atomically and reads token files without leaking tokens', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-workers-'));
  const tokenFile = path.join(tmp, 'worker-token');
  fs.writeFileSync(tokenFile, 'secret-token-value\n', { mode: 0o600 });
  const file = path.join(tmp, 'workers.json');
  const saved = client.saveWorkersConfig({ routing: { prefer_worker_for_preview: true, auto_route_preview: false }, workers: [{ id: 'laptop', name: 'Razer Blade 15', url: 'http://127.0.0.1:8788', token_file: tokenFile, enabled: true, priority: 60 }] }, file);
  assert.equal(saved.workers.length, 1);
  const loaded = client.loadWorkersConfig(file, { seedIfMissing: false });
  assert.equal(loaded.workers[0].id, 'laptop');
  assert.equal(loaded.workers[0].priority, 60);
  assert.equal(loaded.routing.auto_route_preview, false);
  assert.equal(client.resolveToken(loaded.workers[0]), 'secret-token-value');
  assert.equal(client.isValidWorkerUrl('ftp://x'), false);
  assert.equal(client.isValidWorkerUrl('http://192.168.178.49:8788'), true);
  assert.ok(!JSON.stringify(saved).includes('secret-token-value'));
});

test('worker-client signs requests with the bearer token and parses worker errors', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-client-'));
  const tokenFile = path.join(tmp, 'tok');
  fs.writeFileSync(tokenFile, 'tok-123');
  const worker = { id: 'w', name: 'W', url: 'http://worker.local:8788', token_file: tokenFile, enabled: true, priority: 50 };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/health')) return { ok: true, status: 200, json: async () => ({ ok: true, service_online: true, ready_for_generation: true, checks: { gpu: { ok: true }, comfyui: { installed: true, running: true, auto_start: true, required_nodes_missing: [] }, models: { ok: true }, sampling: { ok: true }, battery: { ok: true } }, errors: [] }) };
    if (url.endsWith('/capabilities')) return { ok: true, status: 200, json: async () => caps() };
    if (url.includes('/jobs/bad')) return { ok: false, status: 409, json: async () => ({ error: { code: 'result_not_ready', message: 'not ready' } }) };
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const health = await client.workerRequest(worker, 'GET', '/health', { fetchImpl });
  assert.equal(health.ok, true);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer tok-123');
  await client.fetchCapabilities(worker, { fetchImpl, force: true });
  await assert.rejects(() => client.workerRequest(worker, 'GET', '/jobs/bad', { fetchImpl }), (err) => err.code === 'result_not_ready' && err.status === 409);
  const probe = await client.probeWorker(worker, { full: false, fetchImpl });
  assert.equal(probe.online, true);
  client.clearCapabilitiesCache();
});

test('worker-runner rejects missing reference frames and detects image types', () => {
  assert.equal(runner.detectImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).mime, 'image/png');
  assert.equal(runner.detectImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])).mime, 'image/jpeg');
  assert.equal(runner.detectImage(Buffer.from('not an image')), null);
  assert.throws(() => runner.prepareReference({ role: 'first_frame', path: '/definitely/missing.png' }, os.tmpdir()), /First frame not found/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-ref-'));
  const png = path.join(tmp, 'frame.png');
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  const prepared = runner.prepareReference({ role: 'last_frame', path: png }, tmp);
  assert.equal(prepared.role, 'last_frame');
  assert.equal(prepared.mime, 'image/png');
  assert.equal(prepared.size_bytes, 12);
  assert.ok(prepared.sha256.length === 64);
});

test('Zaude wires the GPU Management UI, worker backend and preload bridge', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
  const aiUi = fs.readFileSync(path.join(root, 'src', 'ai-ui.js'), 'utf8');
  const ui = fs.readFileSync(path.join(root, 'src', 'gpu-manager-ui.js'), 'utf8');
  assert.match(index, /id="gpu-manager-open"/);
  assert.match(index, /id="gpu-manager-dialog"/);
  assert.match(index, /id="ai-backend-worker"/);
  assert.match(index, /id="ai-worker-bar"/);
  assert.match(index, /id="ai-worker-preset-bar"/);
  assert.match(preload, /exposeInMainWorld\('zaudeWorker'/);
  assert.match(preload, /worker:list/);
  assert.match(main, /ipcMain\.handle\('worker:list'/);
  assert.match(main, /ipcMain\.handle\('worker:route'/);
  assert.match(main, /workerRunner\.runWorkerJob/);
  assert.match(main, /workerFallback/);
  assert.match(aiUi, /currentBackend === 'worker'/);
  assert.match(aiUi, /Not supported on this worker/);
  assert.match(ui, /GPU utilization history/);
  assert.match(ui, /data-gpu-action="test"/);
});
