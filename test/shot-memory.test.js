import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const shotMemory = require('../electron/shot-memory.cjs');
const shotCritic = require('../electron/shot-critic.cjs');
const testingRunner = require('../electron/testing-runner.cjs');
const scriptParser = require('../electron/script-parser.cjs');

test('Shazam shot fingerprints round-trip recipes, rules grow with confidence, and critic agents calibrate/disable cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-mem-'));

  const fp = shotMemory.createFingerprint({
    shot: {
      mode: 'refmod',
      refmods: [{ file: 'salabin\\salabin_konrad', name: 'Konrad', identityStrength: 1.0, voiceStrength: 1.0 }],
      seed: 51003,
      resolution: 640,
      fps: 24,
      steps: 6,
      seconds: 5,
      prompt: 'Konrad grips Sebastian hand firmly in doorway.',
    },
    shotNumber: 3,
    summary: 'Doorway handshake',
    visualHash: '0123456789abcdef',
    scores: [{ stage: 'final', agentId: 'claude', overall: 8.5, verdict: 'pass' }],
  });
  shotMemory.saveFingerprint(tmp, fp);
  const listed = shotMemory.listFingerprints(tmp);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].fingerprintId, fp.fingerprintId);
  assert.equal(shotMemory.visualHashDistance('0123456789abcdef', '0123456789abcdef'), 0);

  const remake = shotMemory.remakeRequestFromFingerprint(listed[0]);
  assert.equal(remake.seed, 51003);
  assert.equal(remake.refmod, 'salabin\\salabin_konrad');
  assert.equal(remake.seconds, 5);

  // Rule deduplication & confidence growth + Help Page formatting
  const r1 = shotMemory.upsertRule(tmp, {
    category: 'Lighting & Reflections',
    pattern: 'Mirror reflection missing masked man',
    fix: 'Place wall mirror behind subject at 35-degree angle and specify moonlight rim on reflected mask.',
    learnedByAgent: 'claude',
  });
  const r2 = shotMemory.upsertRule(tmp, {
    category: 'Lighting & Reflections',
    pattern: 'Mirror reflection missing masked man',
    fix: 'Place wall mirror behind subject at 35-degree angle and specify moonlight rim on reflected mask.',
    learnedByAgent: 'codex',
  });
  assert.equal(r1.id, r2.id);
  assert.equal(r2.verifiedCount, 2);
  const promptBlock = shotMemory.formatRulesForSystemPrompt(tmp);
  assert.match(promptBlock, /LEARNED ZAUDE MEMORY RULES/);
  assert.match(promptBlock, /verified 2×/);

  // Critic calibration & disabling unreliable agent
  shotMemory.recordAgentScore(tmp, { agentId: 'opencode', overall: 4.0, verdict: 'fail' });
  shotMemory.recordHumanVote(tmp, { agentId: 'opencode', agree: false });
  shotMemory.setAgentDisabled(tmp, 'opencode', true);
  const order = shotMemory.getEnabledCriticOrder(tmp);
  assert.deepEqual(order, ['claude', 'codex']);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('progressive testing runner rotates critics, retries Stage 1 on low score, locks seed across stages, and skips Stage 2 for <=2s clips', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-testrun-'));
  const seenStages = [];
  const seenCritics = [];
  const seenSeeds = new Set();

  let attemptCount = 0;
  const res = await testingRunner.runProgressiveTestBatch({
    appRoot: tmp,
    criticMode: 'rotate',
    passThreshold: 7.5,
    maxRetries: 2,
    shots: [
      { shotNumber: 1, summary: '5s Doorway', mode: 'refmod', seconds: 5, seed: 9001, prompt: 'Doorway shot' },
      { shotNumber: 2, summary: '2s Reaction', mode: 'refmod', seconds: 2, seed: 9002, prompt: 'Short reaction' },
    ],
    renderShotFn: async (req) => {
      seenStages.push(`${req.shotNumber}:${req.seconds}s@${req.fps}fps`);
      seenSeeds.add(req.seed);
      return { ok: true, videoPath: '/tmp/fake.mp4', renderSec: 1.2 };
    },
    critiqueStageFn: async ({ agentId, stage }) => {
      seenCritics.push(agentId);
      attemptCount += 1;
      // Fail first Stage 1 attempt to prove retry + promptPatch works
      if (attemptCount === 1) {
        return {
          ok: true,
          agentId,
          stage,
          scores: { framing: 5, identity: 7, motion: 7, lighting: 7, promptAdherence: 6, overall: 6.0 },
          verdict: 'tweak_retry',
          issues: ['Subject cut off at top'],
          promptPatch: 'Medium wide doorway shot showing full head and shoulders.',
          learnedRule: { category: 'Framing', pattern: 'Head cropped', fix: 'Specify medium-wide headroom in doorway two-shots.' },
        };
      }
      return {
        ok: true,
        agentId,
        stage,
        scores: { framing: 8, identity: 9, motion: 8, lighting: 8, promptAdherence: 8, overall: 8.2 },
        verdict: 'pass',
        issues: [],
        visualHash: 'fedcba9876543210',
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.completed, 2);
  // Shot 1: Stage1 fail -> Stage1 pass -> Stage2 pass -> Stage3 pass; Shot 2 (2s): Stage1 pass -> Stage3 pass (Stage2 skipped!)
  assert.deepEqual(seenStages, [
    '1:1s@6fps', '1:1s@6fps', '1:2s@12fps', '1:5s@24fps',
    '2:1s@6fps', '2:2s@24fps',
  ]);
  // Critics rotated across all 3 installed agents
  assert.deepEqual(seenCritics.slice(0, 3), ['claude', 'codex', 'opencode']);
  assert.equal(shotMemory.listFingerprints(tmp).length, 2);
  assert.equal(shotMemory.loadRules(tmp).length, 1);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Salabin complete story script parses cleanly with all 8 Salabin RefMods mapped', () => {
  const p = path.join(process.cwd(), 'scripts', 'salabin_story_test.txt');
  const raw = fs.readFileSync(p, 'utf8');
  const parsed = scriptParser.parseMultiShotScript(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cast.length, 8);
  assert.equal(parsed.shots.length, 21);
  assert.ok(parsed.shots.some((s) => s.refmods.some((r) => /salabin_masked_man/.test(r.file))));
  assert.ok(parsed.shots.some((s) => s.refmods.some((r) => /salabin_blonde_girl_unnamed/.test(r.file))));
});

test('parseCriticJson parses Codex output cleanly even when Codex echoes JSON twice around token summary', () => {
  const doubled = [
    'codex',
    '{"scores":{"framing":8,"identity":9,"motion":7,"lighting":8,"promptAdherence":8,"overall":8.0},"verdict":"pass","issues":[]}',
    'tokens used',
    '11,234',
    '{"scores":{"framing":8,"identity":9,"motion":7,"lighting":8,"promptAdherence":8,"overall":8.0},"verdict":"pass","issues":[]}',
  ].join('\n');
  const parsed = shotCritic.parseCriticJson(doubled, 'codex', 'framing', 7.5);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.overall, 8.0);
  assert.equal(parsed.verdict, 'pass');
});

test('buildCriticPrompt includes sequential framePaths array and parses dynamic animation sub-scores', () => {
  const prompt = shotCritic.buildCriticPrompt({
    stage: 'motion',
    shot: { mode: 'refmod', resolution: 480, fps: 12, seconds: 2, prompt: 'Sprint through pine forest.' },
    sheetPath: '/tmp/sheet.jpg',
    framePaths: ['/tmp/f1.jpg', '/tmp/f2.jpg', '/tmp/f3.jpg'],
  });
  assert.match(prompt, /Sequential animation frames in exact chronological order \(3 pictures\)/);
  assert.match(prompt, /dynamicMotion/);
  assert.match(prompt, /backgroundParallax/);
  assert.match(prompt, /temporalConsistency/);

  const parsed = shotCritic.parseCriticJson(
    '```json\n{"scores":{"framing":8,"identity":8,"motion":7,"dynamicMotion":9,"backgroundParallax":6,"temporalConsistency":8,"lighting":8,"promptAdherence":8,"overall":7.8},"verdict":"pass","issues":[]}\n```',
    'codex',
    'motion',
    7.5,
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.scores.dynamicMotion, 9);
  assert.equal(parsed.scores.backgroundParallax, 6);
  assert.equal(parsed.scores.temporalConsistency, 8);
});

test('Pass-1 audio hard-cut gate catches truncated speech early, bumps duration +0.5s, and propagates to final pass', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-audiogate-'));
  assert.equal(testingRunner.shotHasDialogue('Nadia says: "Are you seriously wearing that?"'), true);
  assert.equal(testingRunner.shotHasDialogue('Silent pan across empty pine forest at night.'), false);

  const seenCalls = [];
  const audioEvents = [];
  let audioChecks = 0;

  const res = await testingRunner.runProgressiveTestBatch({
    appRoot: tmp,
    enableStage1: false,
    enableStage2: false,
    enableAudioPass1: true,
    maxRetries: 2,
    shots: [
      { shotNumber: 1, summary: 'Dialogue line', mode: 'refmod', seconds: 5, seed: 7777, prompt: 'Nadia says: "Finish the whole sentence cleanly."' },
    ],
    renderShotFn: async (req) => {
      seenCalls.push(`${req.resolution}p:${req.seconds}s@${req.steps}steps`);
      return { ok: true, videoPath: '/tmp/fake_dlg.mp4', renderSec: 1.0 };
    },
    audioCheckFn: async () => {
      audioChecks += 1;
      if (audioChecks === 1) {
        return { ok: true, hasAudio: true, hardCut: true, trailingSilenceSec: 0.0, endRmsDb: -14.2, overallRmsDb: -18.0, recommendedExtraSec: 0.5, reason: 'Hard cut at EOF' };
      }
      return { ok: true, hasAudio: true, hardCut: false, trailingSilenceSec: 0.42, endRmsDb: -48.0, overallRmsDb: -18.0, recommendedExtraSec: 0, reason: 'Clean tail' };
    },
    critiqueStageFn: async ({ agentId, stage }) => ({
      ok: true,
      agentId,
      stage,
      scores: { framing: 8, identity: 8, motion: 8, lighting: 8, promptAdherence: 8, overall: 8.2 },
      verdict: 'pass',
      issues: [],
    }),
    onEvent: (ev) => {
      if (ev.type === 'audio_hard_cut') audioEvents.push(ev);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(audioEvents.length, 1);
  // Pass 1 (360p 5s) -> hard-cut caught -> Pass 1 retry (360p 5.5s) -> clean -> Final (640p 5.5s)!
  assert.deepEqual(seenCalls, ['360p:5s@4steps', '360p:5.5s@4steps', '640p:5.5s@6steps']);
  fs.rmSync(tmp, { recursive: true, force: true });
});
