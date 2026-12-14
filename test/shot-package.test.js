import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createShotPackage, exportShotPackage } = require('../electron/shot-package.cjs');

test('packages real anime story without losing source fields or claiming approval', () => {
  const realStoryUrl = new URL('../outputs/stories/level_1_middle_manager_in_another_world_30s_anime_opening.story.json', import.meta.url);
  const story = fs.existsSync(realStoryUrl)
    ? JSON.parse(fs.readFileSync(realStoryUrl, 'utf8'))
    : {
        id: 'level_1_middle_manager_in_another_world_30s_anime_opening',
        title: 'Level 1 Middle Manager in Another World',
        cast: [{ id: 'goddess', name: 'Goddess Aurelia', appearance: 'Radiant golden-haired goddess in flowing white-and-gold robes' }],
        locations: [{ id: 'sky_citadel', name: 'Sky Citadel', description: 'Floating marble sanctuary above sunlit clouds' }],
        scenes: [{
          id: 'op_scene_1_goddess_title',
          locationId: 'sky_citadel',
          shots: [{
            id: 'op_01',
            durationSec: 5,
            visibleCharacters: ['goddess'],
            camera: 'Slow upward crane reveal',
            action: 'Goddess Aurelia hovers above the marble courtyard as golden petals drift past.',
          }],
        }],
      };
  const result = createShotPackage(story, { sceneId: 'op_scene_1_goddess_title', shotId: 'op_01' });
  assert.equal(Object.hasOwn(result.source, 'story'), false);
  assert.equal(Object.hasOwn(result.scene, 'shots'), false);
  assert.equal(result.durationSec, 5);
  assert.equal(result.frames.start.status, 'missing');
  assert.equal(result.frames.end.approval, 'unknown');
  assert.equal(result.references.status, 'missing');
  assert.match(result.prompts.flow, /Goddess Aurelia/);
  assert.match(result.prompts.minimax, /Goddess Aurelia/);
  assert.notEqual(result.prompts.flow, result.prompts.minimax);
  assert.equal(result.shot.id, 'op_01');
  assert.equal(result.location.id, 'sky_citadel');
  assert.deepEqual(result.cast.map(x => x.id), ['goddess']);
  assert.match(result.prompts.generic, /Goddess Aurelia/);
  assert.equal(Object.hasOwn(result, 'approved'), false);
});

test('context requires explicit valid links; provenance is opt-in', () => {
  const story = { id: 'story-1', scenes: [{ id: 's', shots: [{ id: 'before', action: 'Before' }, { id: 'x', previousShotId: 'before', nextShotId: 'missing' }, { id: 'after', action: 'After' }] }, { id: 'other', shots: [{ id: 'secret' }] }] };
  const result = createShotPackage(story, { sceneId: 's', shotId: 'x' });
  assert.equal(result.source.storyId, 'story-1');
  assert.equal(result.context.previous.id, 'before');
  assert.equal(result.context.next, null);
  assert.equal(result.durationSec, null);
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.deepEqual(createShotPackage(story, { sceneId: 's', shotId: 'x', includeProvenance: true }).provenance.story, story);
  delete story.scenes[0].shots[1].previousShotId;
  assert.equal(createShotPackage(story, { sceneId: 's', shotId: 'x' }).context.previous, null);
});

test('asset declarations preserve explicit approval and reject malformed input', () => {
  const story = { scenes: [{ id: 's', shots: [{ id: 'x' }] }] };
  const options = { sceneId: 's', shotId: 'x', startFrame: { path: 'start.png', approval: 'approved' }, references: [{ path: 'ref.png' }] };
  const pkg = createShotPackage(story, options);
  assert.equal(pkg.frames.start.approval, 'approved');
  assert.equal(pkg.frames.start.status, 'provided');
  assert.equal(pkg.references.items[0].approval, 'unknown');
  assert.throws(() => createShotPackage(story, { ...options, endFrame: { path: '' } }), /path/);
  assert.throws(() => createShotPackage(story, { ...options, references: [{ path: 'x', approval: 'maybe' }] }), /approval/);
});

test('export copies explicitly selected assets, retains prompts and never overwrites', () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'shot-package-'));
  try {
    fs.mkdirSync(path.join(root, 'assets')); fs.writeFileSync(path.join(root, 'assets', 'ref.png'), 'asset');
    const pkg = createShotPackage({ title: 'T', scenes: [{ id: 's', shots: [{ id: 'x', action: 'Act' }] }] }, { sceneId: 's', shotId: 'x', providerPrompts: { flow: 'Human edits this' } });
    const dir = path.join(root, 'export');
    const manifest = exportShotPackage(pkg, { destination: dir, assetRoot: root, assets: [{ path: 'assets/ref.png', role: 'reference' }] });
    assert.equal(fs.readFileSync(path.join(dir, manifest.assets[0].file), 'utf8'), 'asset');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'))).prompts.flow, 'Human edits this');
    assert.throws(() => exportShotPackage(pkg, { destination: dir, assetRoot: root }), /exist/i);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('export rejects traversal and symlink escapes without creating output', () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'shot-package-'));
  try {
    fs.mkdirSync(path.join(root, 'allowed')); fs.writeFileSync(path.join(root, 'secret'), 'secret');
    fs.symlinkSync(path.join(root, 'secret'), path.join(root, 'allowed', 'link'));
    const pkg = createShotPackage({ scenes: [{ id: 's', shots: [{ id: 'x' }] }] }, { sceneId: 's', shotId: 'x' });
    for (const bad of ['../secret', 'link']) {
      const dest = path.join(root, 'out');
      assert.throws(() => exportShotPackage(pkg, { destination: dest, assetRoot: path.join(root, 'allowed'), assets: [{ path: bad }] }));
      assert.equal(fs.existsSync(dest), false);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
