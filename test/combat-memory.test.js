import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const combatMemory = require('../electron/combat-memory.cjs');
const combatRunner = require('../electron/combat-runner.cjs');
const combatAgent = require('../electron/combat-agent.cjs');
const mcpServer = require('../electron/mcp-server.cjs');

function tmpMemFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-combat-test-'));
  return path.join(dir, 'combat-memory.json');
}

test('combat-memory seeds verified methods, LoRAs, and starter moves', () => {
  const file = tmpMemFile();
  const mem = combatMemory.loadCombatMemory(file);
  assert.ok(fs.existsSync(file));
  assert.equal(mem.methods.length, 5);
  assert.equal(mem.loras.length, 7);
  assert.equal(mem.moves.length, 5);
  assert.equal(mem.methods[0].id, 'm4_hybrid_champion');
  assert.equal(mem.methods[0].scheduler, 'beta57');

  const promptBlock = combatMemory.formatCombatMemoryForPrompt(file);
  assert.match(promptBlock, /m4_hybrid_champion/);
  assert.match(promptBlock, /HIT-FEEDBACK/);
});

test('combat-memory upsertMove, recordAuditResult, and recordExportWin update stats', () => {
  const file = tmpMemFile();
  const { move } = combatMemory.upsertMove({
    name: 'Backward Roll Counter',
    category: 'evasion',
    entryState: 'incoming_hook',
    exitState: 'low_guard',
    hitFeedback: 'Hook whiffs cleanly over tucking shoulder; boots skid on recovery.',
    promptTemplate: '{DEFENDER} tucks into a backward combat roll.',
    anglesTested: ['wide_profile'],
    directionsTested: ['backward'],
  }, file);
  assert.equal(move.id, 'move_backward_roll_counter');

  const audit = combatMemory.recordAuditResult({
    clipPath: '/tmp/roll.mp4',
    prompt: 'Backward roll',
    methodId: 'm4_hybrid_champion',
    moveId: move.id,
    angle: 'low_3_4',
    direction: 'R_to_L',
    agent: 'codex',
    verdict: 'pass',
    score: 8.5,
    hitFeedbackScore: 8.0,
    summary: 'Crisp backward roll with grounded recovery.',
  }, file);
  const updatedMove = audit.memory.moves.find((m) => m.id === move.id);
  assert.equal(updatedMove.verifiedCount, 1);
  assert.ok(updatedMove.anglesTested.includes('low_3_4'));
  assert.ok(updatedMove.directionsTested.includes('R_to_L'));

  const win = combatMemory.recordExportWin({
    exportPath: '/tmp/final_export.mp4',
    clipPath: '/tmp/roll.mp4',
    prompt: 'Backward roll',
    methodId: 'm4_hybrid_champion',
    moveId: move.id,
    agent: 'codex',
    agentAnalysis: 'User exported this shot; clean motion clarity.',
  }, file);
  assert.equal(win.memory.exportWins.length, 1);
  assert.equal(win.memory.moves.find((m) => m.id === move.id).exportedCount, 1);
  assert.equal(win.memory.methods.find((m) => m.id === 'm4_hybrid_champion').exportedCount, 1);
});

test('combat-runner buildCombatGraph chains multiple LoRAs and sets sampler/scheduler', () => {
  const g = combatRunner.buildCombatGraph({
    prompt: 'Unarmed combat interaction. High spinning kick.',
    model: 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
    loras: [
      { name: 'H3\\combat\\H3_Combat_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\H3_Fight_Flow_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.55 },
      { name: 'H3\\combat\\CROWN_H3_VFX_Combat_Boost_V2_r64.safetensors', strength: 0.35 },
    ],
    refmods: [
      { mod: 'natalia_cbphoto_v1_visual', name: 'Natalia', strength: 1.0 },
      { mod: 'salabin_masked_man_v2_visual', name: 'Masked Man', strength: 1.0 },
    ],
    steps: 20,
    sampler: 'res_multistep',
    scheduler: 'beta57',
    seed: 70001,
  });

  assert.equal(g['50'].class_type, 'LoraLoaderModelOnly');
  assert.deepEqual(g['50'].inputs.model, ['1', 0]);
  assert.deepEqual(g['51'].inputs.model, ['50', 0]);
  assert.deepEqual(g['52'].inputs.model, ['51', 0]);
  assert.deepEqual(g['53'].inputs.model, ['52', 0]);
  assert.deepEqual(g['11'].inputs.model, ['53', 0]); // RefModContinuumBridge receives last LoRA
  assert.equal(g['15'].inputs.steps, 20);
  assert.equal(g['15'].inputs.sampler_name, 'res_multistep');
  assert.equal(g['15'].inputs.scheduler, 'beta57');
  assert.equal(g['10'].inputs.mod_1, 'natalia_cbphoto_v1_visual');
  assert.equal(g['10'].inputs.mod_2, 'salabin_masked_man_v2_visual');
});

test('combat-agent parses last JSON object and detects exported AI clips in range', () => {
  const doubleEcho = 'Prompt echo: {"verdict":"fail","score":1}\nActual output:\n{"verdict":"pass","score":9,"hitFeedbackScore":8.5}';
  const parsed = combatAgent.extractLastJsonObject(doubleEcho);
  assert.equal(parsed.verdict, 'pass');
  assert.equal(parsed.score, 9);

  const cmdCodex = combatAgent.buildAgentCommand('codex', 'Analyze', []);
  assert.equal(cmdCodex.bin, 'codex');
  const cmdAgy = combatAgent.buildAgentCommand('agy', 'Analyze', []);
  assert.equal(cmdAgy.bin, 'agy');

  const clips = [
    { id: 'gen-1', kind: 'video', path: '/tmp/combat_m4_shot1.mp4', start: 0, dur: 3 },
    { id: 'clip-raw', kind: 'video', path: '/tmp/camera_raw.mp4', start: 3, dur: 4 },
    { id: 'gen-2', kind: 'video', path: '/tmp/combat_m4_shot2.mp4', start: 10, dur: 3 },
  ];
  const exported = combatAgent.collectExportedAiClips({ clips, rangeStart: 0, rangeEnd: 6 });
  assert.equal(exported.length, 1);
  assert.equal(exported[0].clipId, 'gen-1');
});

test('mcp-server exposes combat memory and presets tools', async () => {
  const res = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 42,
    method: 'tools/call',
    params: { name: 'zaude_list_combat_presets', arguments: {} },
  });
  assert.ok(res && res.result && !res.result.isError);
  const payload = JSON.parse(res.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.methods.length, 5);
  assert.equal(payload.loras.length, 7);
});
