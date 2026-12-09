import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const agentFeedback = require('../electron/agent-feedback.cjs');
const mcpServer = require('../electron/mcp-server.cjs');

test('agent-feedback logs, lists, and resolves agent feature requests cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-fb-'));
  const fbFile = path.join(tmpDir, 'agent-feedback.json');

  const added = agentFeedback.addFeedback({
    agent: 'claude',
    category: 'cli',
    priority: 'high',
    title: 'Need batch beat-marker export CLI',
    description: 'Wanted to snap 12 dance clips to beats via CLI without opening Dance FX modal.',
    missingCapability: 'zaude_detect_beats_cli',
    context: 'Syncing TikTok dance edit',
  }, fbFile);
  assert.equal(added.ok, true);
  assert.equal(added.openCount, 1);

  const openList = agentFeedback.listFeedback({ status: 'open' }, fbFile);
  assert.equal(openList.ok, true);
  assert.equal(openList.items.length, 1);
  assert.equal(openList.items[0].title, 'Need batch beat-marker export CLI');

  const resolved = agentFeedback.resolveFeedback(added.item.id, {
    resolution: 'Added zaude_detect_beats MCP tool backed by beats CLI.',
  }, fbFile);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.item.status, 'resolved');

  const openAfter = agentFeedback.listFeedback({ status: 'open' }, fbFile);
  assert.equal(openAfter.openCount, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('mcp-server exposes full CLI-first Zaude toolset and feedback instructions on initialize', async () => {
  const initRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.match(initRes.result.instructions, /CLI-first/i);
  assert.match(initRes.result.instructions, /zaude_leave_feedback/);

  const listRes = await mcpServer.handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = listRes.result.tools.map((t) => t.name);
  for (const required of [
    'zaude_generate_shot',
    'zaude_queue_status',
    'zaude_cancel_job',
    'zaude_list_refmods',
    'zaude_list_rules',
    'zaude_add_rule',
    'zaude_music_recognize',
    'zaude_music_search',
    'zaude_music_check_spotify',
    'zaude_music_download_and_align',
    'zaude_list_room_presets',
    'zaude_generate_room_tone',
    'zaude_mask_cutout',
    'zaude_render_lighting_ref',
    'zaude_combat_audit',
    'zaude_leave_feedback',
    'zaude_list_feedback',
    'zaude_resolve_feedback',
  ]) {
    assert.ok(names.includes(required), `Missing MCP tool: ${required}`);
  }

  // Verify CLI-first tools execute directly without needing a live GUI bridge
  const presetsRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'zaude_list_room_presets', arguments: {} },
  });
  const presets = JSON.parse(presetsRes.result.content[0].text);
  assert.equal(presets.ok, true);
  assert.ok(Array.isArray(presets.presets) && presets.presets.length > 0);

  const rulesRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'zaude_list_rules', arguments: {} },
  });
  const rules = JSON.parse(rulesRes.result.content[0].text);
  assert.equal(rules.ok, true);
  assert.ok(Array.isArray(rules.rules));
});
