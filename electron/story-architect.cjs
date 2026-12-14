// Story Architect & Continuity Compiler for Zaude.
// Enforces a 2-stage workflow (Rough Plot -> Continuity Questionnaire -> Detailed Plot -> Zaude Script)
// so AI agents produce scene-consistent lighting, environments, camera angles, dialogue headroom,
// and STRICT per-shot RefMod inclusion/omission (preventing off-screen characters from leaking in).
const fs = require('node:fs');
const path = require('node:path');
const scriptParser = require('./script-parser.cjs');

const LIGHTING_PRESETS = {
  night_rain: {
    label: 'Dark Night Rain (Exterior)',
    timeOfDay: 'night',
    interiorOrExterior: 'exterior',
    lightingSyntax: 'Dark overcast night exterior under steady rain; wet asphalt reflecting cold sodium streetlights and car headlights; deep indigo-black shadows, zero sunlight, zero daytime sky.',
    roomAcoustics: 'outdoor_night',
    forbiddenKeywords: ['sunlight', 'sunny', 'daylight', 'blue sky', 'noon sun', 'golden hour', 'bright morning'],
  },
  night_clear: {
    label: 'Dark Night (Exterior)',
    timeOfDay: 'night',
    interiorOrExterior: 'exterior',
    lightingSyntax: 'Dark night exterior under cool moonlight and distant warm porch/street lamps; deep shadows, dark navy sky, zero daylight.',
    roomAcoustics: 'outdoor_night',
    forbiddenKeywords: ['sunlight', 'sunny', 'daylight', 'blue sky', 'noon sun', 'bright morning'],
  },
  dusk_twilight: {
    label: 'Dusk / Blue Hour (Exterior)',
    timeOfDay: 'dusk',
    interiorOrExterior: 'exterior',
    lightingSyntax: 'Late dusk twilight exterior with deep blue-violet sky, fading amber horizon, and newly switched-on warm window/street lights.',
    roomAcoustics: 'outdoor_night',
    forbiddenKeywords: ['high noon', 'midday sun', 'pitch black midnight'],
  },
  office_night_fluorescent: {
    label: 'Late-Night Workplace / Office (Interior)',
    timeOfDay: 'night',
    interiorOrExterior: 'interior',
    lightingSyntax: 'Interior workplace at night lit by cool overhead fluorescent tube lights and glowing blue-white computer monitor screens; dark night windows showing city lights outside, zero sunlight.',
    roomAcoustics: 'hallway_stairs',
    forbiddenKeywords: ['sunlight', 'sunny', 'blue sky', 'meadow', 'forest canopy'],
  },
  office_day_fluorescent: {
    label: 'Daytime Workplace / Office (Interior)',
    timeOfDay: 'day',
    interiorOrExterior: 'interior',
    lightingSyntax: 'Interior workplace in daytime lit by crisp neutral overhead office fluorescents and soft daylight through Venetian blinds.',
    roomAcoustics: 'hallway_stairs',
    forbiddenKeywords: ['pitch black night', 'starry sky', 'moonlight'],
  },
  home_warm_night: {
    label: 'Warm Home Interior (Night)',
    timeOfDay: 'night',
    interiorOrExterior: 'interior',
    lightingSyntax: 'Cozy night interior lit by warm 2700K tungsten ceiling lamps and table lamps; dark night visible through windows, warm golden highlights and soft amber shadows.',
    roomAcoustics: 'dining_kitchen',
    forbiddenKeywords: ['sunlight', 'sunny', 'blue sky', 'harsh fluorescent'],
  },
  fantasy_day_bright: {
    label: 'Bright Fantasy World (Day Exterior)',
    timeOfDay: 'day',
    interiorOrExterior: 'exterior',
    lightingSyntax: 'Bright vibrant daytime fantasy exterior under crisp high-altitude sunlight, vivid blue sky with cumulus clouds, warm bounce light and clean cast shadows.',
    roomAcoustics: 'outdoor_night',
    forbiddenKeywords: ['pitch black night', 'fluorescent office', 'neon subway'],
  },
  ethereal_void: {
    label: 'Ethereal White / Goddess Void (Interior/Liminal)',
    timeOfDay: 'timeless',
    interiorOrExterior: 'interior',
    lightingSyntax: 'Luminous soft-diffused ethereal white-and-gold heavenly space with gentle floating light motes, wrap-around rim lighting, and soft shadowless floor reflections.',
    roomAcoustics: 'hallway_stairs',
    forbiddenKeywords: ['dark rainy asphalt', 'fluorescent office', 'muddy street'],
  },
  tavern_warm_torch: {
    label: 'Fantasy Tavern / Guild Hall (Interior)',
    timeOfDay: 'night',
    interiorOrExterior: 'interior',
    lightingSyntax: 'Warm medieval fantasy guild hall interior lit by flickering wall torches, hanging iron chandeliers, and hearth firelight with rich amber shadows.',
    roomAcoustics: 'dining_kitchen',
    forbiddenKeywords: ['fluorescent', 'computer monitor', 'neon streetlight', 'sunlight'],
  },
};

const FRAMING_SPECS = {
  wide_establishing: {
    label: 'Wide Establishing Shot',
    maxSubjects: 8,
    showsEnvironment: true,
    promptPhrase: 'Wide establishing shot showing full environment layout and full-body character placement',
  },
  medium_wide: {
    label: 'Medium-Wide Action Shot',
    maxSubjects: 4,
    showsEnvironment: true,
    promptPhrase: 'Medium-wide shot framing characters head-to-knees with clear surrounding spatial context',
  },
  medium_two_shot: {
    label: 'Medium Two-Shot',
    maxSubjects: 2,
    showsEnvironment: true,
    promptPhrase: 'Balanced medium two-shot framing both characters waist-up with clear eye-line and gestures',
  },
  medium_single: {
    label: 'Medium Single Shot',
    maxSubjects: 1,
    showsEnvironment: true,
    promptPhrase: 'Medium single shot framing the sole character waist-up with readable posture and background',
  },
  over_the_shoulder: {
    label: 'Over-the-Shoulder (OTS)',
    maxSubjects: 2,
    showsEnvironment: false,
    promptPhrase: 'Over-the-shoulder shot past foreground shoulder onto the facing character expression',
  },
  close_up: {
    label: 'Close-Up (Face / Reaction)',
    maxSubjects: 1,
    showsEnvironment: false,
    promptPhrase: 'Tight close-up framing face and shoulders with crisp eye focus and micro-expressions',
  },
  insert_prop: {
    label: 'Insert / Prop Close-Up',
    maxSubjects: 1,
    showsEnvironment: false,
    promptPhrase: 'Tight insert close-up centered on the key prop/object and hands',
  },
  low_angle_hero: {
    label: 'Low-Angle Hero / Threat Shot',
    maxSubjects: 3,
    showsEnvironment: true,
    promptPhrase: 'Dramatic low-angle shot looking upward to emphasize scale, power, or looming threat',
  },
  high_angle_reveal: {
    label: 'High-Angle / Overhead Reveal',
    maxSubjects: 6,
    showsEnvironment: true,
    promptPhrase: 'High-angle elevated shot looking down to make full room layout and positions unmistakable',
  },
};

const CONTINUITY_QUESTIONS = [
  {
    id: 'q_style_anchor',
    stage: 'world',
    required: true,
    question: 'What is the locked visual style anchor across ALL shots (e.g., "2010s anime, crisp cel-shading, Steins;Gate palette" or "cinematic 35mm live-action")?',
    field: 'styleAnchor',
  },
  {
    id: 'q_locations_lighting',
    stage: 'world',
    required: true,
    question: 'List every distinct location with its exact interior/exterior type, time of day, lightingPreset (or explicit lightingSyntax), roomAcoustics, and optional locationRefmod — so outdoor night scenes stay dark and workplace scenes stay office-lit.',
    field: 'locations',
  },
  {
    id: 'q_cast_refmods',
    stage: 'cast',
    required: true,
    question: 'List every recurring character with their canonical id, name, RefMod filename (if available), visualDescription, and default wardrobe.',
    field: 'cast',
  },
  {
    id: 'q_scene_boundaries',
    stage: 'scenes',
    required: true,
    question: 'Break the rough plot into scenes, assigning each scene a single locationId, timeOfDay, and lightingPreset. Never silently change lighting inside a scene without a motivated transition.',
    field: 'scenes',
  },
  {
    id: 'q_visible_cast_per_shot',
    stage: 'shots',
    required: true,
    question: 'For EVERY shot, explicitly list visibleCharacters (ONLY characters physically on-camera). Off-screen characters MUST be omitted from visibleCharacters so their RefMods are NOT loaded (preventing random character appearances).',
    field: 'shots[].visibleCharacters',
  },
  {
    id: 'q_angle_visibility',
    stage: 'shots',
    required: true,
    question: 'For EVERY shot, specify framing, cameraAngle, and mustShow[] (every subject, prop, or environmental cue that MUST be readable in frame). Match framing to mustShow (e.g., use wide_establishing or medium_two_shot when multiple subjects/landmarks must be seen; never squeeze 2+ characters + background into a close_up).',
    field: 'shots[].framing / mustShow',
  },
  {
    id: 'q_continuity_states',
    stage: 'shots',
    required: true,
    question: 'For EVERY shot, specify entryState and exitState (character pose, screen side, held props) so Shot N+1 begins physically consistent with how Shot N ended.',
    field: 'shots[].entryState / exitState',
  },
  {
    id: 'q_dialogue_headroom',
    stage: 'shots',
    required: true,
    question: 'For EVERY shot with dialogue, ensure durationSec gives at least 0.35–0.50s breathing room after the last word (rule of thumb: words / 2.5 + 0.5 <= durationSec) and specify speakingCharacters.',
    field: 'shots[].dialogue / durationSec',
  },
];

function getContinuityQuestionnaire({ availableRefmods = [] } = {}) {
  return {
    ok: true,
    workflow: [
      'Stage 1 (Rough Plot): Draft title, genre, premise, 3–6 act beats, cast list, and locations.',
      'Stage 2 (Answer Continuity Questions): Fill every required field in the Detailed Story JSON (locations + lighting presets, strict per-shot visibleCharacters, framing + mustShow, entry/exit states, dialogue headroom).',
      'Stage 3 (Validate): Call zaude_validate_story until errors[] is empty (zero RefMod leakage, zero lighting contradictions, zero framing/headroom bugs).',
      'Stage 4 (Compile): Call zaude_compile_story to emit a Zaude Multi-Shot .md script with strict per-shot cast_slots and locked lighting syntax.',
    ],
    questions: CONTINUITY_QUESTIONS,
    lightingPresets: Object.entries(LIGHTING_PRESETS).map(([id, p]) => ({
      id,
      label: p.label,
      timeOfDay: p.timeOfDay,
      interiorOrExterior: p.interiorOrExterior,
      roomAcoustics: p.roomAcoustics,
    })),
    framingSpecs: Object.entries(FRAMING_SPECS).map(([id, f]) => ({
      id,
      label: f.label,
      maxSubjects: f.maxSubjects,
      showsEnvironment: f.showsEnvironment,
    })),
    availableRefmods,
  };
}

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveLocationLighting(loc, scene) {
  const presetKey = (scene && scene.lightingPreset) || (loc && loc.lightingPreset) || '';
  const preset = LIGHTING_PRESETS[presetKey] || null;
  const timeOfDay = (scene && scene.timeOfDay) || (loc && loc.timeOfDay) || (preset && preset.timeOfDay) || 'day';
  const interiorOrExterior = (loc && loc.interiorOrExterior) || (preset && preset.interiorOrExterior) || 'interior';
  const lightingSyntax = (scene && scene.lightingSyntax)
    || (loc && loc.lightingSyntax)
    || (preset && preset.lightingSyntax)
    || `${interiorOrExterior} ${timeOfDay} lighting consistent with ${loc ? loc.name : 'scene'}.`;
  const roomAcoustics = (loc && loc.roomAcoustics) || (preset && preset.roomAcoustics) || (interiorOrExterior === 'exterior' ? 'outdoor_night' : 'hallway_stairs');
  const forbidden = Array.from(new Set([
    ...((preset && preset.forbiddenKeywords) || []),
    ...((loc && Array.isArray(loc.forbiddenElements) ? loc.forbiddenElements : [])),
    ...((scene && Array.isArray(scene.forbiddenElements) ? scene.forbiddenElements : [])),
  ]));
  return { presetKey, timeOfDay, interiorOrExterior, lightingSyntax, roomAcoustics, forbidden };
}

function estimateSpeechSeconds(dialogue) {
  if (!dialogue) return 0;
  const lines = Array.isArray(dialogue) ? dialogue : [dialogue];
  let words = 0;
  for (const item of lines) {
    const text = typeof item === 'string' ? item : (item && item.line) || '';
    const tokens = String(text).trim().split(/\s+/).filter(Boolean);
    words += tokens.length;
  }
  if (!words) return 0;
  // ~2.6 words/sec conversational pace + 0.45s mandatory end-of-line headroom
  return Number((words / 2.6 + 0.45).toFixed(2));
}

function validateDetailedStory(story) {
  const errors = [];
  const warnings = [];
  const unansweredQuestions = [];

  if (!story || typeof story !== 'object') {
    return {
      ok: false,
      score: 0,
      errors: [{ code: 'INVALID_STORY', message: 'Story must be a JSON object.' }],
      warnings: [],
      unansweredQuestions: CONTINUITY_QUESTIONS.map((q) => q.id),
    };
  }

  if (!String(story.title || '').trim()) {
    errors.push({ code: 'MISSING_TITLE', message: 'Story is missing a title.' });
  }
  if (!String(story.styleAnchor || '').trim()) {
    errors.push({ code: 'MISSING_STYLE_ANCHOR', message: 'styleAnchor is required to keep visual style consistent across all shots.' });
    unansweredQuestions.push('q_style_anchor');
  }

  const castList = Array.isArray(story.cast) ? story.cast : [];
  if (!castList.length) {
    errors.push({ code: 'MISSING_CAST', message: 'cast[] must define at least one character.' });
    unansweredQuestions.push('q_cast_refmods');
  }
  const castById = new Map();
  castList.forEach((c, i) => {
    if (!c || !c.id || !c.name) {
      errors.push({ code: 'INVALID_CAST_ENTRY', message: `cast[${i}] must have id and name.` });
      return;
    }
    castById.set(String(c.id), c);
  });

  const locList = Array.isArray(story.locations) ? story.locations : [];
  if (!locList.length) {
    errors.push({ code: 'MISSING_LOCATIONS', message: 'locations[] must define at least one location with lighting.' });
    unansweredQuestions.push('q_locations_lighting');
  }
  const locById = new Map();
  locList.forEach((l, i) => {
    if (!l || !l.id || !l.name) {
      errors.push({ code: 'INVALID_LOCATION', message: `locations[${i}] must have id and name.` });
      return;
    }
    if (!l.lightingPreset && !l.lightingSyntax) {
      errors.push({ code: 'MISSING_LOCATION_LIGHTING', message: `Location "${l.id}" needs lightingPreset or lightingSyntax.` });
    }
    locById.set(String(l.id), l);
  });

  const scenes = Array.isArray(story.scenes) ? story.scenes : [];
  if (!scenes.length) {
    errors.push({ code: 'MISSING_SCENES', message: 'scenes[] must contain at least one scene with shots.' });
    unansweredQuestions.push('q_scene_boundaries');
  }

  let totalShots = 0;
  let lastSceneLocationId = null;

  scenes.forEach((scene, sIdx) => {
    const sceneId = scene.id || `scene_${sIdx + 1}`;
    const loc = locById.get(String(scene.locationId || ''));
    if (!loc) {
      errors.push({ code: 'UNKNOWN_LOCATION', sceneId, message: `Scene "${sceneId}" references unknown locationId "${scene.locationId || ''}".` });
    }
    const lighting = resolveLocationLighting(loc, scene);
    const shots = Array.isArray(scene.shots) ? scene.shots : [];
    if (!shots.length) {
      errors.push({ code: 'EMPTY_SCENE', sceneId, message: `Scene "${sceneId}" has no shots[].` });
      return;
    }

    // Recommend an establishing wide/medium-wide shot when entering a new location
    if (loc && loc.id !== lastSceneLocationId) {
      const firstFraming = String(shots[0].framing || '');
      if (firstFraming && !['wide_establishing', 'medium_wide', 'high_angle_reveal', 'low_angle_hero'].includes(firstFraming)) {
        warnings.push({
          code: 'NO_ESTABLISHING_SHOT',
          sceneId,
          shotId: shots[0].id || 'shot_1',
          message: `Scene "${sceneId}" enters new location "${loc.name}" with "${firstFraming}" instead of an establishing wide shot; viewers may lose spatial orientation.`,
        });
      }
      lastSceneLocationId = loc.id;
    }

    let prevExitState = '';

    shots.forEach((shot, shIdx) => {
      totalShots++;
      const shotId = shot.id || `${sceneId}_s${shIdx + 1}`;

      // 1. Strict visibleCharacters check (prevents loading unused RefMods!)
      if (!Array.isArray(shot.visibleCharacters)) {
        errors.push({
          code: 'MISSING_VISIBLE_CHARACTERS',
          sceneId,
          shotId,
          message: `Shot "${shotId}" must declare visibleCharacters[] (can be [] for empty environment shots) so only on-camera RefMods are loaded.`,
        });
      } else {
        for (const cid of shot.visibleCharacters) {
          if (!castById.has(String(cid))) {
            errors.push({ code: 'UNKNOWN_VISIBLE_CHARACTER', sceneId, shotId, message: `Shot "${shotId}" lists unknown character "${cid}" in visibleCharacters.` });
          }
        }

        // RefMod leakage check: detect if an OMITTED character's name appears in the visual action!
        const visualText = String(shot.action || '');
        const visibleSet = new Set(shot.visibleCharacters.map(String));
        for (const [cid, cObj] of castById.entries()) {
          if (visibleSet.has(cid)) continue;
          const nameRx = new RegExp(`\\b${escapeRegExp(cObj.name)}\\b`, 'i');
          if (cObj.name && cObj.name.length >= 3 && nameRx.test(visualText)) {
            errors.push({
              code: 'REFMOD_LEAKAGE',
              sceneId,
              shotId,
              characterId: cid,
              message: `Shot "${shotId}" mentions off-screen character "${cObj.name}" in visual action even though "${cid}" is omitted from visibleCharacters. Remove them from visual text (use offscreenSpeakers for voiceover) OR add them to visibleCharacters.`,
            });
          }
        }
      }

      // 2. Camera framing & angle vs mustShow visibility check
      const framingKey = String(shot.framing || '');
      const framingSpec = FRAMING_SPECS[framingKey] || null;
      if (!framingKey) {
        errors.push({ code: 'MISSING_FRAMING', sceneId, shotId, message: `Shot "${shotId}" is missing framing (e.g. wide_establishing, medium_two_shot, close_up).` });
      } else if (!framingSpec) {
        warnings.push({ code: 'CUSTOM_FRAMING', sceneId, shotId, message: `Shot "${shotId}" uses custom framing "${framingKey}" (known: ${Object.keys(FRAMING_SPECS).join(', ')}).` });
      } else {
        const visCount = Array.isArray(shot.visibleCharacters) ? shot.visibleCharacters.length : 0;
        if (visCount > framingSpec.maxSubjects) {
          errors.push({
            code: 'FRAMING_TOO_TIGHT',
            sceneId,
            shotId,
            message: `Shot "${shotId}" uses "${framingKey}" (max ${framingSpec.maxSubjects} subject(s)) but has ${visCount} visibleCharacters. Switch to medium_two_shot, medium_wide, or wide_establishing so everyone is clearly seen.`,
          });
        }
        const mustShow = Array.isArray(shot.mustShow) ? shot.mustShow : [];
        if (!mustShow.length) {
          warnings.push({ code: 'MISSING_MUST_SHOW', sceneId, shotId, message: `Shot "${shotId}" has no mustShow[] list to verify camera framing.` });
        } else if (!framingSpec.showsEnvironment && mustShow.some((m) => /\b(room|office|street|building|sky|exterior|full body|both|crowd|truck|car)\b/i.test(String(m)))) {
          errors.push({
            code: 'FRAMING_HIDES_MUST_SHOW',
            sceneId,
            shotId,
            message: `Shot "${shotId}" uses tight framing "${framingKey}" which cannot show environment/full-body items in mustShow (${mustShow.join(', ')}). Widen the shot angle.`,
          });
        }
      }

      // 3. Lighting & environment contradiction lint (pink-elephant + time-of-day guard)
      const combinedText = `${shot.action || ''} ${shot.lightingOverride || ''} ${shot.environmentNotes || ''}`.toLowerCase();
      for (const bad of lighting.forbidden) {
        const rx = new RegExp(`\\b${escapeRegExp(bad.toLowerCase())}\\b`, 'i');
        if (rx.test(combinedText)) {
          errors.push({
            code: 'LIGHTING_CONTRADICTION',
            sceneId,
            shotId,
            forbidden: bad,
            message: `Shot "${shotId}" mentions "${bad}" which contradicts scene "${sceneId}" lighting (${lighting.presetKey || lighting.timeOfDay} / ${lighting.interiorOrExterior}).`,
          });
        }
      }

      // 4. Dialogue headroom rule (0.35-0.50s breathing room)
      const dur = Number(shot.durationSec || 5);
      const minSpeechSec = estimateSpeechSeconds(shot.dialogue);
      if (minSpeechSec > 0 && dur < minSpeechSec) {
        errors.push({
          code: 'DIALOGUE_HEADROOM_TOO_SHORT',
          sceneId,
          shotId,
          durationSec: dur,
          recommendedSec: Math.ceil(minSpeechSec),
          message: `Shot "${shotId}" is ${dur}s but dialogue needs ~${minSpeechSec}s (including 0.45s end-of-line headroom). Increase durationSec to at least ${Math.ceil(minSpeechSec)}s or shorten the line.`,
        });
      }

      // 5. Cross-shot state continuity reminder
      if (!shot.entryState || !shot.exitState) {
        warnings.push({
          code: 'MISSING_POSE_STATES',
          sceneId,
          shotId,
          message: `Shot "${shotId}" should declare entryState and exitState to keep motion continuous from shot to shot.`,
        });
      } else if (shIdx > 0 && prevExitState && shot.continuityMode === 'continue_latent' && shot.entryState !== prevExitState) {
        warnings.push({
          code: 'LATENT_STATE_MISMATCH',
          sceneId,
          shotId,
          message: `Shot "${shotId}" uses continue_latent with entryState="${shot.entryState}" after previous exitState="${prevExitState}".`,
        });
      }
      prevExitState = shot.exitState || '';
    });
  });

  const dedupUnanswered = Array.from(new Set(unansweredQuestions));
  const penalty = errors.length * 1.8 + warnings.length * 0.35;
  const score = Math.max(0, Number((10 - penalty).toFixed(1)));

  return {
    ok: errors.length === 0,
    score,
    shotCount: totalShots,
    errors,
    warnings,
    unansweredQuestions: dedupUnanswered,
  };
}

function slugifyTitle(title) {
  return String(title || 'story')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'story';
}

const ACTION_SHOT_RE = /\b(sakuga|combat|battle|fight|judo|throw|slash|roundhouse|shockwave|lightning|claw|dodge|combat roll|vault|parry|kick|punch|sprint|dive|explosion|monster|brute|impact|skid|shatter|lung(?:e|es|ing))\b/i;

function classifyShotStepTier(shot, mode) {
  const isContinue = mode === 'continue';
  const explicitSteps = Number(shot && shot.steps);
  const explicitTier = String((shot && (shot.tier || shot.shotTier)) || '').trim().toLowerCase();
  const text = `${(shot && shot.action) || ''} ${(shot && shot.cameraAngle) || ''} ${(shot && shot.cameraMovement) || ''}`;
  const isAction = explicitTier === 'action'
    || Boolean(shot && shot.combatMethod)
    || (explicitTier !== 'normal' && ACTION_SHOT_RE.test(text));
  const tier = isAction ? 'action' : 'normal';
  const defaultSteps = isAction ? (isContinue ? 7 : 6) : (isContinue ? 5 : 4);
  const steps = (Number.isInteger(explicitSteps) && explicitSteps >= 1 && explicitSteps <= 100) ? explicitSteps : defaultSteps;
  return { tier, steps };
}

// Preserve synchronous legacy callers. Only the asynchronous entry point consults calibration.
async function compileStory(story, options = {}) {
  if (story?.adaptiveResolution?.enabled !== true) return compileDetailedStory(story, options);
  const preview = compileDetailedStory(story, {autoSave:false});
  if (!preview.ok) return preview;
  const {predictStory} = require('../adaptive/story/recommend.cjs');
  const predictions = await predictStory(story, preview.parsedScript.shots, options.predict);
  return compileWithPlan(story, options, predictions);
}

function compileDetailedStory(story, options) {
  return compileWithPlan(story, options);
}

function compileWithPlan(story, { allowWarnings = true, outputPath = '', autoSave = true, storiesDir = '' } = {}, predictions) {
  const validation = validateDetailedStory(story);
  if (!validation.ok) {
    return { ok: false, validation, error: `Story failed continuity validation (${validation.errors.length} error(s)). Fix errors before compiling.` };
  }

  let resolutionPlan;
  if (story.adaptiveResolution?.enabled === true) {
    try { resolutionPlan = require('../adaptive/story/planner.cjs').plan(story, predictions); }
    catch (err) { return { ok:false, validation, error:err.message }; }
  }
  const castList = story.cast || [];
  const castSlotById = new Map();
  castList.forEach((c, idx) => castSlotById.set(String(c.id), idx + 1));

  const locById = new Map((story.locations || []).map((l) => [String(l.id), l]));

  // Header: zaude_cast + subject_definitions + style_definitions
  const headerLines = [];
  headerLines.push(`# ${story.title}`);
  if (resolutionPlan) headerLines.push('# Zaude Adaptive Story v1');
  if (story.premise) headerLines.push(`# Premise: ${story.premise}`);
  headerLines.push('');
  headerLines.push('zaude_cast:');
  castList.forEach((c, idx) => {
    const slot = idx + 1;
    const rm = c.refmod ? `refmod=${c.refmod}` : 'refmod=none';
    const idStr = Number.isFinite(Number(c.identityStrength)) ? Number(c.identityStrength) : 1.0;
    const vStr = Number.isFinite(Number(c.voiceStrength)) ? Number(c.voiceStrength) : 1.0;
    headerLines.push(`  <Subject ${slot}>: ${rm} | name=${c.name} | identity=${idStr} | voice=${vStr}`);
  });
  headerLines.push('');
  headerLines.push('subject_definitions:');
  castList.forEach((c, idx) => {
    const slot = idx + 1;
    const desc = [c.visualDescription, c.wardrobe ? `wearing ${c.wardrobe}` : ''].filter(Boolean).join(', ');
    headerLines.push(`<Subject ${slot}> (${c.name}): ${desc || c.name}`);
  });
  headerLines.push('');

  const shotBlocks = [];
  const compiledShots = [];
  let shotNumber = 0;

  for (const scene of (story.scenes || [])) {
    const loc = locById.get(String(scene.locationId));
    const lighting = resolveLocationLighting(loc, scene);

    for (const shot of (scene.shots || [])) {
      shotNumber++;
      const visIds = (shot.visibleCharacters || []).map(String);
      const visSlots = visIds.map((id) => castSlotById.get(id)).filter(Boolean);
      const omittedIds = castList.map((c) => String(c.id)).filter((id) => !visIds.includes(id));

      const activeRefmods = visIds
        .map((id) => castList.find((c) => String(c.id) === id))
        .filter((c) => c && c.refmod)
        .map((c) => ({ id: c.id, name: c.name, refmod: c.refmod }));
      const omittedRefmods = omittedIds
        .map((id) => castList.find((c) => String(c.id) === id))
        .filter((c) => c && c.refmod)
        .map((c) => ({ id: c.id, name: c.name, refmod: c.refmod }));

      const speakIds = Array.isArray(shot.speakingCharacters)
        ? shot.speakingCharacters.map(String)
        : (Array.isArray(shot.dialogue) ? shot.dialogue.map((d) => String(d.speaker || '')).filter(Boolean) : []);
      const speakSlots = Array.from(new Set(speakIds.map((id) => castSlotById.get(id)).filter((s) => s && visSlots.includes(s))));

      const framingSpec = FRAMING_SPECS[shot.framing] || null;
      const dur = Number(shot.durationSec || 5);
      const mode = activeRefmods.length > 0
        ? ((resolutionPlan?.[shotNumber - 1].continuing ?? (shot.continuityMode === 'continue_latent')) ? 'continue' : 'refmod')
        : 'text-render';

      // Replace character names or {charId} tokens with canonical <Subject N> tags ONLY for visible characters
      let actionText = String(shot.action || '').trim();
      for (const id of visIds) {
        const c = castList.find((x) => String(x.id) === id);
        const slot = castSlotById.get(id);
        if (!c || !slot) continue;
        actionText = actionText
          .replace(new RegExp(`\\{${escapeRegExp(id)}\\}`, 'gi'), `<Subject ${slot}>`)
          .replace(new RegExp(`\\b${escapeRegExp(c.name)}\\b`, 'g'), `<Subject ${slot}>`);
      }

      const dialogueLines = [];
      if (Array.isArray(shot.dialogue)) {
        for (const d of shot.dialogue) {
          if (!d || !d.line) continue;
          const spId = String(d.speaker || '');
          const spSlot = castSlotById.get(spId);
          const spChar = castList.find((x) => String(x.id) === spId);
          const isVisible = spSlot && visSlots.includes(spSlot);
          const tag = isVisible ? `<Subject ${spSlot}>` : `${(spChar && spChar.name) || spId || 'Offscreen'} (off-screen voiceover)`;
          const delivery = d.delivery ? ` [${d.delivery}]` : '';
          dialogueLines.push(`${tag}${delivery}: "${d.line}"`);
        }
      }

      const cfgLines = [
        'zaude_shot_config:',
        `  shot: ${shotNumber}`,
        `  mode: ${mode}`,
        `  cast_in_shot: ${visSlots.length ? visSlots.map((s) => `<Subject ${s}>`).join(', ') : 'none'}`,
      ];
      if (speakSlots.length) cfgLines.push(`  speaking: ${speakSlots.map((s) => `<Subject ${s}>`).join(', ')}`);
      if (loc && loc.locationRefmod) cfgLines.push(`  background: refmod:${loc.locationRefmod}`);
      else if (loc && loc.backgroundImage) cfgLines.push(`  background: picture:${loc.backgroundImage}`);
      const stepTier = classifyShotStepTier(shot, mode);
      cfgLines.push(`  room_acoustics: ${lighting.roomAcoustics}`);
      cfgLines.push(`  seconds: ${dur}`);
      cfgLines.push(`  resolution: ${Number(shot.resolution) || resolutionPlan?.[shotNumber - 1]?.resolution || (Number(story.resolution) || 640)}`);
      cfgLines.push(`  fps: ${Number(shot.fps) || Number(story.fps) || 24}`);
      if (mode === 'refmod' || mode === 'continue') cfgLines.push(`  steps: ${stepTier.steps}`);
      if (story.aspect) cfgLines.push(`  aspect: ${story.aspect}`);

      const cameraLine = [
        framingSpec ? framingSpec.promptPhrase : (shot.framing || 'Medium shot'),
        shot.cameraAngle ? `Camera angle: ${shot.cameraAngle}.` : '',
        shot.cameraMovement ? `Camera movement: ${shot.cameraMovement}.` : '',
        Array.isArray(shot.mustShow) && shot.mustShow.length ? `Must clearly show in frame: ${shot.mustShow.join(', ')}.` : '',
      ].filter(Boolean).join(' ');

      const envLine = `${loc ? loc.name : 'Scene'} (${lighting.interiorOrExterior}, ${lighting.timeOfDay}). ${lighting.lightingSyntax}${shot.environmentNotes ? ` ${shot.environmentNotes}` : ''}`;
      const stateLine = (shot.entryState || shot.exitState)
        ? `Continuity state: starts [${shot.entryState || 'neutral'}] -> ends [${shot.exitState || 'neutral'}].`
        : '';

      const block = [
        '---',
        cfgLines.join('\n'),
        '',
        `[Shot ${shotNumber}] ${shot.summary || `${scene.title || scene.id} — Shot ${shotNumber}`} lasting ${dur} seconds.`,
        `summary: ${shot.summary || `${scene.title || scene.id} — Shot ${shotNumber}`}`,
        `style_definitions: ${story.styleAnchor}`,
        `environment_and_lighting: ${envLine}`,
        `camera_and_framing: ${cameraLine}`,
        stateLine,
        `detailed_description: ${actionText}`,
        dialogueLines.length ? `dialogue:\n${dialogueLines.join('\n')}` : 'dialogue: None.',
        `overall_soundscape: ${(shot.soundscape || (loc && loc.ambientSoundscape) || `Natural ${lighting.interiorOrExterior} ${lighting.timeOfDay} ambience.`)}`,
      ].filter(Boolean).join('\n');

      shotBlocks.push(block);
      compiledShots.push({
        shotNumber,
        sceneId: scene.id || '',
        shotId: shot.id || `shot_${shotNumber}`,
        locationId: loc ? loc.id : '',
        timeOfDay: lighting.timeOfDay,
        interiorOrExterior: lighting.interiorOrExterior,
        lightingPreset: lighting.presetKey,
        lightingSyntax: lighting.lightingSyntax,
        roomAcoustics: lighting.roomAcoustics,
        framing: shot.framing,
        cameraAngle: shot.cameraAngle || '',
        mustShow: shot.mustShow || [],
        visibleCharacters: visIds,
        activeRefmods,
        omittedRefmods,
        durationSec: dur,
      });
    }
  }

  const markdown = `${headerLines.join('\n')}\n${shotBlocks.join('\n\n')}\n`;

  // Self-verify round-trip through Zaude's real script-parser.cjs!
  const parsedCheck = scriptParser.parseMultiShotScript(markdown);
  if (resolutionPlan) {
    const parsed = parsedCheck.shots || [];
    if (!parsedCheck.ok || parsed.length !== resolutionPlan.length || resolutionPlan.some((row, i) =>
      parsed[i].resolution !== row.resolution || (parsed[i].refmodMode === 'continue') !== row.continuing)) {
      return { ok:false, validation, error:'Invalid adaptive script: verify resolution and both RefMod shots for each continuation.' };
    }
  }
  const defaultDir = storiesDir || path.join(__dirname, '..', 'outputs', 'stories');
  let resolvedMdPath = '';
  let resolvedJsonPath = '';
  if (outputPath) {
    resolvedMdPath = path.isAbsolute(outputPath) ? outputPath : path.join(defaultDir, path.basename(outputPath));
  } else if (autoSave) {
    resolvedMdPath = path.join(defaultDir, `${slugifyTitle(story.title)}.md`);
  }
  if (resolvedMdPath) {
    fs.mkdirSync(path.dirname(resolvedMdPath), { recursive: true });
    fs.writeFileSync(resolvedMdPath, markdown, 'utf8');
    resolvedJsonPath = resolvedMdPath.replace(/\.md$/i, '.story.json');
    fs.writeFileSync(resolvedJsonPath, JSON.stringify(story, null, 2), 'utf8');
  }

  return {
    ok: true,
    validation,
    markdown,
    outputPath: resolvedMdPath || null,
    storyJsonPath: resolvedJsonPath || null,
    shots: compiledShots,
    ...(resolutionPlan && { resolutionPlan }),
    parsedScript: parsedCheck,
    warningsCount: validation.warnings.length,
    allowWarnings,
  };
}

module.exports = {
  LIGHTING_PRESETS,
  FRAMING_SPECS,
  CONTINUITY_QUESTIONS,
  getContinuityQuestionnaire,
  resolveLocationLighting,
  estimateSpeechSeconds,
  validateDetailedStory,
  compileDetailedStory,
  compileStory,
};
