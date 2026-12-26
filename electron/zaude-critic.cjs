'use strict';
// Thin Electron/Node bridge exposing Zaude Critic (Python timing_engine/critic) to Zaude main process.
const { spawn } = require('node:child_process');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

function runCriticCli(args, { timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('python3', ['-m', 'timing_engine.critic.cli_review', ...args], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      resolve({ ok: false, error: `zaude-critic timed out after ${timeoutMs}ms`, stdout, stderr });
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        resolve({ ok: code === 0, data: JSON.parse(stdout.trim()), stderr });
      } catch {
        resolve({ ok: code === 0, stdout, stderr });
      }
    });
  });
}

module.exports = { runCriticCli };
