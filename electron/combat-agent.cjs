// Background AI Agent Engine for Zaude Combat & Combat Memory.
// Uses whichever local CLI agent is available (Codex, Claude, Antigravity `agy`, or OpenCode)
// to power three compounding memory loops:
//   1. Post-generation Auto-Audit (verify generated video matches prompt + hit-feedback)
//   2. Export-Triggered Positive Feedback (detect AI clips in exported videos -> analyze -> save to memory)
//   3. 30-Second Reference Video -> Move Discovery & Multi-Angle Generalization
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const aiChat = require('./ai-chat.cjs');
const combatMemory = require('./combat-memory.cjs');
const combatRunner = require('./combat-runner.cjs');
const shotMemory = require('./shot-memory.cjs');

const MEMORY_DIR = path.join(__dirname, '..', 'memory');
const SHEETS_DIR = path.join(MEMORY_DIR, 'sheets');
const EXPORT_WINS_DIR = path.join(MEMORY_DIR, 'exported-wins');

const AGENT_ORDER = ['codex', 'claude', 'agy', 'opencode'];

function detectCombatAgents() {
  const status = aiChat.detectProviders();
  const map = {};
  for (const p of status.providers || []) {
    map[p.id] = { id: p.id, label: p.label, available: Boolean(p.available), path: p.path || null };
  }
  const agy = status.antigravity || {};
  map.agy = { id: 'agy', label: 'Antigravity (agy)', available: Boolean(agy.available), path: agy.path || null };
  return AGENT_ORDER.map((id) => map[id]).filter(Boolean);
}

function pickAvailableAgent(preferred = 'auto') {
  const agents = detectCombatAgents();
  if (preferred && preferred !== 'auto') {
    const exact = agents.find((a) => a.id === preferred && a.available);
    if (exact) return exact.id;
  }
  const first = agents.find((a) => a.available);
  return first ? first.id : null;
}

function extractContactSheet(videoPath, { cols = 4, rows = 3, width = 384, outPrefix = 'combat' } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) return { ok: false, error: 'Video file not found' };
  fs.mkdirSync(SHEETS_DIR, { recursive: true });
  const total = cols * rows;

  // Probe duration via ffprobe
  let dur = 3.0;
  try {
    const pr = spawnSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath,
    ], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const parsed = parseFloat((pr.stdout || '').trim());
    if (Number.isFinite(parsed) && parsed > 0.2) dur = parsed;
  } catch { /* default 3.0 */ }

  const fps = Math.max(0.25, total / Math.max(0.5, dur));
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const sheetPath = path.join(SHEETS_DIR, `${outPrefix}_${stamp}.jpg`);
  const vf = `fps=${fps.toFixed(4)},scale=${width}:-1,tile=${cols}x${rows}`;
  const res = spawnSync('ffmpeg', [
    '-y', '-i', videoPath, '-vf', vf, '-frames:v', '1', '-q:v', '3', sheetPath,
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });

  if (res.status !== 0 || !fs.existsSync(sheetPath)) {
    return { ok: false, error: `ffmpeg sheet failed: ${(res.stderr || '').slice(0, 200)}` };
  }
  return { ok: true, sheetPath, durationSec: dur };
}

function extractLastJsonObject(text) {
  const s = String(text || '');
  let lastObj = null;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < s.length; j++) {
      const ch = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const candidate = s.slice(i, j + 1);
            try {
              const parsed = JSON.parse(candidate);
              if (parsed && typeof parsed === 'object') lastObj = parsed;
            } catch { /* keep scanning */ }
            break;
          }
        }
      }
    }
  }
  return lastObj;
}

function buildAgentCommand(agentId, prompt, imagePaths = []) {
  const imgs = (imagePaths || []).filter((p) => p && fs.existsSync(p));
  if (agentId === 'codex') {
    const args = ['exec', '--skip-git-repo-check'];
    for (const img of imgs) args.push('-i', img);
    args.push('--', prompt);
    return { bin: 'codex', args };
  }
  if (agentId === 'claude') {
    return { bin: 'claude', args: ['-p', prompt] };
  }
  if (agentId === 'opencode') {
    const args = ['run', '--archived'];
    for (const img of imgs) args.push('-f', img);
    args.push(prompt);
    return { bin: 'opencode', args };
  }
  if (agentId === 'agy') {
    return { bin: 'agy', args: ['chat', '--no-stream', prompt] };
  }
  return null;
}

function runAgentJson({ agentId, prompt, imagePaths = [], timeoutMs = 180000 }) {
  return new Promise((resolve) => {
    const cmd = buildAgentCommand(agentId, prompt, imagePaths);
    if (!cmd) return resolve({ ok: false, error: `Unsupported agent: ${agentId}` });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(cmd.bin, cmd.args, { windowsHide: true });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve({ ok: false, error: `Agent ${agentId} timed out`, stdout, stderr });
      }
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: err.message });
      }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const parsed = extractLastJsonObject(stdout) || extractLastJsonObject(stderr);
      if (parsed) return resolve({ ok: true, agent: agentId, data: parsed, raw: stdout });
      resolve({ ok: false, agent: agentId, error: `Agent ${agentId} exited (${code}) without valid JSON`, raw: stdout.slice(-500) });
    });
  });
}

function readClipSidecar(clipPath) {
  if (!clipPath) return null;
  const jsonPath = clipPath.replace(/\.(mp4|mov|mkv|webm)$/i, '.json');
  try {
    if (fs.existsSync(jsonPath)) return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch { /* ignore */ }
  return null;
}

function collectExportedAiClips({ clips = [], rangeStart = null, rangeEnd = null }) {
  const hasRange = rangeStart != null && rangeEnd != null && Number(rangeEnd) > Number(rangeStart);
  const wStart = hasRange ? Number(rangeStart) : -Infinity;
  const wEnd = hasRange ? Number(rangeEnd) : Infinity;

  const seen = new Set();
  const winners = [];
  for (const c of clips || []) {
    if (!c || !c.path || c.generating) continue;
    if (c.kind && c.kind !== 'video') continue;
    const cStart = Number(c.start || 0);
    const cDur = Number(c.dur || 0);
    const cEnd = cStart + cDur;
    if (hasRange && (cEnd <= wStart || cStart >= wEnd)) continue;

    const sidecar = readClipSidecar(c.path);
    const isAi = Boolean(
      sidecar
      || (c.id && String(c.id).startsWith('gen-'))
      || c.latent
      || /combat_|mannimmate|outputs/i.test(String(c.path))
    );
    if (!isAi || seen.has(c.path)) continue;
    seen.add(c.path);
    winners.push({
      clipId: c.id || '',
      clipPath: c.path,
      start: cStart,
      dur: cDur,
      sidecar,
    });
  }
  return winners;
}

// ---------- LOOP 1: Post-Generation Auto-Audit ----------
async function auditGeneration({
  clipPath,
  prompt,
  recipe = {},
  preferredAgent = null,
  onEvent = () => {},
}) {
  const mem = combatMemory.loadCombatMemory();
  const agentId = pickAvailableAgent(preferredAgent || mem.settings.preferredAgent);
  if (!agentId) {
    return { ok: false, skipped: true, reason: 'No local CLI agent (codex/claude/agy/opencode) found' };
  }

  onEvent({ type: 'audit_start', clipPath, agent: agentId });
  const sheet = extractContactSheet(clipPath, { cols: 4, rows: 2, width: 384, outPrefix: 'audit' });
  if (!sheet.ok) {
    onEvent({ type: 'audit_error', clipPath, error: sheet.error });
    return sheet;
  }

  const evalPrompt = [
    `Inspect the contact sheet image at: ${sheet.sheetPath}`,
    'You are the Zaude Combat Memory Auditor. Compare the generated video frames against the prompt below.',
    `PROMPT:\n${String(prompt || '').slice(0, 1200)}`,
    'Check specifically:',
    '1. Did the requested combat move/action actually happen clearly without ghosting?',
    '2. Was physical HIT-FEEDBACK visible (recoil, stagger, flinch — not static tanking)?',
    '3. Did the camera angle and movement direction match the prompt?',
    'Return ONLY a single valid JSON object with keys:',
    '{"verdict":"pass"|"retry"|"fail","score":0-10,"hitFeedbackScore":0-10,"matchedAngle":"wide_profile|low_3_4|overhead_90|ots|low_wide","matchedDirection":"L_to_R|R_to_L|forward|backward|lateral","summary":"1-2 sentences","learnedRule":"optional reusable rule if score>=7.5 or a concrete fix if failed"}',
  ].join('\n\n');

  const res = await runAgentJson({ agentId, prompt: evalPrompt, imagePaths: [sheet.sheetPath] });
  if (!res.ok) {
    onEvent({ type: 'audit_error', clipPath, agent: agentId, error: res.error });
    return res;
  }

  const d = res.data || {};
  const score = Number(d.score || 0);
  const verdict = d.verdict === 'pass' && score >= 7.5 && score <= 10 && !d.criticalFailure ? 'pass' : (d.verdict === 'retry' ? 'retry' : 'fail');
  const saved = combatMemory.recordAuditResult({
    clipPath,
    prompt,
    methodId: recipe.combatMethod || recipe.methodId || '',
    moveId: recipe.moveId || '',
    angle: d.matchedAngle || recipe.angle || '',
    direction: d.matchedDirection || recipe.direction || '',
    agent: agentId,
    verdict,
    score,
    hitFeedbackScore: Number(d.hitFeedbackScore || 0),
    summary: d.summary || '',
    learnedRule: d.learnedRule || '',
    sheetPath: sheet.sheetPath,
  });

  if (d.learnedRule && verdict === 'pass') {
    try {
      shotMemory.upsertRule({
        category: 'Combat',
        pattern: `Verified combat generation (${recipe.combatMethod || 'H3'}): ${String(prompt || '').slice(0, 90)}`,
        fix: String(d.learnedRule),
        tags: ['combat', 'verified', recipe.combatMethod || 'h3'].filter(Boolean),
        confidence: 0.85,
        learnedByAgent: agentId,
      });
    } catch { /* non-fatal */ }
  }

  onEvent({ type: 'audit_done', item: saved.item, memory: saved.memory });
  return { ok: true, item: saved.item };
}

// ---------- LOOP 2: Export-Triggered Implicit Positive Feedback ----------
async function onProjectExported({
  exportPath,
  clips = [],
  rangeStart = null,
  rangeEnd = null,
  onEvent = () => {},
}) {
  const mem = combatMemory.loadCombatMemory();
  if (!mem.settings.learnFromExports) {
    return { ok: true, skipped: true, reason: 'learnFromExports disabled' };
  }

  const aiClips = collectExportedAiClips({ clips, rangeStart, rangeEnd });
  if (!aiClips.length) {
    return { ok: true, skipped: true, reason: 'No AI-generated clips found in export' };
  }

  fs.mkdirSync(EXPORT_WINS_DIR, { recursive: true });
  const agentId = pickAvailableAgent(mem.settings.preferredAgent);
  onEvent({ type: 'export_learn_start', exportPath, clipCount: aiClips.length, agent: agentId || 'metadata-only' });

  const results = [];
  // Analyze up to 6 exported AI shots per export in the background
  for (const c of aiClips.slice(0, 6)) {
    const meta = c.sidecar || {};
    const prompt = meta.prompt || meta.rawPrompt || '';
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const winMetaPath = path.join(EXPORT_WINS_DIR, `win_${stamp}.json`);
    fs.writeFileSync(winMetaPath, JSON.stringify({
      exportPath,
      clipPath: c.clipPath,
      meta,
      capturedAt: new Date().toISOString(),
    }, null, 2), 'utf8');

    let agentAnalysis = 'User included this generated shot in a final video export (implicit positive signal).';
    let detectedMoveName = '';
    let learnedRule = '';

    if (agentId && fs.existsSync(c.clipPath)) {
      const sheet = extractContactSheet(c.clipPath, { cols: 4, rows: 2, width: 384, outPrefix: 'export_win' });
      if (sheet.ok) {
        const analyzePrompt = [
          `Inspect the contact sheet image at: ${sheet.sheetPath}`,
          'The user KEPT and EXPORTED this AI-generated shot in their final video project — meaning it WORKED well.',
          `ORIGINAL PROMPT: ${prompt || '(no sidecar prompt)'}`,
          `METHOD/LORAS: ${JSON.stringify({ method: meta.combatMethod || '', loras: meta.loras || [] })}`,
          'Briefly analyze WHY this shot worked (action clarity, hit-feedback, framing, continuity) and extract one reusable rule or move insight.',
          'Return ONLY a single JSON object:',
          '{"analysis":"1-2 sentences on why it worked","detectedMoveName":"short move name or empty","category":"strike|evasion|grapple|special|boss","hitFeedback":"what physical feedback made it sell","learnedRule":"1 concise actionable rule for future prompts"}',
        ].join('\n\n');

        const res = await runAgentJson({ agentId, prompt: analyzePrompt, imagePaths: [sheet.sheetPath] });
        if (res.ok && res.data) {
          agentAnalysis = res.data.analysis || agentAnalysis;
          detectedMoveName = res.data.detectedMoveName || '';
          learnedRule = res.data.learnedRule || '';
        }
      }
    }

    const saved = combatMemory.recordExportWin({
      exportPath,
      clipPath: c.clipPath,
      savedCopyPath: winMetaPath,
      prompt,
      methodId: meta.combatMethod || '',
      loras: meta.loras || [],
      moveId: meta.moveId || '',
      agent: agentId || 'local',
      agentAnalysis,
      detectedMoveName,
      learnedRule,
    });

    if (learnedRule) {
      try {
        shotMemory.upsertRule({
          category: 'Combat',
          pattern: `Exported user-approved shot (${detectedMoveName || meta.combatMethod || 'AI clip'})`,
          fix: learnedRule,
          tags: ['combat', 'exported-win', meta.combatMethod || 'h3'].filter(Boolean),
          confidence: 0.95,
          learnedByAgent: agentId || 'user-export',
        });
      } catch { /* non-fatal */ }
    }
    results.push(saved.item);
  }

  onEvent({ type: 'export_learn_done', exportPath, count: results.length, memory: combatMemory.loadCombatMemory() });
  return { ok: true, count: results.length, results };
}

// ---------- LOOP 3: 30-Second Reference Video -> Move Discovery & Multi-Angle Generalization ----------
async function discoverMoveFromVideo({
  videoPath,
  targetName = '',
  refmods = [],
  autoRenderAngles = false,
  methodId = 'm2_denomix_8step_wushu',
  outDir = null,
  onEvent = () => {},
}) {
  const mem = combatMemory.loadCombatMemory();
  const agentId = pickAvailableAgent(mem.settings.preferredAgent);
  if (!agentId) {
    return { ok: false, error: 'No local AI CLI agent (codex/claude/agy/opencode) is installed.' };
  }

  onEvent({ type: 'discover_progress', step: 'extract', message: `Extracting 12-frame motion strip from ${path.basename(videoPath)}…` });
  const sheet = extractContactSheet(videoPath, { cols: 4, rows: 3, width: 384, outPrefix: 'discover' });
  if (!sheet.ok) return sheet;

  onEvent({ type: 'discover_progress', step: 'analyze', message: `Analyzing motion & move mechanics with ${agentId}…` });
  const discoverPrompt = [
    `Inspect the 12-frame sequential contact sheet at: ${sheet.sheetPath}`,
    targetName ? `User hint for move name: "${targetName}"` : 'Invent a clear, reusable martial-arts move name.',
    'Analyze the core atomic combat move/motion shown in this reference video (DO NOT copy the specific character IP or scenery — abstract the universal body mechanics so we can trigger this exact move from ANY angle and ANY direction).',
    'Return ONLY a single valid JSON object with keys:',
    JSON.stringify({
      name: 'Short descriptive move name (e.g. Backward Combat Roll Evade)',
      category: 'strike|evasion|grapple|special|boss',
      description: '1-2 sentences describing the core biomechanics',
      entryState: 'snake_case starting stance/pose',
      exitState: 'snake_case ending stance/pose',
      hitFeedback: 'Concrete physical reaction/impact feedback (no video-game health-bar no-selling)',
      promptTemplate: 'Universal prompt template using {ATTACKER}, {DEFENDER}, {DIRECTION} placeholders',
      angleVariants: [
        { angle: 'wide_profile', direction: 'L_to_R', prompt: 'Complete 3.0s MiniMax H3 prompt executing this exact move from wide eye-level profile L->R with crisp hit-feedback' },
        { angle: 'low_3_4', direction: 'R_to_L', prompt: 'Complete 3.0s MiniMax H3 prompt executing this exact move from low-angle 3/4 R->L with crisp hit-feedback' },
        { angle: 'overhead_90', direction: 'forward', prompt: 'Complete 3.0s MiniMax H3 prompt executing this exact move from 90-degree top-down overhead or OTS with crisp hit-feedback' },
      ],
    }, null, 2),
  ].join('\n\n');

  const res = await runAgentJson({ agentId, prompt: discoverPrompt, imagePaths: [sheet.sheetPath], timeoutMs: 240000 });
  if (!res.ok || !res.data) {
    onEvent({ type: 'discover_error', error: res.error || 'Agent failed to analyze reference video' });
    return { ok: false, error: res.error || 'Agent failed to analyze reference video' };
  }

  const d = res.data;
  const saved = combatMemory.upsertMove({
    name: targetName || d.name || 'Discovered Combat Move',
    category: d.category || 'strike',
    description: d.description || '',
    entryState: d.entryState || 'neutral_guard',
    exitState: d.exitState || 'neutral_guard',
    hitFeedback: d.hitFeedback || '',
    promptTemplate: d.promptTemplate || '',
    bestMethodId: methodId || 'm4_hybrid_champion',
    sourceVideo: videoPath,
    notes: `Discovered by ${agentId} from ${path.basename(videoPath)} (${Math.round(sheet.durationSec)}s).`,
  });

  const variants = Array.isArray(d.angleVariants) ? d.angleVariants.slice(0, 3) : [];
  onEvent({
    type: 'discover_analyzed',
    move: saved.move,
    angleVariants: variants,
    sheetPath: sheet.sheetPath,
    memory: saved.memory,
  });

  const rendered = [];
  if (autoRenderAngles && variants.length && outDir) {
    const method = combatMemory.getMethodById(methodId) || combatMemory.getMethodById('m2_denomix_8step_wushu');
    for (let i = 0; i < variants.length; i++) {
      const v = variants[i];
      onEvent({
        type: 'discover_progress',
        step: 'render',
        message: `Testing angle ${i + 1}/${variants.length} (${v.angle} / ${v.direction}) on RTX 3090…`,
      });
      const job = combatRunner.runCombatJob({
        request: {
          prompt: v.prompt,
          promptPrefix: method ? method.promptPrefix : '',
          combatMethod: method ? method.id : '',
          moveId: saved.move.id,
          angle: v.angle,
          direction: v.direction,
          model: method ? method.model : undefined,
          multiLoras: method ? method.loras : [],
          steps: method ? method.steps : 8,
          sampler: method ? method.sampler : 'er_sde',
          scheduler: method ? method.scheduler : 'beta',
          refmods,
          quality: '640',
          seconds: 3.0,
          fps: 24,
        },
        outDir,
        jobId: `discover_${saved.move.id}_${i + 1}`,
      });
      const r = await job.promise;
      if (r && r.ok && r.path) {
        const audit = await auditGeneration({
          clipPath: r.path,
          prompt: v.prompt,
          recipe: { combatMethod: method ? method.id : '', moveId: saved.move.id, angle: v.angle, direction: v.direction },
          preferredAgent: agentId,
          onEvent,
        });
        rendered.push({ variant: v, path: r.path, audit });
      }
    }
  }

  onEvent({ type: 'discover_done', move: saved.move, rendered, memory: combatMemory.loadCombatMemory() });
  return { ok: true, move: saved.move, angleVariants: variants, rendered, sheetPath: sheet.sheetPath };
}

module.exports = {
  detectCombatAgents,
  pickAvailableAgent,
  extractContactSheet,
  extractLastJsonObject,
  buildAgentCommand,
  collectExportedAiClips,
  auditGeneration,
  onProjectExported,
  discoverMoveFromVideo,
};
