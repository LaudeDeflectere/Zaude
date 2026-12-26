// A recipe is everything a shot was made from: the ComfyUI graph with its prompt, and the pictures and voices it uses.
// With it Zaude can make the shot again, changed in words, seed or length, without knowing the tools that made it first.
//   <project>/recipes/NAME.json = { graph, inputs: { "name in the graph": "refs/file.png" }, frames, grade }
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const comfyLive = require('./comfy-live.cjs');

const FPS = 24;
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const nodes = (graph, type) => Object.values(graph).filter((n) => n && type.test(n.class_type));
const writers = (graph) => nodes(graph, /^MiniMaxH3Easy_/).filter((n) => typeof n.inputs.prompt === 'string');

function read(file) {
  const recipe = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!recipe.graph || !writers(recipe.graph).length) throw new Error('This recipe has no prompt.');
  return recipe;
}

// H3 makes 5, 22, 39 … pictures: 17 more each time.
const framesFor = (seconds) => Math.min(14, Math.max(1, Math.round((seconds * FPS - 5) / 17))) * 17 + 5;

// What can be changed: the words, how they change (find/replace), the seed, the length.
function change(recipe, { prompt, replace = [], seed, seconds } = {}, stem = 'shot') {
  const graph = structuredClone(recipe.graph);
  const frames = seconds ? framesFor(seconds) : recipe.frames;
  let words = prompt || writers(graph)[0].inputs.prompt;
  for (const { from, to } of replace) {
    if (!from || !words.includes(from)) throw new Error(`These words are not in the prompt: "${String(from).slice(0, 80)}"`);
    words = words.replace(from, () => to || '');
  }
  const pictures = Object.keys(writers(graph)[0].inputs).filter((k) => /^media_\d+$/.test(k)).length;
  for (const m of words.matchAll(/<(?:image|audio) (\d+)>/g)) if (Number(m[1]) > pictures) throw new Error(`${m[0]} does not exist: this shot has ${pictures} pictures and voices.`);
  for (const n of writers(graph)) { n.inputs.prompt = words; n.inputs.seconds = Math.round((frames / FPS) * 1e4) / 1e4; }
  const number = Number.isFinite(Number(seed)) && seed !== undefined && seed !== null ? Number(seed) : Math.floor(Math.random() * 1e9);
  nodes(graph, /^RandomNoise$/).forEach((n, i) => { n.inputs.noise_seed = number + i; });
  for (const n of Object.values(graph)) if (n.inputs && typeof n.inputs.filename_prefix === 'string') n.inputs.filename_prefix = n.class_type === 'SaveVideo' ? `Zaude/${stem}${/_clean$/.test(n.inputs.filename_prefix) ? '_clean' : '_first'}` : stem;
  return { graph, words, frames, seed: number };
}

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav' };
async function upload(base, file, name) {
  const form = new FormData();
  form.append('image', new Blob([fs.readFileSync(file)], { type: TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' }), name);
  form.append('overwrite', 'true');
  const res = await fetch(`${base}/upload/image`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`The picture ${name} could not be sent (${res.status}).`);
  return (await res.json()).name;
}

// Makes the shot. Same shape as the other render jobs: { promise, cancel }
function run({ recipeFile, changes = {}, outDir, name = 'shot', onEvent = () => {}, baseUrl = comfyLive.comfyBaseUrl() }) {
  let cancelled = false; let promptId = null; let watcher = null;
  const promise = (async () => {
    try {
      const recipe = read(recipeFile); const home = path.dirname(recipeFile);
      const stem = `${String(name).replace(/[^\w-]+/g, '_').slice(0, 40)}_${Date.now().toString(36)}`;
      const { graph, words, frames, seed } = change(recipe, changes, stem);
      onEvent({ type: 'progress', label: 'Sending the pictures…' });
      for (const [as, file] of Object.entries(recipe.inputs || {})) {
        const full = path.resolve(home, file);
        if (!fs.existsSync(full)) throw new Error(`A picture of this shot is missing: ${path.basename(file)}`);
        const got = await upload(baseUrl, full, as);
        for (const n of nodes(graph, /^Load(Image|Audio)$/)) for (const key of ['image', 'audio']) if (n.inputs[key] === as) n.inputs[key] = got;
      }
      await comfyLive.useInstalledTextModel(graph, baseUrl);
      if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
      const clientId = `zaude-${stem}`;
      watcher = comfyLive.watchComfyJob({ baseUrl, clientId, onStep: (s = {}) => { const done = Number(s.step) || 0; const all = Number(s.totalSteps) || 0; onEvent({ type: 'progress', label: all ? `Drawing the shot, step ${done} of ${all}` : 'Drawing the shot…', ...(all ? { progress: Math.min(0.95, done / all) } : {}) }); } });
      const sent = await fetch(`${baseUrl}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId }) });
      const answer = await sent.json();
      if (!sent.ok || !answer.prompt_id) throw new Error(`ComfyUI did not take the shot: ${JSON.stringify(answer.node_errors || answer.error || answer).slice(0, 300)}`);
      promptId = answer.prompt_id; watcher.setPromptId(promptId);
      let done = null; let lost = 0;
      while (!done && !cancelled) {
        await pause(2000);
        try { done = (await (await fetch(`${baseUrl}/history/${promptId}`)).json())[promptId] || null; lost = 0; } catch (e) { lost += 1; if (lost > 30) throw new Error(`The connection to the graphics computer was lost: ${e.message}`); }
      }
      if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
      if (done.status && done.status.status_str !== 'success') {
        const bad = (done.status.messages || []).map((m) => m[1] && m[1].exception_message).find(Boolean);
        throw new Error(bad || 'ComfyUI could not finish the shot.');
      }
      const files = Object.values(done.outputs || {}).flatMap((o) => ['images', 'video', 'gifs'].flatMap((k) => o[k] || [])).filter((f) => /\.mp4$/i.test(f.filename));
      const file = files.find((f) => f.filename.includes('_clean')) || files[0];
      if (!file) throw new Error('ComfyUI gave no video back.');
      const bytes = Buffer.from(await (await fetch(`${baseUrl}/view?${new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' })}`)).arrayBuffer());
      fs.mkdirSync(outDir, { recursive: true });
      const target = path.join(outDir, `${stem}.mp4`);
      if (recipe.grade) { // the same colours as the other shots of the scene
        const raw = `${target}.raw.mp4`; fs.writeFileSync(raw, bytes);
        const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vf', recipe.grade, '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'copy', target], { windowsHide: true, timeout: 120000 });
        fs.unlinkSync(raw); if (r.status !== 0) fs.writeFileSync(target, bytes);
      } else fs.writeFileSync(target, bytes);
      const latent = nodes(graph, /^MiniMaxH3EasySaveLatent/).length ? `${stem}_00001.h3latent.safetensors` : null;
      fs.writeFileSync(target.replace(/\.mp4$/, '.json'), JSON.stringify({ ...(latent ? { saved_latent: latent } : {}), prompt: words, seed, seconds: frames / FPS, fps: FPS, grade: recipe.grade || '' }, null, 1));
      // the changed shot has a recipe of its own, so the next change starts from here
      const next = path.join(home, `${stem}.json`);
      const keep = structuredClone(recipe); for (const n of writers(keep.graph)) { n.inputs.prompt = words; n.inputs.seconds = frames / FPS; }
      nodes(keep.graph, /^RandomNoise$/).forEach((n, i) => { n.inputs.noise_seed = seed + i; });
      fs.writeFileSync(next, JSON.stringify({ ...keep, frames }));
      return { ok: true, path: target, recipe: next, seconds: frames / FPS, seed };
    } catch (e) { return cancelled ? { ok: false, cancelled: true, error: 'Cancelled' } : { ok: false, error: e.message || String(e) }; } finally { if (watcher) watcher.close(); }
  })();
  return { promise, cancel() { cancelled = true; if (promptId) comfyLive.cancelComfyPrompt({ baseUrl, promptId }).catch(() => {}); } };
}

module.exports = { upload, read, change, framesFor, run, promptOf: (file) => writers(read(file).graph)[0].inputs.prompt };
