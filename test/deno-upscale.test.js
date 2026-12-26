import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const deno = require('../electron/deno-upscale.cjs');

test('computeUpscaledDimensions aligns outputs to multiples of 32 for all allowed multipliers', () => {
  for (const m of deno.ALLOWED_MULTIPLIERS) {
    const dims = deno.computeUpscaledDimensions(576, 320, m, 32);
    assert.equal(dims.outputWidth % 32, 0, `width ${dims.outputWidth} not aligned for ${m}x`);
    assert.equal(dims.outputHeight % 32, 0, `height ${dims.outputHeight} not aligned for ${m}x`);
    assert.ok(dims.outputWidth >= dims.inputWidth);
    assert.ok(dims.outputHeight >= dims.inputHeight);
    assert.equal(dims.latentWidth, dims.outputWidth / 16);
    assert.equal(dims.latentHeight, dims.outputHeight / 16);
  }
  const d12 = deno.computeUpscaledDimensions(576, 320, 1.2, 32);
  assert.equal(d12.outputWidth, 704);
  assert.equal(d12.outputHeight, 384);
  const d16 = deno.computeUpscaledDimensions(576, 320, 1.6, 32);
  assert.equal(d16.outputWidth, 928);
  assert.equal(d16.outputHeight, 512);
});

test('estimateDenoVram flags tight RTX 3090 budgets appropriately', () => {
  const low = deno.estimateDenoVram({ width: 576, height: 320, seconds: 2, fps: 24, multiplier: 1.2 });
  assert.equal(low.fits, true);
  assert.ok(low.estimatedGb < 20);
  const huge = deno.estimateDenoVram({ width: 1280, height: 720, seconds: 8, fps: 24, multiplier: 2.0 });
  assert.ok(huge.estimatedGb > low.estimatedGb);
  assert.ok(huge.warning);
});

test('computeStage1CacheKey ignores Stage-2 settings and invalidates on Stage-1 changes', () => {
  const base = {
    prompt: 'A character turns toward the camera',
    seed: 42,
    width: 576,
    height: 320,
    seconds: 2.5,
    fps: 24,
    model: deno.DEFAULT_MODEL,
    refmods: [{ file: 'hero', name: 'Hero', strength: 1.0 }],
    latentSha256: 'abc123',
  };
  const kBase = deno.computeStage1CacheKey(base);
  const kMultChanged = deno.computeStage1CacheKey({
    ...base,
    multiplier: 1.6,
    stage2Steps: 3,
    keepOriginalAudio: false,
    stage2Loras: [{ name: 'foo.safetensors', strength: 0.8 }],
  });
  assert.equal(kBase, kMultChanged, 'Stage-2 settings must NOT invalidate Stage-1 cache key');

  assert.notEqual(kBase, deno.computeStage1CacheKey({ ...base, seed: 43 }));
  assert.notEqual(kBase, deno.computeStage1CacheKey({ ...base, prompt: 'Different prompt' }));
  assert.notEqual(kBase, deno.computeStage1CacheKey({ ...base, model: 'other_model.safetensors' }));
  assert.notEqual(kBase, deno.computeStage1CacheKey({ ...base, latentSha256: 'def456' }));
});

test('resolveTakeLatent refuses bare MP4 without saved latent sidecar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-deno-test-'));
  try {
    const mp4 = path.join(dir, 'plain_take.mp4');
    fs.writeFileSync(mp4, 'fake');
    const bare = deno.resolveTakeLatent(mp4);
    assert.equal(bare.hasLatent, false);
    assert.equal(bare.latentFile, null);
    assert.match(bare.reason, /no saved first-stage latent/i);

    const mp4WithSidecar = path.join(dir, 'h3_take.mp4');
    fs.writeFileSync(mp4WithSidecar, 'fake');
    fs.writeFileSync(path.join(dir, 'h3_take.json'), JSON.stringify({
      saved_latent: 'test_clip_00001.h3latent.safetensors',
      prompt: 'Test prompt',
      seed: 123,
      width: 576,
      height: 320,
      seconds: 2,
    }));
    const withLatent = deno.resolveTakeLatent(mp4WithSidecar);
    assert.equal(withLatent.hasLatent, true);
    assert.equal(withLatent.latentFile, 'test_clip_00001.h3latent.safetensors');
    assert.equal(withLatent.seed, 123);
    assert.ok(withLatent.stage1CacheKey);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDenoStage2Graph reuses saved latent, preserves audio by default, and never runs Stage-1 sampler', () => {
  const { graph, dimensions, splitAt, stage2Steps } = deno.buildDenoStage2Graph({
    latentFile: 'shot_00001.h3latent.safetensors',
    prompt: 'A quiet hallway scene',
    width: 576,
    height: 320,
    multiplier: 1.6,
    stage2Steps: 2,
    totalSteps: 8,
    seed: 99,
    keepOriginalAudio: true,
    stage2Loras: [{ name: deno.DEFAULT_STAGE1_LORA, strength: 1.0 }],
  });
  assert.equal(dimensions.outputWidth, 928);
  assert.equal(dimensions.outputHeight, 512);
  assert.equal(splitAt, 6);
  assert.equal(stage2Steps, 2);

  // Exactly one SamplerCustomAdvanced (Stage 2 only!)
  const samplers = Object.values(graph).filter((n) => n.class_type === 'SamplerCustomAdvanced');
  assert.equal(samplers.length, 1);

  assert.equal(graph['30'].class_type, 'MiniMaxH3EasyLoadLatent_SatoDive');
  assert.equal(graph['30'].inputs.latent_file, 'shot_00001.h3latent.safetensors');
  assert.equal(graph['31'].class_type, 'LTXVSeparateAVLatent');
  assert.equal(graph['32'].class_type, 'MinimaxH3LatentUpscaler3D');
  assert.equal(graph['32'].inputs.mode, 'scale by multiplier');
  assert.ok(graph['32'].inputs['mode.scale'] > 1);
  assert.ok(graph['7'].inputs.start_percent <= 1 && graph['7'].inputs['selection.tau'] === 1.3);
  assert.equal(graph['33'].class_type, 'SolidMask');
  assert.equal(graph['33'].inputs.value, 0.0);
  assert.equal(graph['34'].class_type, 'SetLatentNoiseMask');
  assert.equal(graph['35'].class_type, 'LTXVConcatAVLatent');
  assert.equal(graph['41'].class_type, 'SplitSigmas');
  assert.equal(graph['41'].inputs.step, 6);

  // Keep original audio -> decodes preserved Stage-1 audio latent ['31', 1]
  assert.deepEqual(graph['51'].inputs.samples, ['31', 1]);

  // When keepOriginalAudio is false -> decodes refined latent
  const refA = deno.buildDenoStage2Graph({
    latentFile: 'shot_00001.h3latent.safetensors',
    prompt: 'A quiet hallway scene',
    width: 576,
    height: 320,
    multiplier: 1.2,
    keepOriginalAudio: false,
  });
  assert.deepEqual(refA.graph['51'].inputs.samples, ['46', 0]);
});

test('detectDenoCapabilities reports missing DENO reference models honestly without faking availability', () => {
  const obj = Object.fromEntries(deno.REQUIRED_STAGE2_NODES.map((n) => [n, { input: { required: {} } }]));
  obj.UNETLoader = { input: { required: { unet_name: [[deno.DEFAULT_MODEL]] } } };
  obj.VAELoader = { input: { required: { vae_name: [[deno.DEFAULT_VIDEO_VAE, deno.DEFAULT_AUDIO_VAE]] } } };
  obj.LoraLoaderModelOnly = { input: { required: { lora_name: [[deno.DEFAULT_STAGE1_LORA]] } } };
  obj.MinimaxH3LatentUpscaler3D = { input: { required: { model_name: [[deno.DEFAULT_UPSCALER_MODEL]] } } };
  obj.MiniMaxH3EasyLoadLatent_SatoDive = { input: { required: { latent_file: [['a.h3latent.safetensors']] } } };

  const caps = deno.detectDenoCapabilities(obj);
  assert.equal(caps.available, true);
  assert.equal(caps.upscalerModel, deno.DEFAULT_UPSCALER_MODEL);
  assert.equal(caps.upscalerPrecision, 'fp16');
  assert.equal(caps.hasExactDenoLoras, false);
  assert.ok(caps.missingModels.length >= 4);
});
