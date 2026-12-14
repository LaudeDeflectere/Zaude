import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cm = require('../electron/crystallized-memory.cjs');
const layered = require('../electron/layered-memory.cjs');

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-cm-'));
}

test('getCrystallizedCore exposes all required short-term memory laws and embeds into layered memory', () => {
  const root = makeTempRoot();
  const core = cm.getCrystallizedCore({ appRoot: root });

  assert.equal(core.kind, 'zaude_crystallized_short_term_memory');
  assert.equal(core.refmods.strictVisibleOnly, true);
  assert.equal(core.refmods.maxConcurrent.highQuality720p.maxRefMods, 2);
  assert.equal(core.refmods.wardrobeChangeSettings.modifierType, 'wardrobe_override');
  assert.equal(core.framerateAndLipDub.neverGenerate12Fps, true);
  assert.equal(core.framerateAndLipDub.requiredFps, 24);
  assert.equal(core.framerateAndLipDub.dialogueOptimization.clipDurationSec, 1.0);
  assert.equal(core.latentPolicy.sameBackground.continueLatent, true);
  assert.equal(core.latentPolicy.backgroundChange.continueLatent, false);
  assert.equal(core.qualitySnippetCadence.firstMinuteAlwaysQuality, true);
  assert.ok(core.spatial3D.coordinateFrame.axisAlignment.includes('perpendicular'));

  // Automatically embedded in Layer 0 (compact ref) and Layer 2 (full crystallizedCore)
  const idx = layered.getMemoryIndex({ appRoot: root });
  assert.equal(idx.crystallizedCoreRef.never12Fps, true);
  assert.equal(idx.crystallizedCoreRef.tool, 'zaude_crystallized_memory');
  const guide = layered.getGoalGuide({ goal: 'make an anime episode' });
  assert.equal(guide.crystallizedCore.framerateAndLipDub.neverGenerate12Fps, true);
});

test('composable 3D spatial modifiers persist cleanly via upsertModifier', () => {
  const root = makeTempRoot();
  const res = cm.upsertModifier({
    id: 'mod_street_boss_perpendicular',
    type: 'spatial_3d',
    label: 'Boss facing perpendicular to street curb',
    params: { x: -3, y: 0, z: 4, yawDeg: -90, axisAlignment: 'perpendicular', streetPosition: 'left_sidewalk' },
    promptFragment: 'boss standing on left sidewalk perpendicular to the street facing right',
  }, { appRoot: root });

  assert.equal(res.ok, true);
  const all = cm.loadModifiers(root);
  const found = all.find((m) => m.id === 'mod_street_boss_perpendicular');
  assert.ok(found);
  assert.equal(found.params.yawDeg, -90);
  assert.equal(found.params.axisAlignment, 'perpendicular');
});

test('analyzeScript ranks detail, schedules 1m Quality -> 2.5m Economy -> 1m Quality, flags latent resets and reuses Q&A memory', () => {
  const root = makeTempRoot();
  const script = [
    'Scene 1 - Late Night Office',
    'Kenji sits under cold fluorescent office lights.',
    'Boss: Great job staying late!',
    'Kenji: I just want to sleep.',
    'Scene 2 - Outside Rainy Street',
    'Kenji walks outside into the dark street.',
    'Scene 3 - Teleportation to Godly World',
    'A blinding white flash teleports Kenji into a godly realm.',
    'Goddess: Welcome hero!',
    'Kenji: Do you offer dental insurance?',
  ].join('\n');

  const analysis = cm.analyzeScript({ script, targetMinutes: 6, appRoot: root });
  assert.equal(analysis.ok, true);
  assert.ok(analysis.detailRanking.score > 0 && analysis.detailRanking.score <= 100);
  assert.equal(analysis.transitions.length, 3);
  assert.equal(analysis.transitions[1].backgroundChanged, true);
  assert.match(analysis.transitions[1].latentAction, /GENERATE_FRESH/);
  assert.equal(analysis.transitions[0].lipDubCandidate, true);

  // Quality snippet cadence: 0-60 QUALITY, 60-210 ECONOMY, 210-270 QUALITY, 270-360 ECONOMY
  assert.equal(analysis.qualitySchedule[0].tier, 'QUALITY');
  assert.equal(analysis.qualitySchedule[0].startSec, 0);
  assert.equal(analysis.qualitySchedule[0].endSec, 60);
  assert.equal(analysis.qualitySchedule[1].tier, 'ECONOMY');
  assert.equal(analysis.qualitySchedule[2].tier, 'QUALITY');

  // Office -> street and dialogue lip-dub questions hit seeded Q&A memory immediately
  assert.ok(analysis.answeredFromMemory.length >= 2);
});

test('exploreUnansweredQuestion queries Codex, Claude, Antigravity and picks one at random with 320p 24fps recipe', () => {
  const called = [];
  const fakeRunner = (cli) => {
    called.push(cli);
    return { ok: true, cli, output: `Proposal from ${cli}` };
  };

  const out = cm.exploreUnansweredQuestion({
    question: 'How to stage a dragon swooping over a medieval bridge?',
    clis: ['codex', 'claude', 'antigravity'],
    randomFn: () => 0.5, // picks index 1 -> claude
    cliRunner: fakeRunner,
  });

  assert.equal(out.ok, true);
  assert.deepEqual(called, ['codex', 'claude', 'antigravity']);
  assert.equal(out.selectedProposal.cli, 'claude');
  assert.equal(out.preview320pRecipe.height, 320);
  assert.equal(out.preview320pRecipe.fps, 24);
  assert.equal(out.preview320pRecipe.never12Fps, true);
});

test('score320pPreview enforces Codex -> Antigravity -> Claude priority fallback and persists winning answer to memory', () => {
  const root = makeTempRoot();
  const tried = [];
  const fallbackRunner = (cli) => {
    tried.push(cli);
    if (cli === 'codex') return { ok: false, cli, error: 'codex unavailable' };
    if (cli === 'antigravity') {
      return {
        ok: true,
        cli,
        output: JSON.stringify({
          composition: 9,
          characterConsistency: 9,
          characterCountExpected: 2,
          characterCountObserved: 2,
          characterCountMatch: true,
          spatial3DAlignment: 8.5,
          overall: 8.9,
          recommendedModifiers: ['mod_spatial_street_perpendicular'],
        }),
      };
    }
    return { ok: true, cli, output: '{}' };
  };

  const q = 'How to block a dragon swooping over a stone bridge with 2 heroes?';
  const scored = cm.score320pPreview({
    question: q,
    previewPath: '/tmp/preview_320p.png',
    expectedCharacters: ['Kenji', 'Elara'],
    proposedAnswer: 'Use wide low-angle 24fps establishing shot with heroes perpendicular on bridge rail.',
    tags: ['dragon', 'bridge', 'blocking'],
    cliRunner: fallbackRunner,
    appRoot: root,
  });

  assert.equal(scored.ok, true);
  assert.deepEqual(tried, ['codex', 'antigravity']);
  assert.equal(scored.reviewerUsed, 'antigravity');
  assert.equal(scored.score.characterCountMatch, true);
  assert.equal(scored.persistedToMemory, true);

  // Subsequent lookup finds the verified answer immediately in memory!
  const hit = cm.lookupQaMemory(q, { appRoot: root });
  assert.equal(hit.hit, true);
  assert.equal(hit.entry.verifiedBy, 'antigravity');
});
