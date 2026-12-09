import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const storyArchitect = require('../electron/story-architect.cjs');
const mcpServer = require('../electron/mcp-server.cjs');

function makeIsekaiParodyStory() {
  return {
    title: 'Reincarnated as a Level-1 Middle Manager in Another World',
    premise: 'An exhausted office worker leaves his fluorescent workplace into a dark rainy night, gets grazed by a tiny delivery moped instead of Truck-kun, and argues KPIs with an overly dramatic fantasy Goddess.',
    styleAnchor: '2010s sharp cel-shaded comedy anime, expressive faces, clean linework, rich color-scripted lighting.',
    resolution: 640,
    fps: 24,
    aspect: '16:9',
    cast: [
      {
        id: 'kenji',
        name: 'Kenji',
        refmod: 'kenji_office_v1.safetensors',
        visualDescription: '29-year-old tired Japanese salaryman with dark bags under his eyes, messy black hair',
        wardrobe: 'rumpled white dress shirt, loosened navy tie, charcoal slacks',
      },
      {
        id: 'goddess',
        name: 'Seraphina',
        refmod: 'seraphina_goddess_v1.safetensors',
        visualDescription: 'dramatic blonde fantasy goddess with glowing blue eyes and theatrical hand gestures',
        wardrobe: 'flowing white-and-gold celestial robes',
      },
    ],
    locations: [
      {
        id: 'loc_office',
        name: 'Cubicle Workplace (Floor 14)',
        interiorOrExterior: 'interior',
        timeOfDay: 'night',
        lightingPreset: 'office_night_fluorescent',
        ambientSoundscape: 'Low office AC hum, distant keyboard clatter, fluorescent tube buzz.',
        locationRefmod: 'loc_office_night_visual',
      },
      {
        id: 'loc_street',
        name: 'Rainy Crosswalk Outside Office',
        interiorOrExterior: 'exterior',
        timeOfDay: 'night',
        lightingPreset: 'night_rain',
        ambientSoundscape: 'Steady rain hitting wet asphalt, distant traffic hiss, moped horn.',
        locationRefmod: 'loc_street_night_rain_visual',
      },
      {
        id: 'loc_void',
        name: 'Heavenly Reincarnation Void',
        interiorOrExterior: 'interior',
        timeOfDay: 'timeless',
        lightingPreset: 'ethereal_void',
        ambientSoundscape: 'Soft heavenly choir shimmer and gentle wind chimes.',
        locationRefmod: 'loc_goddess_void_visual',
      },
    ],
    scenes: [
      {
        id: 'scene_1_office',
        title: 'Late-Night Workplace Overtime',
        locationId: 'loc_office',
        shots: [
          {
            id: 's1_sh1',
            summary: 'Kenji alone at his late-night office desk',
            visibleCharacters: ['kenji'],
            speakingCharacters: ['kenji'],
            framing: 'wide_establishing',
            cameraAngle: 'eye-level wide across cubicle row',
            cameraMovement: 'slow push-in',
            mustShow: ['Kenji at glowing monitor', 'empty dark office cubicles', 'night window'],
            entryState: 'slouched_at_desk',
            exitState: 'standing_with_briefcase',
            action: 'Kenji stares dead-eyed at a spreadsheet under flickering office lights, slams his laptop shut, and stands up clutching his briefcase.',
            dialogue: [{ speaker: 'kenji', line: 'Three hundred slides. I need coffee.', delivery: 'deadpan exhausted' }],
            durationSec: 5,
          },
        ],
      },
      {
        id: 'scene_2_street',
        title: 'Dark Rainy Crosswalk',
        locationId: 'loc_street',
        shots: [
          {
            id: 's2_sh1',
            summary: 'Kenji steps into dark rainy street as bright headlights rush in',
            visibleCharacters: ['kenji'],
            speakingCharacters: [],
            framing: 'wide_establishing',
            cameraAngle: 'low 3/4 wide across wet crosswalk',
            cameraMovement: 'quick whip-pan toward headlights',
            mustShow: ['Kenji in rain', 'wet asphalt reflections', 'approaching headlights'],
            entryState: 'walking_with_briefcase',
            exitState: 'frozen_in_headlights',
            action: 'Kenji steps off the curb under heavy dark rain, squinting as blinding scooter headlights barrel across the wet crosswalk.',
            dialogue: [],
            durationSec: 4,
          },
        ],
      },
      {
        id: 'scene_3_void',
        title: 'The Goddess Reincarnation Pitch',
        locationId: 'loc_void',
        shots: [
          {
            id: 's3_sh1',
            summary: 'Kenji and Seraphina face off in the blinding white void',
            visibleCharacters: ['kenji', 'goddess'],
            speakingCharacters: ['goddess'],
            framing: 'medium_wide',
            cameraAngle: 'eye-level balanced medium-wide two-shot',
            cameraMovement: 'gentle floating drift',
            mustShow: ['Kenji blinking in confusion', 'Seraphina gesturing grandly', 'ethereal white void'],
            entryState: 'standing_dazed_left_goddess_right',
            exitState: 'kenji_crossing_arms',
            action: 'Seraphina spreads her arms dramatically in front of Kenji while Kenji blinks dryly and crosses his arms.',
            dialogue: [{ speaker: 'goddess', line: 'Brave hero, you have been chosen!', delivery: 'overly theatrical' }],
            durationSec: 5,
          },
          {
            id: 's3_sh2',
            summary: 'Solo reaction close-up on Seraphina looking offended',
            visibleCharacters: ['goddess'],
            speakingCharacters: ['goddess'],
            framing: 'close_up',
            cameraAngle: 'tight eye-level reaction close-up',
            cameraMovement: 'static with subtle micro-zoom',
            mustShow: ['Seraphina shocked face'],
            entryState: 'dramatic_pose',
            exitState: 'pouting_indignant',
            action: 'Seraphina freezes mid-pose, her confident smile cracking into offended disbelief.',
            dialogue: [{ speaker: 'goddess', line: 'Wait, you want dental insurance?!', delivery: 'indignant squeak' }],
            durationSec: 4,
          },
        ],
      },
    ],
  };
}

test('story-architect compiles isekai parody with locked lighting and strict per-shot RefMod omission', () => {
  const q = storyArchitect.getContinuityQuestionnaire({ availableRefmods: ['kenji_office_v1.safetensors'] });
  assert.equal(q.ok, true);
  assert.ok(q.questions.length >= 6);
  assert.ok(q.lightingPresets.some((p) => p.id === 'night_rain'));
  assert.ok(q.lightingPresets.some((p) => p.id === 'office_night_fluorescent'));

  const story = makeIsekaiParodyStory();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-story-test-'));
  const compiled = storyArchitect.compileDetailedStory(story, { storiesDir: tmpDir });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.validation?.errors));
  assert.equal(compiled.validation.score, 10);
  assert.equal(compiled.shots.length, 4);
  assert.ok(compiled.outputPath && fs.existsSync(compiled.outputPath));
  assert.ok(compiled.storyJsonPath && fs.existsSync(compiled.storyJsonPath));
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // Verify strict per-shot RefMod omission in compiled manifest AND in round-tripped script-parser output!
  const parsed = compiled.parsedScript;
  assert.equal(parsed.ok, true);
  assert.equal(parsed.shots.length, 4);

  // Shot 1 (Office solo Kenji): ONLY Kenji RefMod, Seraphina strictly omitted!
  assert.deepEqual(parsed.shots[0].refmods.map((r) => r.name), ['Kenji']);
  assert.equal(compiled.shots[0].omittedRefmods.map((r) => r.name).includes('Seraphina'), true);
  assert.match(parsed.shots[0].prompt, /fluorescent/i);
  assert.equal(parsed.shots[0].roomAcoustics, 'hallway_stairs');

  // Shot 2 (Dark rainy street solo Kenji): dark night rain lighting, ONLY Kenji RefMod!
  assert.deepEqual(parsed.shots[1].refmods.map((r) => r.name), ['Kenji']);
  assert.match(parsed.shots[1].prompt, /Dark overcast night exterior under steady rain/i);
  assert.equal(parsed.shots[1].roomAcoustics, 'outdoor_night');

  // Shot 3 (Void two-shot): BOTH Kenji & Seraphina RefMods loaded!
  assert.deepEqual(parsed.shots[2].refmods.map((r) => r.name), ['Kenji', 'Seraphina']);

  // Shot 4 (Void solo Goddess close-up): ONLY Seraphina RefMod loaded, Kenji omitted, renumbered to <Subject 1>!
  assert.deepEqual(parsed.shots[3].refmods.map((r) => r.name), ['Seraphina']);
  assert.equal(compiled.shots[3].omittedRefmods.map((r) => r.name).includes('Kenji'), true);
  assert.match(parsed.shots[3].prompt, /<Subject 1>/);
  assert.doesNotMatch(parsed.shots[3].prompt, /<Subject 2>/);
});

test('story-architect catches RefMod leakage, lighting contradictions, tight framing, and dialogue headroom bugs', () => {
  const broken = makeIsekaiParodyStory();
  // Inject 4 deliberate continuity bugs:
  // 1. RefMod leakage: mention Seraphina visually in Shot 1 where only Kenji is visible
  broken.scenes[0].shots[0].action += ' Seraphina watches from behind the copier.';
  // 2. Lighting contradiction: bright sunlight inside a night_rain scene
  broken.scenes[1].shots[0].action += ' Bright sunlight gleams off the puddle.';
  // 3. Framing too tight: close_up for a 2-character shot with full environment in mustShow
  broken.scenes[2].shots[0].framing = 'close_up';
  // 4. Dialogue headroom too short: 16 words in a 3s shot
  broken.scenes[2].shots[1].durationSec = 3;
  broken.scenes[2].shots[1].dialogue = [{
    speaker: 'goddess',
    line: 'Wait a second you actually want dental insurance and paid overtime before fighting the demon lord?!',
  }];

  const val = storyArchitect.validateDetailedStory(broken);
  assert.equal(val.ok, false);
  const codes = val.errors.map((e) => e.code);
  assert.ok(codes.includes('REFMOD_LEAKAGE'), `expected REFMOD_LEAKAGE, got ${codes}`);
  assert.ok(codes.includes('LIGHTING_CONTRADICTION'), `expected LIGHTING_CONTRADICTION, got ${codes}`);
  assert.ok(codes.includes('FRAMING_TOO_TIGHT'), `expected FRAMING_TOO_TIGHT, got ${codes}`);
  assert.ok(codes.includes('DIALOGUE_HEADROOM_TOO_SHORT'), `expected DIALOGUE_HEADROOM_TOO_SHORT, got ${codes}`);
});

test('mcp-server exposes zaude_story_questions, zaude_validate_story, zaude_compile_story, and zaude_queue_story', async () => {
  const listRes = await mcpServer.handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = listRes.result.tools.map((t) => t.name);
  assert.ok(names.includes('zaude_story_questions'));
  assert.ok(names.includes('zaude_validate_story'));
  assert.ok(names.includes('zaude_compile_story'));
  assert.ok(names.includes('zaude_queue_story'));

  const qRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'zaude_story_questions', arguments: {} },
  });
  const qPayload = JSON.parse(qRes.result.content[0].text);
  assert.equal(qPayload.ok, true);
  assert.ok(Array.isArray(qPayload.questions));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-mcp-story-'));
  const outMd = path.join(tmpDir, 'isekai_test.md');
  const cRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'zaude_compile_story', arguments: { story: makeIsekaiParodyStory(), outputPath: outMd } },
  });
  const cText = cRes.result.content[0].text;
  const cPayload = JSON.parse(cText);
  assert.equal(cPayload.ok, true);
  assert.equal(cPayload.shotCount, 4);
  assert.equal(cPayload.shots.length, 4);
  assert.equal(cPayload.markdown, undefined, 'default compile output should be compact without full markdown');
  assert.ok(cText.length < 4000, `expected compact response < 4KB, got ${cText.length}`);
  assert.equal(fs.existsSync(outMd), true);
  const savedJsonPath = outMd.replace(/\.md$/, '.story.json');
  assert.equal(fs.existsSync(savedJsonPath), true);

  // Verify storyPath works for both zaude_validate_story and zaude_compile_story
  const vPathRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'zaude_validate_story', arguments: { storyPath: savedJsonPath } },
  });
  const vPathPayload = JSON.parse(vPathRes.result.content[0].text);
  assert.equal(vPathPayload.ok, true);
  assert.equal(vPathPayload.shotCount, 4);

  const cPathRes = await mcpServer.handleRpcMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'zaude_compile_story', arguments: { storyPath: savedJsonPath, outputPath: outMd, includeFull: true } },
  });
  const cPathPayload = JSON.parse(cPathRes.result.content[0].text);
  assert.equal(cPathPayload.ok, true);
  assert.ok(typeof cPathPayload.markdown === 'string' && cPathPayload.markdown.length > 200);
  assert.ok(names.includes('zaude_launch_app'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
