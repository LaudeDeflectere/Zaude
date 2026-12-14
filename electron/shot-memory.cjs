// Zaude Shazam-Style Shot Fingerprints, Modular Growing Memory Rules & Critic Agent Calibration.
// Stores lightweight (~1.5 KB) reproducible fingerprints instead of heavy videos, plus a growing
// rule library that auto-injects into prompts and syncs live into Zaude's Help Page.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

// Canonical rule categories (legacy v1 categories first for UI compatibility). Every canonical
// category maps to one Layered-Memory domain key (see layered-memory.cjs MEMORY_CATEGORIES).
const CATEGORY_DOMAIN = {
  'Framing': 'camera',
  'RefMod Identity': 'refmods',
  'Outfit Override': 'refmods',
  'Two-Person Dialogue': 'dialogue',
  'Lighting & Reflections': 'lighting',
  'Props & Screens': 'continuity',
  'Camera Motion': 'camera',
  'Stylize': 'refmods',
  'Audio/Cadence': 'dialogue',
  // v2 additions
  'Blocking & Eyeline': 'camera',
  'Acting & Performance': 'acting',
  'Cast & Continuity': 'continuity',
  'Set & Location': 'lighting',
  'Pipeline & QA': 'continuity',
  'Music & Acoustics': 'audio',
  'Combat & Action': 'combat',
  'Romance & Emotion': 'romance',
  'Intimacy': 'intimacy',
  'General': null,
};
const RULE_CATEGORIES = Object.keys(CATEGORY_DOMAIN);

// Default canonical category for each layered-memory domain key.
const DOMAIN_DEFAULT_CATEGORY = {
  camera: 'Framing',
  refmods: 'RefMod Identity',
  dialogue: 'Audio/Cadence',
  lighting: 'Lighting & Reflections',
  continuity: 'Cast & Continuity',
  acting: 'Acting & Performance',
  audio: 'Music & Acoustics',
  combat: 'Combat & Action',
  romance: 'Romance & Emotion',
  intimacy: 'Intimacy',
};

// Aliases (normalized: lowercase alphanumerics only) -> canonical category, or 'domain:<key>' which
// is resolved to the best-scoring canonical category inside that domain.
const CATEGORY_ALIASES = {
  camera: 'domain:camera',
  lighting: 'domain:lighting',
  dialogue: 'domain:dialogue',
  continuity: 'domain:continuity',
  refmods: 'domain:refmods',
  refmod: 'RefMod Identity',
  audio: 'domain:dialogue',
  combat: 'Combat & Action',
  combataction: 'Combat & Action',
  action: 'Combat & Action',
  fight: 'Combat & Action',
  romance: 'Romance & Emotion',
  romanceemotionaldrama: 'Romance & Emotion',
  emotion: 'Acting & Performance',
  intimacy: 'Intimacy',
  intimacycloseupstaging: 'Intimacy',
  blocking: 'Blocking & Eyeline',
  eyeline: 'Blocking & Eyeline',
  gaze: 'Blocking & Eyeline',
  staging: 'Blocking & Eyeline',
  cameraangles: 'Framing',
  cameraanglesframing: 'Framing',
  composition: 'Framing',
  framing: 'Framing',
  motion: 'Camera Motion',
  cameramovement: 'Camera Motion',
  acting: 'Acting & Performance',
  performance: 'Acting & Performance',
  hands: 'Acting & Performance',
  cast: 'Cast & Continuity',
  crossshotcontinuitylatents: 'Cast & Continuity',
  location: 'Set & Location',
  set: 'Set & Location',
  environment: 'Set & Location',
  architecture: 'Set & Location',
  lightingenvironmentcontinuity: 'domain:lighting',
  props: 'Props & Screens',
  screens: 'Props & Screens',
  outfit: 'Outfit Override',
  wardrobe: 'Outfit Override',
  identity: 'RefMod Identity',
  character: 'RefMod Identity',
  characterlocationrefmods: 'RefMod Identity',
  style: 'Stylize',
  voice: 'Audio/Cadence',
  speech: 'Audio/Cadence',
  lipsync: 'Audio/Cadence',
  cadence: 'Audio/Cadence',
  dialoguevoiceslipsync: 'Audio/Cadence',
  twoperson: 'Two-Person Dialogue',
  group: 'Two-Person Dialogue',
  music: 'Music & Acoustics',
  acoustics: 'Music & Acoustics',
  musicsyncspatialroomacoustics: 'Music & Acoustics',
  pipeline: 'Pipeline & QA',
  workflow: 'Pipeline & QA',
  qa: 'Pipeline & QA',
  latent: 'Pipeline & QA',
  assembly: 'Pipeline & QA',
  engine: 'Pipeline & QA',
  enginelora: 'Pipeline & QA',
  engineloraselection: 'Pipeline & QA',
  lora: 'Pipeline & QA',
  general: 'General',
};

// Small weighted keyword classifier. Entries: 'keyword' (weight 1) or ['keyword', weight].
// Matching is word-boundary based (with simple plural/verb suffixes); spaces/hyphens are interchangeable.
const CATEGORY_KEYWORDS = {
  'Framing': ['framing', ['headroom', 2], ['margin', 2], ['crop', 2], ['cropped', 2], 'edge', 'bottom edge', 'frame edge', 'composition', 'close-up', 'wide shot', 'medium shot', 'full-body', 'in frame', 'frame bottom', 'feet visible'],
  'Camera Motion': [['dolly', 2], 'dolly-in', 'push-in', 'pan', ['tracking', 2], ['parallax', 3], 'zoom', 'orbit', 'crane', 'camera move', 'camera movement', 'scale gain', 'fixed-edge', 'fixed edge', 'background displacement'],
  'Blocking & Eyeline': [['eyeline', 3], ['eye-line', 3], ['gaze', 2], ['camera stare', 3], ['into the camera', 3], ['lens', 2], 'off-lens', 'screen position', ['screen-left', 2], ['screen-right', 2], ['blocking', 2], 'left-right', 'facing', 'off-camera', 'screen slot', 'angle the pair', 'stiff'],
  'Acting & Performance': [['reaction', 2], ['expression', 2], ['listener', 2], ['gesture', 2], ['posture', 2], 'emotional', 'frozen', 'static', 'smile', 'laugh', 'exhale', 'eye roll', 'scoff', 'hand', 'finger', 'contact', 'touch', 'acting', 'physical action', 'lean', 'arms', 'eyebrows', 'pose'],
  'Cast & Continuity': [['duplicate', 3], ['extra character', 3], ['extra figures', 3], ['extra copies', 3], ['cast count', 2], 'exact cast', ['lookalike', 3], ['preceding shot', 2], ['previous shot', 2], 'identical', 'one instance', 'clear the other characters', ['continuity', 2], 'exitstate', 'entrystate', 'handoff', 'carry', 'inherit', 'replace', 'substitute', 'cast'],
  'Set & Location': [['staircase', 3], ['stair', 2], ['stairwell', 3], ['railing', 3], ['handrail', 3], ['sconce', 3], ['fixture', 2], ['paneling', 2], ['bare walls', 2], 'plain walls', ['architecture', 2], ['architectural', 2], ['room reference', 3], ['location reference', 3], 'room layout', ['3d snapshot', 2], ['set layout', 2], 'archway', 'room geometry', 'banister', 'furniture', 'interior', 'hallway', 'window wall', 'location', 'exterior'],
  'Lighting & Reflections': [['lighting', 2], 'light', ['mirror', 3], ['reflection', 2], 'moonlight', 'night', 'daylight', 'lamp', 'rim', 'shadow', 'dark', 'lantern'],
  'Props & Screens': [['prop', 2], ['phone', 2], ['screen', 2], 'monitor', 'lcd', 'tv', ['lettering', 2], 'logo', 'readable text', 'wine', 'bag', 'drink', 'bouquet', 'chocolate'],
  'Two-Person Dialogue': [['dialogue', 2], ['two-shot', 2], 'two-person', 'three-shot', 'three-person', 'group', 'speaker', 'conversation', 'exchange', 'selfie', 'interaction'],
  'Audio/Cadence': [['spoken', 2], ['speech', 2], ['language', 2], ['german', 2], ['japanese', 2], 'lipsync', 'lip-sync', 'mouth', 'syllable', 'silent tail', 'tts', 'voice', ['asr', 2], 'audio', 'scripted line', 'spoken line', 'words/sec', 'headroom after', 'silent'],
  'Music & Acoustics': [['music', 3], ['song', 3], 'beat sync', ['reverb', 2], ['acoustics', 2], 'room tone', 'shazam', 'soundtrack'],
  'RefMod Identity': [['refmod', 2], ['identity', 2], 'face drift', ['subject_definitions', 3], 'age', 'childhood', 'facial features', 'established reference', 'identity_encode'],
  'Outfit Override': [['outfit', 3], ['wardrobe', 2], 'clothing', 'hair change'],
  'Stylize': [['stylize', 3], ['art style', 2], 'style_definitions', 'anime', 'photoreal', 'photorealistic'],
  'Pipeline & QA': [['ffmpeg', 3], ['concat', 3], 'assembly', ['stitch', 2], ['latent', 2], ['continue_latent', 3], ['framecontinue', 3], 'resolution', ['fps', 2], ['frame count', 2], ['panel count', 3], ['contact sheet', 2], 'duration', 'steps', ['lora', 2], 'turbo', ['benchmark', 2], 'runtime', ['keyframe', 2], 'storyboard', 'fl2v', ['before scoring', 2], 'retry', 'escalation', 'prework', 'pre-work', 'trim', 'gpu', 'render'],
  'Combat & Action': [['combat', 3], ['fight', 3], 'punch', 'kick', 'sword', 'strike', 'dodge', 'retreat', 'confrontation', 'defender', 'attacker', 'hit-feedback', 'weapon', 'martial'],
  'Romance & Emotion': [['romance', 3], 'romantic', 'kiss', 'couple', 'affectionate', 'love', 'tender', 'hug', 'jealousy'],
  'Intimacy': [['intimacy', 3], ['intimate', 3], ['sensual', 3], 'cuddle', 'bedroom', 'whisper'],
};

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const kwRegexCache = new Map();
// Word-boundary keyword regex: allows simple suffixes (s/es/ed/ing/d) and treats space/hyphen alike.
function keywordRegex(kw) {
  const key = String(kw).toLowerCase();
  if (kwRegexCache.has(key)) return kwRegexCache.get(key);
  const body = key.split(/[\s-]+/).map(escapeRegex).join('[\\s-]?');
  const re = new RegExp(`(?<![a-z0-9])${body}(?:s|es|ed|ing|d)?(?![a-z0-9])`, 'i');
  kwRegexCache.set(key, re);
  return re;
}

function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
}

// Scores every canonical category for a rule-like object { pattern, fix, tags }.
// opts.hintCategory adds opts.hintWeight (default 2) to that category.
function scoreCategories({ pattern = '', fix = '', tags = [] } = {}, opts = {}) {
  const text = normalizeText(`${pattern} ${fix}`);
  const tagList = (Array.isArray(tags) ? tags : []).map((t) => normalizeText(t));
  const scores = {};
  for (const [cat, kws] of Object.entries(CATEGORY_KEYWORDS)) {
    let s = 0;
    for (const entry of kws) {
      const [kw, w] = Array.isArray(entry) ? entry : [entry, 1];
      const re = keywordRegex(kw);
      if (re.test(text)) s += w;
      if (tagList.some((t) => re.test(t))) s += 2;
    }
    scores[cat] = s;
  }
  if (opts.hintCategory && scores[opts.hintCategory] != null) {
    scores[opts.hintCategory] += opts.hintWeight != null ? opts.hintWeight : 2;
  }
  return scores;
}

// Returns the best canonical category for a rule. opts.domain restricts candidates to one domain.
function classifyRule(rule = {}, opts = {}) {
  const scores = scoreCategories(rule, opts);
  let candidates = RULE_CATEGORIES.filter((c) => c !== 'General');
  if (opts.domain) candidates = candidates.filter((c) => CATEGORY_DOMAIN[c] === opts.domain);
  let best = null;
  let bestScore = 0;
  for (const c of candidates) {
    if (scores[c] > bestScore) { best = c; bestScore = scores[c]; }
  }
  if (best) return best;
  if (opts.domain) return DOMAIN_DEFAULT_CATEGORY[opts.domain] || 'General';
  return 'General';
}

function aliasKey(category) {
  return normalizeText(category).replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '');
}

// Maps a raw category name (canonical, legacy, layered domain key or alias) to a canonical category
// name, or 'domain:<key>' when only the domain is known, or null when unknown.
function resolveCategoryName(category) {
  const raw = String(category || '').trim();
  if (!raw) return null;
  const exact = RULE_CATEGORIES.find((c) => c.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const key = aliasKey(raw);
  if (CATEGORY_ALIASES[key]) return CATEGORY_ALIASES[key];
  const canon = RULE_CATEGORIES.find((c) => aliasKey(c) === key);
  return canon || null;
}

// Resolves the category for a new/updated rule. Never silently coerces to 'Framing':
// - canonical (non-Framing) categories are trusted;
// - 'Framing' (legacy default / critic schema example) must be backed by the classifier;
// - domain keys/aliases resolve to the best category in that domain;
// - missing/unknown categories are inferred from pattern/fix/tags.
function resolveCategory(category, rule = {}) {
  const resolved = resolveCategoryName(category);
  if (resolved && resolved.startsWith('domain:')) {
    return classifyRule(rule, { domain: resolved.slice(7) });
  }
  if (resolved === 'Framing') {
    const scores = scoreCategories(rule);
    const inferred = classifyRule(rule);
    if (inferred === 'General' || scores.Framing + 1 >= scores[inferred]) return 'Framing';
    return inferred;
  }
  if (resolved) return resolved;
  return classifyRule(rule);
}

// Layered-memory domain key for a (possibly legacy) category name.
function categoryDomain(category) {
  const resolved = resolveCategoryName(category);
  if (!resolved) return null;
  if (resolved.startsWith('domain:')) return resolved.slice(7);
  return CATEGORY_DOMAIN[resolved] || null;
}

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'each', 'every', 'their', 'its', 'are', 'was', 'not', 'but', 'any', 'all', 'only', 'then', 'than', 'when', 'while', 'before', 'after', 'through', 'throughout', 'shot', 'shots']);

function fixTokens(text) {
  return new Set(normalizeText(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)));
}

function tokenJaccard(a, b) {
  const A = a instanceof Set ? a : fixTokens(a);
  const B = b instanceof Set ? b : fixTokens(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / (A.size + B.size - inter);
}

// Category-independent dedupe key (v2). The same fix logged under another category is the same rule.
function computeNormKey(fix) {
  return String(fix || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 72);
}

const NEAR_DUPLICATE_JACCARD = 0.8;

function isDuplicateRule(a, b, threshold = NEAR_DUPLICATE_JACCARD) {
  if (computeNormKey(a.fix) === computeNormKey(b.fix)) return true;
  return tokenJaccard(a.fix, b.fix) >= threshold;
}

function uniq(list) {
  return Array.from(new Set((list || []).filter((x) => x != null && x !== '')));
}

// Merges `other` into `primary` (mutates and returns primary).
function mergeRuleInto(primary, other) {
  primary.verifiedCount = (Number(primary.verifiedCount) || 1) + (Number(other.verifiedCount) || 1);
  primary.confidence = Math.max(Number(primary.confidence) || 0, Number(other.confidence) || 0);
  primary.tags = uniq([...(primary.tags || []), ...(other.tags || [])].map((t) => String(t).toLowerCase()));
  primary.sourceFingerprints = uniq([...(primary.sourceFingerprints || []), ...(other.sourceFingerprints || [])]);
  if (other.successCount || primary.successCount) primary.successCount = (primary.successCount || 0) + (other.successCount || 0);
  if (other.failCount || primary.failCount) primary.failCount = (primary.failCount || 0) + (other.failCount || 0);
  primary.mergedFrom = uniq([...(primary.mergedFrom || []), other.id, ...(other.mergedFrom || [])]);
  if (other.createdAt && (!primary.createdAt || other.createdAt < primary.createdAt)) primary.createdAt = other.createdAt;
  if (other.updatedAt && (!primary.updatedAt || other.updatedAt > primary.updatedAt)) primary.updatedAt = other.updatedAt;
  if (other.active !== false) primary.active = primary.active !== false || primary.active === undefined ? primary.active : primary.active;
  return primary;
}

// Collapses exact/near duplicate rules. Higher verifiedCount (then confidence) wins as the primary.
function dedupeRules(rules, threshold = NEAR_DUPLICATE_JACCARD) {
  const ordered = rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (Number(b.r.verifiedCount) || 1) - (Number(a.r.verifiedCount) || 1)
      || (Number(b.r.confidence) || 0) - (Number(a.r.confidence) || 0)
      || a.i - b.i);
  const kept = [];
  let merged = 0;
  for (const { r, i } of ordered) {
    const tokens = fixTokens(r.fix);
    const key = computeNormKey(r.fix);
    const target = kept.find((k) => k.key === key || tokenJaccard(k.tokens, tokens) >= threshold);
    if (target) {
      mergeRuleInto(target.rule, r);
      merged += 1;
    } else {
      kept.push({ rule: r, tokens, key, i });
    }
  }
  // Preserve original file order of the surviving rules
  kept.sort((a, b) => a.i - b.i);
  return { rules: kept.map((k) => k.rule), merged };
}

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
    .sort((a, b) =>
      (a.tier || 2) - (b.tier || 2)
      || (b.verifiedCount || 1) - (a.verifiedCount || 1)
      || (b.confidence || 0) - (a.confidence || 0)
    )
    .slice(0, limit);
  if (!active.length) return '';

  const tier1 = active.filter((r) => (r.tier || 2) === 1);
  const tier2 = active.filter((r) => (r.tier || 2) !== 1);

  const renderGroup = (title, list) => {
    if (!list.length) return [];
    const byCat = new Map();
    for (const r of list) {
      if (!byCat.has(r.category)) byCat.set(r.category, []);
      byCat.get(r.category).push(r);
    }
    const out = [title];
    for (const [cat, items] of byCat.entries()) {
      out.push(`[${cat}]`);
      for (const r of items) {
        out.push(`- ${r.fix} (verified ${r.verifiedCount}× · learned via ${r.learnedByAgent})`);
      }
    }
    return out;
  };

  const lines = [
    'LEARNED ZAUDE MEMORY RULES (PARETO-RANKED & AUTO-UPDATED FROM REAL TEST RENDERS):',
    ...renderGroup('=== TIER 1: CORE RULES (80-90% OF QUALITY — ALWAYS ENFORCE) ===', tier1),
    ...renderGroup('=== TIER 2: POLISH & CONTINUITY RULES (+10-20% QUALITY) ===', tier2),
  ];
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
