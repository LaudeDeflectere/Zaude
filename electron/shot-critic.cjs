// Integrated Multi-Agent Visual Critic for Zaude's Progressive Testing Phase.
// Extracts compact contact sheets from rendered clips via ffmpeg, invokes a rotating
// integrated CLI agent (claude / codex / opencode), parses structured 1-10 scores + prompt patches,
// and records who scored each shot for judge calibration.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const aiChat = require('./ai-chat.cjs');
const shotMemory = require('./shot-memory.cjs');

// Extracts a high-density contact sheet JPG + a sequential array of individual frame JPGs
// (so critics can rate dynamic animation, transitions, parallax, and temporal consistency frame-by-frame)
// + a representative mid frame for Shazam-style 64-bit dHash.
function extractContactSheet(videoPath, { outDir, stage = 'framing', prefix = 'shot' } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    return { ok: false, error: `Video not found: ${videoPath}` };
  }
  const dir = outDir || path.join(os.tmpdir(), 'zaude-critic');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  const sheetPath = path.join(dir, `${prefix}_${stage}_${stamp}_sheet.jpg`);
  const midFramePath = path.join(dir, `${prefix}_${stage}_${stamp}_mid.jpg`);
  const framesDir = path.join(dir, `${prefix}_${stage}_${stamp}_frames`);
  fs.mkdirSync(framesDir, { recursive: true });

  const tileMap = { framing: '3x2', motion: '4x3', final: '4x3' };
  const framesMap = { framing: 6, motion: 12, final: 12 };
  const arrayCountMap = { framing: 6, motion: 8, final: 8 };
  const tile = tileMap[stage] || '3x2';
  const count = framesMap[stage] || 6;
  const arrayCount = arrayCountMap[stage] || 6;

  // Probe duration to sample evenly across the clip
  const probe = spawnSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath,
  ], { encoding: 'utf8' });
  const dur = Math.max(0.25, parseFloat(String(probe.stdout || '').trim()) || 1.0);
  const fpsFilter = (count / dur).toFixed(3);

  const ff = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-i', videoPath,
    '-vf', `fps=${fpsFilter},scale=384:-2,tile=${tile}`,
    '-frames:v', '1', '-q:v', '4',
    sheetPath,
  ], { encoding: 'utf8' });

  // Extract a sequential array of individual pictures for frame-by-frame dynamic motion inspection
  const arrFps = (arrayCount / dur).toFixed(3);
  spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-i', videoPath,
    '-vf', `fps=${arrFps},scale=512:-2`,
    '-frames:v', String(arrayCount), '-q:v', '4',
    path.join(framesDir, 'frame_%02d.jpg'),
  ], { encoding: 'utf8' });

  const framePaths = fs.existsSync(framesDir)
    ? fs.readdirSync(framesDir)
        .filter((f) => /^frame_\d+\.jpg$/i.test(f))
        .sort()
        .map((f) => path.join(framesDir, f))
    : [];

  // Also extract a single mid frame for Shazam-style 64-bit dHash
  spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-ss', (dur * 0.5).toFixed(2),
    '-i', videoPath,
    '-frames:v', '1', '-q:v', '4',
    midFramePath,
  ], { encoding: 'utf8' });

  if (ff.status !== 0 || !fs.existsSync(sheetPath)) {
    // Fallback: single first frame if clip is ultra-short
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', videoPath, '-frames:v', '1', '-q:v', '4', sheetPath], { encoding: 'utf8' });
  }
  const visualHash = shotMemory.computeVisualHash(fs.existsSync(midFramePath) ? midFramePath : sheetPath);
  return {
    ok: fs.existsSync(sheetPath),
    sheetPath: fs.existsSync(sheetPath) ? sheetPath : null,
    framePaths,
    midFramePath: fs.existsSync(midFramePath) ? midFramePath : null,
    visualHash,
    duration: dur,
  };
}

function buildCriticPrompt({ stage, shot, sheetPath, framePaths = [], activeRules = [], passThreshold = 7.5 }) {
  const stageFocus = {
    framing: 'STAGE 1 (FEW-FRAME FRAMING CHECK): Focus strictly on composition, camera angle, character presence/count, likeness, room layout, and lighting. Ignore minor motion roughness because this is only ~6 frames.',
    motion: 'STAGE 2 (1-2s MOTION CHECK): Inspect the sequential frame array chronologically from frame_01 to the last frame. Rate dynamic animation fluidity, hand/body transitions, background parallax direction, and identity persistence.',
    final: 'STAGE 3 (FINAL PRODUCTION CHECK): Inspect both the 12-tile contact sheet and sequential frame array chronologically. Score full cinematic quality — framing, likeness, dynamic animation fluidity, background parallax, temporal consistency, lighting/reflections, props, and prompt adherence.',
  }[stage] || 'Score overall video frame quality.';

  const rulesBlock = activeRules.length
    ? `\nACTIVE MEMORY RULES ALREADY KNOWN:\n${activeRules.map((r) => `- [${r.category}] ${r.fix}`).join('\n')}\n`
    : '';

  const focusChecklist = [
    'DEEP QUALITY CHECKLIST (catch subtle/obscure AI & dynamic animation defects):',
    '1. DYNAMIC ANIMATION & TRANSITIONS: Compare consecutive sequential frames (frame_01 -> frame_02 -> ... -> last). Verify real fluid limb/body/camera progression — flag frozen/static poses, sudden hand/prop teleporting, or morphing joints.',
    '2. BACKGROUND PARALLAX & MOTION DIRECTION: When a character runs, walks, or moves forward, verify the background scrolls strictly OPPOSITE to their travel direction (correct parallax/optical flow) — flag any reverse-scrolling background, moonwalking, or contradictory camera/subject motion.',
    '3. LIGHTING: Check light direction, warm vs cool color temperature motivation, rim lighting on hair/face, and contact shadows — flag flat, mismatched, or flickering lighting across frames.',
    '4. HELD OBJECTS & HAND CONTINUITY: Verify ONLY props belonging to THIS shot appear (zero leftover props from earlier scenes), held cleanly in the named hand without morphing, melting, or teleporting.',
    '5a. FACE: Compare each visible face with its canonical plates and the preceding approved frame. Inspect individual fringe tufts, hair hue, eye shape and spacing, jaw, nose and apparent age. A smooth helmet fringe replacing a layered silhouette fails identity. Check every sampled tile.',
    '5b. ART STYLE: Independently judge line weight, shadow shape and number of cel tones, highlight size, palette, facial proportions and painted backgrounds. Distinguish relighting from redrawing. Give the first offending frame and reason in issues. If a required comparison is impossible, use tweak_retry. Overall quality cannot excuse drift.',
    '5. ART STYLE FIDELITY: Respect the native art style of the RefMods (e.g. 2D anime illustration if the RefMods are 2D anime) — do NOT penalize 2D anime RefMods for being 2D.',
  ].join('\n');

  const frameListBlock = Array.isArray(framePaths) && framePaths.length
    ? `Sequential animation frames in exact chronological order (${framePaths.length} pictures):\n${framePaths.map((p, idx) => `  [${idx + 1}] ${p}`).join('\n')}`
    : '';

  return [
    'You are an expert AI Film Director & Visual QA Critic inside Zaude.',
    stageFocus,
    focusChecklist,
    `Overview contact sheet image: ${sheetPath}`,
    frameListBlock,
    `Pass threshold: ${passThreshold}/10.`,
    `Shot mode: ${shot.mode || 'refmod'} | Resolution: ${shot.resolution || 640}p | FPS: ${shot.fps || 24} | Duration: ${shot.seconds || 5}s`,
    `Cast RefMods: ${(shot.refmods || []).map((r) => `${r.name || r.file} (id=${r.identityStrength ?? 1})`).join(', ') || 'None'}`,
    `Shot Prompt:\n${shot.prompt || ''}`,
    'Set criticalFailure true for wrong location, identity or wardrobe, inherited opening frames, incomplete action, or a repeated completed action. Explain the visible evidence and time in issues.',
    rulesBlock,
    'Return ONLY a single valid JSON object wrapped in ```json ... ``` with this exact schema:',
    '```json',
    '{',
    '  "scores": { "framing": 8, "identity": 8, "artStyle": 8, "motion": 8, "dynamicMotion": 8, "backgroundParallax": 8, "temporalConsistency": 8, "lighting": 8, "promptAdherence": 8, "overall": 8.0 },',
    '  "verdict": "pass" | "tweak_retry" | "fail",',
    '  "criticalFailure": false,',
    '  "issues": ["concise issue #1 if any"],',
    '  "promptPatch": "improved full prompt if verdict is tweak_retry, else empty string",',
    '  "settingsPatch": { "identityStrength": null, "steps": null },',
    '  "learnedRule": { "category": "Framing", "pattern": "what caused the issue or success", "fix": "concise reusable guardrail for future shots" }',
    '}',
    '```',
  ].join('\n');
}

function extractLastJsonObject(txt) {
  const fencedAll = [...txt.matchAll(/```json\s*([\s\S]*?)```/gi)];
  for (let i = fencedAll.length - 1; i >= 0; i--) {
    try { return JSON.parse(fencedAll[i][1].trim()); } catch { /* try previous */ }
  }
  // Scan backwards for balanced JSON objects containing "scores" (handles CLIs like Codex that echo output twice)
  for (let end = txt.lastIndexOf('}'); end >= 0; end = txt.lastIndexOf('}', end - 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = end; i >= 0; i--) {
      const ch = txt[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '}') depth++;
      else if (ch === '{') {
        depth--;
        if (depth === 0) {
          const candidate = txt.slice(i, end + 1);
          if (candidate.includes('"scores"')) {
            try { return JSON.parse(candidate); } catch { /* keep scanning */ }
          }
          break;
        }
      }
    }
  }
  return null;
}

function parseCriticJson(rawText, agentId, stage, passThreshold = 7.5) {
  const txt = String(rawText || '');
  const parsed = extractLastJsonObject(txt);
  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      agentId,
      stage,
      scores: { framing: 7, identity: 7, motion: 7, lighting: 7, promptAdherence: 7, overall: 7.0 },
      verdict: 'tweak_retry',
      issues: ['Critic did not return valid JSON; kept raw notes.'],
      promptPatch: '',
      settingsPatch: {},
      learnedRule: null,
      raw: txt.slice(0, 800),
    };
  }
  const s = parsed.scores || {};
  const clamp = (v) => Math.max(1, Math.min(10, Number(v) || 7));
  const scores = {
    framing: clamp(s.framing),
    identity: clamp(s.identity),
    artStyle: Number.isFinite(s.artStyle) ? clamp(s.artStyle) : null,
    motion: clamp(s.motion),
    dynamicMotion: s.dynamicMotion != null ? clamp(s.dynamicMotion) : clamp(s.motion),
    backgroundParallax: s.backgroundParallax != null ? clamp(s.backgroundParallax) : clamp(s.motion),
    temporalConsistency: s.temporalConsistency != null ? clamp(s.temporalConsistency) : clamp(s.identity),
    lighting: clamp(s.lighting),
    promptAdherence: clamp(s.promptAdherence),
    overall: s.overall != null
      ? Math.round(clamp(s.overall) * 10) / 10
      : Math.round(((clamp(s.framing) + clamp(s.identity) + clamp(s.motion) + clamp(s.lighting) + clamp(s.promptAdherence)) / 5) * 10) / 10,
  };
  const below = (v) => !Number.isFinite(v) || v < passThreshold || v > 10;
  let verdict = String(parsed.verdict || '').toLowerCase();
  if (!['pass', 'tweak_retry', 'fail'].includes(verdict)) {
    verdict = 'tweak_retry';
  }
  if (verdict === 'pass' && ((stage === 'final' && (below(s.artStyle) || below(s.identity))) ||
      (s.artStyle != null && below(s.artStyle)) || (s.identity != null && below(s.identity)))) verdict = 'fail';
  if (verdict === 'pass' && (scores.overall < passThreshold || parsed.criticalFailure === true ||
      !Number.isFinite(s.overall) || s.overall > 10 || parsed.severity === 'critical')) verdict = 'fail';
  return {
    ok: true,
    agentId,
    stage,
    scores,
    overall: scores.overall,
    verdict,
    issues: Array.isArray(parsed.issues) ? parsed.issues.map(String).slice(0, 6) : [],
    promptPatch: typeof parsed.promptPatch === 'string' ? parsed.promptPatch.trim() : '',
    settingsPatch: (parsed.settingsPatch && typeof parsed.settingsPatch === 'object') ? parsed.settingsPatch : {},
    learnedRule: (parsed.learnedRule && parsed.learnedRule.fix) ? parsed.learnedRule : null,
  };
}

function runCliAgent(agentId, prompt, { cwd, sheetPath = null, framePaths = [], timeoutMs = 120000 } = {}) {
  const cmd = aiChat.buildCliCommand({ provider: agentId, prompt });
  if (!cmd) return Promise.resolve({ ok: false, error: `Unknown critic agent: ${agentId}`, stdout: '' });
  const args = [...cmd.args];
  const images = (Array.isArray(framePaths) && framePaths.length)
    ? framePaths
    : (sheetPath ? [sheetPath] : []);
  if (images.length) {
    if (agentId === 'codex') {
      // Pass the entire sequential frame array via Codex's variadic `-i <f1> <f2> ... --` flag
      args.splice(args.length - 1, 0, ...images.flatMap(img => ['-i', img]), '--');
    } else if (agentId === 'opencode') {
      const fArgs = [];
      for (const img of images) fArgs.push('-f', img);
      args.splice(args.length - 1, 0, ...fArgs);
    }
  }
  let spawnBin = cmd.bin;
  let spawnArgs = args;
  if (process.platform === 'win32' && agentId === 'codex') {
    const codexJs = path.join(path.dirname(process.execPath), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (fs.existsSync(codexJs)) {
      spawnBin = process.execPath;
      spawnArgs = [codexJs, ...args];
    }
  }
  return new Promise((resolve) => {
    const child = spawn(spawnBin, spawnArgs, {
      cwd: cwd || process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      resolve({ ok: false, error: `Critic ${agentId} timed out after ${timeoutMs}ms`, stdout, stderr });
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message, stdout, stderr });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

async function critiqueStage({ appRoot, agentId = 'claude', stage = 'framing', shot, videoPath, passThreshold = 7.5, cwd, cliRunner = runCliAgent }) {
  const sheet = extractContactSheet(videoPath, {
    outDir: path.join(shotMemory.memoryDir(appRoot), 'sheets'),
    stage,
    prefix: `shot${shot.shotNumber || 1}`,
  });
  if (!sheet.ok || !sheet.sheetPath) {
    return { ok: false, agentId, stage, error: sheet.error || 'Could not extract contact sheet' };
  }

  const activeRules = shotMemory.retrieveRelevantRules(appRoot, {
    prompt: shot.prompt,
    mode: shot.mode,
    castCount: (shot.refmods || []).length,
    limit: 6,
  });
  const faces = shot.canonicalCharacterRefs || shot.canonical_character_refs || [];
  const styles = shot.canonicalStyleRefs || shot.canonical_style_refs || [];
  const prev = shot.previousApprovedFrame || shot.prev_shot_last_frame;
  const refs = [...faces, ...styles, ...(prev ? [prev] : [])];
  let images = sheet.framePaths || [];
  let legend = '';
  if (refs.length || shot.requireLookReview) {
    const hold = error => ({ ok: false, verdict: 'fail', error, issues: [error], agentId, stage });
    if (!styles.length || (!faces.length && shot.faceRequired !== false) ||
        refs.some(f => !fs.existsSync(f) || !fs.statSync(f).isFile())) return hold('Missing approved face or style evidence');
    const dir = fs.mkdtempSync(path.join(path.dirname(sheet.sheetPath), 'look-'));
    const dense = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-i', videoPath,
      '-vf', "select='not(mod(n,5))',scale=320:180,tile=4x6", '-fps_mode', 'passthrough',
      '-q:v', '2', path.join(dir, '%06d.jpg')], {encoding: 'utf8'});
    const pages = fs.readdirSync(dir).sort().map(f => path.join(dir, f));
    if (dense.status !== 0 || !pages.length) return hold('Missing 120-frame review blocks');
    images = [...refs, ...pages];
    legend = [
      'Attached images in order. Reference plates are separate from animation samples.',
      'Face references ' + JSON.stringify(faces), 'Style references ' + JSON.stringify(styles),
      'Previous approved frame ' + (prev || 'none'),
      'Review page paths ' + JSON.stringify(pages),
      'Remaining images are chronological blocks of 120 source frames. Read 4 columns by 6 rows, every fifth frame from zero. Ignore unused tail cells.',
      'Check continuity within each block and across cuts. For a face-free shot, identity means correct subject and absence of unexpected faces.'
    ].join('\n');
  }
  const prompt = legend + '\n' + buildCriticPrompt({ stage, shot, sheetPath: sheet.sheetPath, framePaths: refs.length ? [] : images, activeRules, passThreshold });
  const run = await cliRunner(agentId, prompt, { cwd, sheetPath: sheet.sheetPath, framePaths: images });
  const critique = parseCriticJson(run.stdout || run.stderr || '', agentId, stage, passThreshold);
  critique.sheetPath = sheet.sheetPath;
  critique.framePaths = images;
  critique.visualHash = sheet.visualHash;
  critique.duration = sheet.duration;
  return critique;
}

// Fast deterministic Pass-1 audio hard-cut detector (<0.3s, $0 LLM cost).
// Checks if active speech energy slams right into EOF with < minHeadroomSec of trailing
// silence, so dialogue shots can catch truncated lines on Pass 1 before later passes/upscales.
function detectAudioHardCut(videoPath, {
  tailWindowSec = 0.25,
  endWindowSec = 0.12,
  minHeadroomSec = 0.25,
  silenceNoiseDb = -30,
  minOverallRmsDb = -36,
  minEndRmsDb = -24,
  maxDropFromOverallDb = 6.0,
} = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    return { ok: false, hasAudio: false, hardCut: false, error: `Video not found: ${videoPath}` };
  }
  const probe = spawnSync('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', videoPath,
  ], { encoding: 'utf8' });
  if (probe.status !== 0) {
    return { ok: false, hasAudio: false, hardCut: false, error: (probe.stderr || 'ffprobe failed').trim() };
  }
  let meta;
  try { meta = JSON.parse(probe.stdout || '{}'); } catch {
    return { ok: false, hasAudio: false, hardCut: false, error: 'Invalid ffprobe JSON' };
  }
  const aStream = (meta.streams || []).find((s) => s.codec_type === 'audio');
  if (!aStream) {
    return { ok: true, hasAudio: false, hardCut: false, duration: 0, recommendedExtraSec: 0 };
  }
  const duration = parseFloat(aStream.duration || (meta.format && meta.format.duration) || '0') || 0;
  if (duration < 1.0) {
    return { ok: true, hasAudio: true, hardCut: false, duration, recommendedExtraSec: 0, reason: 'Clip shorter than 1.0s' };
  }

  const measureRms = (start, end) => {
    const res = spawnSync('ffmpeg', [
      '-v', 'error', '-i', videoPath, '-af',
      `atrim=${start.toFixed(3)}:${end.toFixed(3)},asetpts=PTS-STARTPTS,astats=metadata=1:reset=0,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
      '-f', 'null', '-',
    ], { encoding: 'utf8' });
    const lines = String(res.stdout || '').split(/\r?\n/).filter((l) => l.includes('RMS_level='));
    if (!lines.length) return -99;
    const raw = lines[lines.length - 1].split('=')[1].trim();
    const val = parseFloat(raw);
    return Number.isFinite(val) ? val : -99;
  };

  const overallRmsDb = Number(measureRms(0, duration).toFixed(1));
  const tailRmsDb = Number(measureRms(Math.max(0, duration - tailWindowSec), duration).toFixed(1));
  const endRmsDb = Number(measureRms(Math.max(0, duration - endWindowSec), duration).toFixed(1));

  const sil = spawnSync('ffmpeg', [
    '-i', videoPath, '-af', `silencedetect=noise=${silenceNoiseDb}dB:d=0.12`, '-f', 'null', '-',
  ], { encoding: 'utf8' });
  const stderr = String(sil.stderr || '');
  const starts = [...stderr.matchAll(/silence_start:\s*(\d+\.?\d*)/g)].map((m) => parseFloat(m[1]));
  const ends = [...stderr.matchAll(/silence_end:\s*(\d+\.?\d*)/g)].map((m) => parseFloat(m[1]));
  let trailingSilenceSec = 0;
  if (starts.length) {
    if (starts.length > ends.length) {
      trailingSilenceSec = Math.max(0, duration - starts[starts.length - 1]);
    } else if (ends.length && Math.abs(duration - ends[ends.length - 1]) < 0.06) {
      trailingSilenceSec = Math.max(0, ends[ends.length - 1] - starts[starts.length - 1]);
    }
  }
  trailingSilenceSec = Number(trailingSilenceSec.toFixed(2));

  const hardCut = (
    overallRmsDb > minOverallRmsDb
    && trailingSilenceSec < minHeadroomSec
    && endRmsDb > minEndRmsDb
    && endRmsDb >= (overallRmsDb - maxDropFromOverallDb)
  );
  const recommendedExtraSec = hardCut ? 0.5 : 0;
  const reason = hardCut
    ? `Audio hard-cut at EOF: final ${Math.round(endWindowSec * 1000)}ms is ${endRmsDb} dB (overall ${overallRmsDb} dB, trailing silence ${trailingSilenceSec}s < ${minHeadroomSec}s). Add +${recommendedExtraSec}s headroom.`
    : `Clean audio tail (${trailingSilenceSec}s trailing silence, final ${Math.round(endWindowSec * 1000)}ms ${endRmsDb} dB).`;

  return {
    ok: true,
    hasAudio: true,
    duration: Number(duration.toFixed(3)),
    overallRmsDb,
    tailRmsDb,
    endRmsDb,
    trailingSilenceSec,
    hardCut,
    recommendedExtraSec,
    reason,
  };
}

module.exports = {
  extractContactSheet,
  detectAudioHardCut,
  buildCriticPrompt,
  parseCriticJson,
  runCliAgent,
  critiqueStage,
};
