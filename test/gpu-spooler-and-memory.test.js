import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGpuSpooler } = require('../electron/gpu-spooler.cjs');
const layeredMemory = require('../electron/layered-memory.cjs');
const mcpServer = require('../electron/mcp-server.cjs');

test('gpu-spooler waits for 10 min of 0% GPU idle, preempts & resumes on user takeover, and chains latents', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-spool-'));
  const spoolFile = path.join(tmpDir, 'gpu-spooler.json');

  const runs = [];
  let resolvers = [];
  let cancelCount = 0;

  const spooler = createGpuSpooler({
    spoolFile,
    idleMinutes: 10,
    idleUtilPct: 5,
    executeJob: (job) => {
      runs.push({ id: job.id, shotNumber: job.shotNumber, latent: job.request.latent || null });
      let resFn;
      const promise = new Promise((resolve) => { resFn = resolve; });
      resolvers.push(resFn);
      return {
        promise,
        cancel: () => { cancelCount++; resFn({ ok: false, cancelled: true }); },
      };
    },
  });

  // Enqueue 2 shots for a story (Shot 2 continues from Shot 1's latent)
  const e1 = spooler.enqueue({ prompt: 'Shot 1', mode: 'refmod', refmodMode: 'generate' }, { storyKey: 'isekai', shotNumber: 1 });
  const e2 = spooler.enqueue({ prompt: 'Shot 2', mode: 'refmod', refmodMode: 'continue' }, { storyKey: 'isekai', shotNumber: 2 });
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  assert.equal(runs.length, 0, 'should stay waitlisted before GPU is idle for 10 min');

  const t0 = 1_700_000_000_000;
  // GPU busy at t0 -> not ready
  spooler.recordGpuSample({ ok: true, utilPct: 75, externalBusy: false }, t0);
  assert.equal(spooler.isGpuReadyToRun(t0), false);

  // GPU drops to 0% at t0 + 1 min -> idle timer starts
  spooler.recordGpuSample({ ok: true, utilPct: 0, externalBusy: false }, t0 + 60_000);
  // 9 minutes later -> still not ready (needs 10 min)
  spooler.recordGpuSample({ ok: true, utilPct: 0, externalBusy: false }, t0 + 10 * 60_000);
  assert.equal(spooler.isGpuReadyToRun(t0 + 10 * 60_000), false);

  // At 10 full minutes of 0% idle -> ready and starts Shot 1!
  const tReady = t0 + 11 * 60_000;
  spooler.recordGpuSample({ ok: true, utilPct: 0, externalBusy: false }, tReady);
  assert.equal(spooler.isGpuReadyToRun(tReady), true);
  spooler.pump(tReady);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].shotNumber, 1);

  // User takes over GPU mid-shot -> Shot 1 is cancelled and moved to front of waitlist as paused_preempted
  const claim = spooler.claimGpuForUser('Playing game on RTX 3090');
  assert.equal(claim.ok, true);
  assert.equal(claim.preempted, true);
  assert.equal(cancelCount, 1);
  const stClaimed = spooler.getStatus();
  assert.equal(stClaimed.mode, 'user_active');
  assert.equal(stClaimed.waitlist[0].id, e1.jobId);
  assert.equal(stClaimed.waitlist[0].status, 'paused_preempted');

  // User releases GPU -> Shot 1 resumes first!
  spooler.releaseGpuFromUser({ startImmediately: true });
  assert.equal(runs.length, 2);
  assert.equal(runs[1].shotNumber, 1);

  // Complete Shot 1 with a saved latent -> Shot 2 auto-starts and inherits Shot 1's latent!
  resolvers[1]({ ok: true, path: '/out/shot1.mp4', latent: '/latents/shot1.h3latent.safetensors' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs.length, 3);
  assert.equal(runs[2].shotNumber, 2);
  assert.equal(runs[2].latent, '/latents/shot1.h3latent.safetensors');

  // Complete Shot 2
  resolvers[2]({ ok: true, path: '/out/shot2.mp4', latent: '/latents/shot2.h3latent.safetensors' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(spooler.getStatus().waitlistCount, 0);
  assert.equal(spooler.getStatus().recentCompleted.length, 2);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('layered-memory provides compact Layer 0 index, targeted Layer 1 categories, and minimal Layer 2 goal guides', async () => {
  const idx = layeredMemory.getMemoryIndex();
  assert.equal(idx.ok, true);
  assert.equal(idx.layer, 0);
  const catIds = idx.categories.map((c) => c.id);
  for (const c of ['combat', 'romance', 'intimacy', 'camera', 'lighting', 'dialogue', 'continuity']) {
    assert.ok(catIds.includes(c), `missing category ${c}`);
  }
  assert.ok(JSON.stringify(idx).length < 4000, 'Layer 0 index must stay compact');

  const combatLayer = layeredMemory.getMemoryCategory('combat');
  assert.equal(combatLayer.ok, true);
  assert.ok(Array.isArray(combatLayer.methods) && combatLayer.methods.length > 0);
  assert.ok(Array.isArray(combatLayer.moves) && combatLayer.moves.length > 0);

  const lightingLayer = layeredMemory.getMemoryCategory('lighting');
  assert.equal(lightingLayer.ok, true);
  assert.ok(Array.isArray(lightingLayer.lightingPresets) && lightingLayer.lightingPresets.length > 0);

  const guide = layeredMemory.getGoalGuide({ goal: 'make a romance story with Sebastian and Sarah', characters: ['Sebastian', 'Sarah'] });
  assert.equal(guide.ok, true);
  assert.ok(guide.recommendedCategories.includes('romance'));
  assert.ok(guide.steps.length >= 4);

  // Verify MCP server exposes all 6 new layered-memory & GPU spooler tools
  const listRes = await mcpServer.handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = listRes.result.tools.map((t) => t.name);
  for (const t of ['zaude_memory_index', 'zaude_memory_category', 'zaude_goal_guide', 'zaude_list_latents', 'zaude_gpu_status', 'zaude_gpu_control']) {
    assert.ok(names.includes(t), `missing MCP tool ${t}`);
  }
});
