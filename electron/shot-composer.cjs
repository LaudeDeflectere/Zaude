// Zaude Shot Composer — curated cinematic/anime shot compositions + cohesive sequence prompting.
// Turns a simple action + cast + scene into a production-ready prompt with locked framing, lens,
// depth layers, blocking, eyeline, lighting and style; plans varied non-repeating compositions
// across a sequence and can remember tested prompts in Zaude's prompt database / memory rules.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const motionSpeed = require('./motion-speed.cjs');

const STYLE_ANCHORS = {
  preferred_anime: {
    id: 'preferred_anime',
    label: 'Zaude preferred anime',
    prompt: '2D anime film still with fine confident ink linework, angular two-tone cel shading, restrained soft highlights, hand-painted environment backgrounds, natural adult proportions, consistent character design, stable exposure and white balance',
    avoid: ['photorealistic skin', '3D render', 'plastic CGI', 'readable on-screen text', 'watermarks', 'captions', 'subtitles', 'extra fingers', 'extra limbs', 'duplicate characters'],
    tags: ['anime', 'cel-shaded', 'fine-ink'],
  },
  cinematic_live_action: {
    id: 'cinematic_live_action',
    label: 'Cinematic live-action',
    prompt: 'cinematic live-action film still, practical motivated lighting, natural skin texture, shallow depth of field, subtle film grain, anamorphic lens character, stable exposure and white balance',
    avoid: ['cartoon', 'anime', 'illustration', 'readable on-screen text', 'watermarks', 'captions', 'subtitles', 'extra fingers', 'extra limbs'],
    tags: ['cinematic', 'live-action'],
  },
  ink_storybook: {
    id: 'ink_storybook',
    label: 'Ink & watercolor storybook',
    prompt: 'hand-drawn ink and watercolor storybook illustration, expressive confident pen linework, muted layered washes, visible paper texture, simplified but consistent character shapes, stable palette',
    avoid: ['photorealistic', '3D render', 'readable on-screen text', 'watermarks', 'captions', 'subtitles'],
    tags: ['ink', 'storybook', 'watercolor'],
  },
  dramatic_cel_contrast: {
    id: 'dramatic_cel_contrast',
    label: 'High-contrast dramatic anime shadows',
    prompt: '2D theatrical anime film frame with sharp variable-weight ink linework, dramatic high-contrast multi-layered cel shadows, deep cool-indigo core shadow bands covering half the figure, razor-sharp hard-edged occlusion shadows across jawline and jacket folds, strong directional single-axis key light, crisp narrow rim light slicing hair and shoulders, deep shadowed atmospheric painted background with dramatic architectural shadow wedges slicing across concrete, subtle film grain, zero flat ambient fill',
    avoid: ['uniform flat lighting', 'video-game ambient fill', 'washed-out gray shadows', 'photorealistic skin', '3D render', 'plastic CGI', 'readable on-screen text', 'watermarks', 'captions', 'subtitles', 'extra fingers', 'extra limbs', 'duplicate characters'],
    tags: ['anime', 'high-contrast', 'dramatic-shadows', 'rim-light', 'chiaroscuro'],
  },
};

const LIGHTING_PRESETS = {
  dramatic_shadow: {
    id: 'dramatic_shadow',
    label: 'Dramatic Multi-Layer Cel Shadows',
    prompt: 'Strong directional single-axis key carving razor-sharp hard-edged shadow planes across nose bridge, collarbone, and jacket folds; deep cool-indigo and ink-black core shadow bands with subtle tight bounce light only on the far edge; dramatic diagonal architectural shadow wedges across concrete walls and floors; crisp narrow rim light separating hair and shoulders from shadowed depth',
    avoid: ['uniform flat game lighting', 'evenly lit background', 'muddy gray shadows', 'ambient fill washing out shadows'],
  },
  high_contrast_rim: {
    id: 'high_contrast_rim',
    label: 'High-Contrast Back/Side Rim',
    prompt: 'High-contrast side-back key plunging 60% of the figure into crisp deep slate-indigo shadow while a razor-thin cool-white rim light traces spiky hair edges, shoulders, and fists; stark value separation between dark shadowed foreground and luminous mid-background',
    avoid: ['flat frontal light', 'uniform exposure everywhere', 'low-contrast washed-out cel shading'],
  },
};

function safeToken(value) {
  return String(value || '').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'x';
}

// Reusable, deliberately varied shot compositions. Each entry respects Zaude's existing framing
// vocabulary (framingId) so Story Architect validation can accept composed shots directly.
const COMPOSITIONS = [
  {
    id: 'foreground_frame_arch',
    name: 'Foreground Frame / Layered Depth',
    framingId: 'medium_single',
    framingLabel: 'Medium layered frame-within-a-frame shot',
    maxSubjects: 2,
    lens: '50mm',
    cameraHeight: 'chest-height eye level',
    angle: 'straight-on with a level horizon',
    description: 'Shoot through a natural foreground frame (window edge, doorway, hanging signage or foliage) to create three clear depth layers.',
    foreground: 'a softly out-of-focus foreground frame element along the left and top edges',
    midground: '{subject1} placed on the left third, cleanly lit and sharply focused',
    background: 'a receding, softly defocused environment with distinct layered lights and architecture',
    movement: 'a slow 8% push-in with a locked horizon and zero handheld shake',
    lightingRule: 'motivated key light from a practical source near the subject with a complementary rim light separating them from the background',
    avoid: ['flat empty foreground', 'subject dead-center covering the depth layers', 'camera stare'],
    bestFor: ['wait','dialogue','arriv','mysteri','observ','sit','cafe','window','parcel','meet','conversation'],
    tags: ['composition', 'foreground-frame', 'layered-depth', 'leading-lines'],
  },
  {
    id: 'one_point_symmetry',
    name: 'One-Point Symmetry / Vanishing Corridor',
    framingId: 'wide_establishing',
    framingLabel: 'Wide symmetrical one-point perspective establishing shot',
    maxSubjects: 3,
    lens: '28mm',
    cameraHeight: 'low chest height on the central axis',
    angle: 'perfectly centered one-point perspective looking straight down a corridor or platform',
    description: 'Build the frame around strong symmetrical architecture and repeating leading lines converging on a single central vanishing point.',
    foreground: 'clean repeating floor reflections and parallel edge lines at the bottom of frame',
    midground: '{subject1} placed on the central lower third, small enough to read the full architectural geometry',
    background: 'a crisp central vanishing point with receding doors, arches or platform lights',
    movement: 'either a locked tripod or an ultra-slow forward dolly exactly along the central axis',
    lightingRule: 'repeating ceiling or wall practicals form evenly spaced pools of light, with a clear bright pool at the vanishing point',
    avoid: ['off-center crooked horizon', 'cluttered foreground blocking the symmetry', 'camera stare'],
    bestFor: ['walk','arriv','reveal','suspens','corridor','station','procession','march','symmetr','arcade','tunnel','hallway'],
    tags: ['composition', 'symmetry', 'one-point-perspective', 'leading-lines', 'wide'],
  },
  {
    id: 'overhead_geometric',
    name: 'Overhead Geometric / Top-Down Graphic',
    framingId: 'high_angle_reveal',
    framingLabel: 'Top-down 90-degree overhead geometric shot',
    maxSubjects: 4,
    lens: '35mm',
    cameraHeight: 'directly overhead at ceiling height',
    angle: 'perfect 90-degree top-down view with the camera floor-plan locked',
    description: 'Use a pure top-down graphic composition where floor geometry, shadows and reflections organize the frame.',
    foreground: 'graphic floor seams and long crisp shadows crossing diagonally',
    midground: '{subject1} positioned on a strong diagonal from lower-left toward center-right with a readable silhouette',
    background: 'a clean geometric ground pattern with repeating tiles, crosswalk stripes or pooled light shapes',
    movement: 'locked overhead tripod with no rotation and no zoom; motion comes only from the subject crossing the frame',
    lightingRule: 'one directional key pool from top-left creates graphic shadow shapes while ambient fill keeps the palette legible',
    avoid: ['any camera tilt away from 90 degrees', 'subjects stacked on top of each other', 'camera stare'],
    bestFor: ['cross','action','surveill','isolat','run','chase','intersect','fight','pattern','arena'],
    tags: ['composition', 'overhead', 'top-down', 'geometric', 'diagonal'],
  },
  {
    id: 'profile_lead_room',
    name: 'Profile with Lead Room & Negative Space',
    framingId: 'close_up',
    framingLabel: 'Tight profile close-up with generous lead room',
    maxSubjects: 1,
    lens: '85mm',
    cameraHeight: 'eye level',
    angle: 'pure side profile with a level horizon',
    description: 'Place the subject on one vertical third in crisp profile and leave open negative space in the gaze direction.',
    foreground: 'clean open space on the right side of frame leading ahead of the subject gaze',
    midground: '{subject1} in sharp side profile on the left third, looking strictly screen-right, with about 10% headroom',
    background: 'softly blurred window or doorway shapes with a gentle rim highlight behind the profile',
    movement: 'a barely perceptible 3% push-in or a locked tripod; no pan or zoom',
    lightingRule: 'soft directional key from screen-right illuminating the face and eye catchlight, cool shadow fill on the back of the head',
    avoid: ['subject centered leaving no lead room', 'subject looking into the camera lens', 'tight cropped forehead or chin', 'camera stare'],
    bestFor: ['react','emotion','dialogue','listen','quiet','resolve','close','profile','look','smile','tear','contemplat'],
    tags: ['composition', 'profile', 'lead-room', 'negative-space', 'close-up'],
  },
  {
    id: 'low_angle_hero_silhouette',
    name: 'Low-Angle Hero / Backlit Silhouette',
    framingId: 'low_angle_hero',
    framingLabel: 'Dramatic low-angle hero shot with rim-lit separation',
    maxSubjects: 3,
    lens: '24mm',
    cameraHeight: 'knee-height near the floor',
    angle: 'low angle looking up with a slight 4-degree dynamic tilt',
    description: 'Shoot from near the floor with the subject towering against a bright backlight and atmospheric haze for a strong iconic silhouette.',
    foreground: 'wet floor reflections and soft atmospheric haze in the lower corners',
    midground: '{subject1} standing tall on the right third, full upper body clearly readable in a confident grounded stance',
    background: 'a bright backlit doorway, sky slot or large light source with volumetric haze and clean silhouette edges',
    movement: 'a slow, heavy low push-in with a locked vertical axis',
    lightingRule: 'strong cool-white backlight behind the silhouette, warm amber bounce on the face edge and shoulders, crisp rim light outlining hair and coat',
    avoid: ['flat frontal light', 'cluttered background behind the head', 'camera stare', 'tilted horizon beyond 8 degrees'],
    bestFor: ['hero','arriv','action','standoff','reveal','dramatic','monster','threat','enter','power'],
    tags: ['composition', 'low-angle', 'hero', 'silhouette', 'backlight'],
  },
  {
    id: 'reflection_split_depth',
    name: 'Wet-Floor Reflection Split',
    framingId: 'medium_wide',
    framingLabel: 'Low medium-wide shot with puddle reflection split depth',
    maxSubjects: 2,
    lens: '35mm',
    cameraHeight: 'very low, just above wet ground',
    angle: 'slightly low eye line with a level horizon',
    description: 'Compose the subject above the horizon and their mirror reflection in a wet foreground puddle so one frame holds two depth worlds.',
    foreground: 'a rain puddle occupying the bottom third that mirrors {subject1}, neon lights and umbrellas',
    midground: '{subject1} stepping across the center-right third, full body readable with crisp silhouette and grounded feet',
    background: 'layered city storefronts and soft neon bokeh compressed in the distance',
    movement: 'locked low tripod or a quiet lateral 5% drift; no vertical shake',
    lightingRule: 'cool cyan and magenta practical neon reflections rippling in the puddle, with a warm amber key on the face and yellow coat for separation',
    avoid: ['camera looking down too steeply to see the subject', 'muddy underexposed silhouette', 'readable neon text', 'camera stare'],
    bestFor: ['rain','night','walk','atmospher','arriv','romanc','city','puddle','street','reflection'],
    tags: ['composition', 'reflection', 'puddle', 'depth-split', 'neon-noir'],
  },
  {
    id: 'over_shoulder_compressed',
    name: 'Over-the-Shoulder / Compressed Two-Shot',
    framingId: 'over_the_shoulder',
    framingLabel: 'Over-the-shoulder two-shot with compressed 85mm perspective',
    maxSubjects: 2,
    lens: '85mm',
    cameraHeight: 'seated eye level slightly behind the foreground figure',
    angle: 'over-the-shoulder look past a soft foreground shoulder',
    description: 'Frame the back of one figure along the left edge to lead the eye directly to the facing partner on the right third.',
    foreground: 'the out-of-focus shoulder and hair edge of {subject1} anchoring the left foreground border',
    midground: '{subject2} in sharp focus on the right third, looking screen-left back toward the foreground figure with a readable expression',
    background: 'compressed soft background lights and subtle window frames with no distracting edges',
    movement: 'locked static frame with one subtle focus settle onto {subject2}, no handheld shake',
    lightingRule: 'motivated warm key light falling across the facing subject face, cooler rim on the foreground shoulder for clean depth separation',
    avoid: ['foreground shoulder covering half the frame', 'both subjects looking at the camera', 'wide-angle distortion', 'camera stare'],
    bestFor: ['dialogue','tension','confront','convers','two','argu','talk','question','answer','interrogat'],
    tags: ['composition', 'over-the-shoulder', 'two-shot', 'compressed', 'eyeline'],
  },
  {
    id: 'diagonal_action_arc',
    name: 'Diagonal Action Arc / Low Tracking',
    framingId: 'medium_wide',
    framingLabel: 'Dynamic medium-wide diagonal action framing',
    maxSubjects: 3,
    lens: '35mm',
    cameraHeight: 'waist height tilted slightly into the action',
    angle: 'dynamic diagonal composition with a 5-degree roll and clear foreground-to-background flow',
    description: 'Stage movement along a strong diagonal from lower-left to upper-right with a clear arc, foreground debris and open space at the end of the action.',
    foreground: 'low foreground floor lines, sparks or splashes sweeping from lower-left toward the right',
    midground: '{subject1} committing to an action arc across the center, body silhouette fully readable with no overlapping clutter',
    background: 'open receding space and bright practical lights along the movement path',
    movement: 'a smooth lateral tracking move following the action arc at matching speed, keeping the subject in the same screen zone',
    lightingRule: 'warm hard key from the leading side catching the moving form, cool ambient background with bright edge highlights and grounded contact shadows',
    avoid: ['motion-blurred overlapping limbs', 'centered static pose with no visible travel', 'clutter covering the silhouette', 'camera stare'],
    bestFor: ['action','run','fight','jump','chase','motion','sakuga','leap','slash','dash','sprint'],
    tags: ['composition', 'diagonal', 'action', 'tracking', 'dynamic'],
  },
  {
    id: 'negative_space_isolation',
    name: 'Vast Negative Space / Small Subject',
    framingId: 'wide_establishing',
    framingLabel: 'Wide environmental isolation shot with vast negative space',
    maxSubjects: 1,
    lens: '35mm',
    cameraHeight: 'eye level, distant from the subject',
    angle: 'wide level horizon with the subject tiny against the environment',
    description: 'Hold the subject small in the lower-right third while most of the frame is open atmospheric negative space that conveys scale and isolation.',
    foreground: 'wind-blown dust, rain streaks or foreground shadow shapes grounding the bottom edge',
    midground: '{subject1} small and solitary in the lower-right third, clear silhouette and path of travel leading toward the left',
    background: 'a vast empty landscape, tall blank wall or glowing sky dominating the left and upper frame',
    movement: 'locked tripod with subtle natural atmosphere motion only',
    lightingRule: 'soft ambient sky or window fill with one warm practical accent on the small subject and clean layer separation in the open air',
    avoid: ['filling the frame with clutter', 'subject centered large', 'camera stare'],
    bestFor: ['isolat','lonel','scale','landscap','reveal','wide','silenc','alone','solitude'],
    tags: ['composition', 'negative-space', 'isolation', 'wide', 'scale'],
  },
  {
    id: 'group_power_triangle',
    name: 'Three-Point Group Triangle / Power Block',
    framingId: 'medium_wide',
    framingLabel: 'Balanced medium-wide group triangle with staggered depth',
    minSubjects: 3,
    maxSubjects: 4,
    lens: '50mm',
    cameraHeight: 'eye level with the seated or standing lead figure',
    angle: 'level camera on the group axis with a lead figure front-center and flanks staggered behind',
    description: 'Arrange the cast in a clear lead-plus-flanks triangular block so every face reads and the hierarchy is instant.',
    foreground: 'a low table edge, railing or console anchoring the bottom corners without covering hands or faces',
    midground: '{subject1} anchored front-center with crisp focus and a readable posture; {subject2} and {subject3} staggered behind on the left and right thirds, each face fully visible with clear gaps between heads',
    background: 'clean receding architecture with soft practical light pools behind the group and no overlapping silhouettes',
    movement: 'a slow, steady 6% push-in on a locked axis; no pan, no handheld shake',
    lightingRule: 'warm motivated key across the lead face with cooler rim lights separating each flanking figure from the background and consistent eye catchlights',
    avoid: ['faces hidden or overlapping behind shoulders', 'characters lined up flat against a wall', 'camera stare'],
    bestFor: ['group','meet','team','crew','family','plan','argue','council','confront','briefing','gather','assembly'],
    tags: ['composition', 'group', 'triangle', 'staggered-depth', 'multi-character'],
  },
  {
    id: 'lateral_profile_tracking',
    name: 'Lateral Profile Tracking / Parallel Motion',
    framingId: 'medium_wide',
    framingLabel: 'Side-on medium-wide tracking shot in clean profile',
    maxSubjects: 2,
    lens: '50mm',
    cameraHeight: 'chest height moving alongside the subject',
    angle: 'pure side-on profile with a level horizon and no rotation',
    description: 'Track parallel to a moving subject so the environment streams horizontally past a stable, readable silhouette.',
    foreground: 'soft foreground posts, railings or window frames wiping past along the lower edge',
    midground: '{subject1} in crisp side profile on the right third moving screen-right, body silhouette fully readable with clear stride and grounded feet',
    background: 'horizontally streaked storefronts, platform lights or railings conveying smooth lateral speed',
    movement: 'smooth lateral tracking dolly matched exactly to the subject pace, holding the subject on the same third; no zoom',
    lightingRule: 'motivated practical key raking across the profile with a clean rim light separating hair and shoulders from the streaking background',
    avoid: ['subject drifting out of frame', 'camera rotating away from pure profile', 'choppy speed ramping', 'camera stare'],
    bestFor: ['walk','run','travel','journey','approach','stride','parallel','tracking','motion','commut','pursuit'],
    tags: ['composition', 'profile', 'lateral-tracking', 'parallel-motion', 'motion'],
  },
  {
    id: 'dutch_tension_close',
    name: 'Dutch Tilt Tension / Unstable Close-Up',
    framingId: 'close_up',
    framingLabel: 'Off-center dutch-tilt close-up with compressed tension',
    maxSubjects: 1,
    lens: '85mm',
    cameraHeight: 'eye level',
    angle: 'controlled 11-degree dutch tilt with the subject on the right third',
    description: 'Use a controlled dutch tilt and tight framing to make a single emotional beat feel unstable and tense without losing the face.',
    foreground: 'a soft dark doorway edge intruding into the lower-left corner',
    midground: '{subject1} framed tight from the shoulders up on the right third, eyes locked on an off-screen target with crisp eye focus and a clear expression',
    background: 'compressed blurred practical lights slanting diagonally to reinforce the tilt',
    movement: 'locked tripod or a barely perceptible 2% creeping push-in; no shake',
    lightingRule: 'single hard motivated side key splitting the face with a narrow rim light against a darker background and a steady catchlight',
    avoid: ['extreme disorienting roll past 15 degrees', 'face sliding out of frame', 'flat smoothed lighting', 'camera stare'],
    bestFor: ['tension','fear','realization','shock','suspense','threat','anger','secret','dread','revelation'],
    tags: ['composition', 'dutch-tilt', 'close-up', 'tension', 'off-center'],
  },
];

const FRAMING_COMPATIBILITY = Object.fromEntries(COMPOSITIONS.map((c) => [c.id, c.framingId]));

function getComposition(id) {
  return COMPOSITIONS.find((c) => c.id === id) || null;
}

function listCompositions() {
  return COMPOSITIONS.map((c) => ({
    id: c.id,
    name: c.name,
    framingId: c.framingId,
    lens: c.lens,
    minSubjects: c.minSubjects || 1,
    maxSubjects: c.maxSubjects,
    bestFor: c.bestFor,
    tags: c.tags,
    description: c.description,
  }));
}

function getStyleAnchor(style = 'preferred_anime') {
  if (style && typeof style === 'object' && style.prompt) return style;
  return STYLE_ANCHORS[style] || STYLE_ANCHORS.preferred_anime;
}

function normalizeSubjects(subjects, mode = 'text-render') {
  let list = [];
  if (Array.isArray(subjects)) list = subjects.filter(Boolean);
  else if (subjects) list = [subjects];
  const useRefmodLabels = /refmod/i.test(String(mode || ''));
  return list.map((raw, idx) => {
    let name = '';
    let description = '';
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s) return null;
      // "Name — description" or "Name, a young woman..." both work.
      const m = s.match(/^([^,–-]+?)(?:\s*[–-]\s*|\s*,\s+)(.+)$/);
      if (m) { name = m[1].trim(); description = m[2].trim(); }
      else { name = s; }
    } else if (raw && typeof raw === 'object') {
      name = String(raw.name || raw.display_name || raw.label || '').trim();
      description = String(raw.description || raw.look || raw.style || '').trim();
    }
    if (!name && !description) return null;
    if (!name) name = `Subject ${idx + 1}`;
    const ref = useRefmodLabels ? `Subject ${idx + 1}${name ? ` (${name})` : ''}` : (description ? `${name}, ${description}` : name);
    return { index: idx + 1, name, description, ref, text: ref };
  }).filter(Boolean);
}

function pickCompositionFor({ action = '', mood = '', subjects = [], compositionId = '', avoidCompositionIds = [], usageCounts = {} } = {}) {
  const count = Math.max(1, Array.isArray(subjects) ? subjects.length : 0);
  if (compositionId) {
    const fixed = getComposition(compositionId);
    if (fixed) {
      const minS = fixed.minSubjects || 1;
      if (count < minS) {
        return { ok: false, error: `Composition "${fixed.id}" needs at least ${minS} subject(s); ${count} provided.` };
      }
      if (count > fixed.maxSubjects) {
        return { ok: false, error: `Composition "${fixed.id}" supports at most ${fixed.maxSubjects} subject(s); ${count} provided.` };
      }
      return { ok: true, composition: fixed };
    }
    return { ok: false, error: `Unknown composition "${compositionId}". Choose: ${COMPOSITIONS.map((c) => c.id).join(', ')}` };
  }
  const text = `${action} ${mood}`.toLowerCase();
  const avoid = new Set(Array.isArray(avoidCompositionIds) ? avoidCompositionIds : []);
  const scored = COMPOSITIONS.filter((c) => count >= (c.minSubjects || 1) && count <= c.maxSubjects).map((c, idx) => {
    let score = 0;
    for (const kw of c.bestFor) {
      const escaped = String(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|[^a-z])${escaped}[a-z]*(?=[^a-z]|$)`, 'i');
      if (re.test(text)) score += 3;
    }
    if (avoid.has(c.id)) score -= 8;
    // prefer less-used compositions for sequence variety
    score -= Number(usageCounts[c.id] || 0) * 2.5;
    // slight preference for richer compositions when tied
    score += (COMPOSITIONS.length - idx) * 0.01;
    return { c, score };
  }).sort((a, b) => b.score - a.score);
  if (!scored.length) return { ok: false, error: `No composition supports ${count} subjects.` };
  return { ok: true, composition: scored[0].c };
}

function squash(text, maxLen = 0) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (maxLen > 0 && s.length > maxLen) return s.slice(0, maxLen - 1).trimEnd() + '…';
  return s;
}

// Compact, word-safe summary for a saved rule. The rule points to the composer for the full prompt,
// so the summary must not end mid-word or include a dangling marker that makes the rule unusable.
function summarizePrompt(text, maxLen = 260) {
  const s = squash(text);
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, maxLen - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.-]+$/, '');
  if (!cut) cut = s.slice(0, maxLen - 1).trim();
  return `${cut}...`;
}

function fillTokens(template, tokens) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, key) => (tokens[key] != null ? String(tokens[key]) : m));
}

function naturalBeats(action, beats, duration) {
  const d = Math.max(1, Number(duration) || 2);
  if (Array.isArray(beats) && beats.length) {
    return beats.map((b) => {
      if (typeof b === 'string') return b.trim();
      const start = Math.max(0, Number(b.start ?? b.t0 ?? 0));
      const end = Math.min(d, Math.max(start, Number(b.end ?? b.t1 ?? (start + d / (beats.length || 1)))));
      const text = cleanField(b.action || b.text || b.description || '', 90);
      return text ? `${start.toFixed(1)}s–${end.toFixed(1)}s: ${text}` : '';
    }).filter(Boolean).join(' ');
  }
  const act = cleanField(action || 'a quiet, readable physical action', 230);
  const middle = +(d * 0.62).toFixed(1);
  const settle = +(d * 0.82).toFixed(1);
  return `0.0s–${middle.toFixed(1)}s: ${act}, initiated from a clear readable starting pose with a defined silhouette. ${middle.toFixed(1)}s–${settle.toFixed(1)}s: the movement completes through a clear peak and weight settles naturally. ${settle.toFixed(1)}s–${d.toFixed(1)}s: hold a stable final pose with subtle breathing, no sudden new action.`;
}

function composeLighting({ comp, lighting = '', lightingPreset = '', scene = {}, styleAnchor }) {
  const preset = LIGHTING_PRESETS[String(lightingPreset || scene.lightingPreset || '').trim().toLowerCase()];
  const base = cleanField(preset ? preset.prompt : comp.lightingRule, 260);
  const explicit = cleanField(lighting || scene.lighting || '', 140);
  const practical = cleanField(scene.practical || '', 120);
  const palette = cleanField(scene.palette || '', 80);
  const tone = palette ? ` Keep the palette cohesive: ${palette}.` : '';
  const fill = practical ? ` Practical sources: ${practical}.` : '';
  return `${base}.${explicit ? ` ${explicit}.` : ''}${fill}${tone} Exposure stays locked and all faces remain clearly readable.`;
}

function cleanField(value, maxLen) {
  return squash(value, maxLen).replace(/[.;\s]+$/g, '');
}

function fillAndClean(template, tokens, maxLen) {
  return cleanField(fillTokens(template, tokens), maxLen);
}

function sectionLines(prompt) {
  const sections = {};
  const duplicates = [];
  for (const line of String(prompt || '').split('\n')) {
    const m = line.match(/^\[([A-Z ]+)\]\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim();
    if (sections[key] !== undefined) duplicates.push(key);
    sections[key] = m[2].trim();
  }
  return { sections, duplicates };
}

// Validates a composed prompt before it can be sent to a renderer. Returns
// { ok, errors, warnings, length } so callers/UI can fix problems instead of guessing.
function validateCompositionPrompt(prompt, { compositionId = '', metadata = null, styleAnchorId = '' } = {}) {
  const text = String(prompt || '');
  const errors = [];
  const warnings = [];
  const { sections, duplicates } = sectionLines(text);
  const required = ['STYLE LOCK', 'CAMERA', 'COMPOSITION', 'CAST', 'ACTION', 'ENVIRONMENT', 'LIGHTING', 'NEGATIVE'];
  for (const key of required) {
    if (!sections[key]) errors.push(`Missing or empty [${key}] section.`);
  }
  if (duplicates.length) errors.push(`Duplicate sections: ${[...new Set(duplicates)].join(', ')}.`);
  if (text.length > 4000) errors.push(`Prompt is ${text.length} characters; the renderer limit is 4000.`);
  if (text.includes('\0')) errors.push('Prompt contains a NUL character.');
  if (!text.trim()) errors.push('Prompt is empty.');

  const camera = sections.CAMERA || '';
  const lensMatches = [...camera.matchAll(/\b(\d{2,3})mm lens\b/gi)].map((m) => `${m[1]}mm`);
  if (lensMatches.length !== 1) {
    errors.push(`[CAMERA] must declare exactly one lens (found ${lensMatches.length ? lensMatches.join(', ') : 'none'}).`);
  }
  if (!/Camera movement:/i.test(camera)) errors.push('[CAMERA] is missing "Camera movement:".');
  if (metadata && metadata.lens && lensMatches.length === 1 && lensMatches[0].toLowerCase() !== String(metadata.lens).toLowerCase()) {
    errors.push(`[CAMERA] lens ${lensMatches[0]} does not match metadata lens ${metadata.lens}.`);
  }

  const comp = sections.COMPOSITION || '';
  if (!/Blocking:/i.test(comp)) errors.push('[COMPOSITION] is missing "Blocking:".');
  if (!/foreground:/i.test(comp)) errors.push('[COMPOSITION] is missing the foreground depth layer.');
  if (!/background:/i.test(comp)) errors.push('[COMPOSITION] is missing the background depth layer.');

  const cast = sections.CAST || '';
  if (!/Subject:/i.test(cast)) errors.push('[CAST] is missing the "Subject:" roster.');
  if (!/(never into the lens|off-screen|eye-?line)/i.test(cast)) errors.push('[CAST] must state eyeline direction and prevent looking into the lens.');
  if (metadata && Array.isArray(metadata.subjects) && metadata.subjects.length) {
    metadata.subjects.forEach((sub, i) => {
      const name = String((sub && sub.name) || '').trim();
      if (name && name !== `Subject ${sub.index || i + 1}` && !text.includes(name)) {
        errors.push(`[CAST] is missing subject name "${name}".`);
      }
    });
  }

  const action = sections.ACTION || '';
  const beats = [...action.matchAll(/(\d+(?:\.\d+)?)s[–-](\d+(?:\.\d+)?)s\s*:/g)];
  if (beats.length < 2) errors.push('[ACTION] must contain at least two timed beats (e.g. 0.0s–1.2s: ...).');
  if (beats.length) {
    if (Number(beats[0][1]) !== 0) errors.push('[ACTION] first beat must start at 0.0s.');
    const lastEnd = Number(beats[beats.length - 1][2]);
    if (metadata && Number(metadata.duration) && Math.abs(lastEnd - Number(metadata.duration)) > 0.06) {
      errors.push(`[ACTION] last beat ends at ${lastEnd.toFixed(1)}s but duration is ${Number(metadata.duration).toFixed(1)}s.`);
    }
  }

  const lighting = sections.LIGHTING || '';
  if (!/Exposure stays locked/i.test(lighting)) errors.push('[LIGHTING] must lock exposure.');
  const negative = sections.NEGATIVE || '';
  if (!/^Avoid:/i.test(negative)) errors.push('[NEGATIVE] must begin with "Avoid:".');
  if (!/camera stare/i.test(negative)) errors.push('[NEGATIVE] must include "camera stare".');

  const style = sections['STYLE LOCK'] || '';
  const anchorId = styleAnchorId || (metadata && metadata.styleAnchorId) || '';
  if (anchorId) {
    const anchor = STYLE_ANCHORS[anchorId];
    if (!anchor) errors.push(`Unknown style anchor "${anchorId}".`);
    else {
      if (!style.toLowerCase().includes(anchor.prompt.slice(0, 42).toLowerCase())) errors.push(`[STYLE LOCK] does not contain the "${anchorId}" style anchor.`);
      const positive = text.replace(/\[NEGATIVE\][^\n]*/i, '').toLowerCase();
      const bad = anchor.id === 'preferred_anime'
        ? ['photorealistic', 'live-action', '3d render']
        : anchor.id === 'cinematic_live_action'
          ? ['anime', 'cartoon', 'storybook']
          : ['photorealistic', '3d render', 'cinematic live-action'];
      for (const term of bad) {
        if (positive.includes(term)) errors.push(`Style conflict: "${term}" appears outside [NEGATIVE] for ${anchor.id}.`);
      }
    }
  }

  const compId = compositionId || (metadata && metadata.compositionId) || '';
  if (compId) {
    const compSpec = getComposition(compId);
    if (!compSpec) errors.push(`Unknown composition "${compId}".`);
    else if (metadata && Array.isArray(metadata.subjects)) {
      const n = metadata.subjects.length || 1;
      if (n < (compSpec.minSubjects || 1)) errors.push(`Composition "${compId}" needs at least ${compSpec.minSubjects || 1} subject(s).`);
      if (n > compSpec.maxSubjects) errors.push(`Composition "${compId}" supports at most ${compSpec.maxSubjects} subject(s).`);
    }
  }
  if (text.length > 3700) warnings.push(`Prompt is ${text.length} characters; keep an eye on the 4000-character limit.`);
  return { ok: errors.length === 0, errors, warnings, length: text.length, sections: Object.keys(sections) };
}

function composeShot(input = {}) {
  const opts = input || {};
  const styleAnchor = getStyleAnchor(opts.style || opts.styleAnchor || 'preferred_anime');
  const scene = { ...(opts.scene || {}) };
  const subjects = normalizeSubjects(opts.subjects || opts.cast || scene.subjects, opts.mode || 'text-render');
  const picked = pickCompositionFor({
    action: opts.action || '',
    mood: opts.mood || '',
    subjects,
    compositionId: opts.compositionId || opts.composition || '',
    avoidCompositionIds: opts.avoidCompositionIds,
    usageCounts: opts.usageCounts,
  });
  if (!picked.ok) return picked;
  const comp = picked.composition;
  const count = Math.max(1, subjects.length);
  const subjectRefs = subjects.map((s) => cleanField(s.text, 95));
  const subject1 = subjectRefs[0] || 'the main subject';
  const subject2 = subjectRefs[1] || (count >= 2 ? 'the second subject' : subject1);
  const subject3 = subjectRefs[2] || subject2;
  const subjectList = subjectRefs.length ? subjectRefs.join('; ') : subject1;
  const tokens = { subject1, subject2, subject3, subjects: subjectList, subject: subject1 };
  const duration = Math.max(1, Math.min(60, Number(opts.duration) || 2));
  const lens = cleanField(opts.lens || comp.lens, 12);
  const movement = cleanField(opts.cameraMovement || comp.movement, 160);
  const framingLabel = cleanField(opts.framingLabel || comp.framingLabel, 85);
  const angle = cleanField(opts.angle || comp.angle, 120);
  const cameraHeight = cleanField(opts.cameraHeight || comp.cameraHeight, 80);
  const location = cleanField(scene.location || scene.set || opts.location || 'a clean cinematic environment', 120);
  const timeOfDay = cleanField(scene.timeOfDay || opts.timeOfDay || '', 35);
  const weather = cleanField(scene.weather || opts.weather || '', 65);
  const props = cleanField(scene.props || opts.props || '', 140);
  const foreground = fillAndClean(opts.foreground || comp.foreground, tokens, 150);
  const midground = fillAndClean(opts.midground || comp.midground, tokens, 180);
  const background = fillAndClean(opts.background || comp.background, tokens, 150);
  const description = fillAndClean(opts.description || comp.description, tokens, 170);
  const actionText = cleanField(opts.action || scene.action || 'a clear physical beat', 230);
  const hasMotionControl = Boolean(
    opts.movementPreset || opts.motionSpeed != null || opts.speed != null ||
    opts.preRunSec != null || opts.actionSec != null || opts.recoverySec != null
  );
  const motionTiming = hasMotionControl && !(Array.isArray(opts.beats) && opts.beats.length)
    ? motionSpeed.buildMotionTiming({
        action: actionText,
        duration,
        preset: opts.movementPreset || opts.preset || '',
        speed: opts.motionSpeed ?? opts.speed,
        preRunSec: opts.preRunSec,
        actionSec: opts.actionSec,
        recoverySec: opts.recoverySec,
        fps: opts.fps || 24,
      })
    : null;
  const beats = Array.isArray(opts.beats) && opts.beats.length
    ? opts.beats.map((b) => (typeof b === 'string' ? cleanField(b, 110) : b)).slice(0, 4)
    : (motionTiming ? motionTiming.beats : opts.beats);
  const action = naturalBeats(actionText, beats, duration);

  const cameraLine = `${framingLabel}, ${lens} lens, ${cameraHeight}, ${angle}. Camera movement: ${movement}.`;
  const compositionLine = `${description}. Blocking: ${midground}. Depth layers — foreground: ${foreground}; background: ${background}.`;
  const refModBanner = /refmod/i.test(String(opts.mode || ''));
  const castLine = `Subject: ${subjectList}. ${refModBanner ? 'Use the selected RefMod identity and wardrobe exactly; never alter facial identity.' : 'Keep the same facial features, hair and wardrobe consistent across the entire sequence.'} Eye-line stays on the action or off-screen target, never into the lens.`;
  const environmentBits = [location, timeOfDay, weather, props].filter(Boolean).join('; ');
  const environmentLine = `Environment: ${environmentBits || 'uncluttered environment with clean readable shapes'}. Keep geography and set dressing consistent with the sequence.`;
  const cleanScene = { ...scene, practical: cleanField(scene.practical || '', 120), palette: cleanField(scene.palette || '', 80) };
  const lightingPresetId = String(opts.lightingPreset || scene.lightingPreset || '').trim().toLowerCase();
  const activeLightingPreset = LIGHTING_PRESETS[lightingPresetId] || null;
  const lightingLine = composeLighting({ comp, lighting: cleanField(opts.lighting || '', 140), lightingPreset: lightingPresetId, scene: cleanScene, styleAnchor });
  const styleLine = `Style lock: ${styleAnchor.prompt}.`;
  const avoidBits = [...new Set([
    ...(styleAnchor.avoid || []),
    ...(comp.avoid || []),
    ...(activeLightingPreset ? activeLightingPreset.avoid : []),
    ...(motionTiming ? motionTiming.negativeGuards : []),
    ...((opts.avoid || []).map((x) => cleanField(x, 70))),
  ])].slice(0, 18);
  const avoidLine = `Avoid: ${avoidBits.join(', ')}.`;
  const actionLine = `Action timing over ${duration.toFixed(1)} seconds: ${action}`;

  const prompt = [
    `[STYLE LOCK] ${styleLine}`,
    `[CAMERA] ${cameraLine}`,
    `[COMPOSITION] ${compositionLine}`,
    `[CAST] ${castLine}`,
    `[ACTION] ${actionLine}`,
    `[ENVIRONMENT] ${environmentLine}`,
    `[LIGHTING] ${lightingLine}`,
    `[NEGATIVE] ${avoidLine}`,
  ].join('\n');

  const metadata = {
    compositionId: comp.id,
    framingId: comp.framingId,
    lens,
    cameraHeight,
    angle,
    cameraMovement: movement,
    subjects: subjects.map((s) => ({ index: s.index, name: s.name, description: s.description })),
    duration,
    styleAnchorId: styleAnchor.id,
    location,
    timeOfDay,
    weather,
    ...(motionTiming ? { motionTiming } : {}),
  };
  const validation = validateCompositionPrompt(prompt, { compositionId: comp.id, metadata, styleAnchorId: styleAnchor.id });

  return {
    ok: validation.ok,
    ...(validation.ok ? {} : { error: `Composed prompt failed validation: ${validation.errors.join(' ')}` }),
    compositionId: comp.id,
    compositionName: comp.name,
    framingId: comp.framingId,
    lens,
    cameraMovement: movement,
    styleAnchorId: styleAnchor.id,
    prompt,
    validation,
    tags: [...new Set([
      ...comp.tags,
      ...(styleAnchor.tags || []),
      ...((opts.tags || [])),
    ])].slice(0, 14),
    metadata,
    originalDraft: actionText,
  };
}

function planSequence(input = {}) {
  const opts = input || {};
  const shots = Array.isArray(opts.shots) ? opts.shots : [];
  if (!shots.length) return { ok: false, error: 'Provide shots[] with action/scene entries.' };
  const styleAnchor = opts.styleAnchor || opts.style || 'preferred_anime';
  const sharedScene = opts.scene || {};
  const usageCounts = {};
  const results = [];
  let previousId = '';
  let previousTwo = '';
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i] || {};
    const scene = { ...sharedScene, ...(shot.scene || {}) };
    const subjects = shot.subjects || shot.cast || opts.subjects || opts.cast || [];
    let avoid = [];
    if (shot.compositionId) {
      avoid = [];
    } else {
      avoid = [previousId, previousTwo].filter(Boolean);
    }
    const composed = composeShot({
      ...shot,
      scene,
      subjects,
      style: shot.style || styleAnchor,
      styleAnchor: shot.styleAnchor || styleAnchor,
      mode: shot.mode || opts.mode || 'text-render',
      duration: shot.duration || opts.duration || 2,
      avoidCompositionIds: avoid,
      usageCounts,
    });
    if (!composed.ok) return { ...composed, ok: false, shotIndex: i };
    usageCounts[composed.compositionId] = (usageCounts[composed.compositionId] || 0) + 1;
    previousTwo = previousId;
    previousId = composed.compositionId;
    results.push({ index: i, ...composed });
  }
  return {
    ok: true,
    sequenceId: opts.sequenceId || `seq-${crypto.randomUUID().slice(0, 8)}`,
    styleAnchorId: getStyleAnchor(styleAnchor).id,
    count: results.length,
    shots: results,
  };
}

function loadRulesFile(rulesFile) {
  try {
    const data = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
    if (Array.isArray(data)) return { rules: data };
    if (data && Array.isArray(data.rules)) return data;
  } catch { /* new file */ }
  return { updatedAt: new Date().toISOString(), rules: [] };
}

function appendMemoryRule({ rulesFile, rule }) {
  if (!rulesFile || !rule) return { ok: false, error: 'rulesFile and rule are required.' };
  const db = loadRulesFile(rulesFile);
  const now = new Date().toISOString();
  const id = String(rule.id || `rule_${safeToken(rule.title || rule.pattern).slice(0, 32)}_${crypto.randomBytes(3).toString('hex')}`);
  const existingIdx = db.rules.findIndex((r) => r && (r.id === id || (rule.normKey && r.normKey === rule.normKey)));
  const entry = {
    id,
    category: rule.category || 'Framing',
    pattern: String(rule.pattern || '').trim(),
    fix: String(rule.fix || '').trim(),
    tags: Array.isArray(rule.tags) ? rule.tags.map(String) : ['composition'],
    confidence: typeof rule.confidence === 'number' ? rule.confidence : 0.8,
    verifiedCount: Number.isFinite(Number(rule.verifiedCount)) ? Number(rule.verifiedCount) : 1,
    learnedByAgent: rule.learnedByAgent || 'opencode',
    sourceFingerprints: Array.isArray(rule.sourceFingerprints) ? rule.sourceFingerprints : [],
    active: rule.active !== false,
    normKey: rule.normKey || `${safeToken(rule.category || 'Framing')}::${safeToken(rule.pattern).slice(0, 70)}`,
    createdAt: existingIdx >= 0 ? db.rules[existingIdx].createdAt || now : now,
    updatedAt: now,
    tier: rule.tier || 1,
    impact: rule.impact || 'high',
  };
  if (existingIdx >= 0) {
    const prev = db.rules[existingIdx] || {};
    const merged = {
      ...prev,
      ...entry,
      createdAt: prev.createdAt || now,
      verifiedCount: Math.max(Number(prev.verifiedCount) || 0, 0) + (Number(rule.verifiedCount) || 1),
      confidence: Math.min(0.98, Math.max(Number(prev.confidence) || 0, Number(entry.confidence) || 0) + 0.02),
      sourceFingerprints: [...new Set([
        ...(Array.isArray(prev.sourceFingerprints) ? prev.sourceFingerprints : []),
        ...(entry.sourceFingerprints || []),
      ])].slice(-20),
      tags: [...new Set([
        ...(Array.isArray(prev.tags) ? prev.tags : []),
        ...(entry.tags || []),
      ])].slice(0, 12),
      updatedAt: now,
    };
    db.rules.splice(existingIdx, 1, merged);
    db.updatedAt = now;
    const tmp = `${rulesFile}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmp, rulesFile);
    return { ok: true, rule: merged, total: db.rules.length, updated: true };
  }
  db.rules.unshift(entry);
  db.updatedAt = now;
  const tmp = `${rulesFile}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, rulesFile);
  return { ok: true, rule: entry, total: db.rules.length };
}

function rememberTestedPrompt({
  dbFilePath,
  rulesFile = '',
  compositionId,
  title,
  originalDraft = '',
  prompt,
  notes = '',
  rating = 5,
  tags = [],
  metrics = null,
  mode = 'text-render',
}) {
  if (!dbFilePath) return { ok: false, error: 'dbFilePath is required.' };
  if (!String(prompt || '').trim()) return { ok: false, error: 'prompt is required.' };
  // Require lazily so the pure composer can be used without loading the Electron prompt DB stack.
  const promptAdvancer = require('./prompt-advancer.cjs');
  const saved = promptAdvancer.saveExample(dbFilePath, {
    title: title || (compositionId ? `Composition — ${compositionId}` : 'Composed shot'),
    mode: mode || 'text-render',
    originalDraft: originalDraft || '',
    enhancedPrompt: prompt,
    notes: notes || `Generated by Zaude Shot Composer${compositionId ? ` (${compositionId})` : ''}.`,
    tags: [...new Set(['composition', ...(compositionId ? [compositionId] : []), ...(tags || [])])].slice(0, 10),
    rating: Math.max(1, Math.min(5, Math.round(Number(rating) || 5))),
  });
  let ruleResult = null;
  if (rulesFile) {
    ruleResult = appendMemoryRule({
      rulesFile,
      rule: {
        id: `rule_composition_${safeToken(compositionId || title)}`,
        category: 'Framing',
        pattern: `Reusable composed shot "${compositionId || title}" tested error-free with locked style, lens, depth layers and explicit camera movement.`,
        fix: `Reuse the tested ${compositionId || 'composed'} prompt via zaude_compose_shot({ compositionId: "${compositionId || title}" }). Structure: ${summarizePrompt(prompt, 280)}`,
        tags: ['composition', ...(compositionId ? [compositionId] : []), ...(tags || [])].slice(0, 10),
        confidence: 0.85,
        verifiedCount: 1,
        learnedByAgent: 'opencode',
        sourceFingerprints: metrics && metrics.sha256 ? [metrics.sha256.slice(0, 16)] : [],
        tier: 1,
        impact: 'high',
      },
    });
  }
  return { ok: Boolean(saved && saved.ok), example: saved && saved.example, rule: ruleResult && ruleResult.rule, ruleResult };
}

module.exports = {
  STYLE_ANCHORS,
  COMPOSITIONS,
  FRAMING_COMPATIBILITY,
  getComposition,
  listCompositions,
  getStyleAnchor,
  normalizeSubjects,
  pickCompositionFor,
  validateCompositionPrompt,
  composeShot,
  planSequence,
  rememberTestedPrompt,
  appendMemoryRule,
  summarizePrompt,
};
