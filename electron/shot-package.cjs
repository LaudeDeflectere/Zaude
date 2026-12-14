// Offline, human-operated shot handoff. No provider API calls or generation.
const fs = require('node:fs');
const path = require('node:path');

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function createShotPackage(story, { sceneId, shotId, providerPrompts = {}, includeProvenance = false, startFrame = null, endFrame = null, references = [] } = {}) {
  if (!story || typeof story !== 'object' || !Array.isArray(story.scenes)) throw new TypeError('Expected a Detailed Story with scenes');
  const scenes = story.scenes.filter(s => s.id === sceneId);
  if (scenes.length !== 1) throw new Error('Scene ID must identify exactly one scene');
  const scene = scenes[0];
  const shots = (scene.shots || []).filter(s => s.id === shotId);
  if (shots.length !== 1) throw new Error('Shot ID must identify exactly one shot');
  const shot = shots[0];
  if (!providerPrompts || typeof providerPrompts !== 'object' || Array.isArray(providerPrompts) || Object.values(providerPrompts).some(p => typeof p !== 'string')) throw new TypeError('Provider prompts must be text');
  const location = (story.locations || []).find(l => l.id === scene.locationId) || null;
  const visible = Array.isArray(shot.visibleCharacters) ? shot.visibleCharacters : [];
  const cast = (story.cast || []).filter(c => visible.includes(c.id));
  const parts = [story.styleAnchor, location && location.name, ...cast.map(c => [c.name, c.visualDescription, c.wardrobe].filter(Boolean).join(': ')), shot.summary, shot.framing, shot.cameraAngle, shot.cameraMovement, shot.action, ...(Array.isArray(shot.mustShow) ? shot.mustShow : [])].filter(v => typeof v === 'string' && v);
  const frame = asset => {
    if (asset == null) return { status: 'missing', approval: 'unknown', asset: null };
    if (!asset || typeof asset !== 'object' || Array.isArray(asset) || typeof asset.path !== 'string' || !asset.path.trim()) throw new TypeError('Asset must have a path');
    if (path.isAbsolute(asset.path) || path.win32.isAbsolute(asset.path) || asset.path.split(/[\\/]/).includes('..')) throw new TypeError('Invalid asset path');
    const approval = asset.approval ?? 'unknown';
    if (!['unknown', 'pending', 'approved', 'rejected'].includes(approval)) throw new TypeError('Invalid asset approval');
    return { status: 'provided', approval, verification: 'not_checked', asset };
  };
  if (!Array.isArray(references)) throw new TypeError('References must be an array');
  const refs = references.map(frame);
  if (refs.some(ref => ref.status !== 'provided')) throw new TypeError('References must be assets');
  const contextShot = key => {
    const id = shot[key];
    if (typeof id !== 'string' || !id || id === shotId) return null;
    const matches = (scene.shots || []).filter(candidate => candidate.id === id);
    return matches.length === 1 ? matches[0] : null;
  };
  const { shots: _shots, ...sceneMetadata } = scene;
  const generic = parts.join('\n');
  const flow = ['Visual direction:', generic].filter(Boolean).join('\n');
  const minimax = ['Subject and action:', shot.action || shot.summary, 'Camera and visual details:', ...parts].filter(v => typeof v === 'string' && v).join('\n');
  const source = { sceneId, shotId, storyId: story.id ?? null };
  return clone({ schema: 'zaude-shot-package/v1', source, ...(includeProvenance === true ? { provenance: { story } } : {}), scene: sceneMetadata, shot, location, cast, context: { previous: contextShot('previousShotId'), next: contextShot('nextShotId') }, durationSec: typeof shot.durationSec === 'number' && Number.isFinite(shot.durationSec) && shot.durationSec > 0 ? shot.durationSec : null, frames: { start: frame(startFrame), end: frame(endFrame) }, references: { status: refs.length ? 'provided' : 'missing', items: refs }, prompts: { generic, flow, minimax, ...providerPrompts } });
}

function exportShotPackage(pkg, { destination, assetRoot, assets = [] } = {}) {
  if (!pkg || pkg.schema !== 'zaude-shot-package/v1') throw new TypeError('Expected a shot package');
  if (typeof destination !== 'string' || !path.isAbsolute(destination)) throw new TypeError('Destination must be an absolute path');
  if (!Array.isArray(assets)) throw new TypeError('Assets must be an array');
  const root = assets.length ? fs.realpathSync(assetRoot) : null;
  // Preflight everything before creating output. Only explicit, regular files under assetRoot.
  const prepared = assets.map((asset, index) => {
    if (!asset || typeof asset.path !== 'string' || path.isAbsolute(asset.path) || path.win32.isAbsolute(asset.path) || asset.path.split(/[\\/]/).includes('..')) throw new Error('Invalid asset path');
    const source = fs.realpathSync(path.resolve(root, asset.path));
    const relative = path.relative(root, source);
    if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('Asset escapes root');
    if (!fs.statSync(source).isFile()) throw new Error('Asset must be a regular file');
    const ext = path.extname(source).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
    return { source, file: `assets/${String(index + 1).padStart(3, '0')}${safeExt}`, originalPath: asset.path, ...(asset.role !== undefined ? { role: asset.role } : {}) };
  });
  fs.mkdirSync(destination); // Exclusive: never merge or overwrite a previous handoff.
  try {
    if (prepared.length) fs.mkdirSync(path.join(destination, 'assets'));
    for (const asset of prepared) fs.copyFileSync(asset.source, path.join(destination, asset.file), fs.constants.COPYFILE_EXCL);
    const promptFiles = {};
    const prompts = Object.entries(pkg.prompts);
    if (prompts.length) fs.mkdirSync(path.join(destination, 'prompts'));
    prompts.forEach(([name, text], i) => {
      const file = `prompts/${String(i + 1).padStart(3, '0')}.txt`;
      fs.writeFileSync(path.join(destination, file), text, { flag: 'wx' });
      Object.defineProperty(promptFiles, name, { value: file, enumerable: true });
    });
    const manifest = { ...pkg, assets: prepared.map(({ source, ...metadata }) => metadata), promptFiles };
    fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    return manifest;
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}
module.exports = { createShotPackage, exportShotPackage };
