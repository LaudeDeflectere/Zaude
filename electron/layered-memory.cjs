// Layered & Compact Memory System for Zaude.
// Prevents agent context overload by exposing memory in 3 progressive layers:
//   Layer 0 (Index):    ~300-token overview of what Zaude can make + category counts.
//   Layer 1 (Category): Targeted rules & presets for ONE domain (combat, romance, intimacy,
//                       camera, lighting, dialogue, continuity, audio, refmods).
//   Layer 2 (Goal):     Minimal step-by-step execution guide tailored to a specific user goal.
const path = require('node:path');
const shotMemory = require('./shot-memory.cjs');
const combatMemory = require('./combat-memory.cjs');
const storyArchitect = require('./story-architect.cjs');
const crystallizedMemory = require('./crystallized-memory.cjs');

const DEFAULT_APP_ROOT = path.join(__dirname, '..');

const MEMORY_CATEGORIES = {
  combat: {
    label: 'Combat & Action',
    description: 'Verified MiniMax H3 multi-LoRA presets (M1-M4, Boss Fight), atomic moves, hit-feedback, and action continuity.',
    keywords: ['combat', 'fight', 'punch', 'kick', 'sword', 'boss', 'martial', 'action', 'wushu', 'battle', 'dodge', 'roll'],
  },
  romance: {
    label: 'Romance & Emotional Drama',
    description: 'Warm lighting palettes, eye-line framing, breathing room, subtle micro-expressions, and character chemistry.',
    keywords: ['romance', 'love', 'date', 'couple', 'hug', 'kiss', 'emotional', 'tender', 'warm', 'heart'],
  },
  intimacy: {
    label: 'Intimacy & Close-Up Staging',
    description: 'Close-range blocking, gentle motion pacing, soft lighting continuity, and strict two-subject RefMod locking.',
    keywords: ['intimacy', 'intimate', 'close', 'embrace', 'whisper', 'bedroom', 'sensual', 'touch'],
  },
  camera: {
    label: 'Camera Angles & Framing',
    description: 'Establishing shots, two-shots, OTS, close-ups, 3D camera blocking, and mustShow visibility checks.',
    keywords: ['camera', 'angle', 'framing', 'wide', 'close-up', 'ots', 'pan', 'zoom', 'composition', 'blocking'],
  },
  lighting: {
    label: 'Lighting & Environment Continuity',
    description: 'Time-of-day presets (night rain, fluorescent office, warm home, ethereal void) and pink-elephant guards.',
    keywords: ['lighting', 'dark', 'night', 'rain', 'office', 'workplace', 'sunlight', 'environment', 'location', 'atmosphere'],
  },
  dialogue: {
    label: 'Dialogue, Voices & Lip-Sync',
    description: '0.35-0.50s end-of-line headroom, language enforcement, voice RefMods, room acoustics, and lip-sync.',
    keywords: ['dialogue', 'voice', 'speech', 'talk', 'tts', 'whisper', 'lipsync', 'audio', 'german', 'english'],
  },
  continuity: {
    label: 'Cross-Shot Continuity & Latents',
    description: 'Latent continuation (continue_latent), FL2V keyframe bridging, strict per-shot RefMod omission, and entry/exit states.',
    keywords: ['continuity', 'latent', 'consistent', 'refmod', 'omit', 'story', 'episode', 'scene', 'isekai', 'parody'],
  },
  audio: {
    label: 'Music Sync & Spatial Room Acoustics',
    description: 'Shazam/AudD music sync with 10% room voice, early-ending trimming, and spatial room-tone beds.',
    keywords: ['music', 'shazam', 'spotify', 'song', 'beat', 'acoustics', 'reverb', 'soundscape'],
  },
  refmods: {
    label: 'Character & Location RefMods',
    description: 'Pre-work identity encoding, visual+voice bundles, age variants, and strict per-shot cast_in_shot filtering.',
    keywords: ['refmod', 'character', 'identity', 'wardrobe', 'outfit', 'face', 'location'],
  },
};

function matchesCategory(rule, catKey) {
  const info = MEMORY_CATEGORIES[catKey];
  if (!info) return false;
  const hay = `${rule.category || ''} ${rule.pattern || ''} ${rule.fix || ''} ${(rule.tags || []).join(' ')}`.toLowerCase();
  if (String(rule.category || '').toLowerCase() === catKey) return true;
  return info.keywords.some((kw) => hay.includes(kw));
}

// Layer 0: Compact Index (~300 tokens)
function getMemoryIndex({ appRoot = DEFAULT_APP_ROOT, combatFile } = {}) {
  const rules = (shotMemory.loadRules(appRoot) || []).filter((r) => r.active !== false);
  const cm = combatMemory.loadCombatMemory(combatFile);

  const categories = Object.entries(MEMORY_CATEGORIES).map(([id, meta]) => {
    const count = rules.filter((r) => matchesCategory(r, id)).length;
    return {
      id,
      label: meta.label,
      description: meta.description,
      ruleCount: id === 'combat' ? count + (cm.moves || []).length : count,
    };
  });

  return {
    ok: true,
    layer: 0,
    capabilities: [
      '2-stage Story Architect (Rough Plot -> Detailed Plot -> Continuity Validation -> Auto-Saved Multi-Shot Script)',
      'Printer-style GPU Spooler on Tranklena (automatic waitlist, 10-min idle takeover, user preemption & resume, automatic latent chaining)',
      'Multi-LoRA Combat Studio (M1-M4 + Boss Fight presets) & Atomic Move Library',
      'Strict per-shot RefMod inclusion/omission + Character & Location RefMods + Shot Composer compositions',
      'Music Sync (Shazam/AudD, Spotify lookup, early-ending trim, 10% room voice) & Spatial Room Acoustics',
    ],
    goldenRules: [
      ...rules.filter(r => r.id === 'rule_user_preferred_zaude_shots').map(r => 'User shot defaults override conflicting guidance below. ' + r.fix),
      'Load ONLY on-camera character RefMods per shot (omit off-screen characters so they never randomly appear).',
      'Lock every scene to one location & lightingPreset so night exteriors stay dark and workplaces stay office-lit.',
      'NEVER generate 12 fps — always 24 fps. For A/B dialogue, generate 1-second 24fps clips + lip-dubbing.',
      'Use continue_latent whenever background stays the same; generate fresh when background changes, then chain latents.',
      'Follow the Quality Snippet cadence: first 1m QUALITY -> 2-3m ECONOMY -> 1m QUALITY (repeat).',
      'Track characters in 3D space via modifiers (zaude_modifiers) and run zaude_analyze_script before generating.',
    ],
    crystallizedCoreRef: {
      tool: 'zaude_crystallized_memory',
      analyzeTool: 'zaude_analyze_script',
      modifiersTool: 'zaude_modifiers',
      never12Fps: true,
      requiredFps: 24,
      cadence: '1m QUALITY -> 2-3m ECONOMY -> 1m QUALITY',
    },
    categories,
    hint: 'Call zaude_memory_category({ category }) to load ONLY the category you need, or zaude_goal_guide({ goal }) for a minimal step-by-step plan.',
  };
}

// Layer 1: Targeted Category Drill-Down
function getMemoryCategory(category, { limit = 15, appRoot = DEFAULT_APP_ROOT, combatFile } = {}) {
  const key = String(category || '').toLowerCase().trim();
  const meta = MEMORY_CATEGORIES[key];
  if (!meta) {
    return {
      ok: false,
      error: `Unknown memory category "${category}". Available: ${Object.keys(MEMORY_CATEGORIES).join(', ')}`,
    };
  }

  const rules = (shotMemory.loadRules(appRoot) || [])
    .filter((r) => r.active !== false && matchesCategory(r, key))
    .sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0))
    .slice(0, Math.max(1, Number(limit) || 15))
    .map((r) => ({ id: r.id, pattern: r.pattern, fix: r.fix, confidence: r.confidence }));

  const extras = {};
  if (key === 'combat') {
    const cm = combatMemory.loadCombatMemory(combatFile);
    extras.methods = (cm.methods || []).map((m) => ({ id: m.id, label: m.label, badge: m.badge, steps: m.steps, sampler: `${m.sampler}/${m.scheduler}` }));
    extras.moves = (cm.moves || []).slice(0, 12).map((mv) => ({ id: mv.id, name: mv.name, category: mv.category, entryState: mv.entryState, exitState: mv.exitState, hitFeedback: mv.hitFeedback }));
  } else if (key === 'lighting') {
    extras.lightingPresets = Object.entries(storyArchitect.LIGHTING_PRESETS).map(([id, p]) => ({
      id, label: p.label, timeOfDay: p.timeOfDay, interiorOrExterior: p.interiorOrExterior, roomAcoustics: p.roomAcoustics,
    }));
  } else if (key === 'camera') {
    extras.framingSpecs = Object.entries(storyArchitect.FRAMING_SPECS).map(([id, f]) => ({
      id, label: f.label, maxSubjects: f.maxSubjects, showsEnvironment: f.showsEnvironment,
    }));
  }

  return {
    ok: true,
    layer: 1,
    category: key,
    label: meta.label,
    description: meta.description,
    ruleCount: rules.length,
    rules,
    ...extras,
  };
}

// Layer 2: Minimal Goal-Guided Plan (uses least possible context!)
function getGoalGuide({ goal = '', characters = [] } = {}) {
  const g = String(goal || '').toLowerCase();
  const matchedCategories = [];
  for (const [key, meta] of Object.entries(MEMORY_CATEGORIES)) {
    if (meta.keywords.some((kw) => g.includes(kw))) matchedCategories.push(key);
  }
  if (!matchedCategories.length) matchedCategories.push('continuity', 'lighting');
  // Cap at 3 most relevant categories to keep context tiny
  const focusCategories = matchedCategories.slice(0, 3);

  const isStory = /story|episode|animation|anime|parody|scene|short|film|isekai|movie/i.test(g) || characters.length > 0;
  const isMusic = /music|song|shazam|spotify|sync/i.test(g);

  const steps = isMusic && !isStory
    ? [
      '1. Call zaude_music_recognize({ videoPath }) to identify the song via Shazam/AudD.',
      '2. Call zaude_music_search({ query }) and zaude_music_download_and_align({ videoPath, youtubeUrl }) — early endings are trimmed automatically.',
      '3. Log any friction via zaude_leave_feedback.',
    ]
    : [
      '1. Read memory/preferred-style/README.md and inspect B14_s2.mp4 and Sequence.mp4 there. Apply the user shot defaults first. Call zaude_list_refmods({}) and zaude_list_latents({}) to find existing character RefMods and reusable story latents.',
      `2. Load ONLY the relevant memory layer(s): ${focusCategories.map((c) => `zaude_memory_category({category:"${c}"})`).join(', ')}.`,
      '3. Draft Rough Plot -> Detailed Plot JSON (call zaude_story_questions if needed), locking lightingPreset per scene and strict visibleCharacters[] per shot.',
      '4. Call zaude_validate_story({ story }) until errors[] is empty, then zaude_compile_story({ story }) (auto-saves .md + .story.json).',
      '5. Call zaude_queue_story({ scriptPath }) — Zaude GPU Spooler handles the waitlist, 10-min idle auto-takeover, user preemption/resume, and latent chaining automatically!',
      '6. If you discover a new prompting trick or hit friction, call zaude_add_rule or zaude_leave_feedback.',
    ];

  return {
    ok: true,
    layer: 2,
    goal,
    characters,
    recommendedCategories: focusCategories,
    crystallizedCore: crystallizedMemory.getCrystallizedCore({ appRoot: DEFAULT_APP_ROOT }),
    steps,
    gpuNote: 'Do NOT manage GPU leases manually. Zaude GPU Spooler queues jobs like a printer, waits for 10 min of GPU idle if busy, and automatically pauses/resumes if the user takes over the GPU.',
  };
}

module.exports = {
  MEMORY_CATEGORIES,
  getMemoryIndex,
  getMemoryCategory,
  getGoalGuide,
};
