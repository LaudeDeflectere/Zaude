// Tools of the Claude circle that work on whole shots: look, read the prompt, make again, cut, lines.
import * as T from './timeline.js';
import * as D from './dub.js';

const r2 = (n) => Math.round(n * 100) / 100;
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const isShot = (c) => c.kind === 'video' && c.path && !c.generating;
const bad = (error) => ({ ok: false, error });

// A shot by id, by name ("0205") or by the second it is shown at.
export function findShot(clips, key) {
  if (key === undefined || key === null || key === '') return null;
  const s = String(key).trim(); const shots = clips.filter(isShot);
  return shots.find((c) => c.id === s) || shots.find((c) => c.name === s) || shots.find((c) => c.name.replace(/\s*[↻✨]+/g, '') === s) || (/^\d+(\.\d+)?$/.test(s) && !/^0\d/.test(s) ? shots.find((c) => Number(s) >= c.start && Number(s) < T.clipEnd(c)) : null) || null;
}

export function describeShots(clips, from = 0, to = Infinity) {
  const lines = D.linesOf(clips);
  return clips.filter((c) => isShot(c) && T.clipEnd(c) > from + 1e-6 && c.start < to - 1e-6).sort((a, b) => a.start - b.start).map((c) => ({
    id: c.id, name: c.name, at: clock(c.start), start: r2(c.start), seconds: r2(c.dur), canRedo: Boolean(c.recipe), ...(c.other ? { hasOldPicture: true } : {}), ...(c.upscaling ? { beingMade: true } : {}),
    lines: lines.filter((l) => l.clip.id === c.id).map(({ line }) => ({ id: line.id, who: line.speaker, text: line.text, inner: Boolean(line.inner), recordings: (line.takes || []).length })),
  }));
}

const started = new Map(); // job id -> shot, only shots the circle itself began
export const running = () => started.size;

async function make({ store, actions }, shot, changes, name) {
  const res = await window.zaudeAI.recipeRun({ recipe: shot.recipe, changes, name: name || shot.name.replace(/\s*[↻✨]+/g, ''), replaceClipId: shot.id });
  if (!res.ok) return res;
  started.set(res.id, { clipId: shot.id, name: shot.name, at: clock(shot.start) });
  actions.generationEvent({ type: 'start', id: res.id, replaceClipId: shot.id, queuePos: res.queuePos, progress: 0.02, label: `Making shot ${shot.name} again …` });
  return { ok: true, job: res.id, waitingBefore: Math.max(0, (res.queuePos || 1) - 1), note: 'It takes one to two minutes. Zaude tells you when it is ready.' };
}

// done(list) is called once when all shots that the circle began are ready.
export function watchShots(done) {
  let ready = [];
  window.addEventListener('zaude:shot-done', ({ detail }) => {
    const s = started.get(detail.id); if (!s) return; started.delete(detail.id);
    ready.push({ ...s, ok: detail.ok, error: detail.error }); if (!started.size) { const list = ready; ready = []; done(list); }
  });
}

const finishInput = (store, c) => { const { srcIn, dur } = D.lipVoices(store.get().clips, c); return { clipId: c.id, path: c.path, srcIn, dur, fileDur: Number(c.srcDur) || srcIn + dur, name: c.name, folder: store.get().projectFolder }; };
const TOOLS = {
  zaude_shots: async ({ store }, { from = 0, to }) => {
    const { clips } = store.get(); const list = describeShots(clips, Number(from) || 0, to === undefined ? (Number(from) || 0) + 60 : Number(to));
    return { ok: true, film: `${clock(T.projectEnd(clips))} long`, playhead: r2(store.get().playhead), count: list.length, shots: list.slice(0, 80), ...(list.length > 80 ? { more: 'Ask for a shorter part to see the rest.' } : {}) };
  },
  zaude_look: async ({ store }, { shot, time, pictures = 3 }) => {
    const { clips } = store.get(); const c = findShot(clips, shot ?? time ?? store.get().playhead); if (!c) return bad('There is no shot there.');
    const n = time !== undefined && shot === undefined ? 1 : Math.max(1, Math.min(6, Math.round(pictures))); const files = [];
    for (let i = 0; i < n; i += 1) {
      const t = n === 1 && time !== undefined ? Number(time) : c.start + (c.dur * (i + 0.5)) / n;
      const f = await window.zaudeAI.extractFrame({ filePath: c.path, timeSec: D.toSource(c, t), tag: 'circle' }); if (f.ok) files.push({ path: f.path, at: r2(t) });
    }
    return files.length ? { ok: true, shot: c.name, id: c.id, pictures: files } : bad('The pictures could not be read.');
  },
  zaude_shot_recipe: async ({ store }, { shot }) => {
    const c = findShot(store.get().clips, shot); if (!c) return bad('Shot not found.'); if (!c.recipe) return bad(`Shot ${c.name} has no recipe, so it cannot be made again. A new shot can use the recipe of another shot (zaude_new_shot).`);
    const res = await window.zaudeAI.recipeRead(c.recipe); return res.ok ? { ok: true, shot: c.name, id: c.id, wholeSeconds: r2(res.seconds), shownSeconds: r2(c.dur), prompt: res.prompt } : res;
  },
  zaude_redo_shot: async (deps, { shot, prompt, replace, seconds, seed }) => {
    const c = findShot(deps.store.get().clips, shot); if (!c) return bad('Shot not found.'); if (!c.recipe) return bad(`Shot ${c.name} has no recipe.`);
    if (c.locked) return bad('This shot is locked by the user.'); if (c.upscaling) return bad('This shot is being made already.');
    return make(deps, c, { prompt, replace, seconds, seed });
  },
  zaude_new_shot: async (deps, { after, like, prompt, replace, seconds = 5 }) => {
    const { store, actions } = deps; const { clips } = store.get(); const before = findShot(clips, after); const model = findShot(clips, like ?? after);
    if (!before || !model) return bad('Shot not found.'); if (!model.recipe) return bad(`Shot ${model.name} has no recipe. Name another shot in "like".`);
    if (!prompt && !(replace && replace.length)) return bad('Say what happens in the new shot: prompt (complete) or replace.');
    const id = `new${Date.now().toString(36)}`; const at = T.clipEnd(before); const dur = Math.max(1, Math.round(Number(seconds) * T.FPS) / T.FPS);
    // until it is ready, the last picture of the shot before stands still in its place
    const hold = { ...before, id, name: `${before.name.replace(/\s*[↻✨]+/g, '')} new`, start: at, dur: Math.min(dur, before.srcDur || dur), srcIn: 0, lines: [], recipe: model.recipe, other: undefined, voiceOff: undefined, transition: undefined, transitionType: undefined, room: model.room || before.room };
    const read = await window.zaudeAI.recipeRead(model.recipe); if (!read.ok) return read;
    actions.commitClips([...D.openGap(clips, at, hold.dur), hold], 'Place for a new shot');
    const res = await make(deps, { ...hold, start: at }, { prompt, replace, seconds: dur }, hold.name.replace(/\s+/g, '_'));
    if (!res.ok) actions.undo();
    return res.ok ? { ...res, id } : res;
  },
  zaude_swap_shot: async ({ store, actions }, { shot }) => { const c = findShot(store.get().clips, shot); if (!c || !c.other) return bad('This shot has no other picture.'); actions.commitClips(D.swapPicture(store.get().clips, c), `Other version of ${c.name}`); return { ok: true, summary: `Changed ${c.name}` }; },
  zaude_better_shot: async ({ store, actions }, { shot, way = 'sharper' }) => {
    const c = findShot(store.get().clips, shot); if (!c) return bad('Shot not found.');
    const res = way === 'h3image' ? await window.zaudeAI.finishShot({ ...finishInput(store, c), kind: 'redraw' }) : way === 'finer' ? await window.zaudeAI.denoUpscaleTake({ path: c.path, multiplier: 1.6, keepOriginalAudio: true, replaceClipId: c.id })
      : await window.zaudeAI.upscaleClips({ clips: [{ clipId: c.id, path: c.path, start: 0, end: Number(c.srcDur) || c.dur }], method: 'esrgan-2x' });
    if (!res.ok) return res; for (const j of res.jobs || [{ id: res.id, queuePos: res.queuePos }]) actions.generationEvent({ type: 'start', id: j.id, replaceClipId: c.id, queuePos: j.queuePos, progress: 0.05, label: 'Better picture …' });
    return { ok: true, summary: `${c.name} gets a better picture` };
  },
  zaude_move_lips: async ({ store, actions }, { shot, x, y, w, h }) => {
    const c = findShot(store.get().clips, shot); if (!c) return bad('Shot not found.'); const { voices, words } = D.lipVoices(store.get().clips, c); const box = { x, y, w, h };
    if (!voices.length) return bad('There is no recording for a spoken line in this shot yet.');
    const res = await window.zaudeAI.finishShot({ ...finishInput(store, c), kind: 'lips', voices, words, box }); if (!res.ok) return res;
    store.set({ clips: store.get().clips.map((k) => (k.path === c.path ? { ...k, mouth: box } : k)) }); actions.generationEvent({ type: 'start', id: res.id, replaceClipId: c.id, queuePos: res.queuePos, progress: 0.02, label: 'Moving the lips …' });
    return { ok: true, summary: `The lips of ${c.name} are being drawn, about two minutes` };
  },
  zaude_cut: async ({ store, actions }, { shot, begin, end, tighten }) => {
    let clips = store.get().clips; const c = findShot(clips, shot); if (!c) return bad('Shot not found.'); const was = c.dur;
    if (tighten) { const n = D.tighten(clips, c.id); if (!n) return { ok: true, summary: 'There was no waiting time.' }; clips = n; }
    if (Number(end) > 0) clips = D.trimAndClose(clips, c.id, 'end', T.clipEnd(clips.find((x) => x.id === c.id)) - Number(end)) || clips;
    if (Number(begin) > 0) clips = D.trimAndClose(clips, c.id, 'start', clips.find((x) => x.id === c.id).start + Number(begin)) || clips;
    if (clips === store.get().clips) return bad('Nothing was cut: the shot is shorter than that, or locked.');
    actions.commitClips(clips, `Shortened ${c.name}`); return { ok: true, summary: `${c.name}: ${r2(was)} s → ${r2(store.get().clips.find((x) => x.id === c.id).dur)} s; everything behind moved up` };
  },
  zaude_set_line: async ({ store, actions }, { line, text, speaker, inner, begin, end }) => {
    const l = D.linesOf(store.get().clips).find((x) => x.line.id === line); if (!l) return bad('Line not found. zaude_shots shows the ids.');
    const patch = {}; if (text) patch.text = String(text); if (typeof inner === 'boolean') patch.inner = inner;
    if (speaker) { const c = (store.get().cast || []).find((x) => x.name.toLowerCase() === String(speaker).toLowerCase()); Object.assign(patch, { speaker: c ? c.name : String(speaker), who: c ? c.id : undefined, voice: undefined }); }
    if (Number.isFinite(begin)) patch.in = D.toSource(l.clip, begin); if (Number.isFinite(end)) patch.out = D.toSource(l.clip, end);
    if ((patch.out ?? l.line.out) - (patch.in ?? l.line.in) < 0.2) return bad('The end must be behind the beginning.');
    let clips = D.setLine(store.get().clips, line, patch); if (typeof inner === 'boolean') clips = clips.map((c) => (c.dub && c.dub.line === line ? { ...c, voiceSpace: inner ? D.INNER_SOUND : (l.clip.room || { enabled: false }) } : c));
    actions.commitClips(clips, `Line changed: ${patch.text || l.line.text}`); return { ok: true, summary: 'Line changed' };
  },
  zaude_undo: async ({ store, actions }) => { if (!store.get().past.length) return bad('There is nothing to undo.'); actions.undo(); return { ok: true, summary: 'Undone' }; },
  zaude_project_folder: async ({ store }) => ({ ok: Boolean(store.get().projectFolder), folder: store.get().projectFolder, error: 'No project folder is open.' }),
};

export const isShotTool = (name) => Object.hasOwn(TOOLS, name);
export const runShotTool = (name, args, deps) => TOOLS[name](deps, args || {});
