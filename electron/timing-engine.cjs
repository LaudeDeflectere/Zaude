// Zaude Electron / Node bridge for the Python Action Timing & Animatic Intelligence System.
// Preserves 100% compatibility with existing Zaude projects, RefMods, Voice Server, and H3 renderers.
'use strict';

const { execFile } = require('child_process');
const path = require('path');

const ENGINE_ROOT = path.resolve(__dirname, '..', 'timing_engine');

function runPy(code, args = [], timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    execFile(
      'python3',
      ['-c', code, ...args],
      { cwd: path.resolve(__dirname, '..'), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch (e) {
          resolve({ raw: stdout.trim(), stderr: stderr.trim() });
        }
      }
    );
  });
}

async function listActions(category = '') {
  return runPy(
    `import json, sys; from timing_engine.core.action_db import ActionTimingDB; db=ActionTimingDB(); print(json.dumps(db.list_actions(sys.argv[1] or None)))`,
    [category]
  );
}

async function getCharacterProfile(characterId) {
  return runPy(
    `import json, sys; from timing_engine.core.character_profiles import CharacterMotionProfiles; print(json.dumps(CharacterMotionProfiles().get(sys.argv[1])))`,
    [characterId]
  );
}

async function analyzeMotionBenchmark(videoPath, actionId) {
  return runPy(
    `import json, sys; from timing_engine.core.motion_benchmark import analyze_reference_video; print(json.dumps(analyze_reference_video(sys.argv[1], sys.argv[2])))`,
    [videoPath, actionId]
  );
}

module.exports = {
  ENGINE_ROOT,
  listActions,
  getCharacterProfile,
  analyzeMotionBenchmark,
};
