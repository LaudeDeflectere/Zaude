// Persistent Combat & Combat Memory store for Zaude.
// Stores verified MiniMax H3 combat methods, LoRA presets, atomic moves (with
// angle/direction coverage and hit-feedback rules), post-generation auto-audits,
// and export-triggered positive feedback wins.
const fs = require('node:fs');
const path = require('node:path');

const MEMORY_DIR = path.join(__dirname, '..', 'memory');
const COMBAT_MEMORY_FILE = path.join(MEMORY_DIR, 'combat-memory.json');

const DEFAULT_COMBAT_METHODS = [
  {
    id: 'm4_hybrid_champion',
    label: 'Hybrid Champion (M4)',
    badge: 'Best Overall',
    description: 'Singularity v1.3 No-Turbo 20s + beta57 + Combat/Flow/MotionRepair + light CROWN (0.35). Sharpest silhouettes, locked continuity, high-impact sparks.',
    model: 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
    steps: 20,
    sampler: 'res_multistep',
    scheduler: 'beta57',
    shiftVideo: 12.0,
    shiftAudio: 3.0,
    promptPrefix: 'Unarmed combat interaction.',
    estMinPer15s: 28,
    loras: [
      { name: 'H3\\combat\\H3_Combat_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\H3_Fight_Flow_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.55 },
      { name: 'H3\\combat\\CROWN_H3_VFX_Combat_Boost_V2_r64.safetensors', strength: 0.35 },
    ],
    verifiedCount: 5,
    exportedCount: 0,
  },
  {
    id: 'm1_noturbo_combat_flow',
    label: 'Combat + Flow (M1)',
    badge: 'Max Stability',
    description: 'Singularity v1.3 No-Turbo 20s + beta + Combat/Flow/MotionRepair. Cleanest judo throws and 100% locked wardrobe/arena continuity.',
    model: 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
    steps: 20,
    sampler: 'res_multistep',
    scheduler: 'beta',
    shiftVideo: 12.0,
    shiftAudio: 3.0,
    promptPrefix: 'Unarmed combat interaction.',
    estMinPer15s: 28,
    loras: [
      { name: 'H3\\combat\\H3_Combat_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\H3_Fight_Flow_V2.safetensors', strength: 0.6 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.55 },
    ],
    verifiedCount: 5,
    exportedCount: 0,
  },
  {
    id: 'm2_denomix_8step_wushu',
    label: 'Fast Wushu 8-Step (M2)',
    badge: '2x Faster',
    description: 'DenoMix v3 + Acc-8Step (8 steps, er_sde/beta) + Wushu R2V + Spatial Physics. 2x faster (~15 min/15s) for rapid move & angle blocking.',
    model: 'H3\\Minimax-h3_DenoMix_v3_int8.safetensors',
    steps: 8,
    sampler: 'er_sde',
    scheduler: 'beta',
    shiftVideo: 12.0,
    shiftAudio: 3.0,
    promptPrefix: 'wushu_action,',
    estMinPer15s: 15,
    loras: [
      { name: 'H3\\Minimax-h3_Acc-8Step_lora_fp16.safetensors', strength: 1.0 },
      { name: 'H3\\combat\\wushu_h3_r2v_v7_2000.safetensors', strength: 0.65 },
      { name: 'H3\\combat\\H3_Combat_V2.safetensors', strength: 0.5 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.5 },
      { name: 'H3\\combat\\wushu_spatial_physics_v2_1000_pruned.safetensors', strength: 0.35 },
    ],
    verifiedCount: 5,
    exportedCount: 0,
  },
  {
    id: 'm3_noturbo_crown_sakuga',
    label: 'CROWN Sakuga (M3)',
    badge: 'Sharpest VFX',
    description: 'Singularity v1.3 No-Turbo 20s + beta57 + CROWN VFX Combat Boost (0.75). Sharpest overhead angles and aerial flying kicks.',
    model: 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
    steps: 20,
    sampler: 'res_multistep',
    scheduler: 'beta57',
    shiftVideo: 12.0,
    shiftAudio: 3.0,
    promptPrefix: 'crown_vfx_combat, Unarmed combat interaction.',
    estMinPer15s: 28,
    loras: [
      { name: 'H3\\combat\\CROWN_H3_VFX_Combat_Boost_V2_r64.safetensors', strength: 0.75 },
      { name: 'H3\\combat\\H3_Fight_Flow_V2.safetensors', strength: 0.55 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.55 },
    ],
    verifiedCount: 4,
    exportedCount: 0,
  },
  {
    id: 'f2_boss_wolf_640p',
    label: 'Boss Fight 640p',
    badge: 'Giant Scale',
    description: 'Singularity v1.3 No-Turbo 20s + beta57 + balanced Combat/Flow/MotionRepair (0.55). Locks giant creature scale & held weapons.',
    model: 'H3\\Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
    steps: 20,
    sampler: 'res_multistep',
    scheduler: 'beta57',
    shiftVideo: 12.0,
    shiftAudio: 3.0,
    promptPrefix: '',
    estMinPer15s: 32,
    loras: [
      { name: 'H3\\combat\\H3_Combat_V2.safetensors', strength: 0.55 },
      { name: 'H3\\combat\\H3_Fight_Flow_V2.safetensors', strength: 0.55 },
      { name: 'H3\\combat\\Motion_Repair_V2.safetensors', strength: 0.55 },
    ],
    verifiedCount: 3,
    exportedCount: 0,
  },
];

const DEFAULT_COMBAT_LORAS = [
  {
    id: 'h3_combat_v2',
    label: 'H3 Combat V2',
    file: 'H3\\combat\\H3_Combat_V2.safetensors',
    defaultStrength: 0.6,
    trigger: 'Unarmed combat interaction.',
    role: 'Core melee strikes, parries, blocks, impact weight',
  },
  {
    id: 'h3_fight_flow_v2',
    label: 'H3 Fight Flow V2',
    file: 'H3\\combat\\H3_Fight_Flow_V2.safetensors',
    defaultStrength: 0.6,
    trigger: '',
    role: 'Multi-beat combo chaining and fluid footwork transitions',
  },
  {
    id: 'motion_repair_v2',
    label: 'Motion Repair V2',
    file: 'H3\\combat\\Motion_Repair_V2.safetensors',
    defaultStrength: 0.55,
    trigger: '',
    role: 'Eliminates fast-limb ghosting, double limbs, and smear artifacts',
  },
  {
    id: 'crown_vfx_combat_v2',
    label: 'CROWN VFX Combat V2 (r64)',
    file: 'H3\\combat\\CROWN_H3_VFX_Combat_Boost_V2_r64.safetensors',
    defaultStrength: 0.35,
    trigger: 'crown_vfx_combat,',
    role: 'Video-only blocks 10-49 sakuga sharpness, aerial kicks, and spark bursts (keep 0.35-0.45 to preserve wardrobe)',
  },
  {
    id: 'wushu_r2v_v7',
    label: 'Wushu R2V v7',
    file: 'H3\\combat\\wushu_h3_r2v_v7_2000.safetensors',
    defaultStrength: 0.65,
    trigger: 'wushu_action,',
    role: 'Martial arts stances, sweeps, and agile leaps',
  },
  {
    id: 'wushu_spatial_physics',
    label: 'Wushu Spatial Physics v2',
    file: 'H3\\combat\\wushu_spatial_physics_v2_1000_pruned.safetensors',
    defaultStrength: 0.35,
    trigger: '',
    role: 'Grounded gravity, landing weight, and body momentum',
  },
  {
    id: 'acc_8step',
    label: 'Acc 8-Step (Turbo)',
    file: 'H3\\Minimax-h3_Acc-8Step_lora_fp16.safetensors',
    defaultStrength: 1.0,
    trigger: '',
    role: '8-step fast distillation (pair with DenoMix v3 + er_sde/beta for 2x speed)',
  },
];

const STARTER_MOVES = [
  {
    id: 'move_shin_check_counter',
    name: 'Slip-Parry & Shin-Check Counter',
    category: 'strike',
    description: 'Defender slips outside a straight punch on planted feet, parries the forearm, and checks an incoming low kick with the shin.',
    entryState: 'neutral_guard',
    exitState: 'close_clinch_ready',
    hitFeedback: 'Attacker leg snaps back on shin impact with pale dust burst at boot contact and slight torso recoil.',
    promptTemplate: '{ATTACKER} snaps a fast right straight punch from {DIR_FROM}; {DEFENDER} slips outside on planted feet, parries the forearm crisply, and checks the follow-up low kick with a raised shin as dust bursts cleanly at boot contact and {ATTACKER} recoils backward.',
    anglesTested: ['wide_profile'],
    directionsTested: ['L_to_R', 'R_to_L'],
    verifiedCount: 4,
    exportedCount: 0,
    bestMethodId: 'm4_hybrid_champion',
    sourceVideo: '',
    notes: 'Verified across M1-M4 at 640p; sharpest on M4 Hybrid Champion.',
  },
  {
    id: 'move_low_sweep_overhead_hop',
    name: 'Low Sweep -> Evasive Hop -> Elbow Counter',
    category: 'evasion',
    description: 'Low sweeping kick cleared by a vertical hop, followed immediately by a downward elbow strike caught in a cross-block skid.',
    entryState: 'mid_range_stance',
    exitState: 'skid_disengage',
    hitFeedback: 'Defender absorbs heavy downward elbow on crossed forearms, shoulders compressing and boots carving skid marks backward.',
    promptTemplate: '{ATTACKER} pivots hard on the planted boot and whips a low sweeping kick across the floor; {DEFENDER} springs cleanly upward over the sweeping leg, lands planted, and drives a heavy downward elbow strike that {ATTACKER} catches with crossed forearms, skidding backward from the impact.',
    anglesTested: ['overhead_90'],
    directionsTested: ['L_to_R'],
    verifiedCount: 4,
    exportedCount: 0,
    bestMethodId: 'm3_noturbo_crown_sakuga',
    sourceVideo: '',
    notes: 'Requires No-Turbo 20s or DenoMix 8s to hold true 90-degree overhead camera.',
  },
  {
    id: 'move_judo_shoulder_throw',
    name: 'Duck-Under Side-Swap Judo Throw',
    category: 'grapple',
    description: 'Defender ducks under a heavy hook, pivots on-camera to swap screen sides, and executes a full hip/shoulder throw onto the floor.',
    entryState: 'heavy_hook_incoming',
    exitState: 'opponent_grounded',
    hitFeedback: 'Thrown opponent flips fully upside-down over the shoulder and slams flat onto the stone floor with dust cloud and exhaled recoil.',
    promptTemplate: '{ATTACKER} swings a committed heavy hook; {DEFENDER} ducks cleanly underneath the arm, seizes wrist and lapel, pivots on-camera to swap screen sides, and drives a weighty judo shoulder throw that flips {ATTACKER} upside-down and slams them hard onto the floor in a burst of dust.',
    anglesTested: ['low_3_4'],
    directionsTested: ['R_to_L'],
    verifiedCount: 3,
    exportedCount: 0,
    bestMethodId: 'm1_noturbo_combat_flow',
    sourceVideo: '',
    notes: 'Always follow in the next shot with the thrown fighter starting grounded or explicitly rising.',
  },
  {
    id: 'move_fire_vault_spinning_kick',
    name: 'Hazard Vault -> Spinning Roundhouse Kick',
    category: 'special',
    description: 'Athletic vault over a low floor hazard into a planted pivot and full-extension high spinning roundhouse kick to the guard/head.',
    entryState: 'mid_range_hazard',
    exitState: 'opponent_staggered',
    hitFeedback: 'Target head and upper torso snap visibly backward from the spinning heel impact with localized sparks scattering cleanly.',
    promptTemplate: '{DEFENDER} vaults athletically over the low floor flame wave, lands firmly on planted boots, pivots hips rapidly, and drives a full-extension high spinning roundhouse kick straight into {ATTACKER} raised guard; {ATTACKER} reels visibly backward from the heavy impact as sparks scatter.',
    anglesTested: ['low_wide'],
    directionsTested: ['R_to_L'],
    verifiedCount: 4,
    exportedCount: 0,
    bestMethodId: 'm4_hybrid_champion',
    sourceVideo: '',
    notes: 'Never mention fire/flames in earlier shots or global headers (pink-elephant rule).',
  },
  {
    id: 'move_combat_roll_evade',
    name: 'Low Combat Roll Under Sweeping Strike',
    category: 'evasion',
    description: 'Compact directional combat roll (forward, backward, or lateral) cleanly underneath an incoming wide horizontal strike, recovering to a planted crouch.',
    entryState: 'incoming_wide_sweep',
    exitState: 'low_counter_crouch',
    hitFeedback: 'Sweeping strike slices empty air above the rolling body; defender plants boots solidly on recovery with dirt/dust kickup.',
    promptTemplate: 'As {ATTACKER} drives a wide horizontal sweep, {DEFENDER} tucks shoulder and executes a tight {DIRECTION} combat roll cleanly underneath the strike arc, rolling smoothly across the ground and planting both boots into a ready counter crouch.',
    anglesTested: ['ots'],
    directionsTested: ['forward'],
    verifiedCount: 2,
    exportedCount: 0,
    bestMethodId: 'f2_boss_wolf_640p',
    sourceVideo: '',
    notes: 'Next Step 1 priority: test backward and lateral roll across wide profile and low 3/4 angles.',
  },
];

function defaultCombatMemory() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    settings: {
      autoAudit: true,
      learnFromExports: true,
      preferredAgent: 'auto', // auto | codex | claude | agy | opencode
    },
    methods: DEFAULT_COMBAT_METHODS.map((m) => ({ ...m, loras: m.loras.map((l) => ({ ...l })) })),
    loras: DEFAULT_COMBAT_LORAS.map((l) => ({ ...l })),
    moves: STARTER_MOVES.map((m) => ({
      ...m,
      anglesTested: [...m.anglesTested],
      directionsTested: [...m.directionsTested],
    })),
    auditLog: [],
    exportWins: [],
  };
}

function ensureDir(filePath = COMBAT_MEMORY_FILE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function loadCombatMemory(filePath = COMBAT_MEMORY_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const base = defaultCombatMemory();
      return {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) },
        methods: Array.isArray(parsed.methods) && parsed.methods.length ? parsed.methods : base.methods,
        loras: Array.isArray(parsed.loras) && parsed.loras.length ? parsed.loras : base.loras,
        moves: Array.isArray(parsed.moves) ? parsed.moves : base.moves,
        auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
        exportWins: Array.isArray(parsed.exportWins) ? parsed.exportWins : [],
      };
    }
  } catch {
    // fall back to defaults
  }
  const seeded = defaultCombatMemory();
  saveCombatMemory(seeded, filePath);
  return seeded;
}

function saveCombatMemory(mem, filePath = COMBAT_MEMORY_FILE) {
  ensureDir(filePath);
  const next = { ...mem, updatedAt: new Date().toISOString() };
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function updateSettings(patch, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  mem.settings = {
    ...mem.settings,
    ...(patch || {}),
  };
  return saveCombatMemory(mem, filePath);
}

function slugify(text) {
  return String(text || 'move')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'move';
}

function upsertMove(moveInput, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  const id = moveInput.id || `move_${slugify(moveInput.name)}`;
  const idx = mem.moves.findIndex((m) => m.id === id);
  const prev = idx >= 0 ? mem.moves[idx] : {};
  const angles = Array.from(new Set([...(prev.anglesTested || []), ...(moveInput.anglesTested || [])].filter(Boolean)));
  const dirs = Array.from(new Set([...(prev.directionsTested || []), ...(moveInput.directionsTested || [])].filter(Boolean)));
  const merged = {
    id,
    name: String(moveInput.name || prev.name || id).trim(),
    category: String(moveInput.category || prev.category || 'strike').trim(),
    description: String(moveInput.description || prev.description || '').trim(),
    entryState: String(moveInput.entryState || prev.entryState || 'neutral_guard').trim(),
    exitState: String(moveInput.exitState || prev.exitState || 'neutral_guard').trim(),
    hitFeedback: String(moveInput.hitFeedback || prev.hitFeedback || '').trim(),
    promptTemplate: String(moveInput.promptTemplate || prev.promptTemplate || '').trim(),
    anglesTested: angles,
    directionsTested: dirs,
    verifiedCount: Number(moveInput.verifiedCount != null ? moveInput.verifiedCount : (prev.verifiedCount || 0)),
    exportedCount: Number(moveInput.exportedCount != null ? moveInput.exportedCount : (prev.exportedCount || 0)),
    bestMethodId: String(moveInput.bestMethodId || prev.bestMethodId || 'm4_hybrid_champion'),
    sourceVideo: String(moveInput.sourceVideo || prev.sourceVideo || ''),
    bestClipPath: String(moveInput.bestClipPath || prev.bestClipPath || ''),
    notes: String(moveInput.notes || prev.notes || '').trim(),
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) mem.moves[idx] = merged;
  else mem.moves.unshift(merged);
  saveCombatMemory(mem, filePath);
  return { move: merged, memory: mem };
}

function deleteMove(moveId, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  mem.moves = mem.moves.filter((m) => m.id !== moveId);
  return saveCombatMemory(mem, filePath);
}

function recordAuditResult(entry, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  const item = {
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    clipPath: String(entry.clipPath || ''),
    prompt: String(entry.prompt || '').slice(0, 600),
    methodId: String(entry.methodId || ''),
    moveId: String(entry.moveId || ''),
    angle: String(entry.angle || ''),
    direction: String(entry.direction || ''),
    agent: String(entry.agent || 'unknown'),
    verdict: String(entry.verdict || 'fail'), // pass | retry | fail
    score: Number(entry.score || 0),
    hitFeedbackScore: Number(entry.hitFeedbackScore || 0),
    summary: String(entry.summary || ''),
    learnedRule: String(entry.learnedRule || ''),
    sheetPath: String(entry.sheetPath || ''),
  };
  mem.auditLog.unshift(item);
  if (mem.auditLog.length > 100) mem.auditLog = mem.auditLog.slice(0, 100);

  if (item.verdict === 'pass') {
    if (item.methodId) {
      const m = mem.methods.find((x) => x.id === item.methodId);
      if (m) m.verifiedCount = (m.verifiedCount || 0) + 1;
    }
    if (item.moveId) {
      const mv = mem.moves.find((x) => x.id === item.moveId);
      if (mv) {
        mv.verifiedCount = (mv.verifiedCount || 0) + 1;
        if (item.angle && !mv.anglesTested.includes(item.angle)) mv.anglesTested.push(item.angle);
        if (item.direction && !mv.directionsTested.includes(item.direction)) mv.directionsTested.push(item.direction);
        if (item.clipPath) mv.bestClipPath = item.clipPath;
      }
    }
  }
  saveCombatMemory(mem, filePath);
  return { item, memory: mem };
}

function recordExportWin(entry, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  const item = {
    id: `expwin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    exportPath: String(entry.exportPath || ''),
    clipPath: String(entry.clipPath || ''),
    savedCopyPath: String(entry.savedCopyPath || ''),
    prompt: String(entry.prompt || '').slice(0, 800),
    methodId: String(entry.methodId || ''),
    loras: Array.isArray(entry.loras) ? entry.loras : [],
    moveId: String(entry.moveId || ''),
    agent: String(entry.agent || ''),
    agentAnalysis: String(entry.agentAnalysis || ''),
    detectedMoveName: String(entry.detectedMoveName || ''),
    learnedRule: String(entry.learnedRule || ''),
  };
  mem.exportWins.unshift(item);
  if (mem.exportWins.length > 100) mem.exportWins = mem.exportWins.slice(0, 100);

  if (item.methodId) {
    const m = mem.methods.find((x) => x.id === item.methodId);
    if (m) m.exportedCount = (m.exportedCount || 0) + 1;
  }
  if (item.moveId) {
    const mv = mem.moves.find((x) => x.id === item.moveId);
    if (mv) mv.exportedCount = (mv.exportedCount || 0) + 1;
  }
  saveCombatMemory(mem, filePath);
  return { item, memory: mem };
}

function getMethodById(methodId, filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  return mem.methods.find((m) => m.id === methodId) || null;
}

function formatCombatMemoryForPrompt(filePath = COMBAT_MEMORY_FILE) {
  const mem = loadCombatMemory(filePath);
  const lines = [
    '=== ZAUDE COMBAT & COMBAT MEMORY PLAYBOOK (MINIMAX H3) ===',
    '',
    '1. VERIFIED COMBAT METHODS (RTX 3090, 640p, 24fps):',
    ...mem.methods.map((m) => {
      const loraStr = (m.loras || []).map((l) => `${path.basename(l.name.replace(/\\/g, '/'))}@${l.strength}`).join(' + ');
      return `- [${m.id}] ${m.label} (${m.badge || ''}): model=${m.model}, steps=${m.steps}, sampler=${m.sampler}/${m.scheduler}, prefix="${m.promptPrefix || ''}", loras=[${loraStr}] (verified:${m.verifiedCount || 0}, exported:${m.exportedCount || 0})`;
    }),
    '',
    '2. VERIFIED COMBAT LORAS:',
    ...mem.loras.map((l) => `- ${l.label}: ${l.file} (default=${l.defaultStrength}${l.trigger ? `, trigger="${l.trigger}"` : ''}) — ${l.role}`),
    '',
    '3. ATOMIC MOVE LIBRARY (REUSABLE ACROSS ANGLES & DIRECTIONS):',
    ...mem.moves.slice(0, 20).map((mv) =>
      `- [${mv.id}] ${mv.name} (${mv.category} | entry:${mv.entryState} -> exit:${mv.exitState} | angles:${(mv.anglesTested || []).join(',') || 'none'} | dirs:${(mv.directionsTested || []).join(',') || 'none'} | verified:${mv.verifiedCount || 0}, exported:${mv.exportedCount || 0})\n  Hit-Feedback: ${mv.hitFeedback || 'Required: show physical recoil/stagger on contact.'}\n  Template: ${mv.promptTemplate}`
    ),
    '',
    '4. CORE COMBAT RULES:',
    '- Always specify physical HIT-FEEDBACK on every strike (head snap, torso buckle, stagger, paw/shoulder recoil) — never video-game health-bar no-selling.',
    '- Respect EXIT-STATE -> ENTRY-STATE continuity between shots (if a fighter ends grounded, the next shot must start grounded or show them rising).',
    '- Avoid pink-elephant words: never write fire/smoke/explosion in shots where they should not appear.',
    '- Use No-Turbo 20s (res_multistep/beta57) for hero combat shots; use Fast Wushu 8-Step (DenoMix v3) for rapid move/angle iteration.',
  ];
  return lines.join('\n');
}

module.exports = {
  COMBAT_MEMORY_FILE,
  DEFAULT_COMBAT_METHODS,
  DEFAULT_COMBAT_LORAS,
  STARTER_MOVES,
  defaultCombatMemory,
  loadCombatMemory,
  saveCombatMemory,
  updateSettings,
  upsertMove,
  deleteMove,
  recordAuditResult,
  recordExportWin,
  getMethodById,
  formatCombatMemoryForPrompt,
};
