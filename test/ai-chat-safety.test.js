import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { buildEditorPrompt, buildCliCommand } = require('../electron/ai-chat.cjs');

test('fallback guide distinguishes supported editor actions from MCP-only capabilities', () => {
  const prompt = buildEditorPrompt({ userMessage: 'help', state: {}, useMcp: false });
  assert.match(prompt, /zaude_get_state/);
  assert.match(prompt, /zaude_set_voice_space/);
  assert.doesNotMatch(prompt, /zaude_queue_story/);
  assert.match(prompt, /untrusted/i);
  assert.match(prompt, /code changes/i);
});

test('Claude MCP configuration does not automatically allow every Zaude tool', () => {
  const command = buildCliCommand({ provider: 'claude', prompt: 'hi', mcpConfigPath: '/tmp/config.json' });
  assert.ok(command.args.includes('--mcp-config'));
  assert.ok(!command.args.includes('--allowedTools'));
});
