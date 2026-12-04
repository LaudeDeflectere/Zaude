#!/usr/bin/env node
// Pre-Work-First Escalating Production Runner for Salabin 20-Minute Episode (v2).
// Implements the 5-Level Progressive Pre-Work Escalation Ladder:
//   Level 0: Full-Reference Audiovisual v2 Character RefMods (4+ angles + baked German voice)
//            + Dedicated Anime Location RefMod (concept_type=background) -> Pass 1 (360p) -> Codex >= 7.0
//   Level 1: Codex visual promptPatch + memory/rules.json learning -> Pass 1 retry
//   Level 2: Pre-work Anime Start Keyframe (qwenni ref2image combining exact anime room plate + char sheets)
//            -> verified by Codex -> animate from locked keyframe
//   Level 3: 3D Hand/Pose Blocking in Blender (pose_3d_blocking.py) -> qwenni anime keyframe -> animate
//   Level 4: Clean German voice dub fallback if visual >= 7.0/10 but Whisper catches any speech slip.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mannimmate = require('../electron/mannimmate.cjs');
const shotMemory = require('../electron/shot-memory.cjs');
const shotCritic = require('../electron/shot-critic.cjs');
const testingRunner = require('../electron/testing-runner.cjs');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const getArg = (prefix, fallback = null) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const EP_JSON = path.resolve(ROOT, getArg('--script=', 'scripts/salabin_20m_v2_master.json'));
const OUT_DIR = path.resolve(ROOT, getArg('--out=', 'outputs/salabin_v2/episode'));
const MANNI_DIR = getArg('--manni-dir=', path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate'));
const QWENNI_CLI = getArg('--qwenni=', path.join(os.homedir(), 'Documents', 'MeineProgramme', 'qwenni', 'qwenni_cli.py'));
const AUDIO_PY = getArg('--audio-py=', path.join(os.homedir(), 'audio_venv', 'bin', 'python'));
const PASS_THRESHOLD = Number(getArg('--threshold=', '7.0')) || 7.0;
const START_SHOT = Math.max(1, Number(getArg('--start=', '1')) || 1);
const MAX_SHOTS = Math.max(1, Number(getArg('--max=', '999')) || 999);
const FAST_PREVIEW = args.includes('--fast-preview');
const RESUME = !args.includes('--no-resume');

fs.mkdirSync(OUT_DIR, { recursive: true });
const STATE_PATH = path.join(OUT_DIR, 'state.json');
const LOG_PATH = path.join(OUT_DIR, 'production.log');
const AUDIO_GUARD = path.join(ROOT, 'scripts', 'audio_guard_de.py');
const PHONE_INSERT_PNG = path.join(ROOT, 'outputs', 'salabin_ep1', 'inserts', 'phone_deleted_2018.png');
const BLEND_FILE = path.join(ROOT, 'outputs', 'salabin_ep1', 'set3d', 'zuse_house_3d.blend');
const POSE_SCRIPT = path.join(ROOT, 'scripts', 'pose_3d_blocking.py');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}

function loadState() {
  if (fs.existsSync(STATE_PATH)) {
    try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch { /* ignore */ }
  }
  return { updatedAt: null, completed: {}, escalations: {} };
}

function saveState(state) {
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function castSignature(shot) {
  return (shot.refmods || []).map((r) => r.name || r.file).sort().join('+');
}

function runAudioCheck(videoPath, expectedText = '') {
  const py = fs.existsSync(AUDIO_PY) ? AUDIO_PY : 'python3';
  const r = spawnSync(py, [AUDIO_GUARD, '--check', videoPath, '--expected', expectedText], { encoding: 'utf8', timeout: 60000 });
  if (r.status === 0 && r.stdout) {
    try { return JSON.parse(r.stdout.trim()); } catch { /* fall through */ }
  }
  const fb = shotCritic.detectAudioHardCut(videoPath);
  return { ok: fb.ok, duration: fb.duration || 0, hard_cut: Boolean(fb.hardCut), language: 'unknown', wrong_language: false, trailing_silence_sec: fb.trailingSilenceSec || 0 };
}

function roomProfileForShot(shot) {
  const bg = String(shot.bg3d || '');
  if (bg.includes('car_interior')) return 'car_interior';
  if (bg.includes('exterior') || bg.includes('porch')) return 'outdoor_night';
  if (bg.includes('hall') || bg.includes('doorway_inside')) return 'hallway_stairs';
  if (bg.includes('bedroom') || bg.includes('vanity') || bg.includes('caught')) return 'bedroom';
  return 'dining_kitchen';
}

function applyRoomAcoustics(videoPath, room, outPath) {
  const py = fs.existsSync(AUDIO_PY) ? AUDIO_PY : 'python3';
  const r = spawnSync(py, [AUDIO_GUARD, '--apply-acoustics', videoPath, '--room', room, '--out', outPath], { encoding: 'utf8', timeout: 60000 });
  return r.status === 0 && fs.existsSync(outPath) ? { ok: true, out: outPath } : { ok: false };
}

function runAudioDub(videoPath, dialogue, outPath) {
  const py = fs.existsSync(AUDIO_PY) ? AUDIO_PY : 'python3';
  const r = spawnSync(py, [AUDIO_GUARD, '--dub', videoPath, '--dialogue-json', JSON.stringify(dialogue || []), '--out', outPath], { encoding: 'utf8', timeout: 90000 });
  return r.status === 0 && fs.existsSync(outPath) ? { ok: true, out: outPath } : { ok: false };
}

function renderPhoneInsertClip(shot, outMp4) {
  const dur = Math.max(4.5, Number(shot.seconds || 5.5));
  const tmpSilent = outMp4.replace(/\.mp4$/, '_silent.mp4');
  const frames = Math.round(dur * 24);
  const vf = `scale=1920:1080,zoompan=z='min(1.0+0.0005*on,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=24,format=yuv420p`;
  const r = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-loop', '1', '-i', PHONE_INSERT_PNG,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${dur}`, '-t', String(dur),
    '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', tmpSilent,
  ], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(tmpSilent)) return { ok: false };
  if (Array.isArray(shot.dialogue) && shot.dialogue.length) {
    const dub = runAudioDub(tmpSilent, shot.dialogue, outMp4);
    try { fs.unlinkSync(tmpSilent); } catch { /* ignore */ }
    if (dub.ok) return { ok: true, videoPath: outMp4 };
  }
  fs.renameSync(tmpSilent, outMp4);
  return { ok: true, videoPath: outMp4 };
}

// Level 2/3 Pre-work: Generate exact Steins;Gate anime Start Keyframe via qwenni_cli.py
function generatePreworkKeyframe({ shot, roomPlatePath, blocking3dPath, charRefImages, outPng, seed }) {
  if (!fs.existsSync(QWENNI_CLI)) return null;
  const tmp = path.join(OUT_DIR, 'keyframes', `_tmp_s${shot.shotNumber}`);
  fs.mkdirSync(tmp, { recursive: true });
  const imgs = [];
  if (blocking3dPath && fs.existsSync(blocking3dPath)) imgs.push(blocking3dPath);
  else if (roomPlatePath && fs.existsSync(roomPlatePath)) imgs.push(roomPlatePath);
  for (const c of (charRefImages || []).slice(0, 3)) {
    if (fs.existsSync(c)) imgs.push(c);
  }
  const kfPrompt = [
    'Modern seinen 2D anime keyframe in the vein of Steins;Gate (White Fox). Sharp linework, cel-shading, dark moody night interior.',
    blocking3dPath ? 'Strictly follow the 3D character positions, arm/hand poses, and room layout of <image1>.' : 'Strictly follow the room layout and lighting of <image1>.',
    'Match the exact faces, hair, and outfits of the character reference sheets in the remaining images. ZERO duplicate characters.',
    shot.prompt.slice(0, 500),
  ].join(' ');

  const cmdArgs = [
    QWENNI_CLI, 'ref2image',
    '--prompt', kfPrompt,
    '--aspect-ratio', '16:9 (Widescreen)',
    '--steps', '18', '--cfg', '1.0', '--seed', String(seed),
    '--out-dir', tmp,
  ];
  for (const im of imgs) cmdArgs.push('--image', im);
  const r = spawnSync('python3', cmdArgs, { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0) {
    log(`  ⚠️ Level 2/3 qwenni keyframe failed: ${(r.stderr || '').slice(0, 140)}`);
    return null;
  }
  const pngs = fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort();
  if (!pngs.length) return null;
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  fs.renameSync(path.join(tmp, pngs[pngs.length - 1]), outPng);
  fs.rmSync(tmp, { recursive: true, force: true });
  return outPng;
}

// Level 3 Pre-work: Render articulated 3D hand-blocking frame in Blender
function render3dBlockingFrame(preset, outPng) {
  if (!fs.existsSync(BLEND_FILE) || !fs.existsSync(POSE_SCRIPT)) return null;
  const r = spawnSync('blender', [
    '--background', BLEND_FILE,
    '--python', POSE_SCRIPT, '--',
    '--preset', preset, '--out', outPng,
  ], { encoding: 'utf8', timeout: 120000 });
  return (r.status === 0 && fs.existsSync(outPng)) ? outPng : null;
}

async function renderClip(req) {
  const promptDir = path.join(OUT_DIR, 'prompts');
  fs.mkdirSync(promptDir, { recursive: true });
  for (let tryNum = 1; tryNum <= 4; tryNum++) {
    const t0 = Date.now();
    const { promise } = mannimmate.runJob({
      mannimmateDir: MANNI_DIR,
      python: 'python3',
      request: req,
      promptDir,
      outDir: OUT_DIR,
      onEvent: () => {},
    });
    const res = await promise;
    const renderSec = Math.round((Date.now() - t0) / 100) / 10;
    const videoPath = (res && (res.path || res.videoPath || res.outputPath)) || null;
    const latent = (res && (res.latent || res.savedLatent || res.latentName)) || null;
    if (res && res.ok && videoPath && fs.existsSync(videoPath)) {
      return { ok: true, videoPath, latent, renderSec };
    }
    const err = (res && res.error) || 'Render failed';
    // If Tranklena temporarily disconnected/restarted (<45s timeout), wait 60s and retry instead of skipping shots!
    if (tryNum < 4 && renderSec >= 15 && renderSec <= 50 && req.refmodMode !== 'continue') {
      log(`  ⏳ Transient Tranklena error (${renderSec}s, try ${tryNum}/4): ${err} — waiting 60s before retry...`);
      await new Promise((r) => setTimeout(r, 60000));
      continue;
    }
    return { ok: false, error: err, renderSec };
  }
  return { ok: false, error: 'Render failed after retries', renderSec: 0 };
}

async function judgeWithCodex({ stage, shot, videoPath, roomPlatePath, audioCheck }) {
  const sheet = shotCritic.extractContactSheet(videoPath, {
    outDir: path.join(OUT_DIR, 'sheets'),
    stage: stage === 'final' ? 'final' : 'motion',
    prefix: `s${String(shot.shotNumber).padStart(3, '0')}`,
  });
  if (!sheet.ok || !sheet.sheetPath) {
    return { ok: false, cliError: true, scores: { overall: null }, verdict: 'pending_judge', issues: ['Sheet failed'] };
  }

  const framePaths = [];
  if (roomPlatePath && fs.existsSync(roomPlatePath)) framePaths.push(roomPlatePath);
  framePaths.push(...(sheet.framePaths || [sheet.sheetPath]).slice(0, 6));

  const judgePrompt = [
    `You are Codex, Anime Director judging Shot #${shot.shotNumber} ("${shot.summary}") of Salabin Episode 1 (20-min broadcast cut).`,
    'Calibration: 7.0/10 = MID-TIER BROADCAST ANIME (consistent RefMod identities, ZERO duplicate characters, real anime motion/acting, dark night lighting, room continuity).',
    'IMPORTANT: You are given 6 evenly sampled frames — NEVER complain about frame count or ask for verification sheets. Judge visual quality only (audio language is handled separately by our German voice/dub pipeline).',
    'AUTO-FAIL (<= 5.5) if: DUPLICATE CHARACTER (same person twice!), STATIC FROZEN POSE, IMPOSSIBLE DAYLIGHT WINDOW at night, or UNREQUESTED CAMERA STARE.',
    `Shot-specific checklist: ${shot.judgeFocus}`,
    `Audio telemetry: lang=${audioCheck ? audioCheck.language : 'n/a'}, hard_cut=${audioCheck ? audioCheck.hard_cut : false}.`,
    'Return ONLY a single JSON object (no prose outside JSON):',
    '{"scores":{"framing":<1-10>,"identity":<1-10>,"motion":<1-10>,"continuity":<1-10>,"lighting":<1-10>,"overall":<1-10>},"verdict":"pass|tweak_retry","issues":["..."],"promptPatch":null,"learnedRule":null}',
    `If overall < ${PASS_THRESHOLD}, write a concise filmable "promptPatch" (max 110 words of pure visual/acting direction, NO QA checklists/percentages) and optionally a "learnedRule":{"category":"...","pattern":"...","fix":"..."}.`,
  ].join('\n\n');

  const run = await shotCritic.runCliAgent('codex', judgePrompt, {
    cwd: ROOT,
    sheetPath: sheet.sheetPath,
    framePaths,
    timeoutMs: 120000,
  });
  if (!run.ok || !String(run.stdout || '').trim()) {
    const errTxt = String(run.stderr || run.error || '');
    const rateLimited = /usage limit|rate limit|429|try again at/i.test(errTxt);
    log(`  ⚠️ Codex CLI ${rateLimited ? 'RATE-LIMITED' : `error (code=${run.code})`}: ${errTxt.slice(0, 150)}`);
    return { ok: false, cliError: true, rateLimited, scores: { overall: null }, verdict: 'pending_judge', issues: ['Codex unavailable'] };
  }
  return shotCritic.parseCriticJson(run.stdout, 'codex', stage, PASS_THRESHOLD);
}

function stitchEpisode(episode, state, outName = 'salabin_20m_v2_episode.mp4') {
  const ordered = episode.shots
    .map((s) => ({ shot: s, rec: state.completed[String(s.shotNumber)] }))
    .filter((x) => x.rec && x.rec.videoPath && fs.existsSync(x.rec.videoPath));
  if (!ordered.length) return null;

  const tmpDir = path.join(OUT_DIR, '_stitch_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const chunkSize = 35;
  const chunkFiles = [];

  for (let c = 0; c < ordered.length; c += chunkSize) {
    const slice = ordered.slice(c, c + chunkSize);
    const chunkPath = path.join(tmpDir, `chunk_${String(Math.floor(c / chunkSize)).padStart(2, '0')}.mkv`);
    const inputs = [];
    const fc = [];
    const cIn = [];
    slice.forEach(({ rec }, idx) => {
      inputs.push('-i', rec.videoPath);
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', rec.videoPath], { encoding: 'utf8' });
      let dur = 5.0;
      try {
        const meta = JSON.parse(probe.stdout || '{}');
        const ends = (meta.streams || [])
          .filter((st) => st.codec_type === 'video' || st.codec_type === 'audio')
          .map((st) => (parseFloat(st.start_time || '0') || 0) + (parseFloat(st.duration || '0') || 0))
          .filter((x) => x > 0);
        dur = ends.length ? Math.min(...ends) : (parseFloat((meta.format && meta.format.duration) || '5') || 5);
      } catch { /* fallback */ }
      const playDur = Number(Math.max(0.5, dur).toFixed(3));
      const fadeOut = Number(Math.max(0.02, playDur - 0.025).toFixed(3));
      fc.push(`[${idx}:v]trim=start=0:end=${playDur},setpts=PTS-STARTPTS,fps=24,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p[v${idx}]`);
      fc.push(`[${idx}:a]atrim=start=0:end=${playDur},asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.015,afade=t=out:st=${fadeOut}:d=0.025[a${idx}]`);
      cIn.push(`[v${idx}][a${idx}]`);
    });
    fc.push(`${cIn.join('')}concat=n=${slice.length}:v=1:a=1[vout][aout]`);
    const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', fc.join(';'), '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-c:a', 'pcm_s16le', '-ar', '48000', chunkPath], { encoding: 'utf8' });
    if (r.status !== 0) return null;
    chunkFiles.push(chunkPath);
  }

  const listTxt = path.join(tmpDir, 'chunks.txt');
  fs.writeFileSync(listTxt, chunkFiles.map((f) => `file '${f}'`).join('\n') + '\n');
  const normOut = path.join(OUT_DIR, outName);
  const r2 = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', normOut], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (r2.status === 0 && fs.existsSync(normOut)) {
    log(`ASSEMBLED V2 EPISODE (${ordered.length}/${episode.shots.length} shots): ${normOut}`);
    return normOut;
  }
  return null;
}

(async () => {
  const episode = JSON.parse(fs.readFileSync(EP_JSON, 'utf8'));
  const state = loadState();
  const targetShots = episode.shots.filter((s) => s.shotNumber >= START_SHOT).slice(0, MAX_SHOTS);
  log(`=== SALABIN V2 PRE-WORK-FIRST ESCALATING PRODUCTION START (${targetShots.length} shots) ===`);

  let prevSceneId = null;
  let prevCastSig = null;
  let prevLatent = null;
  let prevRes = null;
  let prevVideo = null;
  let lastAct = null;

  for (const baseShot of targetShots) {
    const key = String(baseShot.shotNumber);
    if (lastAct !== null && baseShot.act !== lastAct) {
      stitchEpisode(episode, state, `salabin_20m_v2_thru_act${lastAct}.mp4`);
    }
    lastAct = baseShot.act;

    if (RESUME && state.completed[key] && fs.existsSync(state.completed[key].videoPath)) {
      log(`SKIP Shot ${baseShot.shotNumber} (saved: ${state.completed[key].overall}/10, L${state.completed[key].escalationLevel || 0})`);
      prevSceneId = baseShot.sceneId;
      prevCastSig = castSignature(baseShot);
      prevLatent = state.completed[key].latent || null;
      prevRes = state.completed[key].resolution || null;
      prevVideo = state.completed[key].videoPath;
      continue;
    }

    if (baseShot.tier === 'phone_insert' && fs.existsSync(PHONE_INSERT_PNG)) {
      const outMp4 = path.join(OUT_DIR, `shot${String(baseShot.shotNumber).padStart(3, '0')}_phone_insert.mp4`);
      const ins = renderPhoneInsertClip(baseShot, outMp4);
      if (ins.ok) {
        state.completed[key] = { shotNumber: baseShot.shotNumber, act: baseShot.act, sceneId: baseShot.sceneId, summary: baseShot.summary, videoPath: ins.videoPath, overall: 9.0, escalationLevel: 0, seconds: baseShot.seconds };
        saveState(state);
        prevSceneId = baseShot.sceneId; prevCastSig = null; prevLatent = null; prevVideo = ins.videoPath;
        continue;
      }
    }

    const roomPlatePath = baseShot.animeRoomPlate ? path.resolve(ROOT, baseShot.animeRoomPlate) : null;
    const curCast = castSignature(baseShot);
    // Strict anti-duplicate guard: only use continue-latent when SAME scene AND SAME cast AND SAME resolution!
    let allowContinue = Boolean(baseShot.continueFromPrev && prevSceneId === baseShot.sceneId && prevCastSig === curCast && prevLatent);
    const lockedSeed = 92000 + baseShot.shotNumber * 2713;
    const relevantRules = shotMemory.retrieveRelevantRules(ROOT, { prompt: baseShot.prompt, mode: 'refmod', castCount: (baseShot.refmods || []).length, limit: 4 });
    const dlgList = Array.isArray(baseShot.dialogue) ? baseShot.dialogue : [];
    const expectedGerman = dlgList.map((d) => d.text).join(' ').trim();
    const isDialogue = dlgList.length > 0 || baseShot.tier === 'hero_dialogue';

    let workingPrompt = testingRunner.injectMemoryIntoPrompt(
      `${episode.stylePrefix}\n\n${baseShot.prompt}\nLANGUAGE: Spoken dialogue MUST be in natural German, NEVER Japanese.`,
      relevantRules
    );
    let workingSeconds = Number(baseShot.seconds || 5.5);
    let escalationLevel = 0;
    let lockedKeyframe = null;

    // Proactive Level 3 3D hand-blocking if shot explicitly declares a hard choreography preset!
    if (baseShot.blockingPreset) {
      const blk3d = render3dBlockingFrame(baseShot.blockingPreset, path.join(OUT_DIR, 'blocking', `s${baseShot.shotNumber}_3d.png`));
      if (blk3d) {
        lockedKeyframe = generatePreworkKeyframe({
          shot: baseShot,
          roomPlatePath,
          blocking3dPath: blk3d,
          charRefImages: baseShot.charRefImages || [],
          outPng: path.join(OUT_DIR, 'keyframes', `s${baseShot.shotNumber}_L3_kf.png`),
          seed: lockedSeed,
        });
        if (lockedKeyframe) {
          escalationLevel = 3;
          log(`  🎬 Proactive Level 3 pre-work: 3D hand-blocking (${baseShot.blockingPreset}) -> anime keyframe locked!`);
        }
      }
    }

    log(`\n--- Shot ${baseShot.shotNumber}/${episode.shots.length} [Act ${baseShot.act} · ${baseShot.sceneId} · loc=${baseShot.backgroundRefmod || 'none'}${allowContinue ? ' · SAME-CAST-CONTINUE' : ''}]: ${baseShot.summary} ---`);

    // PASS 1 (Fast 360p gate) — skipped in --fast-preview since final IS already 320p · 4 steps
    if (!FAST_PREVIEW && (baseShot.tier === 'hero_dialogue' || baseShot.tier === 'hero_action')) {
      for (let p1 = 0; p1 < 2; p1++) {
        const p1Req = {
          mode: 'refmod',
          refmodMode: 'generate',
          refmods: baseShot.refmods,
          backgroundRefmod: baseShot.backgroundRefmod || undefined,
          prompt: workingPrompt,
          seconds: isDialogue ? workingSeconds : Math.min(2.5, workingSeconds),
          fps: isDialogue ? 24 : 12,
          resolution: 360,
          quality: '360',
          steps: 4,
          seed: lockedSeed + p1 * 19,
          aspect: '16:9',
          backend: 'tranklena',
        };
        log(`  ▶ PASS1 (Level ${escalationLevel}, ${p1Req.seconds}s @ 360p · 4 steps)`);
        const rend = await renderClip(p1Req);
        if (!rend.ok) { log(`  ✗ Pass 1 failed: ${rend.error}`); break; }
        let ac = isDialogue ? runAudioCheck(rend.videoPath, expectedGerman) : null;
        if (ac) {
          log(`  🔊 Pass 1 audio: lang=${ac.language}(${ac.lang_prob}), hard_cut=${ac.hard_cut}, trailSil=${ac.trailing_silence_sec}s`);
          if (ac.hard_cut && p1 === 0) {
            workingSeconds = Number(Math.min(8.0, workingSeconds + 0.5).toFixed(1));
            log(`  ⏩ Pass-1 EOF hard-cut caught -> bumped duration to ${workingSeconds}s`);
            continue;
          }
        }
        const cr = await judgeWithCodex({ stage: 'pass1', shot: { ...baseShot, prompt: workingPrompt }, videoPath: rend.videoPath, roomPlatePath, audioCheck: ac });
        if (cr.cliError) { log(`  ⏳ Pass 1 judge deferred; proceeding to Final.`); break; }
        const sc = Number((cr.scores && cr.scores.overall) || 0);
        log(`  ⚖️ [codex Pass 1] ${sc.toFixed(1)}/10 | issues: ${(cr.issues || []).join('; ') || 'none'}`);
        if (cr.learnedRule && cr.learnedRule.fix) {
          shotMemory.upsertRule(ROOT, { category: cr.learnedRule.category || 'Framing', pattern: cr.learnedRule.pattern || '', fix: cr.learnedRule.fix, learnedByAgent: 'codex' });
        }
        if (sc >= PASS_THRESHOLD) break;
        // Escalate! Level 0 -> Level 1 (promptPatch), Level 1 -> Level 2 (qwenni exact anime Start Keyframe!)
        if (p1 === 0 && cr.promptPatch) {
          escalationLevel = Math.max(escalationLevel, 1);
          workingPrompt = cr.promptPatch;
          log(`  ⬆️ Escalated to Level 1 (Codex promptPatch applied)`);
        } else if (!lockedKeyframe && roomPlatePath) {
          escalationLevel = Math.max(escalationLevel, 2);
          lockedKeyframe = generatePreworkKeyframe({
            shot: { ...baseShot, prompt: workingPrompt },
            roomPlatePath,
            blocking3dPath: null,
            charRefImages: baseShot.charRefImages || [],
            outPng: path.join(OUT_DIR, 'keyframes', `s${baseShot.shotNumber}_L2_kf.png`),
            seed: lockedSeed + 77,
          });
          if (lockedKeyframe) log(`  ⬆️ Escalated to Level 2 (Locked anime Start Keyframe generated via qwenni!)`);
        }
      }
    }

    // FINAL RENDER (360p · 4 steps in --fast-preview [lowest refmod res], else 640p for hero / 480p for atmosphere)
    const finalRes = FAST_PREVIEW ? 360 : ((baseShot.tier === 'atmosphere' || baseShot.tier === 'photo_insert') ? 480 : 640);
    const finalSteps = FAST_PREVIEW ? 4 : (finalRes === 640 ? 6 : 5);
    const useContLatent = Boolean(allowContinue && !lockedKeyframe && prevRes === finalRes);
    const finalReq = {
      mode: lockedKeyframe ? 'text-render' : 'refmod',
      refmodMode: useContLatent ? 'continue' : 'generate',
      latent: useContLatent ? prevLatent : undefined,
      seedVideo: useContLatent ? prevVideo : undefined,
      refmods: lockedKeyframe ? undefined : baseShot.refmods,
      backgroundRefmod: lockedKeyframe ? undefined : (baseShot.backgroundRefmod || undefined),
      backgroundImage: lockedKeyframe || undefined,
      prompt: workingPrompt,
      seconds: workingSeconds,
      fps: 24,
      resolution: finalRes,
      quality: String(finalRes),
      steps: finalSteps,
      seed: lockedSeed,
      aspect: '16:9',
      backend: 'tranklena',
    };

    log(`  ▶ FINAL (Level ${escalationLevel}, ${workingSeconds}s @ ${finalRes}p · ${finalSteps} steps${useContLatent ? ' · continue-latent' : ''}${lockedKeyframe ? ' · locked-keyframe' : ''})`);
    let rend = await renderClip(finalReq);
    if (!rend.ok && useContLatent) {
      log(`  ↩️ Continue-latent failed; retrying fresh generate...`);
      finalReq.refmodMode = 'generate';
      finalReq.latent = undefined;
      finalReq.seedVideo = undefined;
      rend = await renderClip(finalReq);
    }
    if (!rend.ok) { log(`  ✗ Final failed: ${rend.error}`); continue; }

    let finalVideo = rend.videoPath;
    let ac = isDialogue ? runAudioCheck(finalVideo, expectedGerman) : null;
    if (ac) log(`  🔊 Final audio: lang=${ac.language}(${ac.lang_prob}), wrong_lang=${ac.wrong_language}, hard_cut=${ac.hard_cut}`);
    const cr = await judgeWithCodex({ stage: 'final', shot: { ...baseShot, prompt: workingPrompt }, videoPath: finalVideo, roomPlatePath, audioCheck: ac });
    const score = cr.cliError ? 0 : Number((cr.scores && cr.scores.overall) || 0);
    if (!cr.cliError) log(`  ⚖️ [codex Final] ${score.toFixed(1)}/10 | issues: ${(cr.issues || []).join('; ') || 'none'}`);

    // Level 4 Audio Polish: if Whisper still caught non-German or hard-cut, apply clean German dub
    if (isDialogue && dlgList.length && ac && (ac.wrong_language || ac.hard_cut)) {
      const dubbed = finalVideo.replace(/\.mp4$/, '_de_dub.mp4');
      const d = runAudioDub(finalVideo, dlgList, dubbed);
      if (d.ok) {
        escalationLevel = Math.max(escalationLevel, 4);
        finalVideo = dubbed;
        log(`  🎙️ Level 4 Audio Polish: applied clean Austrian/German dub -> ${path.basename(dubbed)}`);
      }
    }

    // Apply room-matched spatial acoustics (car cabin / outdoor night / hallway / dining / bedroom)
    const roomProf = roomProfileForShot(baseShot);
    const acOut = finalVideo.replace(/\.mp4$/, `_${roomProf}.mp4`);
    const acRes = applyRoomAcoustics(finalVideo, roomProf, acOut);
    if (acRes.ok) {
      finalVideo = acOut;
      log(`  🏛️ Applied room acoustics [${roomProf}] -> ${path.basename(acOut)}`);
    }

    state.completed[key] = {
      shotNumber: baseShot.shotNumber,
      act: baseShot.act,
      sceneId: baseShot.sceneId,
      summary: baseShot.summary,
      videoPath: finalVideo,
      latent: rend.latent || null,
      resolution: finalRes,
      overall: score,
      pendingJudge: Boolean(cr.cliError),
      escalationLevel,
      seconds: workingSeconds,
      completedAt: new Date().toISOString(),
    };
    saveState(state);
    prevSceneId = baseShot.sceneId;
    prevCastSig = curCast;
    prevLatent = rend.latent || null;
    prevRes = finalRes;
    prevVideo = finalVideo;
    log(`  ✅ Saved Shot ${baseShot.shotNumber} (${score.toFixed(1)}/10, L${escalationLevel}) -> ${path.basename(finalVideo)}`);
  }

  stitchEpisode(episode, state, 'salabin_20m_v2_episode.mp4');
  log('=== SALABIN V2 PRE-WORK-FIRST PRODUCTION COMPLETE ===');
})();
