// Zaude Motion Speed Modifier — deterministic phase timing & speed control for anime/action shots.
// Prevents models from stretching brief moves (e.g., a 0.5s slide becoming a 4s glide) or starting
// characters mid-sprint at frame 0 without a believable pre-run / anticipation beat.
'use strict';

const DEFAULT_FPS = 24;

const SPEED_PROFILES = {
  ultra_fast: { id: 'ultra_fast', label: 'Ultra fast (snap)', multiplier: 2.5, desc: 'Lightning strikes, instant counters, sharp flicks' },
  fast: { id: 'fast', label: 'Fast (snappy)', multiplier: 1.75, desc: 'Crisp parkour vaults, quick slides, agile dodges' },
  normal: { id: 'normal', label: 'Normal (natural)', multiplier: 1.0, desc: 'Grounded athletic pacing with clear weight' },
  deliberate: { id: 'deliberate', label: 'Deliberate (heavy)', multiplier: 0.7, desc: 'Weighted menacing strides, tense draw-backs' },
  slow_motion: { id: 'slow_motion', label: 'Slow motion (impact)', multiplier: 0.35, desc: 'Dramatic impact emphasis or suspended mid-air peak' },
};

// Base timings are tuned at 1.0x speed for 24 fps anime animation.
// Every preset explicitly separates: preRun (anticipation) -> action (core move) -> recovery -> settle.
const MOVEMENT_PRESETS = {
  quick_slide: {
    id: 'quick_slide',
    label: 'Quick Slide (0.5s)',
    category: 'parkour',
    preRunSec: 0.35,
    actionSec: 0.5,
    recoverySec: 0.45,
    preRunDesc: 'brief low drop-in stride and weight shift compressing knees toward the ground',
    actionDesc: 'brief explosive {action} lasting only ~{actionSec}s ({actionFrames} frames) with hand balance and tight dust streak',
    recoveryDesc: 'snaps smoothly back onto both feet breaking the slide cleanly into forward momentum',
    settleDesc: 'holds agile poised forward stance with subtle breathing and settling dust',
    avoid: ['slow prolonged multi-second slide', 'sliding across the entire clip duration', 'frozen gliding pose'],
  },
  sprint_with_prerun: {
    id: 'sprint_with_prerun',
    label: 'Sprint with Quick Pre-Run',
    category: 'locomotion',
    preRunSec: 0.45,
    actionSec: 1.6,
    recoverySec: 0.5,
    preRunDesc: 'quick athletic pre-run: coiled lean, heel push-off and first two accelerating strides building momentum from stillness',
    actionDesc: 'full-speed {action} with crisp alternating left/right stride phases and matching opposite-direction background parallax',
    recoveryDesc: 'decelerates with short braking strides and grounded footfalls as dust settles',
    settleDesc: 'holds focused forward ready stance catching breath',
    avoid: ['starting instantaneously at top sprint speed on frame 0', 'moonwalking', 'reversed background parallax', 'frozen running pose'],
  },
  explosive_dash: {
    id: 'explosive_dash',
    label: 'Explosive Dash / Burst',
    category: 'parkour',
    preRunSec: 0.25,
    actionSec: 0.65,
    recoverySec: 0.45,
    preRunDesc: 'split-second low crouch coil loading legs like a spring',
    actionDesc: 'blistering {action} covering distance fast in ~{actionSec}s ({actionFrames} frames) with kinetic speed lines',
    recoveryDesc: 'skids hard on bent knees kicking crisp dust puffs to arrest momentum',
    settleDesc: 'holds coiled alert guard ready to pivot',
    avoid: ['floaty constant-speed drifting', 'starting mid-dash with zero coil'],
  },
  vault_burst: {
    id: 'vault_burst',
    label: 'Parkour Vault Burst',
    category: 'parkour',
    preRunSec: 0.4,
    actionSec: 0.55,
    recoverySec: 0.45,
    preRunDesc: 'quick 2-step approach pre-run planting palm cleanly onto the obstacle edge',
    actionDesc: 'crisp compact {action} clearing the obstacle in ~{actionSec}s ({actionFrames} frames) with tucked legs and flaring coat',
    recoveryDesc: 'lands solidly on balls of both feet with deep knee compression and dust burst',
    settleDesc: 'springs upright into controlled forward sprint balance',
    avoid: ['prolonged slow floating jump', 'teleporting over obstacle without hand/foot contact'],
  },
  punch_snap: {
    id: 'punch_snap',
    label: 'Crisp Snap Punch',
    category: 'combat',
    preRunSec: 0.2,
    actionSec: 0.2,
    recoverySec: 0.45,
    preRunDesc: 'tight hip rotation and shoulder coil drawing fist back',
    actionDesc: 'explosive snapping {action} hitting peak extension in ~{actionSec}s ({actionFrames} frames) with crisp motion smear arc',
    recoveryDesc: 'forceful recoil snapping fist cleanly back to high guard with kinetic follow-through',
    settleDesc: 'bounces lightly in active fighting stance, never frozen',
    avoid: ['slow limp arm extension', 'holding extended punch frozen for multiple seconds'],
  },
  aerial_kick: {
    id: 'aerial_kick',
    label: 'Aerial Spin Kick',
    category: 'combat',
    preRunSec: 0.35,
    actionSec: 0.55,
    recoverySec: 0.45,
    preRunDesc: 'hard foot plant and coiled upward knee drive launching off the ground',
    actionDesc: 'whipping aerial {action} completing rotation in ~{actionSec}s ({actionFrames} frames) with crisp curved smear arc',
    recoveryDesc: 'lands heavy with knee compression and radial dust burst, immediately resetting hips',
    settleDesc: 'holds low balanced fighting guard tracking opponent',
    avoid: ['lingering mid-air float', 'static suspended kick frame'],
  },
  measured_walk: {
    id: 'measured_walk',
    label: 'Measured Walk',
    category: 'locomotion',
    preRunSec: 0.35,
    actionSec: 1.8,
    recoverySec: 0.4,
    preRunDesc: 'subtle weight transfer onto lead foot initiating forward motion',
    actionDesc: 'steady unhurried {action} with natural arm swing and grounded heel-to-toe contact',
    recoveryDesc: 'slows smoothly to a natural balanced stop',
    settleDesc: 'holds calm standing posture with subtle breathing',
    avoid: ['rushed jittery footwork', 'sliding feet without step contact'],
  },
};

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function resolveSpeedMultiplier(speed) {
  if (typeof speed === 'string' && speed.trim()) {
    const key = speed.trim().toLowerCase();
    if (SPEED_PROFILES[key]) return { id: key, multiplier: SPEED_PROFILES[key].multiplier };
    const parsed = Number(key.replace(/x$/i, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return { id: 'custom', multiplier: Math.max(0.25, Math.min(4.0, parsed)) };
    }
  }
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) {
    return { id: 'custom', multiplier: Math.max(0.25, Math.min(4.0, speed)) };
  }
  return { id: 'normal', multiplier: 1.0 };
}

function inferPresetFromAction(action = '') {
  const s = String(action || '').toLowerCase();
  if (/\bslid(e|ing)\b/.test(s)) return 'quick_slide';
  if (/\bvault\b|\bkong\b|\bhurdle\b/.test(s)) return 'vault_burst';
  if (/\bdash\b|\blunge\b|\bburst\b/.test(s)) return 'explosive_dash';
  if (/\b(540|aerial|spin(ning)?\s+kick|roundhouse|fly(ing)?\s+kick)\b/.test(s)) return 'aerial_kick';
  if (/\b(punch|jab|hook|uppercut|elbow|strike)\b/.test(s)) return 'punch_snap';
  if (/\b(sprint|run(ning)?|chase|jog|bolt)\b/.test(s)) return 'sprint_with_prerun';
  if (/\bwalk(ing)?|stroll|stride\b/.test(s)) return 'measured_walk';
  return null;
}

function fillDesc(template, tokens) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => (tokens[k] != null ? String(tokens[k]) : m));
}

function listPresets() {
  return Object.values(MOVEMENT_PRESETS).map((p) => ({
    id: p.id,
    label: p.label,
    category: p.category,
    preRunSec: p.preRunSec,
    actionSec: p.actionSec,
    recoverySec: p.recoverySec,
    avoid: [...p.avoid],
  }));
}

function listSpeedProfiles() {
  return Object.values(SPEED_PROFILES).map((s) => ({ ...s }));
}

/**
 * Builds deterministic, frame-accurate movement timing phases for a shot.
 *
 * Example:
 *   buildMotionTiming({ action: 'Ren slides under the pipe', duration: 4.0, preset: 'quick_slide', actionSec: 0.5 })
 *   -> 0.0s–0.35s: pre-run drop-in | 0.35s–0.85s: 0.5s slide (12 frames) | 0.85s–1.3s: pop-up recovery | 1.3s–4.0s: forward ready hold
 */
function buildMotionTiming(input = {}) {
  const opts = input || {};
  const fps = Math.max(12, Math.min(60, Math.round(Number(opts.fps) || DEFAULT_FPS)));
  const duration = Math.max(0.5, Math.min(60, Number(opts.duration) || 4.0));
  const action = String(opts.action || 'the movement').trim().replace(/[.]+$/, '');
  const presetIdRaw = opts.preset || opts.movementPreset || '';
  const presetId = presetIdRaw && MOVEMENT_PRESETS[presetIdRaw]
    ? presetIdRaw
    : (inferPresetFromAction(action) || 'sprint_with_prerun');
  const preset = MOVEMENT_PRESETS[presetId];
  const { id: speedProfileId, multiplier } = resolveSpeedMultiplier(opts.speed ?? opts.motionSpeed);

  // Explicit overrides take precedence; otherwise scale preset base durations by 1 / speedMultiplier.
  let preRunSec = opts.preRunSec != null ? Math.max(0, Number(opts.preRunSec)) : (preset.preRunSec / multiplier);
  let actionSec = opts.actionSec != null ? Math.max(0.1, Number(opts.actionSec)) : (preset.actionSec / multiplier);
  let recoverySec = opts.recoverySec != null ? Math.max(0.05, Number(opts.recoverySec)) : (preset.recoverySec / multiplier);

  // Ensure phases never overflow shot duration (keep at least 0.1s inside clip).
  const activeSum = preRunSec + actionSec + recoverySec;
  if (activeSum > duration) {
    const scale = duration / activeSum;
    preRunSec *= scale;
    actionSec *= scale;
    recoverySec *= scale;
  }

  preRunSec = round2(preRunSec);
  actionSec = Math.max(0.1, round2(actionSec));
  recoverySec = round2(recoverySec);

  // If actionSec was explicitly pinned (e.g. 0.5s slide), preserve it and clamp preRun/recovery inside duration.
  const t0 = 0;
  const t1 = round2(Math.min(duration, t0 + preRunSec));
  const t2 = round2(Math.min(duration, t1 + actionSec));
  const t3 = round2(Math.min(duration, t2 + recoverySec));
  const tEnd = round2(duration);

  const actionDur = round2(Math.max(0.05, t2 - t1));
  const actionFrames = Math.max(1, Math.round(actionDur * fps));

  const tokens = {
    action,
    actionSec: actionDur.toFixed(2).replace(/\.00$/, '.0'),
    actionFrames,
  };

  const phases = [];
  if (t1 - t0 >= 0.05) {
    phases.push({
      phase: 'pre_run',
      start: t0,
      end: t1,
      dur: round2(t1 - t0),
      frames: Math.max(1, Math.round((t1 - t0) * fps)),
      description: fillDesc(opts.preRunDesc || preset.preRunDesc, tokens),
    });
  }
  phases.push({
    phase: 'action',
    start: t1,
    end: t2,
    dur: actionDur,
    frames: actionFrames,
    description: fillDesc(opts.actionDesc || preset.actionDesc, tokens),
  });
  if (t3 - t2 >= 0.05) {
    phases.push({
      phase: 'recovery',
      start: t2,
      end: t3,
      dur: round2(t3 - t2),
      frames: Math.max(1, Math.round((t3 - t2) * fps)),
      description: fillDesc(opts.recoveryDesc || preset.recoveryDesc, tokens),
    });
  }
  if (tEnd - t3 >= 0.05) {
    phases.push({
      phase: 'settle',
      start: t3,
      end: tEnd,
      dur: round2(tEnd - t3),
      frames: Math.max(1, Math.round((tEnd - t3) * fps)),
      description: fillDesc(opts.settleDesc || preset.settleDesc, tokens),
    });
  }

  // Ensure exact terminal timestamp matches shot duration (avoid rounding drift).
  phases[phases.length - 1].end = tEnd;
  phases[phases.length - 1].dur = round2(tEnd - phases[phases.length - 1].start);

  // Format concise Shot Composer beat strings (capped cleanly at 1 decimal for validator compatibility).
  const beats = phases.map((ph) => {
    const s = round1(ph.start).toFixed(1);
    const e = round1(ph.end).toFixed(1);
    const preciseNote = (ph.phase === 'action' && Math.abs(ph.dur - round1(ph.dur)) > 0.01)
      ? ` [exact ${ph.dur.toFixed(2)}s / ${ph.frames}f@${fps}fps]`
      : '';
    return `${s}s–${e}s: ${ph.description}${preciseNote}`;
  });
  // Snap last beat end to duration.toFixed(1) so validateCompositionPrompt stays strictly green.
  if (beats.length) {
    const last = phases[phases.length - 1];
    beats[beats.length - 1] = `${round1(last.start).toFixed(1)}s–${duration.toFixed(1)}s: ${last.description}`;
  }

  const negativeGuards = [...(preset.avoid || [])];
  if (presetId === 'quick_slide' || actionDur <= 0.75) {
    negativeGuards.push(`do not stretch the core action beyond ${actionDur.toFixed(2)}s`);
  }
  if (preRunSec > 0) {
    negativeGuards.push('do not skip the pre-run / anticipation beat at 0.0s');
  }

  return {
    ok: true,
    presetId,
    presetLabel: preset.label,
    speedProfileId,
    speedMultiplier: multiplier,
    fps,
    duration,
    preRunSec: round2(t1 - t0),
    actionSec: actionDur,
    actionFrames,
    recoverySec: round2(t3 - t2),
    settleSec: round2(tEnd - t3),
    phases,
    beats,
    promptFragment: beats.join(' '),
    negativeGuards: [...new Set(negativeGuards)],
  };
}

module.exports = {
  DEFAULT_FPS,
  SPEED_PROFILES,
  MOVEMENT_PRESETS,
  listPresets,
  listSpeedProfiles,
  resolveSpeedMultiplier,
  inferPresetFromAction,
  buildMotionTiming,
};
