const path = require('node:path');
const {execFile} = require('node:child_process');

const {readFile} = require('node:fs/promises');
const {homedir} = require('node:os');
const {isDeepStrictEqual} = require('node:util');

async function recommend(payload, lab = process.env.ZAUDE_LAB || path.join(homedir(),'Videos/Zaude/ResolutionLab')) {
  let locked;
  try { locked = JSON.parse(await readFile(path.join(lab,'profile.json'),'utf8')); }
  catch { throw Error('Cannot read the locked profile.json.'); }
  if (!isDeepStrictEqual(locked,payload.profile)) throw Error('Configuration differs from the locked profile.json.');
  const root = path.resolve(__dirname, '../..');
  return new Promise((resolve, reject) => {
    const child = execFile('python3', ['adaptive/recommend.py'], {
      cwd:root, timeout:60000, maxBuffer:4*1024*1024, env:{...process.env, ZAUDE_LAB:lab, CUDA_VISIBLE_DEVICES:''},
    }, (error, stdout) => {
      if (error) return reject(new Error('Calibration service failed or timed out.'));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error('Invalid calibration response.')); }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(payload));
  });
}

function describe(shot, cast) {
  const {frames, identity, motion, visibility, importance, storyboard} = shot;
  const subjects = shot.visibleCharacters.map(id => cast.find(c => String(c.id) === String(id)));
  return {frames, identity, motion, visibility, importance, storyboard,
    camera:shot.cameraMovement || shot.camera, characters:subjects.length,
    reference:shot.reference || (subjects.length === 1 ? subjects[0]?.reference : undefined)};
}

async function predictStory(story, parsed, predict = recommend) {
  const profile = story.adaptiveResolution.profile;
  const keys = ['model','checkpoint','style','lora','steps','fps','seconds','aspect','refmod'];
  if (!profile || keys.some(k => profile[k] == null || profile[k] === '')) return [];
  const source = story.scenes.flatMap(scene => scene.shots);
  const predictions = [];
  const indices = [];
  const shots = [];
  for (const [i, shot] of parsed.entries()) {
    const input = describe(source[i],story.cast);
    const settings = {steps:shot.steps, fps:shot.fps, aspect:shot.aspect, seconds:shot.seconds};
    // Existing bench profiles are for generation, not latent continuation.
    const mismatch = Object.keys(settings).find(k => settings[k] !== profile[k])
      || (profile.style !== (story.styleId || story.styleAnchor) && 'style')
      || ((shot.refmods.length !== 1 || shot.refmods[0].file.replaceAll('\\','/') !== String(profile.refmod).replaceAll('\\','/')) && 'refmod')
      || ((profile.mode || 'generate') !== shot.refmodMode && 'mode')
      || ((shot.backgroundImage || shot.backgroundRefmod) && 'background conditioning')
      || ((shot.refmods[0].identityStrength !== (profile.identityStrength ?? 1)
        || shot.refmods[0].voiceStrength !== (profile.voiceStrength ?? 0)) && 'RefMod strength');
    if (mismatch || shot.mode !== 'refmod') {
      predictions[i] = {reason:`Calibration mismatch: ${mismatch || 'mode'}.`};
    } else if ([input.storyboard,input.reference].some(p => p != null && (typeof p !== 'string' || !path.isAbsolute(p)))) {
      predictions[i] = {reason:'Supply absolute storyboard and reference image paths.'};
    } else {
      indices.push(i);
      shots.push(input);
    }
  }
  if (shots.length) {
    try {
      const result = await predict({profile,shots});
      if (!Array.isArray(result?.shots) || result.shots.length !== shots.length) throw Error('Calibration returned incomplete results.');
      indices.forEach((i,j) => { predictions[i] = result.shots[j]; });
    } catch (error) {
      for (const i of indices) predictions[i] = {reason:error.message};
    }
  }
  return predictions;
}
module.exports = {predictStory, recommend};
