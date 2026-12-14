const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

async function renderLightingReference(definition, directory) {
  if (definition?.version !== 1 || !Array.isArray(definition.meshes) || !Array.isArray(definition.lights)) {
    return { ok: false, error: 'The set geometry or lighting setup is invalid.' };
  }
  const json = JSON.stringify(definition);
  if (Buffer.byteLength(json) > 12_000_000) return { ok: false, error: 'The set is too large for a lighting reference.' };

  let work;
  try {
    const script = await fs.readFile(path.join(__dirname, 'render-lighting-reference.py'));
    const hash = crypto.createHash('sha256').update(script).update(json).digest('hex').slice(0, 20);
    const name = `lighting_${hash}.png`;
    const output = path.join(directory, name);
    const recipe = path.join(directory, `lighting_${hash}.json`);
    await fs.mkdir(directory, { recursive: true });
    if (await fs.stat(output).catch(() => null)) return { ok: true, path: output, name, cached: true };

    work = await fs.mkdtemp(path.join(directory, '.lighting-work-'));
    const scriptPath = path.join(work, 'render.py');
    const dataPath = path.join(work, 'scene.json');
    const imagePath = path.join(work, 'reference.png');
    await Promise.all([fs.writeFile(scriptPath, script), fs.writeFile(dataPath, json)]);
    const local = path.join(os.homedir(), '.local', 'bin', 'blender');
    const blender = process.env.ZAUDE_BLENDER || (await fs.stat(local).catch(() => null) ? local : 'blender');
    await run(blender, [
      '--background', '--factory-startup', '--threads', '4', '--python-exit-code', '1',
      '--python', scriptPath, '--', dataPath, imagePath,
    ], { windowsHide: true, timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
    await fs.rename(dataPath, recipe);
    await fs.rename(imagePath, output);
    return { ok: true, path: output, name, cached: false };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ok: false, error: 'Blender or its render script is unavailable. Install Blender or set ZAUDE_BLENDER to its executable.' };
    }
    if (err.killed) return { ok: false, error: 'The Blender lighting reference timed out.' };
    return { ok: false, error: 'Blender could not render this lighting reference. Check the set geometry and camera.' };
  } finally {
    if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { renderLightingReference };
