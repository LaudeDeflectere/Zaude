#!/usr/bin/env node
// Runs the live Progressive Testing Phase across the entire Salabin story (21 shots)
// on Tranklena RTX 3090 ($0 cloud cost) with rotating AI Critics (claude -> codex -> opencode).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const scriptParser = require('../electron/script-parser.cjs');
const mannimmate = require('../electron/mannimmate.cjs');
const testingRunner = require('../electron/testing-runner.cjs');
const shotMemory = require('../electron/shot-memory.cjs');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const maxShotsArg = args.find((a) => a.startsWith('--max='));
const startAtArg = args.find((a) => a.startsWith('--start='));
const outNameArg = args.find((a) => a.startsWith('--out='));
const manniArg = args.find((a) => a.startsWith('--manni-dir='));
const MANNI_DIR = manniArg
  ? manniArg.split('=')[1]
  : (process.platform === 'win32'
      ? 'E:\\AI-Workspace\\SAUDE\\mannimmate'
      : path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate'));
const outName = outNameArg ? outNameArg.split('=')[1].replace(/[^a-zA-Z0-9_-]/g, '') : 'salabin';
const OUT_DIR = path.join(ROOT, 'outputs', 'testing', outName);
fs.mkdirSync(OUT_DIR, { recursive: true });
const startAt = startAtArg ? Math.max(1, Number(startAtArg.split('=')[1]) || 1) : 1;
const maxShots = maxShotsArg ? Math.max(1, Number(maxShotsArg.split('=')[1]) || 21) : 21;

const raw = fs.readFileSync(path.join(ROOT, 'scripts', 'salabin_story_test.txt'), 'utf8');
const parsed = scriptParser.parseMultiShotScript(raw);
if (!parsed.ok) {
  console.error('Failed to parse Salabin script:', parsed.error);
  process.exit(1);
}

const shots = parsed.shots.slice(startAt - 1, startAt - 1 + maxShots);
console.log(`[SALABIN] Running Progressive Testing Phase on ${shots.length} shots (Shot ${startAt}..${startAt + shots.length - 1}) via Tranklena RTX 3090 ($0 cloud)...`);

async function renderShotFn(stageReq) {
  const t0 = Date.now();
  const promptDir = path.join(OUT_DIR, 'prompts');
  const pythonBin = process.platform === 'win32'
    ? (fs.existsSync('C:\\Users\\WitzP\\AppData\\Local\\Programs\\Python\\Python311\\python.exe')
        ? 'C:\\Users\\WitzP\\AppData\\Local\\Programs\\Python\\Python311\\python.exe'
        : 'python')
    : 'python3';
  const { promise } = mannimmate.runJob({
    mannimmateDir: MANNI_DIR,
    python: pythonBin,
    request: stageReq,
    promptDir,
    outDir: OUT_DIR,
    onEvent: () => {},
  });
  const res = await promise;
  const renderSec = Math.round((Date.now() - t0) / 100) / 10;
  const videoPath = (res && (res.path || res.videoPath || res.outputPath)) || null;
  if (res && res.ok && videoPath && fs.existsSync(videoPath)) {
    return { ok: true, videoPath, renderSec };
  }
  return { ok: false, error: (res && res.error) || 'Render failed' };
}

(async () => {
  const res = await testingRunner.runProgressiveTestBatch({
    appRoot: ROOT,
    shots,
    criticMode: 'rotate',
    passThreshold: 7.5,
    maxRetries: 1,
    enableStage1: true,
    enableStage2: true,
    renderShotFn,
    onEvent: (ev) => {
      if (ev.type === 'shot_start') {
        console.log(`\n=== Shot ${ev.shotNumber}/${ev.total}: ${ev.summary} (seed=${ev.seed}, memoryRules=${ev.injectedRules}) ===`);
      } else if (ev.type === 'stage_start') {
        console.log(`  ▶ ${ev.label} [attempt ${ev.attempt}, critic=${ev.agentId}]`);
      } else if (ev.type === 'stage_rendered') {
        console.log(`  ✓ Rendered in ${ev.renderSec}s -> ${path.basename(ev.videoPath)}`);
      } else if (ev.type === 'stage_error') {
        console.log(`  ✗ Stage error: ${ev.error}`);
      } else if (ev.type === 'critic_scored') {
        console.log(`  ⚖️ Critic [${ev.agentId}] scored ${ev.overall}/10 (${ev.verdict}) | issues: ${(ev.issues || []).join('; ') || 'none'}`);
      } else if (ev.type === 'rule_learned' && ev.rule) {
        console.log(`  🧠 Rule Learned [${ev.rule.category}]: ${ev.rule.fix}`);
      } else if (ev.type === 'shot_complete') {
        console.log(`  🎵 Fingerprint saved: ${ev.fingerprint.fingerprintId} (dHash=${ev.fingerprint.visualHash || 'n/a'})`);
      }
    },
  });

  console.log('\n=== SALABIN PROGRESSIVE TEST COMPLETE ===');
  console.log(`Completed: ${res.completed}/${res.total}`);
  console.log('Total Fingerprints:', shotMemory.listFingerprints(ROOT).length);
  console.log('Total Learned Rules:', shotMemory.loadRules(ROOT).length);
  console.log('Critic Agent Calibration:', JSON.stringify(shotMemory.loadAgentScores(ROOT), null, 2));
})();
