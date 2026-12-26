import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const onboarding = require('../electron/agent-onboarding.cjs');
const aiChat = require('../electron/ai-chat.cjs');
const mcp = require('../electron/mcp-server.cjs');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('agent guide has an optimized consistent-anime workflow and a checkpoint', () => {
  const guide = JSON.parse(read('src/agent-guide.json'));
  assert.ok(guide.title && guide.revision);
  assert.ok(guide.steps.length >= 8);
  assert.ok(guide.seriesPlaybook.length >= 4);
  assert.match(guide.steps.join(' '), /validate and dry-run/i);
  assert.match(guide.steps.join(' '), /series bible/i);
  assert.match(guide.steps.join(' '), /24 fps/i);
  assert.equal(guide.checkpoint.answer, 'validate and dry-run');
  assert.match(guide.checkpoint.question, /shot list/i);
});

test('guide onboarding requires reading and the checkpoint before allowing tools', () => {
  const guide = JSON.parse(read('src/agent-guide.json'));
  const gate = onboarding.createOnboarding();
  const readResult = gate.read();
  assert.equal(readResult.ok, true);
  assert.equal(typeof readResult.sessionId, 'string');
  assert.equal(readResult.answer, undefined, 'answer is not returned by the guide endpoint');
  assert.equal(gate.allows(readResult.sessionId), false);

  assert.equal(gate.acknowledge({ sessionId: readResult.sessionId, revision: guide.revision, answer: 'nope' }).code, 'ZAUDE_GUIDE_REQUIRED');
  assert.equal(gate.acknowledge({ sessionId: 'missing', revision: guide.revision, answer: guide.checkpoint.answer }).ok, false);
  assert.equal(gate.acknowledge({ sessionId: readResult.sessionId, revision: 'old', answer: guide.checkpoint.answer }).ok, false);
  assert.equal(gate.allows(readResult.sessionId), false);

  const ack = gate.acknowledge({ sessionId: readResult.sessionId, revision: guide.revision, answer: 'Validate and dry-run.' });
  assert.equal(ack.ok, true);
  assert.equal(gate.allows(readResult.sessionId), true);
  assert.equal(gate.allows('other'), false);
});

test('MCP stdio handler blocks work tools until guide read + checkpoint, then unlocks them', async () => {
  const guide = JSON.parse(read('src/agent-guide.json'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-guide-mcp-'));
  try {
    process.env.ZAUDE_TIPS_FILE = path.join(tmpDir, 'tips.json');
    process.env.ZAUDE_BRIDGE_FILE = path.join(tmpDir, 'no-bridge.json');
    const handle = mcp.createAgentRpcHandler();

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.match(init.result.instructions, /zaude_read_agent_guide/);
    assert.match(init.result.instructions, /consistent anime series/i);
    const listed = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = listed.result.tools.map((t) => t.name);
    assert.ok(names.includes('zaude_read_agent_guide'));
    assert.ok(names.includes('zaude_acknowledge_agent_guide'));

    const blocked = await handle({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'zaude_list_tips', arguments: {} },
    });
    assert.equal(blocked.result.isError, true);
    const blockedBody = JSON.parse(blocked.result.content[0].text);
    assert.equal(blockedBody.code, 'ZAUDE_GUIDE_REQUIRED');

    const readRes = await handle({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'zaude_read_agent_guide', arguments: {} },
    });
    assert.equal(readRes.result.isError, false);
    const guideBody = JSON.parse(readRes.result.content[0].text);
    assert.equal(guideBody.ok, true);
    assert.ok(Array.isArray(guideBody.steps));
    assert.equal(guideBody.answer, undefined);

    const badAck = await handle({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'zaude_acknowledge_agent_guide', arguments: { sessionId: guideBody.sessionId, revision: guideBody.revision, answer: 'wrong' } },
    });
    assert.equal(badAck.result.isError, true);

    const stillBlocked = await handle({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'zaude_list_tips', arguments: {} },
    });
    assert.equal(stillBlocked.result.isError, true);

    const ack = await handle({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'zaude_acknowledge_agent_guide', arguments: { sessionId: guideBody.sessionId, revision: guideBody.revision, answer: 'validate and dry-run' } },
    });
    assert.equal(ack.result.isError, false);

    const allowed = await handle({
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'zaude_list_tips', arguments: {} },
    });
    assert.equal(allowed.result.isError, false);
    assert.ok(JSON.parse(allowed.result.content[0].text).ok);
  } finally {
    delete process.env.ZAUDE_TIPS_FILE;
    delete process.env.ZAUDE_BRIDGE_FILE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AI Chat prompt embeds the guide and fenced calls require the checkpoint answer line', () => {
  const prompt = aiChat.buildEditorPrompt({ userMessage: 'help', state: {}, useMcp: false });
  assert.match(prompt, /Agent Start Here/);
  assert.match(prompt, /validate and dry-run/i);
  assert.match(prompt, /Zaude-Guide-Answer/);
  assert.match(prompt, /consistent anime series/i);

  const fenced = 'I\'ll apply that.\nZaude-Guide-Answer: validate and dry-run\n```zaude-tools\n[{"tool":"zaude_set_filters","args":{"brightness":60}}]\n```';
  const ok = aiChat.parseAgentReply(fenced);
  assert.equal(ok.ok, true);
  assert.equal(ok.calls.length, 1);
  assert.doesNotMatch(ok.text, /Zaude-Guide-Answer/);
  assert.doesNotMatch(ok.text, /zaude-tools/);

  const missing = aiChat.parseAgentReply(fenced.replace(/Zaude-Guide-Answer:.*\n/, ''));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Agent Start Here/);

  const wrong = aiChat.parseAgentReply(fenced.replace('validate and dry-run', 'skip the checks'));
  assert.equal(wrong.ok, false);

  const plain = aiChat.parseAgentReply('Just a note.');
  assert.equal(plain.ok, true);
  assert.equal(plain.calls.length, 0);
});

test('Help page exposes Agent Start Here and main bridge gates agent endpoints', () => {
  const panels = read('src/panels.js');
  assert.match(panels, /import agentGuide from '\.\/agent-guide\.json' with \{ type: 'json' \}/);
  assert.match(panels, /data-help-tab="agent-start">🧭 Agent Start Here/);
  assert.match(panels, /if \(tab === 'agent-start'\)/);
  assert.match(panels, /agentGuide\.steps\.map/);
  assert.match(panels, /agentGuide\.checkpoint\.answer/);

  const main = read('electron/main.cjs');
  const guideRoute = main.indexOf("pathname === '/api/agent/guide'");
  const ackRoute = main.indexOf("pathname === '/api/agent/acknowledge'");
  const gate = main.indexOf("bridgeOnboarding.allows(req.headers['x-zaude-agent-session'])");
  assert.ok(guideRoute > 0 && ackRoute > guideRoute && gate > ackRoute, 'guide routes must precede the gate and the gate must precede work routes');
  assert.match(read('electron/main.cjs'), /src\\\/\.\+\\\.\(\?:js\|json\)/);
  assert.match(read('electron/main.cjs'), /'\.json': 'application\/json/);
  assert.match(read('AGENTS.md'), /Agent Start Here/);
  assert.match(read('electron/ai-chat.cjs'), /Agent Start Here checkpoint required/);
});
