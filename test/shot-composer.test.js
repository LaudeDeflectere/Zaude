import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const composer = require('../electron/shot-composer.cjs');
const storyArchitect = require('../electron/story-architect.cjs');
const mcpServer = require('../electron/mcp-server.cjs');

const MIRA = 'Mira, a young woman with a short black bob and mustard-yellow raincoat';

test('shot composer exposes a varied composition library compatible with Story Architect framings', () => {
  const comps = composer.listCompositions();
  assert.equal(comps.length, 12);
  assert.equal(new Set(comps.map((c) => c.id)).size, comps.length);
  for (const comp of comps) {
    assert.ok(storyArchitect.FRAMING_SPECS[comp.framingId], `Unknown framing ${comp.framingId} on ${comp.id}`);
    assert.ok(comp.maxSubjects >= 1);
    assert.ok(Number(comp.minSubjects || 1) <= comp.maxSubjects);
    assert.ok(comp.lens.match(/^\d{2,3}mm$/));
    assert.ok(comp.description.length > 20);
    assert.ok(Array.isArray(comp.bestFor) && comp.bestFor.length >= 4);
  }
  // Coverage: single, two, and 3+ character compositions exist
  assert.ok(comps.some((c) => c.maxSubjects === 1));
  assert.ok(comps.some((c) => c.maxSubjects >= 2));
  assert.ok(comps.some((c) => (c.minSubjects || 1) >= 3));
});

test('composeShot produces a validated cohesive prompt with locked style, lens, depth, blocking and beats', () => {
  const res = composer.composeShot({
    compositionId: 'foreground_frame_arch',
    style: 'preferred_anime',
    mode: 'text-render',
    action: 'Mira waits under a cafe awning holding a parcel, then turns sharply screen-right as a tram bell rings',
    subjects: [MIRA],
    duration: 4,
    scene: {
      location: 'a rain-slicked neon city street at night',
      timeOfDay: 'night',
      weather: 'steady light rain',
      props: 'wet glass, warm pendant lamp, abstract glowing signs with no readable text',
      practical: 'warm amber pendant lamp above her, cool cyan street light through the rain',
      palette: 'cool cyan and magenta neon with warm amber practicals',
    },
    lighting: 'warm amber key from the awning lamp, cool cyan rim from the street',
  });
  assert.equal(res.ok, true);
  assert.equal(res.compositionId, 'foreground_frame_arch');
  assert.equal(res.lens, '50mm');
  assert.ok(res.prompt.length <= 4000, `prompt too long: ${res.prompt.length}`);
  assert.equal(res.validation.ok, true);
  assert.deepEqual(res.validation.errors, []);
  assert.match(res.prompt, /\[STYLE LOCK\].*2D anime film still/);
  assert.match(res.prompt, /\[CAMERA\].*50mm lens.*Camera movement:/);
  assert.match(res.prompt, /\[COMPOSITION\].*Blocking:.*foreground:.*background:/);
  assert.match(res.prompt, /\[CAST\].*Subject:.*Mira/);
  assert.match(res.prompt, /Eye-line stays on the action or off-screen target, never into the lens/);
  assert.match(res.prompt, /\[ACTION\].*0\.0s–\d+\.\ds:.*\d+\.\ds–4\.0s:/);
  assert.match(res.prompt, /\[ENVIRONMENT\].*rain-slicked neon city street/);
  assert.match(res.prompt, /\[LIGHTING\].*Exposure stays locked/);
  assert.match(res.prompt, /\[NEGATIVE\].*camera stare/);
  // Exactly one lens and one Camera movement section
  assert.equal((res.prompt.match(/\b\d{2,3}mm lens\b/g) || []).length, 1);
  assert.equal((res.prompt.match(/\[CAMERA\]/g) || []).length, 1);
  assert.equal(res.metadata.duration, 4);

  // RefMod mode uses canonical subject slots and wardrobe/identity lock
  const ref = composer.composeShot({
    compositionId: 'over_shoulder_compressed',
    style: 'cinematic_live_action',
    mode: 'refmod',
    action: 'Mira leans in and says she found the key as Taro listens from across the table',
    subjects: [
      { name: 'Mira', description: 'short black bob and mustard-yellow raincoat' },
      { name: 'Taro', description: 'tall man in a charcoal coat' },
    ],
    duration: 5,
    scene: { location: 'a warm dim cafe booth at night', practical: 'hanging tungsten pendant light' },
    lighting: 'soft tungsten key from the pendant, cool rim from the window',
  });
  assert.equal(ref.ok, true);
  assert.match(ref.prompt, /Subject 1 \(Mira\)/);
  assert.match(ref.prompt, /Subject 2 \(Taro\)/);
  assert.match(ref.prompt, /Use the selected RefMod identity and wardrobe exactly; never alter facial identity/);
  assert.match(ref.prompt, /cinematic live-action film still/);
});

test('composer enforces subject bounds and validates prompt structure, style conflicts and length', () => {
  const tooFew = composer.composeShot({
    compositionId: 'group_power_triangle',
    action: 'Mira stands alone in a room',
    subjects: [MIRA],
    duration: 2,
  });
  assert.equal(tooFew.ok, false);
  assert.match(tooFew.error, /needs at least 3 subject/);

  const tooMany = composer.composeShot({
    compositionId: 'profile_lead_room',
    action: 'Mira looks screen-right as a tram passes',
    subjects: [MIRA, 'Taro, tall man in a charcoal coat'],
    duration: 2,
  });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /supports at most 1 subject/);

  const unknown = composer.composeShot({ compositionId: 'no_such_shot', action: 'x', subjects: [MIRA] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown composition/);

  const base = composer.composeShot({
    compositionId: 'overhead_geometric',
    action: 'Mira crosses a wet intersection as neon reflects in the puddles',
    subjects: [MIRA],
    duration: 2,
    scene: { location: 'a neon intersection at night', timeOfDay: 'night', weather: 'steady rain', palette: 'cyan and magenta neon' },
  });
  assert.equal(base.ok, true);

  const multiLens = composer.validateCompositionPrompt(base.prompt.replace('35mm lens', '35mm lens and 85mm lens'), {
    compositionId: base.compositionId, metadata: base.metadata,
  });
  assert.equal(multiLens.ok, false);
  assert.ok(multiLens.errors.some((e) => /exactly one lens/.test(e)));

  const missing = composer.validateCompositionPrompt(base.prompt.replace(/\[COMPOSITION\][^\n]*\n/, ''), {
    compositionId: base.compositionId, metadata: base.metadata,
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => /Missing or empty \[COMPOSITION\]/.test(e)));

  const tooLong = composer.validateCompositionPrompt(base.prompt + '\n' + 'x'.repeat(4100), {
    compositionId: base.compositionId, metadata: base.metadata,
  });
  assert.equal(tooLong.ok, false);
  assert.ok(tooLong.errors.some((e) => /4000/.test(e)));

  const conflict = composer.composeShot({
    compositionId: 'foreground_frame_arch',
    style: 'preferred_anime',
    action: 'Mira waits photorealistic on the left third as rain falls',
    subjects: [MIRA],
    duration: 2,
  });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /Style conflict: "photorealistic"/);

  // Oversized optional inputs are capped and still produce a valid <=4000 char prompt
  const long = 'x'.repeat(900);
  const huge = composer.composeShot({
    compositionId: 'overhead_geometric',
    action: long,
    beats: [{ start: 0, end: 1, action: long }, { start: 1, end: 2, action: long }],
    subjects: Array.from({ length: 4 }, (_, i) => ({ name: `Person ${i + 1}`, description: long })),
    mode: 'text-render',
    duration: 2,
    cameraMovement: long,
    foreground: long,
    midground: long,
    background: long,
    description: long,
    lighting: long,
    scene: { location: long, timeOfDay: long, weather: long, props: long, practical: long, palette: long },
    avoid: Array.from({ length: 20 }, () => long),
  });
  assert.equal(huge.ok, true);
  assert.ok(huge.prompt.length <= 4000);
});

test('planSequence plans varied neighboring compositions while locking style and scene anchors', () => {
  const plan = composer.planSequence({
    style: 'preferred_anime',
    subjects: [MIRA],
    scene: {
      location: 'a rain-slicked neon city street at night',
      timeOfDay: 'night',
      weather: 'steady rain',
      palette: 'cool cyan and magenta neon with warm amber practicals',
    },
    shots: [
      { action: 'Mira waits under a cafe awning holding a paper parcel as rain streaks the window', duration: 2 },
      { action: 'Mira walks down a narrow symmetrical covered arcade lined with glowing shop signs', duration: 2 },
      { action: 'Mira stops in profile and looks screen-right as a tram light glides past', duration: 2 },
      { action: 'Mira crosses a wet intersection from above as neon reflections ripple under her umbrella', duration: 2 },
    ],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.count, 4);
  assert.ok(plan.shots.every((s) => s.ok && s.validation.ok));
  assert.ok(plan.shots.every((s) => s.prompt.includes('2D anime film still')));
  assert.ok(plan.shots.every((s) => s.prompt.includes('rain-slicked neon city street at night')));
  for (let i = 1; i < plan.shots.length; i += 1) {
    assert.notEqual(plan.shots[i].compositionId, plan.shots[i - 1].compositionId, `neighbors repeat at ${i}`);
  }
  assert.equal(plan.shots[1].compositionId, 'one_point_symmetry');
  assert.equal(plan.shots[2].compositionId, 'profile_lead_room');
  assert.equal(plan.shots[3].compositionId, 'overhead_geometric');

  // Group shot selects the 3+ character triangle when 3 subjects are present
  const group = composer.planSequence({
    subjects: ['Mira — lead', 'Taro — friend', 'Nia — sister'],
    scene: { location: 'a warm kitchen at night' },
    shots: [{ action: 'The three gather around the table to plan a risky trip', duration: 3 }],
  });
  assert.equal(group.ok, true);
  assert.equal(group.shots[0].compositionId, 'group_power_triangle');
  assert.match(group.shots[0].prompt, /Mira.*Taro.*Nia/);

  const empty = composer.planSequence({ shots: [] });
  assert.equal(empty.ok, false);
});

test('rememberTestedPrompt saves tested prompts into Prompt DB and growing memory rules with reinforcement', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-composer-mem-'));
  const dbFile = path.join(tmpDir, 'prompt-db.json');
  const rulesFile = path.join(tmpDir, 'memory', 'rules.json');
  const composed = composer.composeShot({
    compositionId: 'dutch_tension_close',
    action: 'Mira locks eyes on an off-screen target as the doorway creaks open',
    subjects: [MIRA],
    duration: 2,
    scene: { location: 'a narrow dim apartment hallway at night', practical: 'a single warm lamp behind her' },
    lighting: 'hard side key on the face, dark background',
  });
  assert.equal(composed.ok, true);

  const first = composer.rememberTestedPrompt({
    dbFilePath: dbFile,
    rulesFile,
    compositionId: composed.compositionId,
    title: 'Composition — Dutch Tension Close',
    originalDraft: composed.originalDraft,
    prompt: composed.prompt,
    notes: 'Rendered 2s 320p draft 4 steps, decode clean.',
    rating: 5,
    tags: composed.tags,
    metrics: { sha256: 'abc123'.padEnd(64, '0') },
  });
  assert.equal(first.ok, true);
  assert.ok(first.example && first.example.id.startsWith('ex-'));
  assert.equal(first.rule.id, 'rule_composition_dutch_tension_close');
  assert.equal(first.rule.verifiedCount, 1);
  assert.equal(first.rule.category, 'Framing');
  assert.match(first.rule.fix, /Reuse the tested dutch_tension_close prompt via zaude_compose_shot/);
  assert.doesNotMatch(first.rule.fix, /…$/);

  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  assert.equal(db.examples[0].title, 'Composition — Dutch Tension Close');
  assert.ok(db.examples[0].tags.includes('composition'));
  assert.ok(db.examples[0].tags.includes('dutch_tension_close'));

  // A second tested render reinforces the same rule and increments Prompt DB usage
  const second = composer.rememberTestedPrompt({
    dbFilePath: dbFile,
    rulesFile,
    compositionId: composed.compositionId,
    title: 'Composition — Dutch Tension Close',
    originalDraft: composed.originalDraft,
    prompt: composed.prompt,
    notes: 'Re-verified on second render.',
    rating: 5,
    tags: composed.tags,
    metrics: { sha256: 'def456'.padEnd(64, '0') },
  });
  assert.equal(second.ok, true);
  assert.equal(second.rule.verifiedCount, 2);
  assert.ok(second.rule.confidence > first.rule.confidence);
  const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8')).rules;
  assert.equal(rules.filter((r) => r.id === 'rule_composition_dutch_tension_close').length, 1);
  assert.equal(rules[0].verifiedCount, 2);

  // Remembered prompt is retrievable by Prompt Advancer relevance search
  const pa = require('../electron/prompt-advancer.cjs');
  const relevant = pa.findRelevantExamples(pa.loadPromptDb(dbFile), {
    draft: 'tense dutch tilt close-up of Mira in a hallway', mode: 'text-render', limit: 2,
  });
  assert.ok(relevant.some((e) => e.title === 'Composition — Dutch Tension Close'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Shot Composer is wired into preload, main IPC, UI panel and MCP tools', async () => {
  const preload = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.match(preload, /exposeInMainWorld\('zaudeComposition'/);
  assert.match(preload, /composition:compose|invoke\('composition:compose'/);
  const main = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  for (const channel of ['composition:list', 'composition:compose', 'composition:plan', 'composition:validate', 'composition:remember']) {
    assert.ok(main.includes(`ipcMain.handle('${channel}'`), `Missing IPC handler ${channel}`);
  }
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  for (const id of ['ai-shot-compose-btn', 'sc-panel', 'sc-action', 'sc-compose-btn', 'sc-plan-btn', 'sc-seq-results']) {
    assert.ok(html.includes(`id="${id}"`), `Missing UI element ${id}`);
  }
  assert.match(html, /src\/shot-composer-ui\.js/);
  const ui = fs.readFileSync(path.resolve('src/shot-composer-ui.js'), 'utf8');
  assert.match(ui, /zaudeComposition/);
  assert.match(ui, /api\.compose/);
  assert.match(ui, /api\.plan/);
  assert.match(ui, /api\.remember/);

  const init = await mcpServer.handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.match(init.result.instructions, /zaude_compose_shot/);
  const list = await mcpServer.handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes('zaude_list_compositions'));
  assert.ok(names.includes('zaude_compose_shot'));
  assert.ok(names.includes('zaude_plan_shot_sequence'));

  const compsRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'zaude_list_compositions', arguments: {} },
  });
  const comps = JSON.parse(compsRes.result.content[0].text);
  assert.equal(comps.ok, true);
  assert.equal(comps.count, 12);

  const composeRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0', id: 4, method: 'tools/call', params: {
      name: 'zaude_compose_shot',
      arguments: {
        compositionId: 'negative_space_isolation',
        style: 'ink_storybook',
        action: 'Mira stands alone in the lower-right third against a vast pale landscape as wind moves her coat',
        subjects: [MIRA],
        duration: 3,
        scene: { location: 'a vast pale salt flat under a glowing sky', timeOfDay: 'dawn', weather: 'wind-blown dust' },
      },
    },
  });
  const composed = JSON.parse(composeRes.result.content[0].text);
  assert.equal(composed.ok, true);
  assert.equal(composed.compositionId, 'negative_space_isolation');
  assert.equal(composed.validation.ok, true);

  const planRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0', id: 5, method: 'tools/call', params: {
      name: 'zaude_plan_shot_sequence',
      arguments: {
        subjects: [MIRA],
        scene: { location: 'a quiet rain-wet train platform at night', timeOfDay: 'night', weather: 'light rain' },
        shots: [
          { action: 'Mira walks down the symmetrical center of the platform under repeating lamps', duration: 2 },
          { action: 'Mira stops in profile and glances screen-right as a train light approaches', duration: 2 },
        ],
      },
    },
  });
  const plan = JSON.parse(planRes.result.content[0].text);
  assert.equal(plan.ok, true);
  assert.equal(plan.shots.length, 2);
  assert.notEqual(plan.shots[0].compositionId, plan.shots[1].compositionId);
});
