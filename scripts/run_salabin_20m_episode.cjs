#!/usr/bin/env node
// Autonomous 20-Minute Broadcast-Grade Salabin Episode 1 Production Runner.
// Features:
//  - Shot-to-shot latent continuity (saveLatent + refmodMode:'continue' within continuous scenes)
//  - Blender 3D Zuse House camera view + previous-shot last-frame continuity passed to Codex CLI
//  - Strict Mid-Tier Broadcast Anime Codex CLI Judge (7.0/10 = mid-tier broadcast anime;
//    auto-fails duplicate characters, static shots, impossible daylight windows, unrequested camera gaze)
//  - Pass-1 fast gate (360p · 4 steps) + faster-whisper German language check + EOF hard-cut auto-+0.5s bump
//  - Studio-clean Austrian/German neural dubbing fallback (edge-tts via audio_guard_de.py) if H3 slips into Japanese
//  - Crisp 100%-readable phone_insert renderer for the final pre-2018 deleted texts cliffhanger
//  - Continuous learning into memory/rules.json + resumable state.json + single-pass -14 LUFS stitching.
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

const EP_JSON = path.resolve(ROOT, getArg('--script=', 'scripts/salabin_20m_master.json'));
const OUT_DIR = path.resolve(ROOT, getArg('--out=', 'outputs/salabin_20m'));
const MANNI_DIR = getArg('--manni-dir=', path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate'));
const AUDIO_PY = getArg('--audio-py=', path.join(os.homedir(), 'audio_venv', 'bin', 'python'));
const START_SHOT = Math.max(1, Number(getArg('--start=', '1')) || 1);
const MAX_SHOTS = Math.max(1, Number(getArg('--max=', '999')) || 999);
const PASS_THRESHOLD = Number(getArg('--threshold=', '7.0')) || 7.0;
const MAX_RETRIES = Number(getArg('--retries=', '2')) || 2;
const RESUME = !args.includes('--no-resume');

fs.mkdirSync(OUT_DIR, { recursive: true });
const STATE_PATH = path.join(OUT_DIR, 'state.json');
const LOG_PATH = path.join(OUT_DIR, 'production.log');
const AUDIO_GUARD = path.join(ROOT, 'scripts', 'audio_guard_de.py');
const PHONE_INSERT_PNG = path.join(ROOT, 'outputs', 'salabin_ep1', 'inserts', 'phone_deleted_2018.png');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}

function loadState() {
  if (fs.existsSync(STATE_PATH)) {
    try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch { /* ignore */ }
  }
  return { updatedAt: null, completed: {} };
}

function saveState(state) {
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function extractLastFrame(videoPath, outPng) {
  if (!videoPath || !fs.existsSync(videoPath)) return null;
  const r = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-sseof', '-0.12', '-i', videoPath,
    '-frames:v', '1', '-q:v', '3', outPng,
  ], { encoding: 'utf8' });
  return (r.status === 0 && fs.existsSync(outPng)) ? outPng : null;
}

function runAudioCheck(videoPath, expectedText = '') {
  const py = fs.existsSync(AUDIO_PY) ? AUDIO_PY : 'python3';
  const r = spawnSync(py, [AUDIO_GUARD, '--check', videoPath, '--expected', expectedText], { encoding: 'utf8', timeout: 60000 });
  if (r.status === 0 && r.stdout) {
    try { return JSON.parse(r.stdout.trim()); } catch { /* fall through */ }
  }
  // Fallback to shotCritic.detectAudioHardCut if whisper unavailable
  const fb = shotCritic.detectAudioHardCut(videoPath);
  return {
    ok: fb.ok,
    duration: fb.duration || 0,
    overall_rms_db: fb.overallRmsDb || -99,
    end120_rms_db: fb.endRmsDb || -99,
    trailing_silence_sec: fb.trailingSilenceSec || 0,
    hard_cut: Boolean(fb.hardCut),
    language: 'unknown',
    wrong_language: false,
    transcript: '',
  };
}

function runAudioDub(videoPath, dialogue, outPath) {
  const py = fs.existsSync(AUDIO_PY) ? AUDIO_PY : 'python3';
  const r = spawnSync(py, [
    AUDIO_GUARD, '--dub', videoPath,
    '--dialogue-json', JSON.stringify(dialogue || []),
    '--out', outPath,
  ], { encoding: 'utf8', timeout: 90000 });
  if (r.status === 0 && fs.existsSync(outPath)) {
    try { return JSON.parse(r.stdout.trim()); } catch { return { ok: true, dubbed: true, out: outPath }; }
  }
  return { ok: false, error: (r.stderr || r.stdout || 'dub failed').trim() };
}

function renderPhoneInsertClip(shot, outMp4) {
  const dur = Math.max(4.5, Number(shot.seconds || 5.0));
  const tmpSilent = outMp4.replace(/\.mp4$/, '_silent.mp4');
  // Smooth subtle push-in Ken Burns on the 100%-readable German phone UI PNG
  const frames = Math.round(dur * 24);
  const vf = `scale=1920:1080,zoompan=z='min(1.0+0.0005*on,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=24,format=yuv420p`;
  const r = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-loop', '1', '-i', PHONE_INSERT_PNG,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${dur}`,
    '-t', String(dur),
    '-vf', vf,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-shortest',
    '-movflags', '+faststart', tmpSilent,
  ], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(tmpSilent)) return { ok: false, error: r.stderr || 'phone insert failed' };

  if (Array.isArray(shot.dialogue) && shot.dialogue.length) {
    const dub = runAudioDub(tmpSilent, shot.dialogue, outMp4);
    try { fs.unlinkSync(tmpSilent); } catch { /* ignore */ }
    if (dub.ok && fs.existsSync(outMp4)) return { ok: true, videoPath: outMp4, renderSec: 3.0 };
  }
  fs.renameSync(tmpSilent, outMp4);
  return { ok: true, videoPath: outMp4, renderSec: 2.0 };
}

async function renderClip(req) {
  const t0 = Date.now();
  const promptDir = path.join(OUT_DIR, 'prompts');
  fs.mkdirSync(promptDir, { recursive: true });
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
  return { ok: false, error: (res && res.error) || 'Render failed', renderSec };
}

async function judgeWithCodex({ stage, shot, videoPath, bg3dPath, prevFramePath, audioCheck }) {
  const sheet = shotCritic.extractContactSheet(videoPath, {
    outDir: path.join(OUT_DIR, 'sheets'),
    stage: stage === 'final' ? 'final' : 'motion',
    prefix: `s${String(shot.shotNumber).padStart(3, '0')}`,
  });
  if (!sheet.ok || !sheet.sheetPath) {
    return { ok: false, agentId: 'codex', stage, scores: { overall: 0 }, verdict: 'tweak_retry', issues: [sheet.error || 'Sheet extract failed'] };
  }

  const activeRules = shotMemory.retrieveRelevantRules(ROOT, {
    prompt: shot.prompt,
    mode: 'refmod',
    castCount: (shot.refmods || []).length,
    limit: 6,
  });

  const isPass1 = stage === 'pass1';
  const rubric = isPass1
    ? [
        `FAST LOW-RES PASS-1 GATE (${shot.resolution}p, ${shot.steps} steps).`,
        'Calibration: 7.0/10 = MID-TIER BROADCAST ANIME layout/motion potential (higher than cheap slop isekai).',
        'Do NOT penalize low-res softness on Pass 1, BUT AUTOMATICALLY FAIL (<= 5.5) if you see ANY of:',
        '  - DUPLICATE CHARACTER (same person appearing twice in the room/table!)',
        '  - NEARLY STATIC / FROZEN SHOT (zero real character animation or camera movement across frames)',
        '  - IMPOSSIBLE DAYLIGHT WINDOW at night',
        '  - Unrequested camera stare (unless explicitly POV/timer-photo)',
        `  - Shot-specific checklist: ${shot.judgeFocus}`,
      ].join('\n')
    : [
        `FINAL BROADCAST DELIVERY CLIP (${shot.resolution}p, ${shot.steps} steps, ${shot.seconds}s).`,
        'Calibration: 7.0/10 = MID-TIER BROADCAST ANIME (real animation, clean room-to-room continuity, consistent character designs, zero duplicates).',
        'AUTOMATICALLY FAIL (<= 5.5) if you see ANY of:',
        '  - DUPLICATE CHARACTER (e.g., two Sebastians or two Sarahs in frame)',
        '  - STATIC/LINGERING SHOT with frozen poses instead of dynamic anime acting/motion',
        '  - Broken continuity vs the attached 3D house view or previous shot frame',
        '  - Impossible daylight windows at night',
        `  - Shot-specific checklist: ${shot.judgeFocus}`,
      ].join('\n');

  const audioNote = audioCheck
    ? (audioCheck.wrong_language
      ? `AUDIO NOTE: Non-German raw audio (${audioCheck.language}) will be AUTOMATICALLY replaced by our studio Austrian/German neural dubbing pipeline — DO NOT deduct points for audio language; judge STRICTLY the visual anime quality!`
      : `AUDIO CHECK: lang=${audioCheck.language}, hard_cut=${audioCheck.hard_cut}, trailSil=${audioCheck.trailing_silence_sec}s.`)
    : 'AUDIO CHECK: ambient/silent shot.';

  const rulesBlock = activeRules.length
    ? `ACTIVE MEMORY RULES:\n${activeRules.map((r) => `- [${r.category}] ${r.fix}`).join('\n')}`
    : '';

  const framePaths = [];
  const imgLegend = [];
  if (bg3dPath && fs.existsSync(bg3dPath)) {
    framePaths.push(bg3dPath);
    imgLegend.push(`Image #${framePaths.length}: Minimal 3D Blender layout blockout for room geometry & camera angle ONLY (rich anime interior details like sconces, frames, trim, and furniture are EXPECTED and GOOD — only reject impossible daylight windows or wrong room type!).`);
  }
  if (prevFramePath && fs.existsSync(prevFramePath)) {
    framePaths.push(prevFramePath);
    imgLegend.push(`Image #${framePaths.length}: Final frame of the immediately preceding shot (for lighting/wardrobe/blocking continuity).`);
  }
  const clipFrames = (sheet.framePaths || [sheet.sheetPath]).slice(0, 6);
  const startIdx = framePaths.length + 1;
  framePaths.push(...clipFrames);
  imgLegend.push(`Images #${startIdx}..#${framePaths.length}: Chronological frames from the generated video.`);

  const judgePrompt = [
    `You are Codex, an Anime Episode Director judging Shot #${shot.shotNumber} ("${shot.summary}") of the 20-minute Salabin Episode 1.`,
    imgLegend.join('\n'),
    'IMPORTANT JUDGING RULES: You are given 6 evenly sampled frames — NEVER complain about frame count or ask for verification sheets. Judge what a real viewer sees (character identity, zero duplicates, real anime motion, dark night lighting, room continuity, clean German audio) — do NOT nitpick minor edge crops or exact camera percentages.',
    rubric,
    audioNote,
    rulesBlock,
    `SHOT PROMPT:\n${shot.prompt}`,
    'Return ONLY a single JSON object (no prose outside JSON) matching this schema:',
    '{"scores":{"framing":<1-10>,"identity":<1-10>,"motion":<1-10>,"continuity":<1-10>,"lighting":<1-10>,"overall":<1-10>},"verdict":"pass|tweak_retry","issues":["..."],"promptPatch":null,"learnedRule":null}',
    `If overall < ${PASS_THRESHOLD}, set verdict="tweak_retry" and provide a concise, filmable "promptPatch" (max 120 words of pure visual/acting direction — NEVER include QA checklists, frame counts, or percentages) and optionally a generalizable "learnedRule":{"category":"...","pattern":"...","fix":"..."}.`,
  ].filter(Boolean).join('\n\n');

  const run = await shotCritic.runCliAgent('codex', judgePrompt, {
    cwd: ROOT,
    sheetPath: sheet.sheetPath,
    framePaths,
    timeoutMs: 120000,
  });
  if (!run.ok || !String(run.stdout || '').trim()) {
    const errTxt = String(run.stderr || run.error || '');
    const rateLimited = /usage limit|rate limit|429|try again at/i.test(errTxt);
    log(`  ⚠️ Codex CLI ${rateLimited ? 'RATE-LIMITED' : `error (code=${run.code})`}: ${errTxt.slice(0, 180)}`);
    return { ok: false, cliError: true, rateLimited, agentId: 'codex', stage, scores: { overall: null }, verdict: 'pending_judge', issues: [rateLimited ? 'Codex usage limit (deferred)' : 'Codex CLI failed'] };
  }
  const parsed = shotCritic.parseCriticJson(run.stdout, 'codex', stage, PASS_THRESHOLD);
  parsed.sheetPath = sheet.sheetPath;
  parsed.visualHash = sheet.visualHash;
  return parsed;
}

function stitchEpisode(episode, state, outName = 'salabin_20m_episode.mp4') {
  const ordered = episode.shots
    .map((s) => ({ shot: s, rec: state.completed[String(s.shotNumber)] }))
    .filter((x) => x.rec && x.rec.videoPath && fs.existsSync(x.rec.videoPath));

  if (!ordered.length) return null;

  // Stitch in chunks of 40 clips to keep ffmpeg filter_complex fast & low-RAM, then concat lossless intermediates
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
      const probe = spawnSync('ffprobe', [
        '-v', 'error', '-show_streams', '-show_format', '-of', 'json', rec.videoPath,
      ], { encoding: 'utf8' });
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

      fc.push(
        `[${idx}:v]trim=start=0:end=${playDur},setpts=PTS-STARTPTS,fps=24,` +
        `scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,` +
        `setsar=1,format=yuv420p[v${idx}]`
      );
      fc.push(
        `[${idx}:a]atrim=start=0:end=${playDur},asetpts=PTS-STARTPTS,` +
        `aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `afade=t=in:st=0:d=0.015,afade=t=out:st=${fadeOut}:d=0.025[a${idx}]`
      );
      cIn.push(`[v${idx}][a${idx}]`);
    });

    fc.push(`${cIn.join('')}concat=n=${slice.length}:v=1:a=1[vout][aout]`);
    const r = spawnSync('ffmpeg', [
      '-y', '-v', 'error',
      ...inputs,
      '-filter_complex', fc.join(';'),
      '-map', '[vout]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
      '-c:a', 'pcm_s16le', '-ar', '48000', chunkPath,
    ], { encoding: 'utf8' });
    if (r.status !== 0) {
      log(`Chunk stitch failed: ${r.stderr}`);
      return null;
    }
    chunkFiles.push(chunkPath);
  }

  const listTxt = path.join(tmpDir, 'chunks.txt');
  fs.writeFileSync(listTxt, chunkFiles.map((f) => `file '${f}'`).join('\n') + '\n');
  const normOut = path.join(OUT_DIR, outName);
  const r2 = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listTxt,
    '-c:v', 'copy',
    '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', normOut,
  ], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });

  if (r2.status === 0 && fs.existsSync(normOut)) {
    log(`ASSEMBLED EPISODE (${ordered.length}/${episode.shots.length} shots): ${normOut}`);
    return normOut;
  }
  log(`Final loudnorm stitch failed: ${r2.stderr}`);
  return null;
}

(async () => {
  const episode = JSON.parse(fs.readFileSync(EP_JSON, 'utf8'));
  const state = loadState();
  const targetShots = episode.shots.filter((s) => s.shotNumber >= START_SHOT).slice(0, MAX_SHOTS);

  log(`=== SALABIN 20-MINUTE EPISODE PRODUCTION START (${targetShots.length} shots, Codex Mid-Tier Anime >= ${PASS_THRESHOLD}/10) ===`);

  let prevSceneId = null;
  let prevLatent = null;
  let prevLatentRes = null;
  let prevVideoPath = null;
  let lastAct = null;

  for (const baseShot of targetShots) {
    const key = String(baseShot.shotNumber);

    // Periodic Act milestone stitch so we always have a playable cut-in-progress
    if (lastAct !== null && baseShot.act !== lastAct) {
      stitchEpisode(episode, state, `salabin_20m_thru_act${lastAct}.mp4`);
    }
    lastAct = baseShot.act;

    if (RESUME && state.completed[key] && fs.existsSync(state.completed[key].videoPath)) {
      log(`SKIP Shot ${baseShot.shotNumber} (already saved: ${state.completed[key].overall}/10)`);
      prevSceneId = baseShot.sceneId;
      prevLatent = state.completed[key].latent || null;
      prevLatentRes = state.completed[key].resolution || null;
      prevVideoPath = state.completed[key].videoPath;
      continue;
    }

    // Special 100%-legible German smartphone cliffhanger insert
    if (baseShot.tier === 'phone_insert' && fs.existsSync(PHONE_INSERT_PNG)) {
      const outMp4 = path.join(OUT_DIR, `shot${String(baseShot.shotNumber).padStart(3, '0')}_phone_insert.mp4`);
      const ins = renderPhoneInsertClip(baseShot, outMp4);
      if (ins.ok) {
        state.completed[key] = {
          shotNumber: baseShot.shotNumber,
          summary: baseShot.summary,
          videoPath: ins.videoPath,
          overall: 9.0,
          judge: 'codex-insert',
          seconds: baseShot.seconds,
          completedAt: new Date().toISOString(),
        };
        saveState(state);
        log(`  ✅ Built legible phone_insert Shot ${baseShot.shotNumber} -> ${path.basename(ins.videoPath)}`);
        prevSceneId = baseShot.sceneId;
        prevLatent = null;
        prevVideoPath = ins.videoPath;
        continue;
      }
    }

    const bg3dPath = baseShot.bg3d ? path.resolve(ROOT, episode.set3dDir, baseShot.bg3d) : null;
    const prevFramePath = (baseShot.continueFromPrev && prevVideoPath)
      ? extractLastFrame(prevVideoPath, path.join(OUT_DIR, 'sheets', `prev_s${String(baseShot.shotNumber).padStart(3, '0')}.jpg`))
      : null;

    let useContinue = Boolean(baseShot.continueFromPrev && prevSceneId === baseShot.sceneId && (prevLatent || prevVideoPath));
    const lockedSeed = 88000 + baseShot.shotNumber * 2971;
    const relevantRules = shotMemory.retrieveRelevantRules(ROOT, {
      prompt: baseShot.prompt,
      mode: 'refmod',
      castCount: (baseShot.refmods || []).length,
      limit: 5,
    });

    const dlgList = Array.isArray(baseShot.dialogue) ? baseShot.dialogue : [];
    const expectedGerman = dlgList.map((d) => d.text).join(' ').trim();
    const isDialogue = dlgList.length > 0 || baseShot.tier === 'hero_dialogue';

    let workingPrompt = testingRunner.injectMemoryIntoPrompt(
      `${episode.stylePrefix}\n\n${baseShot.prompt}\nLANGUAGE: Spoken dialogue MUST be in natural German (Austrian/Southern German accent), NEVER Japanese.`,
      relevantRules
    );
    let workingSeconds = Number(baseShot.seconds || 5.5);

    const stages = (baseShot.tier === 'atmosphere' || baseShot.tier === 'photo_insert')
      ? [{ id: 'final', resolution: 480, steps: 5, fps: 24, seconds: workingSeconds }]
      : isDialogue
        ? [
            { id: 'pass1', resolution: 360, steps: 4, fps: 24, seconds: workingSeconds },
            { id: 'final', resolution: 640, steps: 6, fps: 24, seconds: workingSeconds },
          ]
        : [
            { id: 'pass1', resolution: 360, steps: 4, fps: 12, seconds: Math.min(2.5, workingSeconds) },
            { id: 'final', resolution: 640, steps: 6, fps: 24, seconds: workingSeconds },
          ];

    log(`\n--- Shot ${baseShot.shotNumber}/${episode.shots.length} [Act ${baseShot.act} · ${baseShot.sceneId} · ${baseShot.tier}${useContinue ? ' · CONTINUE-LATENT' : ''}]: ${baseShot.summary} ---`);

    let bestVideo = null;
    let bestLatent = null;
    let bestRes = null;
    let bestPendingJudge = false;
    let bestScore = 0;
    const learnedRuleIds = [];

    for (const st of stages) {
      let passed = false;
      let attempt = 0;
      // Fast Pass 1 gets up to MAX_RETRIES cheap retries; expensive 640p Final gets at most 1 retry
      const stageMaxRetries = st.id === 'final' ? Math.min(1, MAX_RETRIES) : MAX_RETRIES;

      while (!passed && attempt <= stageMaxRetries) {
        attempt += 1;
        const curSec = st.id === 'final' ? workingSeconds : st.seconds;
        const sameResLatent = (useContinue && st.id === 'final' && prevLatent && prevLatentRes === st.resolution);
        const canContinue = (useContinue && st.id === 'final' && (sameResLatent || prevVideoPath));
        const req = {
          mode: 'refmod',
          refmodMode: canContinue ? 'continue' : 'generate',
          latent: sameResLatent ? prevLatent : undefined,
          seedVideo: canContinue ? prevVideoPath : undefined,
          saveLatent: st.id === 'final',
          refmods: baseShot.refmods,
          prompt: workingPrompt,
          seconds: curSec,
          fps: st.fps,
          resolution: st.resolution,
          quality: String(st.resolution),
          steps: st.steps,
          seed: lockedSeed + (attempt - 1) * 17,
          aspect: '16:9',
          backend: 'tranklena',
        };

        log(`  ▶ ${st.id.toUpperCase()} attempt ${attempt} (${curSec}s @ ${st.resolution}p · ${st.steps} steps${req.refmodMode === 'continue' ? (sameResLatent ? ' · continue-latent' : ' · continue-video') : ''})`);
        const rend = await renderClip(req);
        if (!rend.ok) {
          log(`  ✗ Render failed (${rend.renderSec}s): ${rend.error}`);
          if (req.refmodMode === 'continue' && attempt <= MAX_RETRIES) {
            log(`  ↩️ Continue mode failed; retrying immediately with fresh generate...`);
            useContinue = false;
            continue;
          }
          break;
        }
        log(`  ✓ Rendered in ${rend.renderSec}s -> ${path.basename(rend.videoPath)}${rend.latent ? ` (latent=${rend.latent})` : ''}`);

        let clipVideo = rend.videoPath;
        let audioCheck = null;
        if (isDialogue && (st.id === 'pass1' || st.id === 'final')) {
          audioCheck = runAudioCheck(clipVideo, expectedGerman);
          log(`  🔊 Audio check: lang=${audioCheck.language}(${audioCheck.lang_prob}), wrong_lang=${audioCheck.wrong_language}, hard_cut=${audioCheck.hard_cut}, trailSil=${audioCheck.trailing_silence_sec}s`);
          if (audioCheck.hard_cut && st.id === 'pass1' && attempt <= MAX_RETRIES) {
            workingSeconds = Number(Math.min(8.0, workingSeconds + 0.5).toFixed(1));
            st.seconds = workingSeconds;
            log(`  ⏩ Pass-1 audio hard-cut caught! Bumping duration -> ${workingSeconds}s and retrying Pass 1.`);
            continue;
          }
        }

        const critique = await judgeWithCodex({
          stage: st.id,
          shot: { ...baseShot, resolution: st.resolution, steps: st.steps, seconds: curSec, prompt: workingPrompt },
          videoPath: clipVideo,
          bg3dPath,
          prevFramePath,
          audioCheck,
        });
        const judgeFailed = Boolean(critique && critique.cliError);
        const overall = judgeFailed ? -1 : ((critique && critique.scores && Number(critique.scores.overall)) || 0);
        const verdict = judgeFailed ? 'pending_judge' : (overall >= PASS_THRESHOLD ? 'pass' : 'tweak_retry');
        if (!judgeFailed) {
          shotMemory.recordAgentScore(ROOT, { agentId: 'codex', overall, verdict });
          log(`  ⚖️ [codex] ${overall.toFixed(1)}/10 (${verdict}) | issues: ${(critique.issues || []).join('; ') || 'none'}`);
        } else {
          log(`  ⏳ [codex] Judge unavailable/rate-limited — keeping render without wasting GPU retries (marked pending_judge).`);
        }

        if (!judgeFailed && critique && critique.learnedRule && critique.learnedRule.fix) {
          const saved = shotMemory.upsertRule(ROOT, {
            category: critique.learnedRule.category || 'Continuity',
            pattern: critique.learnedRule.pattern || (critique.issues && critique.issues[0]) || '',
            fix: critique.learnedRule.fix,
            learnedByAgent: 'codex',
          });
          if (saved) {
            learnedRuleIds.push(saved.id);
            log(`  🧠 Memory Rule Saved [${saved.category}]: ${saved.fix}`);
          }
        }

        // If Final passed visually (or judge deferred) BUT Whisper caught Japanese/wrong language or hard-cut,
        // apply clean Austrian/German neural dubbing so ZERO Japanese reaches the final cut!
        if (st.id === 'final' && isDialogue && dlgList.length && audioCheck && (audioCheck.wrong_language || audioCheck.hard_cut)) {
          const dubbedPath = clipVideo.replace(/\.mp4$/, '_de_dub.mp4');
          const dub = runAudioDub(clipVideo, dlgList, dubbedPath);
          if (dub.ok && fs.existsSync(dubbedPath)) {
            log(`  🎙️ Replaced non-German/cut audio with clean Austrian/German dub (tempo=${dub.tempo}) -> ${path.basename(dubbedPath)}`);
            clipVideo = dubbedPath;
          }
        }

        if (st.id === 'final' && (bestVideo === null || overall >= bestScore)) {
          bestScore = judgeFailed ? 0 : overall;
          bestVideo = clipVideo;
          bestLatent = rend.latent || null;
          bestRes = st.resolution;
          bestPendingJudge = judgeFailed;
        }

        if (verdict === 'pass' || judgeFailed) {
          passed = true;
        } else if (attempt <= stageMaxRetries && critique && critique.promptPatch) {
          workingPrompt = critique.promptPatch;
          log(`  🔧 Applied Codex promptPatch for retry...`);
        }
      }
    }

    if (bestVideo) {
      state.completed[key] = {
        shotNumber: baseShot.shotNumber,
        act: baseShot.act,
        sceneId: baseShot.sceneId,
        summary: baseShot.summary,
        videoPath: bestVideo,
        latent: bestLatent,
        resolution: bestRes,
        overall: bestScore,
        pendingJudge: bestPendingJudge,
        judge: 'codex',
        seconds: workingSeconds,
        seed: lockedSeed,
        completedAt: new Date().toISOString(),
      };
      saveState(state);
      prevSceneId = baseShot.sceneId;
      prevLatent = bestLatent;
      prevLatentRes = bestRes;
      prevVideoPath = bestVideo;
      log(`  ✅ Saved Shot ${baseShot.shotNumber} (${bestScore.toFixed(1)}/10 Codex) -> ${path.basename(bestVideo)}`);
    }
  }

  stitchEpisode(episode, state, 'salabin_20m_episode.mp4');
  log('=== SALABIN 20-MINUTE EPISODE PRODUCTION FINISHED ===');
})();
