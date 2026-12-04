// Zaude Shazam-Style Shot Fingerprints, Modular Growing Memory Rules & Critic Agent Calibration.
// Stores lightweight (~1.5 KB) reproducible fingerprints instead of heavy videos, plus a growing
// rule library that auto-injects into prompts and syncs live into Zaude's Help Page.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const RULE_CATEGORIES = [
  'Framing',
  'RefMod Identity',
  'Outfit Override',
  'Two-Person Dialogue',
  'Lighting & Reflections',
  'Props & Screens',
  'Camera Motion',
  'Stylize',
  'Audio/Cadence',
];

function memoryDir(appRoot) {
  return path.join(appRoot, 'memory');
}

function fingerprintsFile(appRoot) {
  return path.join(memoryDir(appRoot), 'fingerprints.jsonl');
}

function rulesFile(appRoot) {
  return path.join(memoryDir(appRoot), 'rules.json');
}

function agentScoresFile(appRoot) {
  return path.join(memoryDir(appRoot), 'agent-scores.json');
}

function ensureMemoryDir(appRoot) {
  fs.mkdirSync(memoryDir(appRoot), { recursive: true });
}

// Computes a Shazam-style 64-bit perceptual difference hash (dHash) of a frame/image via ffmpeg
// by downscaling to 9x8 8-bit grayscale and comparing adjacent horizontal pixels.
function computeVisualHash(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  try {
    const res = spawnSync('ffmpeg', [
      '-v', 'error',
      '-i', imagePath,
      '-vf', 'scale=9:8,format=gray',
      '-frames:v', '1',
      '-f', 'rawvideo',
      'pipe:1',
    ], { encoding: 'buffer', maxBuffer: 4096 });
    if (res.status !== 0 || !res.stdout || res.stdout.length < 72) return null;
    const pixels = res.stdout;
    let bits = '';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = pixels[y * 9 + x];
        const right = pixels[y * 9 + x + 1];
        bits += left > right ? '1' : '0';
      }
    }
    let hex = '';
    for (let i = 0; i < 64; i += 4) {
      hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    }
    return hex;
  } catch {
    return null;
  }
}

// Hamming distance between two 64-bit hex visual hashes (0 = identical, <= 10 = very similar)
function visualHashDistance(h1, h2) {
  if (!h1 || !h2 || h1.length !== h2.length) return 64;
  let dist = 0;
  for (let i = 0; i < h1.length; i++) {
    let x = parseInt(h1[i], 16) ^ parseInt(h2[i], 16);
    while (x) { dist += x & 1; x >>= 1; }
  }
  return dist;
}

function normalizeRecipe(shot = {}) {
  const refmods = Array.isArray(shot.refmods)
    ? shot.refmods.map((r) => ({
        file: String(r.file || ''),
        name: String(r.name || ''),
        identityStrength: Number(r.identityStrength ?? 1.0),
        voiceStrength: Number(r.voiceStrength ?? 1.0),
        outfit: String(r.outfit || ''),
      }))
    : [];
  return {
    mode: String(shot.mode || 'refmod'),
    refmodMode: String(shot.refmodMode || 'generate'),
    backend: String(shot.backend || 'tranklena'),
    model: String(shot.model || ''),
    lora: String(shot.lora || ''),
    loraStrength: shot.loraStrength != null ? Number(shot.loraStrength) : null,
    refmods,
    backgroundImage: String(shot.backgroundImage || ''),
    backgroundRefmod: String(shot.backgroundRefmod || ''),
    outpaintAspect: String(shot.outpaintAspect || 'keep'),
    cameraPullback: Number(shot.cameraPullback || 1.0),
    resolution: Number(shot.resolution || shot.quality || 640),
    fps: Number(shot.fps || 24),
    steps: Number(shot.steps || 6),
    seconds: Number(shot.seconds || 5),
    aspect: String(shot.aspect || '16:9'),
    seed: shot.seed != null ? Number(shot.seed) : null,
    prompt: String(shot.prompt || '').trim(),
  };
}

function computeFingerprintId(recipe) {
  const payload = JSON.stringify({
    mode: recipe.mode,
    model: recipe.model,
    lora: recipe.lora,
    refmods: recipe.refmods.map((r) => `${r.file}:${r.identityStrength}:${r.voiceStrength}:${r.outfit}`),
    backgroundImage: recipe.backgroundImage,
    backgroundRefmod: recipe.backgroundRefmod,
    seed: recipe.seed,
    resolution: recipe.resolution,
    fps: recipe.fps,
    seconds: recipe.seconds,
    prompt: recipe.prompt,
  });
  return 'fp_' + crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 16);
}

function createFingerprint({ shot, shotNumber = 1, summary = '', visualHash = null, stages = [], scores = [], learnedRuleIds = [] }) {
  const recipe = normalizeRecipe(shot);
  const fingerprintId = computeFingerprintId(recipe);
  const avgOverall = scores.length
    ? Math.round((scores.reduce((a, s) => a + (Number(s.overall) || 0), 0) / scores.length) * 10) / 10
    : null;
  return {
    schemaVersion: 1,
    fingerprintId,
    createdAt: new Date().toISOString(),
    shotNumber,
    summary: String(summary || `Shot ${shotNumber}`),
    visualHash: visualHash || null,
    recipe,
    stages,
    scores,
    avgOverall,
    learnedRuleIds,
  };
}

function saveFingerprint(appRoot, fp) {
  ensureMemoryDir(appRoot);
  fs.appendFileSync(fingerprintsFile(appRoot), JSON.stringify(fp) + '\n', 'utf8');
  return fp;
}

function listFingerprints(appRoot, limit = 200) {
  const f = fingerprintsFile(appRoot);
  if (!fs.existsSync(f)) return [];
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (const line of lines) {
    try { out.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
  }
  return out.slice(-limit).reverse();
}

// Reconstructs a full runnable Zaude AI Studio / Mannimmate request from a Shazam fingerprint
function remakeRequestFromFingerprint(fp) {
  const r = (fp && fp.recipe) || {};
  const first = r.refmods && r.refmods[0];
  const second = r.refmods && r.refmods[1];
  return {
    mode: r.mode || 'refmod',
    refmodMode: r.refmodMode || 'generate',
    backend: r.backend || 'tranklena',
    model: r.model || '',
    lora: r.lora || '',
    loraStrength: r.loraStrength,
    refmods: Array.isArray(r.refmods) ? r.refmods.map((m) => ({ ...m })) : [],
    refmod: first ? first.file : '',
    refmodName: first ? first.name : '',
    refmod2: second ? second.file : '',
    refmod2Name: second ? second.name : '',
    backgroundImage: r.backgroundImage || '',
    backgroundRefmod: r.backgroundRefmod || '',
    outpaintAspect: r.outpaintAspect || 'keep',
    cameraPullback: r.cameraPullback || 1.0,
    resolution: r.resolution || 640,
    quality: String(r.resolution || 640),
    fps: r.fps || 24,
    steps: r.steps || 6,
    seconds: r.seconds || 5,
    aspect: r.aspect || '16:9',
    seed: r.seed,
    prompt: r.prompt || '',
  };
}

// ---------------- Modular Growing Rules Store ----------------

function loadRules(appRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(rulesFile(appRoot), 'utf8'));
    return Array.isArray(raw.rules) ? raw.rules : [];
  } catch {
    return [];
  }
}

function saveRules(appRoot, rules) {
  ensureMemoryDir(appRoot);
  fs.writeFileSync(rulesFile(appRoot), JSON.stringify({ updatedAt: new Date().toISOString(), rules }, null, 2), 'utf8');
  return rules;
}

function upsertRule(appRoot, { category = 'Framing', pattern = '', fix = '', learnedByAgent = 'claude', fingerprintId = null, tags = [] }) {
  const cleanPattern = String(pattern || '').trim();
  const cleanFix = String(fix || '').trim();
  if (!cleanFix) return null;

  const rules = loadRules(appRoot);
  const normKey = `${category.toLowerCase()}::${cleanFix.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 72)}`;
  const existing = rules.find((r) => r.normKey === normKey);
  const now = new Date().toISOString();

  if (existing) {
    existing.verifiedCount = (existing.verifiedCount || 1) + 1;
    existing.confidence = Math.min(1.0, Math.round(((existing.confidence || 0.6) + 0.1) * 100) / 100);
    existing.updatedAt = now;
    if (fingerprintId && !existing.sourceFingerprints.includes(fingerprintId)) {
      existing.sourceFingerprints.push(fingerprintId);
    }
    saveRules(appRoot, rules);
    return existing;
  }

  const rule = {
    id: 'rule_' + crypto.randomBytes(4).toString('hex'),
    normKey,
    category: RULE_CATEGORIES.includes(category) ? category : 'Framing',
    pattern: cleanPattern || 'Recurring AI generation artifact',
    fix: cleanFix,
    tags: Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase()) : [],
    confidence: 0.65,
    verifiedCount: 1,
    learnedByAgent: String(learnedByAgent || 'claude'),
    sourceFingerprints: fingerprintId ? [fingerprintId] : [],
    active: true,
    createdAt: now,
    updatedAt: now,
  };
  rules.push(rule);
  saveRules(appRoot, rules);
  return rule;
}

function toggleRule(appRoot, ruleId, active) {
  const rules = loadRules(appRoot);
  const r = rules.find((x) => x.id === ruleId);
  if (!r) return { ok: false, error: 'Rule not found' };
  r.active = Boolean(active);
  r.updatedAt = new Date().toISOString();
  saveRules(appRoot, rules);
  return { ok: true, rule: r };
}

function deleteRule(appRoot, ruleId) {
  const rules = loadRules(appRoot);
  const next = rules.filter((x) => x.id !== ruleId);
  saveRules(appRoot, next);
  return { ok: true, removed: rules.length - next.length };
}

function retrieveRelevantRules(appRoot, { prompt = '', mode = 'refmod', castCount = 1, limit = 8 } = {}) {
  const active = loadRules(appRoot).filter((r) => r.active !== false);
  const hay = `${prompt} ${mode}`.toLowerCase();
  const tokens = new Set(hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3));

  const scored = active.map((r) => {
    let score = (r.confidence || 0.6) * 2 + Math.min(3, (r.verifiedCount || 1) * 0.4);
    const rText = `${r.category} ${r.pattern} ${r.fix} ${(r.tags || []).join(' ')}`.toLowerCase();
    for (const tok of tokens) {
      if (rText.includes(tok)) score += 1.2;
    }
    if (castCount >= 2 && /two-person|dialogue|multi/i.test(r.category)) score += 1.5;
    if (mode === 'auto' && /stylize/i.test(r.category)) score += 1.5;
    return { rule: r, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.rule);
}

function formatRulesForSystemPrompt(appRoot, limit = 30) {
  const active = loadRules(appRoot)
    .filter((r) => r.active !== false)
    .sort((a, b) => (b.verifiedCount || 1) - (a.verifiedCount || 1) || (b.confidence || 0) - (a.confidence || 0))
    .slice(0, limit);
  if (!active.length) return '';

  const byCat = new Map();
  for (const r of active) {
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category).push(r);
  }
  const lines = ['LEARNED ZAUDE MEMORY RULES (AUTO-UPDATED FROM REAL TEST RENDERS):'];
  for (const [cat, items] of byCat.entries()) {
    lines.push(`[${cat}]`);
    for (const r of items) {
      lines.push(`- ${r.fix} (verified ${r.verifiedCount}× · learned via ${r.learnedByAgent})`);
    }
  }
  return lines.join('\n');
}

// ---------------- Critic Agent Judge Calibration & Reliability ----------------

function loadAgentScores(appRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(agentScoresFile(appRoot), 'utf8'));
    return (raw && typeof raw.agents === 'object') ? raw.agents : {};
  } catch {
    return {};
  }
}

function saveAgentScores(appRoot, agents) {
  ensureMemoryDir(appRoot);
  fs.writeFileSync(agentScoresFile(appRoot), JSON.stringify({ updatedAt: new Date().toISOString(), agents }, null, 2), 'utf8');
  return agents;
}

function ensureAgentBucket(agents, agentId) {
  const id = String(agentId || 'claude').toLowerCase();
  if (!agents[id]) {
    agents[id] = {
      agentId: id,
      totalScored: 0,
      sumOverall: 0,
      avgOverall: 0,
      passes: 0,
      retries: 0,
      fails: 0,
      humanAgreements: 0,
      humanDisagreements: 0,
      reliabilityPct: null,
      disabled: false,
      lastScoredAt: null,
    };
  }
  return agents[id];
}

function recordAgentScore(appRoot, { agentId, overall = 0, verdict = 'pass' }) {
  const agents = loadAgentScores(appRoot);
  const b = ensureAgentBucket(agents, agentId);
  b.totalScored += 1;
  b.sumOverall = Math.round((b.sumOverall + (Number(overall) || 0)) * 100) / 100;
  b.avgOverall = Math.round((b.sumOverall / b.totalScored) * 100) / 100;
  if (verdict === 'pass') b.passes += 1;
  else if (verdict === 'fail') b.fails += 1;
  else b.retries += 1;
  b.lastScoredAt = new Date().toISOString();
  saveAgentScores(appRoot, agents);
  return b;
}

function recordHumanVote(appRoot, { agentId, agree = true }) {
  const agents = loadAgentScores(appRoot);
  const b = ensureAgentBucket(agents, agentId);
  if (agree) b.humanAgreements += 1;
  else b.humanDisagreements += 1;
  const totalVotes = b.humanAgreements + b.humanDisagreements;
  b.reliabilityPct = totalVotes > 0 ? Math.round((b.humanAgreements / totalVotes) * 100) : null;
  saveAgentScores(appRoot, agents);
  return b;
}

function setAgentDisabled(appRoot, agentId, disabled) {
  const agents = loadAgentScores(appRoot);
  const b = ensureAgentBucket(agents, agentId);
  b.disabled = Boolean(disabled);
  saveAgentScores(appRoot, agents);
  return b;
}

function getEnabledCriticOrder(appRoot, preferredOrder = ['claude', 'codex', 'opencode']) {
  const agents = loadAgentScores(appRoot);
  const enabled = preferredOrder.filter((id) => !(agents[id] && agents[id].disabled));
  return enabled.length ? enabled : preferredOrder;
}

module.exports = {
  RULE_CATEGORIES,
  memoryDir,
  computeVisualHash,
  visualHashDistance,
  normalizeRecipe,
  computeFingerprintId,
  createFingerprint,
  saveFingerprint,
  listFingerprints,
  remakeRequestFromFingerprint,
  loadRules,
  upsertRule,
  toggleRule,
  deleteRule,
  retrieveRelevantRules,
  formatRulesForSystemPrompt,
  loadAgentScores,
  recordAgentScore,
  recordHumanVote,
  setAgentDisabled,
  getEnabledCriticOrder,
};
