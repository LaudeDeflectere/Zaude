// Two finishing steps for a shot, both drawn by MiniMax H3 on the graphics computer:
//   redraw: every different drawing of the shot is drawn again, sharp and large, by the picture model "H3 Image"
//   lips:   only the mouth is drawn again, so that it moves with a new voice; everything around it stays untouched
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const comfyLive = require('./comfy-live.cjs');
const { upload } = require('./shot-recipes.cjs');

const FPS = 24;
const LONGEST = 243; // pictures H3 can make at once, about 10 seconds
const N = (class_type, inputs) => ({ class_type, inputs });
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const safe = (name) => String(name).replace(/[^\w-]+/g, '_').slice(0, 40);
const even = (x) => Math.round(x / 2) * 2;

function tool(name, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(name, args, { windowsHide: true }); const out = []; let err = '';
    p.stdout.on('data', (b) => out.push(b)); p.stderr.on('data', (b) => { err = (err + b).slice(-600); });
    p.on('error', reject); p.on('close', (code) => (code ? reject(new Error(err.trim() || `${name} stopped`)) : resolve(Buffer.concat(out))));
  });
}
const ffmpeg = (...args) => tool('ffmpeg', ['-v', 'error', '-y', ...args.map(String)]);
async function sizeOf(video) {
  const s = JSON.parse(String(await tool('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate', '-of', 'json', video]))).streams; const v = s.find((x) => x.codec_type === 'video');
  if (!v) throw new Error('This file has no picture.');
  const [a, b] = v.r_frame_rate.split('/').map(Number); return { width: v.width, height: v.height, fps: a / (b || 1), sound: s.some((x) => x.codec_type === 'audio') };
}

// ComfyUI also lists the pictures and videos that went in; only what it saved is the result.
const resultFile = (done, kind) => Object.values(done.outputs || {}).flatMap((o) => ['images', 'video', 'gifs'].flatMap((k) => o[k] || [])).find((f) => f.type === 'output' && kind.test(f.filename));

// One job on the graphics computer: send, wait, fetch the result.
function comfy(baseUrl, state, onStep = () => {}) {
  return async (graph, kind) => {
    await comfyLive.useInstalledTextModel(graph, baseUrl);
    const clientId = `zaude-finish-${Date.now().toString(36)}`; const watcher = comfyLive.watchComfyJob({ baseUrl, clientId, onStep: (s = {}) => onStep(Number(s.step) || 0, Number(s.totalSteps) || 0) });
    try {
      const sent = await fetch(`${baseUrl}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId }) }); const answer = await sent.json();
      if (!sent.ok || !answer.prompt_id) throw new Error(`ComfyUI did not take the job: ${JSON.stringify(answer.node_errors || answer.error || answer).slice(0, 300)}`);
      state.promptId = answer.prompt_id; watcher.setPromptId(answer.prompt_id); let done = null; let lost = 0;
      while (!done) {
        if (state.cancelled) throw new Error('Cancelled');
        await pause(1000);
        try { done = (await (await fetch(`${baseUrl}/history/${answer.prompt_id}`)).json())[answer.prompt_id] || null; lost = 0; } catch (e) { lost += 1; if (lost > 60) throw new Error(`The connection to the graphics computer was lost: ${e.message}`); }
      }
      state.promptId = null;
      if (done.status && done.status.status_str !== 'success') throw new Error((done.status.messages || []).map((m) => m[1] && m[1].exception_message).find(Boolean) || 'ComfyUI could not finish the job.');
      const file = resultFile(done, kind); if (!file) throw new Error('ComfyUI gave no picture back.');
      const res = await fetch(`${baseUrl}/view?${new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' })}`); if (!res.ok) throw new Error('The finished picture could not be fetched.');
      return Buffer.from(await res.arrayBuffer());
    } finally { watcher.close(); }
  };
}
// Same shape as the other render jobs: { promise, cancel }
function job(baseUrl, work) {
  const state = { cancelled: false, promptId: null }; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-finish-'));
  const promise = work(state, dir).catch((e) => (state.cancelled ? { ok: false, cancelled: true, error: 'Cancelled' } : { ok: false, error: e.message || String(e) })).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { promise, cancel() { state.cancelled = true; if (state.promptId) comfyLive.cancelComfyPrompt({ baseUrl, promptId: state.promptId }).catch(() => {}); } };
}

// ---------- 1. drawn again by H3 Image ----------
const REDRAW = 'Restore <Picture 1> at crisp high-definition studio anime quality. Keep its EXACT framing, camera angle, pose, head position and size, face, gaze direction, mouth, hands, clothes, colours, light and background. Clean, thin, sharp ink lines and flat cel shading. Clean up blurry or broken lines. Add nothing and leave nothing out. The light stays exactly as in <Picture 1>: what lies in dark shadow stays just as dark, with the same shadow colours on the skin. Do not brighten, do not relight.';

// Anime holds a drawing for some pictures. Finds the pictures at which something really changes; "from"/"to" limit it to the part that is seen.
// frames = grey pictures. A drawing is held, at least 2 pictures long, until any small field of the picture looks
// different; looking only at the whole picture would freeze the mouth of a small speaking figure.
const W0 = 864; const H0 = 480; const FIELD = 8;
function farthest(a, b) {
  let most = 0;
  for (let y = 0; y < H0; y += FIELD) for (let x = 0; x < W0; x += FIELD) { let sum = 0; for (let j = y; j < y + FIELD; j += 1) for (let i = j * W0 + x; i < j * W0 + x + FIELD; i += 1) sum += Math.abs(a[i] - b[i]); if (sum > most) most = sum; }
  return most / (FIELD * FIELD);
}
function drawings(frames, { limit = 12, hold = 2 } = {}) {
  const keys = [0]; for (let i = 1; i < frames.length; i += 1) { const last = keys[keys.length - 1]; if (i - last >= hold && farthest(frames[i], frames[last]) > limit) keys.push(i); }
  return keys;
}
async function greyFrames(video, start, count) {
  const raw = await tool('ffmpeg', ['-v', 'error', '-ss', String(start), '-i', video, '-vf', `fps=${FPS},scale=${W0}:${H0}:flags=area,format=gray`, '-frames:v', String(count), '-f', 'rawvideo', '-']); const n = W0 * H0;
  return Array.from({ length: Math.floor(raw.length / n) }, (_, i) => raw.subarray(i * n, (i + 1) * n));
}
function redrawGraph(picture, width, height, prefix) {
  return { 1: N('UNETLoader', { unet_name: 'minimax_h3_image_pruned_int8_convrot.safetensors', weight_dtype: 'default' }), 2: N('CLIPLoader', { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' }), 3: N('VAELoader', { vae_name: 'minimax_h3_image_vae_fp16.safetensors' }),
    4: N('LoadImage', { image: picture }), 5: N('ImageScale', { image: ['4', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' }),
    6: N('MiniMaxH3ImageConditioning', { clip: ['2', 0], vae: ['3', 0], prompt: REDRAW, width, height, 'images.image_0': ['5', 0] }), 7: N('ConditioningZeroOut', { conditioning: ['6', 0] }),
    11: N('VAEEncode', { pixels: ['5', 0], vae: ['3', 0] }), // drawn over the old picture; from an empty sheet the model takes the shadows off dark faces
    8: N('KSampler', { model: ['1', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['11', 0], seed: 42, steps: 6, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 0.7 }),
    9: N('VAEDecode', { samples: ['8', 0], vae: ['3', 0] }), 10: N('SaveImage', { images: ['9', 0], filename_prefix: prefix }) };
}
// The lines come from the new drawing, light and colour of the larger areas from the old picture.
const keepLight = (drawn, before, w, h, out) => ffmpeg('-i', drawn, '-i', before, '-filter_complex', `[0:v]format=gbrp10,split[n][n1];[n1]gblur=sigma=14:steps=3[nb];[n][nb]blend=all_mode=grainextract[d];[1:v]scale=${w}:${h}:flags=lanczos,format=gbrp10,gblur=sigma=14:steps=3[ob];[ob][d]blend=all_mode=grainmerge,format=rgb24`, '-frames:v', 1, out);
// The part of the film that is seen, with a little room on both sides for later cuts
function part({ srcIn = 0, dur, fileDur }, room = 0.25) { const from = Math.max(0, Math.floor((srcIn - room) * FPS) / FPS); const to = Math.min(fileDur, srcIn + dur + room); return { from, count: Math.max(1, Math.round((to - from) * FPS)) }; }
const countDrawings = async (o) => { const p = part(o); const frames = await greyFrames(o.video, p.from, p.count); return { drawings: drawings(frames).length, pictures: frames.length }; };

function redraw({ video, srcIn, dur, fileDur, outDir, name = 'shot', width = 1920, onEvent = () => {}, baseUrl = comfyLive.comfyBaseUrl() }) {
  return job(baseUrl, async (state, dir) => {
    onEvent({ type: 'progress', progress: 0.02, label: 'Looking for the different drawings…' });
    const size = await sizeOf(video); const p = part({ srcIn, dur, fileDur }); const frames = await greyFrames(video, p.from, p.count); const keys = drawings(frames);
    const w = Math.round(width / 32) * 32; const exact = (w * size.height) / size.width; const h = Math.round(exact / 32) * 32; const stem = `${safe(name)}_h3image_${Date.now().toString(36)}`; const run = comfy(baseUrl, state); const began = Date.now();
    await ffmpeg('-ss', p.from, '-i', video, '-vf', `fps=${FPS}`, '-frames:v', frames.length, '-start_number', 0, path.join(dir, 'in%04d.png'));
    const list = [];
    for (let i = 0; i < keys.length; i += 1) {
      const left = i ? Math.ceil(((Date.now() - began) / i) * (keys.length - i) / 60000) : 0;
      onEvent({ type: 'progress', progress: 0.04 + (0.92 * i) / keys.length, label: `H3 Image: drawing ${i + 1} of ${keys.length}${left ? `, about ${left} min left` : ''}` });
      const before = path.join(dir, `in${String(keys[i]).padStart(4, '0')}.png`); const picture = await upload(baseUrl, before, `${stem}_${i}.png`);
      const raw = path.join(dir, `raw${i}.png`); const file = path.join(dir, `out${i}.png`); fs.writeFileSync(raw, await run(redrawGraph(picture, w, h, `Zaude/${stem}`), /\.png$/i)); await keepLight(raw, before, w, h, file); fs.unlinkSync(raw);
      list.push(`file '${file.replace(/\\/g, '/')}'`, `duration ${(((keys[i + 1] ?? frames.length) - keys[i]) / FPS).toFixed(6)}`);
    }
    list.push(list[list.length - 2]); const text = path.join(dir, 'list.txt'); fs.writeFileSync(text, list.join('\n')); fs.mkdirSync(outDir, { recursive: true }); const out = path.join(outDir, `${stem}.mp4`); 
    // the file keeps its whole length, so that all cuts stay valid: what is not seen in the film is only enlarged
    await ffmpeg('-i', video, '-f', 'concat', '-safe', 0, '-i', text, '-filter_complex', `[0:v]fps=${FPS},scale=${w}:${even(exact)}:flags=lanczos,setpts=PTS-STARTPTS,format=yuv420p[s];[1:v]fps=${FPS},scale=${w}:${even(exact)}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,trim=end_frame=${frames.length},setpts=PTS-STARTPTS+${p.from}/TB[n];[s][n]overlay=0:0:eof_action=pass[v]`,
      '-map', '[v]', '-map', '0:a:0?', '-c:v', 'libx264', '-crf', 14, '-preset', 'veryfast', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'copy', '-movflags', '+faststart', out);
    return { ok: true, path: out, drawings: keys.length };
  });
}

// ---------- 2. the mouth follows a new voice ----------
// voices: [{ path, srcIn, dur, at, speed }] with "at" in seconds of the shot file; box = { x, y, w, h } from 0 to 1, around mouth and chin
function boxOf(box, width, height) {
  const cut = (v, a, b) => Math.min(b, Math.max(a, v)); const n = (v) => { const x = Number(v); if (!Number.isFinite(x)) throw new Error('The frame around the mouth is missing.'); return x; };
  const x = even(cut(n(box && box.x), 0, 0.95) * width); const y = even(cut(n(box.y), 0, 0.95) * height); return { x, y, w: Math.max(32, even(cut(n(box.w), 0.02, 1 - x / width) * width)), h: Math.max(32, even(cut(n(box.h), 0.02, 1 - y / height) * height)) };
}
// All pieces of the voice at their places in the shot. (adelay loses its silence behind a cut unless the time is counted anew.)
async function mixVoices(voices, from, secs, out) {
  const chain = voices.map((v, i) => { const speed = Math.min(4, Math.max(0.5, v.speed || 1)); const at = v.at - from; const a = Number(v.srcIn) || 0; return `[${i}:a]atrim=${a}:${a + v.dur},asetpts=PTS-STARTPTS,atempo=${speed},atrim=start=${Math.max(0, -at)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(Math.max(0, at) * 1000)}:all=1,asetpts=N/SR/TB[v${i}]`; });
  await ffmpeg(...voices.flatMap((v) => ['-i', v.path]), '-filter_complex', `${chain.join(';')};${voices.map((_, i) => `[v${i}]`).join('')}amix=inputs=${voices.length}:normalize=0,apad,atrim=0:${secs}[a]`, '-map', '[a]', out);
}
// Only the mouth of the new drawing, with a soft edge, on the untouched shot in its full size
async function layMouth({ video, from, count, drawn, box: b, size, out }) {
  const soft = Math.max(2, Math.round(Math.min(b.w, b.h) * 0.06)); const secs = (count / FPS).toFixed(4);
  await ffmpeg('-i', video, '-i', drawn, '-filter_complex', `[0:v]fps=${FPS},setpts=PTS-STARTPTS,format=yuv444p[s];[1:v]setpts=PTS-STARTPTS,scale=${size.width}:${size.height}:flags=lanczos,crop=${b.w}:${b.h}:${b.x}:${b.y},format=yuv444p[m];color=black:s=${b.w}x${b.h}:r=${FPS}:d=${secs},format=gray,drawbox=x=${soft * 2}:y=${soft * 2}:w=${b.w - soft * 4}:h=${b.h - soft * 4}:color=white:t=fill,gblur=sigma=${soft * 0.7}[k];[m][k]alphamerge,trim=end_frame=${count},setpts=PTS-STARTPTS+${from}/TB[o];[s][o]overlay=${b.x}:${b.y}:format=yuv444:eof_action=pass,format=yuv420p[v]`,
    '-map', '[v]', '-map', '0:a:0?', '-c:v', 'libx264', '-crf', 12, '-preset', 'veryfast', '-c:a', 'copy', '-movflags', '+faststart', out);
}
const gridFrames = (n) => Math.max(1, Math.ceil((n - 5) / 17)) * 17 + 5;
function lipsPrompt(words) {
  return `subject_definitions:\n<image 1> is the finished shot of this scene: the exact character, the place, the light and the drawing style.\n<audio 1> is the voice of the speaking character in this shot.\n\nsummary:\nHand-drawn TV anime. The character of <image 1> talks${words ? ` in the voice of <audio 1>: "${String(words).replace(/["\n]+/g, ' ').trim().slice(0, 500)}"` : ''}. The lips move exactly with the words of <audio 1>: the mouth opens and closes with every syllable and is closed while <audio 1> is silent. Head, eyes, hair, hands, camera and background stay exactly the same.`;
}
function lipsGraph({ video, voice, picture, words, box, width, height, frames, seed, prefix }) {
  return { 1: N('UNETLoader', { unet_name: 'Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors', weight_dtype: 'default' }), 2: N('LoraLoaderModelOnly', { model: ['1', 0], lora_name: 'H3\\minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors', strength_model: 1 }),
    3: N('CLIPLoader', { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' }), 4: N('VAELoader', { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' }), 5: N('VAELoader', { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' }),
    6: N('LoadVideo', { file: video }), 7: N('GetVideoComponents', { video: ['6', 0] }), 8: N('LoadAudio', { audio: voice }), 9: N('LoadImage', { image: picture }),
    10: N('MiniMaxH3AudioConditioningT8', { clip: ['3', 0], video_vae: ['4', 0], audio_vae: ['5', 0], prompt: lipsPrompt(words), width, height, length: frames, task_type: 'Ref2VA', audio_mode: 'lock_source', audio_denoise_strength: 0.35, add_source_as_reference: true, prompt_primary_audio_ordinal: 1, strict_prompt_tags: false, ref_image_size: 'match', reference_video_policy: 'model_minimum', drive_audio: ['8', 0], 'ref_images.ref_image_0': ['9', 0] }),
    11: N('LTXVSeparateAVLatent', { av_latent: ['10', 1] }), 12: N('VAEEncode', { pixels: ['7', 0], vae: ['4', 0] }), // the finished picture …
    13: N('SolidMask', { value: 0, width, height }), 14: N('SolidMask', { value: 1, width: box.w, height: box.h }), 15: N('MaskComposite', { destination: ['13', 0], source: ['14', 0], x: box.x, y: box.y, operation: 'add' }),
    16: N('SetLatentNoiseMask', { samples: ['12', 0], mask: ['15', 0] }), 17: N('LTXVConcatAVLatent', { video_latent: ['16', 0], audio_latent: ['11', 1] }), // … in which only the mouth may change, with a voice that may not
    18: N('MiniMaxH3DualClockSamplerT8', { model: ['2', 0], av_latent: ['17', 0], steps: 6, shift_video: 12, shift_audio: 3, sampler_name: 'euler', scheduler: 'native_flow' }), 19: N('RandomNoise', { noise_seed: seed }), 20: N('BasicGuider', { model: ['18', 0], conditioning: ['10', 0] }),
    21: N('SamplerCustomAdvanced', { noise: ['19', 0], guider: ['20', 0], sampler: ['18', 1], sigmas: ['18', 2], latent_image: ['17', 0] }), 22: N('VAEDecode', { samples: ['21', 0], vae: ['4', 0] }), 23: N('CreateVideo', { images: ['22', 0], audio: ['8', 0], fps: FPS }), 24: N('SaveVideo', { video: ['23', 0], filename_prefix: prefix, format: 'auto', codec: 'auto' }) };
}
function lips({ video, srcIn, dur, fileDur, voices, words = '', box, outDir, name = 'shot', seed, onEvent = () => {}, baseUrl = comfyLive.comfyBaseUrl() }) {
  return job(baseUrl, async (state, dir) => {
    onEvent({ type: 'progress', progress: 0.03, label: 'Preparing the voice and the picture…' });
    if (!voices || !voices.length) throw new Error('There is no new voice on this shot yet.');
    const size = await sizeOf(video); const p = fileDur * FPS <= LONGEST + 0.5 ? { from: 0, count: Math.round(fileDur * FPS) } : part({ srcIn, dur, fileDur });
    if (p.count > LONGEST) throw new Error('The lips can be changed in shots of up to 10 seconds. Cut the shot in two first.');
    const W = 864; const H = Math.round((W * size.height) / size.width / 32) * 32; const frames = gridFrames(p.count); const secs = (frames / FPS).toFixed(4); const stem = `${safe(name)}_lips_${Date.now().toString(36)}`; const f = (n) => path.join(dir, n);
    // the shot in the size H3 works in, its last picture held until the length fits
    await ffmpeg('-ss', p.from, '-i', video, '-an', '-vf', `fps=${FPS},trim=end_frame=${p.count},scale=${W}:${H}:flags=lanczos,tpad=stop_mode=clone:stop=${frames},format=yuv420p`, '-frames:v', frames, '-c:v', 'libx264', '-crf', 8, '-preset', 'veryfast', f('in.mp4'));
    await ffmpeg('-ss', Math.min(p.count - 1, Math.max(0, (srcIn + dur / 2 - p.from) * FPS)) / FPS, '-i', f('in.mp4'), '-frames:v', 1, f('look.png'));
    await mixVoices(voices, p.from, secs, f('voice.wav'));
    const [v, a, i] = await Promise.all([['in.mp4', 'mp4'], ['voice.wav', 'wav'], ['look.png', 'png']].map(([n, e]) => upload(baseUrl, f(n), `${stem}.${e}`))); if (state.cancelled) throw new Error('Cancelled');
    const run = comfy(baseUrl, state, (n, all) => { if (all > 1) onEvent({ type: 'progress', progress: 0.1 + (0.8 * n) / all, label: `Moving the lips, step ${n} of ${all}` }); }); onEvent({ type: 'progress', progress: 0.08, label: 'Moving the lips…' });
    fs.writeFileSync(f('new.mp4'), await run(lipsGraph({ video: v, voice: a, picture: i, words, box: boxOf(box, W, H), width: W, height: H, frames, seed: Number.isFinite(seed) ? seed : Math.floor(Math.random() * 1e9), prefix: `Zaude/${stem}` }), /\.mp4$/i));
    // only the mouth, with a soft edge, goes onto the untouched shot in its full size
    fs.mkdirSync(outDir, { recursive: true }); const out = path.join(outDir, `${stem}.mp4`);
    await layMouth({ video, from: p.from, count: p.count, drawn: f('new.mp4'), box: boxOf(box, size.width, size.height), size, out });
    return { ok: true, path: out };
  });
}

module.exports = { resultFile, keepLight, greyFrames, mixVoices, layMouth, redraw, lips, drawings, countDrawings, boxOf, gridFrames, part };
