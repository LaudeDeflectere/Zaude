#!/usr/bin/env node
// Autonomous Salabin Episode 1 Full Production Runner (32 shots, 6 Acts).
// - Anchored to Blender 3D Zuse Family House camera views (outputs/salabin_ep1/set3d/cam*.png)
// - Cheaper generation-time tiers:
//     * hero_dialogue : Pass 1 (360p · 4 steps · full secs + audio hard-cut gate + Claude/Codex >= 7.0) -> Final (640p · 6 steps)
//     * hero_action   : Pass 1 (360p · 4 steps · 2s@12fps + Claude/Codex >= 7.0) -> Final (640p · 6 steps)
//     * cheap_insert  : Single pass (480p · 5 steps · 3.0-3.5s + Claude/Codex >= 7.0)
// - Rotates Claude CLI and Codex CLI as realistic judges (target >= 7.0/10)
// - Saves every learned mistake & fix into memory/rules.json live so Shot N+1 improves automatically
// - Resumable via outputs/salabin_ep1/state.json and auto-stitches final episode at the end.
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

const EP_JSON = path.resolve(ROOT, getArg('--script=', 'scripts/salabin_full_episode.json'));
const OUT_DIR = path.resolve(ROOT, getArg('--out=', 'outputs/salabin_ep1'));
const MANNI_DIR = getArg('--manni-dir=', path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate'));
const START_SHOT = Math.max(1, Number(getArg('--start=', '1')) || 1);
const MAX_SHOTS = Math.max(1, Number(getArg('--max=', '99')) || 99);
const PASS_THRESHOLD = Number(getArg('--threshold=', '7.0')) || 7.0;
const MAX_RETRIES = Number(getArg('--retries=', '2')) || 2;
const RESUME = !args.includes('--no-resume');

fs.mkdirSync(OUT_DIR, { recursive: true });
const STATE_PATH = path.join(OUT_DIR, 'state.json');
const LOG_PATH = path.join(OUT_DIR, 'production.log');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}

function loadState() {
  if (fs.existsSync(STATE_PATH)) {
    try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch { /* ignore */ }
  }
  return { updatedAt: null, completed: {}, attempts: {} };
}

function saveState(state) {
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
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
  if (res && res.ok && videoPath && fs.existsSync(videoPath)) {
    return { ok: true, videoPath, renderSec };
  }
  return { ok: false, error: (res && res.error) || 'Render failed', renderSec };
}

async function judgeWithCli({ agentId, stage, shot, videoPath, bg3dPath, audioCheck }) {
  const sheet = shotCritic.extractContactSheet(videoPath, {
    outDir: path.join(OUT_DIR, 'sheets'),
    stage: stage === 'final' ? 'final' : 'motion',
    prefix: `s${String(shot.shotNumber).padStart(2, '0')}`,
  });
  if (!sheet.ok || !sheet.sheetPath) {
    return { ok: false, agentId, stage, scores: { overall: 0 }, verdict: 'tweak_retry', issues: [sheet.error || 'Sheet extract failed'] };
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
        `THIS IS A FAST LOW-RES PASS-1 PROTOTYPE (${shot.resolution}p, ${shot.steps} steps).`,
        'BE REALISTIC: Do NOT penalize minor low-res softness, fine face detail, or slight compression noise.',
        'Judge STRICTLY on what Pass 1 is meant to prove before spending GPU time on Final:',
        '  1. Room architecture & lighting match the attached 3D house reference (NO impossible daylight windows at night!).',
        '  2. Right characters in clear screen slots, natural 30-45 deg blocking, NO staring into the camera (unless POV/timer-photo).',
        '  3. Core action/blocking is recognizable and on-story.',
        `  4. Shot-specific checklist: ${shot.judgeFocus}`,
        `Pass if overall >= ${PASS_THRESHOLD}/10 so we can safely promote to Final.`,
      ].join('\n')
    : [
        `THIS IS A FINAL/DELIVERY CLIP (${shot.resolution}p, ${shot.steps} steps, ${shot.seconds}s).`,
        'Judge realistically for a 2D anime RefMod video pipeline (Steins;Gate style):',
        '  1. Character RefMod identity & wardrobe consistency.',
        '  2. Room-to-room 3D house continuity vs the attached 3D reference (dark night windows, correct furniture/walls).',
        '  3. Natural acting, atmosphere, dynamic motion, and zero glaring anatomical/prop glitches.',
        `  4. Shot-specific checklist: ${shot.judgeFocus}`,
        `Pass if overall >= ${PASS_THRESHOLD}/10.`,
      ].join('\n');

  const audioNote = audioCheck && audioCheck.hasAudio
    ? `AUDIO CHECK: duration=${audioCheck.duration}s, overall=${audioCheck.overallRmsDb}dB, end120ms=${audioCheck.endRmsDb}dB, trailingSilence=${audioCheck.trailingSilenceSec}s, hardCut=${audioCheck.hardCut}.`
    : 'AUDIO CHECK: silent/ambient shot.';

  const rulesBlock = activeRules.length
    ? `ACTIVE MEMORY RULES:\n${activeRules.map((r) => `- [${r.category}] ${r.fix}`).join('\n')}`
    : '';

  // Send 3D set reference FIRST (if present) + sequential clip frames
  const framePaths = [];
  if (bg3dPath && fs.existsSync(bg3dPath)) framePaths.push(bg3dPath);
  framePaths.push(...(sheet.framePaths || [sheet.sheetPath]).slice(0, 6));

  const judgePrompt = [
    `You are an AI Film Director judging Shot #${shot.shotNumber} ("${shot.summary}") of Salabin Episode 1.`,
    bg3dPath && fs.existsSync(bg3dPath)
      ? 'Image #1 is the 3D House Reference view for this exact room. The remaining images are chronological frames from the generated video.'
      : 'The attached images are chronological frames from the generated video.',
    rubric,
    audioNote,
    rulesBlock,
    `SHOT PROMPT:\n${shot.prompt}`,
    'Return ONLY a single JSON object (no prose outside JSON):',
    '{"scores":{"framing":8,"identity":8,"motion":8,"lighting":8,"promptAdherence":8,"overall":8.0},"verdict":"pass","issues":[],"promptPatch":null,"learnedRule":null}',
    'If verdict is "tweak_retry" (overall < ' + PASS_THRESHOLD + '), provide a concrete concise "promptPatch" (full improved prompt) and optionally a generalizable "learnedRule":{"category":"...","pattern":"...","fix":"..."}.',
  ].filter(Boolean).join('\n\n');

  const run = await shotCritic.runCliAgent(agentId, judgePrompt, {
    cwd: ROOT,
    sheetPath: sheet.sheetPath,
    framePaths,
    timeoutMs: 120000,
  });
  const parsed = shotCritic.parseCriticJson(run.stdout || run.stderr || '', agentId, stage, PASS_THRESHOLD);
  parsed.sheetPath = sheet.sheetPath;
  parsed.visualHash = sheet.visualHash;
  return parsed;
}

function stitchEpisode(episode, state) {
  const ordered = episode.shots
    .map((s) => ({ shot: s, rec: state.completed[String(s.shotNumber)] }))
    .filter((x) => x.rec && x.rec.videoPath && fs.existsSync(x.rec.videoPath));

  if (!ordered.length) {
    log('No completed clips to stitch yet.');
    return null;
  }

  const rawOut = path.join(OUT_DIR, 'salabin_full_episode_raw.mp4');
  const normOut = path.join(OUT_DIR, 'salabin_full_episode.mp4');
  const inputs = [];
  const fc = [];
  const concatInputs = [];

  ordered.forEach(({ rec }, idx) => {
    inputs.push('-i', rec.videoPath);
    const probe = spawnSync('ffprobe', [
      '-v', 'error', '-show_streams', '-show_format', '-of', 'json', rec.videoPath,
    ], { encoding: 'utf8' });
    let dur = 4.0;
    try {
      const meta = JSON.parse(probe.stdout || '{}');
      const ends = (meta.streams || [])
        .filter((st) => st.codec_type === 'video' || st.codec_type === 'audio')
        .map((st) => (parseFloat(st.start_time || '0') || 0) + (parseFloat(st.duration || '0') || 0))
        .filter((x) => x > 0);
      dur = ends.length ? Math.min(...ends) : (parseFloat((meta.format && meta.format.duration) || '4') || 4);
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
    concatInputs.push(`[v${idx}][a${idx}]`);
  });

  fc.push(`${concatInputs.join('')}concat=n=${ordered.length}:v=1:a=1[vout][aout]`);
  log(`Stitching ${ordered.length}/${episode.shots.length} clips into ${rawOut}...`);
  const st = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    ...inputs,
    '-filter_complex', fc.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', rawOut,
  ], { encoding: 'utf8' });

  if (st.status !== 0) {
    log(`Stitch failed: ${st.stderr}`);
    return null;
  }

  // Loudness normalize to -14 LUFS
  const norm = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', rawOut,
    '-c:v', 'copy',
    '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', normOut,
  ], { encoding: 'utf8' });

  if (norm.status === 0 && fs.existsSync(normOut)) {
    log(`ASSEMBLED FINAL EPISODE: ${normOut} (${ordered.length} shots)`);
    return normOut;
  }
  log(`Loudnorm fallback -> ${rawOut}`);
  return rawOut;
}

(async () => {
  const episode = JSON.parse(fs.readFileSync(EP_JSON, 'utf8'));
  const state = loadState();
  const judges = ['claude', 'codex'];
  let judgeCursor = 0;
  const nextJudge = () => judges[(judgeCursor++) % judges.length];

  const targetShots = episode.shots.filter((s) => s.shotNumber >= START_SHOT).slice(0, MAX_SHOTS);
  log(`=== SALABIN FULL EPISODE PRODUCTION START (${targetShots.length} shots, threshold=${PASS_THRESHOLD}/10, judges=claude+codex) ===`);

  for (const baseShot of targetShots) {
    const key = String(baseShot.shotNumber);
    if (RESUME && state.completed[key] && state.completed[key].overall >= PASS_THRESHOLD && fs.existsSync(state.completed[key].videoPath)) {
      log(`SKIP Shot ${baseShot.shotNumber} (already passed ${state.completed[key].overall}/10 -> ${path.basename(state.completed[key].videoPath)})`);
      continue;
    }

    const bg3dPath = baseShot.bg3d ? path.resolve(ROOT, episode.set3dDir, baseShot.bg3d) : null;
    const lockedSeed = 71000 + baseShot.shotNumber * 3571;
    const relevantRules = shotMemory.retrieveRelevantRules(ROOT, {
      prompt: baseShot.prompt,
      mode: 'refmod',
      castCount: (baseShot.refmods || []).length,
      limit: 4,
    });

    let workingPrompt = testingRunner.injectMemoryIntoPrompt(
      `${episode.stylePrefix}\n\n${baseShot.prompt}`,
      relevantRules
    );
    let workingSeconds = Number(baseShot.seconds || 5.0);
    const isDialogue = baseShot.tier === 'hero_dialogue' || testingRunner.shotHasDialogue(baseShot.prompt);

    // Build cost-optimized stage plan for this shot's tier
    const stages = baseShot.tier === 'cheap_insert'
      ? [{ id: 'final', label: `Fast Insert (${workingSeconds}s @ 480p · 5 steps)`, resolution: 480, steps: 5, fps: 24, seconds: workingSeconds }]
      : baseShot.tier === 'hero_dialogue'
        ? [
            { id: 'pass1', label: `Pass 1 · Audio+Layout (${workingSeconds}s @ 360p · 4 steps)`, resolution: 360, steps: 4, fps: 24, seconds: workingSeconds },
            { id: 'final', label: `Pass 2 · Final (${workingSeconds}s @ 640p · 6 steps)`, resolution: 640, steps: 6, fps: 24, seconds: workingSeconds },
          ]
        : [
            { id: 'pass1', label: `Pass 1 · Fast Proto (2.5s @ 360p · 4 steps)`, resolution: 360, steps: 4, fps: 12, seconds: Math.min(2.5, workingSeconds) },
            { id: 'final', label: `Pass 2 · Final (${workingSeconds}s @ 640p · 6 steps)`, resolution: 640, steps: 6, fps: 24, seconds: workingSeconds },
          ];

    log(`\n--- Shot ${baseShot.shotNumber}/${episode.shots.length} [Act ${baseShot.act} · ${baseShot.tier}]: ${baseShot.summary} (seed=${lockedSeed}, bg3d=${baseShot.bg3d}) ---`);

    let bestVideo = null;
    let bestScore = 0;
    let bestJudge = null;
    const learnedRuleIds = [];
    const stageHistory = [];

    for (const st of stages) {
      let passed = false;
      let attempt = 0;

      while (!passed && attempt <= MAX_RETRIES) {
        attempt += 1;
        const agentId = nextJudge();
        const curSec = st.id === 'final' ? workingSeconds : st.seconds;
        const req = {
          mode: 'refmod',
          refmodMode: 'generate',
          refmods: baseShot.refmods,
          prompt: workingPrompt,
          seconds: curSec,
          fps: st.fps,
          resolution: st.resolution,
          quality: String(st.resolution),
          steps: st.steps,
          seed: lockedSeed,
          aspectRatio: '16:9',
          backend: 'tranklena',
        };

        log(`  ▶ ${st.id.toUpperCase()} attempt ${attempt} (${curSec}s @ ${st.resolution}p · ${st.steps} steps, judge=${agentId})`);
        const rend = await renderClip(req);
        if (!rend.ok) {
          log(`  ✗ Render failed (${rend.renderSec}s): ${rend.error}`);
          stageHistory.push({ stage: st.id, attempt, ok: false, error: rend.error });
          break;
        }
        log(`  ✓ Rendered in ${rend.renderSec}s -> ${path.basename(rend.videoPath)}`);

        // Immediate Pass-1 / Final audio hard-cut check ($0 LLM cost)
        let audioCheck = null;
        if (isDialogue && (st.id === 'pass1' || st.id === 'final')) {
          audioCheck = shotCritic.detectAudioHardCut(rend.videoPath);
          log(`  🔊 Audio tail check: hardCut=${audioCheck.hardCut} (end120ms=${audioCheck.endRmsDb}dB, overall=${audioCheck.overallRmsDb}dB, trailSil=${audioCheck.trailingSilenceSec}s)`);
          if (audioCheck.hardCut && attempt <= MAX_RETRIES) {
            workingSeconds = Number((workingSeconds + (audioCheck.recommendedExtraSec || 0.5)).toFixed(1));
            st.seconds = workingSeconds;
            if (!/trailing silent reaction beat/i.test(workingPrompt)) {
              workingPrompt += '\nAUDIO TIMING: Finish the spoken German line completely with at least 0.5s of trailing silent reaction beat before the cut.';
            }
            log(`  ⏩ Early Pass-1 audio hard-cut caught! Bumping duration -> ${workingSeconds}s and retrying before Final.`);
            stageHistory.push({ stage: st.id, attempt, ok: true, audioHardCut: true, bumpedTo: workingSeconds });
            continue;
          }
        }

        const critique = await judgeWithCli({
          agentId,
          stage: st.id,
          shot: { ...baseShot, resolution: st.resolution, steps: st.steps, seconds: curSec, prompt: workingPrompt },
          videoPath: rend.videoPath,
          bg3dPath,
          audioCheck,
        });
        const overall = (critique && critique.scores && Number(critique.scores.overall)) || 0;
        const verdict = overall >= PASS_THRESHOLD ? 'pass' : 'tweak_retry';
        shotMemory.recordAgentScore(ROOT, { agentId, overall, verdict });

        log(`  ⚖️ [${agentId}] ${overall.toFixed(1)}/10 (${verdict}) | issues: ${(critique.issues || []).join('; ') || 'none'}`);
        stageHistory.push({ stage: st.id, attempt, ok: true, agentId, overall, verdict, renderSec: rend.renderSec });

        // Immediately save any generalizable rule learned into Zaude's growing memory
        if (critique && critique.learnedRule && critique.learnedRule.fix) {
          const saved = shotMemory.upsertRule(ROOT, {
            category: critique.learnedRule.category || 'Framing',
            pattern: critique.learnedRule.pattern || (critique.issues && critique.issues[0]) || '',
            fix: critique.learnedRule.fix,
            learnedByAgent: agentId,
          });
          if (saved) {
            learnedRuleIds.push(saved.id);
            log(`  🧠 Memory Rule Saved [${saved.category}]: ${saved.fix}`);
          }
        }

        if (st.id === 'final' && overall >= bestScore) {
          bestScore = overall;
          bestVideo = rend.videoPath;
          bestJudge = agentId;
        }

        if (verdict === 'pass') {
          passed = true;
        } else if (attempt <= MAX_RETRIES && critique && critique.promptPatch) {
          workingPrompt = critique.promptPatch;
          log(`  🔧 Applied ${agentId} promptPatch for retry...`);
        }
      }
    }

    if (bestVideo) {
      const fp = shotMemory.createFingerprint({
        shot: { ...baseShot, seconds: workingSeconds, seed: lockedSeed, prompt: workingPrompt },
        shotNumber: baseShot.shotNumber,
        summary: baseShot.summary,
        stages: stageHistory,
        scores: [{ stage: 'final', agentId: bestJudge, overall: bestScore, verdict: bestScore >= PASS_THRESHOLD ? 'pass' : 'tweak_retry' }],
        learnedRuleIds,
      });
      shotMemory.saveFingerprint(ROOT, fp);
      state.completed[key] = {
        shotNumber: baseShot.shotNumber,
        summary: baseShot.summary,
        videoPath: bestVideo,
        overall: bestScore,
        judge: bestJudge,
        seconds: workingSeconds,
        seed: lockedSeed,
        fingerprintId: fp.fingerprintId,
        completedAt: new Date().toISOString(),
      };
      saveState(state);
      log(`  ✅ Saved Shot ${baseShot.shotNumber} (${bestScore.toFixed(1)}/10 by ${bestJudge}) -> ${path.basename(bestVideo)}`);
    }
  }

  stitchEpisode(episode, state);
  log('=== SALABIN FULL EPISODE PRODUCTION RUN FINISHED ===');
})();
