// The Claude circle: one lasting conversation with Claude Code (the user's own subscription) that knows Zaude and works on the open project.
// Claude may only use Zaude's own tools and read files. It cannot run commands or change files on the computer.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const unpacked = (p) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); // other programs cannot read inside the packed app
const KNOWLEDGE = unpacked(path.join(__dirname, 'knowledge'));
const DOCS = unpacked(path.join(__dirname, '..', 'docs'));

function findClaude({ platform = process.platform, home = os.homedir(), exists = fs.existsSync, look = (cmd) => spawnSync(platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true }).stdout } = {}) {
  const usual = platform === 'win32' ? [path.join(home, '.local', 'bin', 'claude.exe')] : [path.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  const found = String(look('claude') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return [...found.filter((f) => /\.exe$/i.test(f) || platform !== 'win32'), ...usual.filter(exists), ...found][0] || null;
}

function commandFor({ claude, mcpConfig, guide, dirs = [], session }) {
  return [claude, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--mcp-config', mcpConfig, '--strict-mcp-config', '--tools', 'Read,Glob,Grep', '--allowedTools', 'mcp__zaude,Read,Glob,Grep', '--permission-prompts', 'none',
    '--append-system-prompt-file', guide, ...dirs.flatMap((d) => ['--add-dir', d]), ...(session ? ['--resume', session] : [])]];
}

// One line of Claude's answer stream -> what the window shows.
function readEvent(m) {
  if (m.type === 'system' && m.subtype === 'init') return [{ type: 'session', session: m.session_id, tools: (m.mcp_servers || []).find((s) => s.name === 'zaude') }];
  if (m.type === 'assistant' && !m.parent_tool_use_id) {
    return ((m.message && m.message.content) || []).flatMap((c) => (c.type === 'text' && c.text.trim() ? [{ type: 'text', text: c.text.trim() }]
      : c.type === 'tool_use' ? [{ type: 'tool', id: c.id, tool: c.name.replace(/^mcp__zaude__zaude_|^mcp__zaude__/, ''), input: c.input || {} }] : []));
  }
  if (m.type === 'user') return ((m.message && m.message.content) || []).filter((c) => c && c.type === 'tool_result').map((c) => ({ type: 'toolDone', id: c.tool_use_id, ok: !c.is_error }));
  if (m.type === 'result') return [{ type: 'done', ok: !m.is_error, session: m.session_id, error: m.is_error ? String(m.result || (m.errors || []).join(' ') || m.subtype) : '' }];
  return [];
}

function createCircle({ onEvent, bridgeFile, mcpServer, claude = findClaude, start = spawn, tmp = os.tmpdir() }) {
  let child = null; let home = null; let session = null; let working = false; let quiet = null; let retried = false; let last = null; let config = null;

  function stop() {
    clearTimeout(quiet); const c = child; child = null; working = false;
    if (config) { try { fs.unlinkSync(config); } catch { /* gone */ } config = null; }
    if (c) { try { c.stdin.end(); } catch { /* closed */ } c.kill(); }
  }

  function open(folder) {
    const bin = claude(); if (!bin) return 'Claude Code is not installed on this computer. Install it from claude.com/claude-code, sign in once in a terminal with "claude", then try again.';
    config = path.join(tmp, `zaude-circle-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { zaude: { command: process.execPath, args: [mcpServer], env: { ELECTRON_RUN_AS_NODE: '1', ZAUDE_CIRCLE: '1', ZAUDE_BRIDGE_FILE: bridgeFile } } } }));
    const dirs = [KNOWLEDGE, DOCS].filter((d) => fs.existsSync(d));
    const [program, args] = commandFor({ claude: bin, mcpConfig: config, guide: path.join(KNOWLEDGE, 'circle.md'), dirs, session });
    const cmd = /\.(cmd|bat)$/i.test(program); // the npm version on Windows is a script
    const c = start(cmd ? `"${program}"` : program, cmd ? args.map((a) => (/[\s,]/.test(a) ? `"${a}"` : a)) : args, { cwd: folder || os.homedir(), windowsHide: true, shell: cmd, env: { ...process.env, NO_COLOR: '1' } });
    child = c; home = folder; let buffer = ''; let tail = '';
    c.stdout.on('data', (d) => {
      buffer += d; let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); let m; try { m = JSON.parse(line); } catch { continue; }
        for (const ev of readEvent(m)) {
          if (ev.session) session = ev.session;
          if (ev.type === 'done') { working = false; retried = false; quiet = setTimeout(stop, 30 * 60e3); quiet.unref?.(); }
          if (child === c) onEvent(ev);
        }
      }
    });
    c.stderr.on('data', (d) => { tail = (tail + d).slice(-600); });
    c.stdin.on('error', () => {});
    const gone = (why) => {
      if (child !== c) return; const was = working; stop(); if (!was) return;
      if (session && !retried && /No conversation found|session/i.test(tail)) { retried = true; session = null; say(last); return; } // the conversation is from another computer: begin a new one
      onEvent({ type: 'done', ok: false, error: tail.trim().split(/\r?\n/).pop() || `Claude stopped (${why}).` });
    };
    c.on('error', (e) => { tail = e.message; gone(e.message); }); c.on('close', (code) => gone(`code ${code}`));
    return null;
  }

  // text = the user's words, about = what Zaude shows right now, recent = the last words when Claude starts anew
  function say(input) {
    if (working) return { ok: false, error: 'Claude is still working. Press Stop first.' };
    clearTimeout(quiet); last = input; const folder = input.folder && fs.existsSync(input.folder) ? input.folder : null;
    if (child && home !== folder) { stop(); session = null; }
    if (!child) { if (!session && input.session && !retried) session = input.session; const bad = open(folder); if (bad) return { ok: false, error: bad }; }
    const intro = !session && input.recent ? `[Earlier in this project, for your memory]\n${input.recent}\n\n` : '';
    working = true;
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `${intro}[Zaude shows now] ${input.about}\n\n${input.text}` }] } })}\n`);
    return { ok: true };
  }

  return { say, stop() { const was = working; stop(); if (was) onEvent({ type: 'done', ok: true, stopped: true, session }); }, forget() { stop(); session = null; }, busy: () => working };
}

module.exports = { createCircle, commandFor, readEvent, findClaude, KNOWLEDGE };
