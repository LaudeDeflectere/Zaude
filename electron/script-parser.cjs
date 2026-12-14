// Parser for Zaude Multi-Shot Cinematic Scripts (.md / .txt).
// Supports both the classic Mannimmate H3 syntax (subject_definitions + --- + [Shot N])
// and the upgraded Zaude syntax (zaude_cast, background_lock, zaude_shot_config).

function parseTimestampToSeconds(ts) {
  const m = String(ts || '').trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const mins = m[1] ? Number(m[1]) : 0;
  const secs = Number(m[2]);
  if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  return mins * 60 + secs;
}

function parseCastSection(text) {
  const cast = new Map(); // slotNum -> { slot, file, name, identityStrength, voiceStrength }
  let backgroundLock = { type: 'none', value: '' };
  const m = text.match(/zaude_cast:\s*\n([\s\S]*?)(?=\n(?:subject_definitions:|style_definitions:|zaude_shot_config:|---)|$)/i);
  if (!m) return { cast, backgroundLock };

  const lines = m[1].split('\n');
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\s*[-*]\s*/, '').trim();
    if (!line || line.startsWith('#')) continue;

    if (/^(?:background_lock|location_refmod)\s*:/i.test(line)) {
      const val = line.replace(/^(?:background_lock|location_refmod)\s*:/i, '').trim();
      const pic = val.match(/picture\s*=\s*([^|\s#]+)/i);
      const rm = val.match(/refmod\s*=\s*([^|\s#]+)/i);
      if (pic && pic[1] && !/^</.test(pic[1])) {
        backgroundLock = { type: 'picture', value: pic[1].trim() };
      } else if (rm && rm[1] && !/^</.test(rm[1])) {
        backgroundLock = { type: 'refmod', value: rm[1].trim().split('|')[0] };
      } else if (/^location_refmod\s*:/i.test(line) && val && !/^none$/i.test(val)) {
        backgroundLock = { type: 'refmod', value: val.split('|')[0].trim() };
      }
      continue;
    }

    const subjMatch = line.match(/<Subject\s+(\d+)>\s*:\s*(.+)$/i);
    if (!subjMatch) continue;
    const slot = Number(subjMatch[1]);
    const rest = subjMatch[2];
    const fileM = rest.match(/refmod\s*=\s*([^|\s#]+)/i);
    const nameM = rest.match(/name\s*=\s*([^|#]+)/i);
    const idM = rest.match(/identity\s*=\s*([0-9.]+)/i);
    const voiceM = rest.match(/voice\s*=\s*([0-9.]+)/i);
    const file = fileM ? fileM[1].trim() : '';
    const name = nameM ? nameM[1].trim() : (file || `Subject ${slot}`);
    cast.set(slot, {
      slot,
      file,
      name,
      identityStrength: idM ? Number(idM[1]) : 1.0,
      voiceStrength: voiceM ? Number(voiceM[1]) : 1.0,
    });
  }
  return { cast, backgroundLock };
}

function parseGlobalSubjectDefinitions(text) {
  const defs = new Map(); // slotNum -> full line
  const m = text.match(/subject_definitions:\s*\n([\s\S]*?)(?=\n(?:retention_analysis:|detailed_description:|style_definitions:|zaude_shot_config:|\[Shot\s+\d+\]|---)|$)/i);
  if (!m) return defs;
  for (const rawLine of m[1].split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const sm = line.match(/^<Subject\s+(\d+)>/i);
    if (sm) {
      defs.set(Number(sm[1]), line);
    }
  }
  return defs;
}

function parseShotConfig(block) {
  const cfg = {
    shot: null,
    engine: '',
    mode: '',
    stylizeAction: '',
    castSlots: [],
    speakingSlots: [],
    background: '',
    model: '',
    lora: '',
    loraStrength: null,
    refmodLock: null,
    outfitOverride: '',
    set3dCam: '',
    outpaintAspect: 'keep',
    cameraPullback: 1.0,
    voiceCadence: '',
    lipsyncAudio: '',
    dialogueCheck: false,
    dialogueAudio: '',
    roomAcoustics: '',
    file: '',
    trimIn: null,
    trimOut: null,
    speed: 1.0,
    resolution: null,
    fps: null,
    seconds: null,
    steps: null,
    aspect: '',
    seed: null,
    post: '',
  };
  const m = block.match(/zaude_shot_config:\s*\n([\s\S]*?)(?=\n(?:style_definitions:|retention_analysis:|detailed_description:|\[Shot\s+\d+\]|subject_definitions:)|$)/i);
  if (!m) return { cfg, strippedBlock: block };

  for (const rawLine of m[1].split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const kv = line.match(/^([a-z_]+)\s*:\s*(.+)$/i);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (key === 'shot') cfg.shot = Number(val) || null;
    else if (key === 'engine') cfg.engine = val.toLowerCase();
    else if (key === 'mode') {
      if (val.toLowerCase().startsWith('stylize:')) {
        cfg.mode = 'auto';
        cfg.stylizeAction = val.split(':')[1].trim().toLowerCase();
      } else {
        cfg.mode = val.toLowerCase();
      }
    } else if (key === 'cast_in_shot') {
      const nums = [...val.matchAll(/<Subject\s+(\d+)>/gi)].map((x) => Number(x[1]));
      cfg.castSlots = Array.from(new Set(nums));
    } else if (key === 'speaking') {
      const nums = [...val.matchAll(/<Subject\s+(\d+)>/gi)].map((x) => Number(x[1]));
      cfg.speakingSlots = Array.from(new Set(nums));
    } else if (key === 'background') {
      cfg.background = val;
    } else if (key === 'model') {
      cfg.model = val;
    } else if (key === 'lora') {
      cfg.lora = val;
    } else if (key === 'lora_strength') {
      cfg.loraStrength = Number(val) || null;
    } else if (key === 'refmod_lock') {
      cfg.refmodLock = Number(val) || null;
    } else if (key === 'outfit_override') {
      cfg.outfitOverride = val;
    } else if (key === 'set3d_cam') {
      cfg.set3dCam = val;
    } else if (key === 'outpaint_aspect') {
      cfg.outpaintAspect = val;
    } else if (key === 'camera_pullback') {
      cfg.cameraPullback = Number(val) || 1.0;
    } else if (key === 'voice_cadence') {
      cfg.voiceCadence = val;
    } else if (key === 'lipsync_audio') {
      cfg.lipsyncAudio = val;
    } else if (key === 'dialogue_check') {
      cfg.dialogueCheck = val.toLowerCase() === 'strict';
    } else if (key === 'dialogue_audio') {
      cfg.dialogueAudio = val;
    } else if (key === 'room_acoustics') {
      cfg.roomAcoustics = val;
    } else if (key === 'file') {
      cfg.file = val;
    } else if (key === 'trim_in') {
      cfg.trimIn = Number(val);
    } else if (key === 'trim_out') {
      cfg.trimOut = Number(val);
    } else if (key === 'speed') {
      cfg.speed = Number(val) || 1.0;
    } else if (key === 'post') {
      cfg.post = val.toLowerCase();
    } else if (key === 'seconds') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) cfg.seconds = n;
    } else if (key === 'resolution') {
      const n = Number(String(val).replace(/p$/i, ''));
      if (Number.isFinite(n) && n > 0) cfg.resolution = n;
    } else if (key === 'fps') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) cfg.fps = n;
    } else if (key === 'steps') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) cfg.steps = n;
    } else if (key === 'aspect') {
      if (['16:9', '9:16', '1:1'].includes(val)) cfg.aspect = val;
    } else if (key === 'seed') {
      const n = Number(val);
      if (Number.isFinite(n)) cfg.seed = n;
    } else if (key === 'settings') {
      const resM = val.match(/(\d{3,4})p/i);
      const fpsM = val.match(/(\d+)\s*fps/i);
      const secM = val.match(/(\d+(?:\.\d+)?)\s*s\b/i);
      const stepM = val.match(/(\d+)\s*steps?/i);
      const aspM = val.match(/\b(16:9|9:16)\b/);
      const seedM = val.match(/seed\s*=\s*(\d+)/i);
      if (resM) cfg.resolution = Number(resM[1]);
      if (fpsM) cfg.fps = Number(fpsM[1]);
      if (secM) cfg.seconds = Number(secM[1]);
      if (stepM) cfg.steps = Number(stepM[1]);
      if (aspM) cfg.aspect = aspM[1];
      if (seedM) cfg.seed = Number(seedM[1]);
    }
  }

  const strippedBlock = block.replace(m[0], '').trim();
  return { cfg, strippedBlock };
}

function parseMultiShotScript(rawText) {
  const clean = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return { ok: false, error: 'Script is empty.', shots: [] };

  const { cast, backgroundLock } = parseCastSection(clean);
  const globalSubjects = parseGlobalSubjectDefinitions(clean);

  // Split into sections by horizontal rule `---` on its own line
  let rawBlocks = clean
    .split(/\n\s*---+\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Filter out header-only blocks (containing only zaude_cast / subject_definitions and no [Shot N])
  let shotBlocks = rawBlocks.filter((b) => /\[Shot\s+\d+\]/i.test(b) || /detailed_description:|style_definitions:/i.test(b));

  // If the user didn't use `---` between multiple `[Shot N]` blocks, split on `[Shot N]`
  if (shotBlocks.length === 1 && (shotBlocks[0].match(/\[Shot\s+\d+\]/gi) || []).length > 1) {
    const single = shotBlocks[0];
    const parts = single.split(/(?=\[Shot\s+\d+\])/i).map((p) => p.trim()).filter(Boolean);
    const preamble = !/^\[Shot\s+\d+\]/i.test(parts[0]) ? parts.shift() : '';
    shotBlocks = parts.map((p) => (preamble ? `${preamble}\n\n${p}` : p));
  }

  // Strip global zaude_cast and global subject_definitions from the first block if they were combined without `---`
  const shots = shotBlocks.map((rawBlock, idx) => {
    let block = rawBlock
      .replace(/zaude_cast:\s*\n[\s\S]*?(?=\n(?:subject_definitions:|style_definitions:|zaude_shot_config:|\[Shot\s+\d+\])|$)/i, '')
      .trim();

    const { cfg, strippedBlock } = parseShotConfig(block);
    block = strippedBlock;

    // Extract [Shot N] header & duration from `lasting 00:00.000–00:05.000`
    const shotHeaderM = block.match(/\[Shot\s+(\d+)\]([^\n]*)/i);
    const shotNumber = cfg.shot || (shotHeaderM ? Number(shotHeaderM[1]) : idx + 1);
    let parsedSeconds = cfg.seconds;
    if (!parsedSeconds && shotHeaderM) {
      const durM = shotHeaderM[2].match(/(\d+:\d+(?:\.\d+)?)\s*[–-]\s*(\d+:\d+(?:\.\d+)?)/);
      if (durM) {
        const s0 = parseTimestampToSeconds(durM[1]);
        const s1 = parseTimestampToSeconds(durM[2]);
        if (s0 != null && s1 != null && s1 > s0) {
          parsedSeconds = Math.max(1, Math.min(30, Math.round(s1 - s0)));
        }
      }
    }
    const seconds = parsedSeconds || 5;

    // Extract summary line for UI display
    const summaryM = block.match(/summary\s*:\s*([^\n]+)/i);
    const summary = summaryM
      ? summaryM[1].trim()
      : (shotHeaderM ? shotHeaderM[2].replace(/lasting\s+[^\n]+/i, '').trim() : `Shot ${shotNumber}`);

    // Determine which <Subject N> slots actually appear in this shot (after removing any inline subject_definitions)
    const blockNoSubjDefs = block.replace(/subject_definitions:\s*\n[\s\S]*?(?=\n(?:retention_analysis:|detailed_description:|style_definitions:|\[Shot\s+\d+\])|$)/i, '').trim();
    const detectedSlots = cfg.castSlots.length
      ? cfg.castSlots
      : Array.from(new Set([...blockNoSubjDefs.matchAll(/<Subject\s+(\d+)>/gi)].map((x) => Number(x[1])))).sort((a, b) => a - b);

    // Build filtered subject_definitions ONLY for characters present in this shot,
    // and renumber <Subject N> / (SN) densely to 1..K so mannimmate_cli.py --refmod slot indices match 1-to-1!
    const slotRemap = new Map();
    detectedSlots.forEach((oldSlot, i) => slotRemap.set(oldSlot, i + 1));
    const remapText = (txt) => String(txt || '')
      .replace(/<Subject\s+(\d+)>/gi, (m, num) => {
        const mapped = slotRemap.get(Number(num));
        return mapped ? `<Subject ${mapped}>` : m;
      })
      .replace(/\(S(\d+)\)/g, (m, num) => {
        const mapped = slotRemap.get(Number(num));
        return mapped ? `(S${mapped})` : m;
      });

    const activeDefLines = detectedSlots
      .map((slot) => globalSubjects.get(slot))
      .filter(Boolean)
      .map((line) => remapText(line));

    const promptParts = [];
    if (activeDefLines.length) {
      promptParts.push('subject_definitions:\n' + activeDefLines.join('\n'));
    }
    promptParts.push(remapText(blockNoSubjDefs));
    const assembledPrompt = promptParts.join('\n\n').trim();

    // Resolve RefMods for the present cast slots
    const refmods = detectedSlots
      .map((slot) => cast.get(slot))
      .filter((c) => c && c.file && String(c.file).trim().toLowerCase() !== 'none')
      .map((c) => ({
        file: c.file,
        name: c.name,
        identityStrength: c.identityStrength,
        voiceStrength: c.voiceStrength,
      }));

    // Determine mode
    let mode = cfg.mode || (refmods.length ? 'refmod' : 'text-render');
    let refmodMode = 'generate';
    if (mode === 'continue') {
      mode = 'refmod';
      refmodMode = 'continue';
    }

    // Resolve background override
    let backgroundImage = backgroundLock.type === 'picture' ? backgroundLock.value : '';
    let backgroundRefmod = backgroundLock.type === 'refmod' ? backgroundLock.value : '';
    if (cfg.background) {
      const picM = cfg.background.match(/^picture\s*:\s*(.+)$/i);
      const rmM = cfg.background.match(/^refmod\s*:\s*(.+)$/i);
      if (picM) backgroundImage = picM[1].trim();
      else if (rmM) backgroundRefmod = rmM[1].trim().split('|')[0];
    }

    return {
      index: idx,
      shotNumber,
      summary: summary || `Shot ${shotNumber}`,
      engine: cfg.engine || 'tranklena',
      mode,
      refmodMode,
      stylizeAction: cfg.stylizeAction || '',
      castSlots: detectedSlots,
      refmods,
      seconds,
      resolution: cfg.resolution || 640,
      fps: cfg.fps || 24,
      steps: cfg.steps || null,
      aspect: cfg.aspect || '16:9',
      seed: cfg.seed ?? null,
      backgroundImage,
      backgroundRefmod,
      locationRefMod: backgroundRefmod,
      model: cfg.model || '',
      lora: cfg.lora || '',
      loraStrength: cfg.loraStrength,
      refmodLock: cfg.refmodLock,
      outfitOverride: cfg.outfitOverride || '',
      set3dCam: cfg.set3dCam || '',
      outpaintAspect: cfg.outpaintAspect || 'keep',
      cameraPullback: cfg.cameraPullback || 1.0,
      voiceCadence: cfg.voiceCadence || '',
      lipsyncAudio: cfg.lipsyncAudio || '',
      dialogueCheck: cfg.dialogueCheck,
      dialogueAudio: cfg.dialogueAudio,
      roomAcoustics: cfg.roomAcoustics || '',
      file: cfg.file || '',
      trimIn: cfg.trimIn,
      trimOut: cfg.trimOut,
      speed: cfg.speed || 1.0,
      post: cfg.post || 'none',
      prompt: assembledPrompt,
    };
  });

  if (!shots.length) {
    return { ok: false, error: 'No shots found. Separate shots with --- or [Shot 1], [Shot 2] headers.', shots: [] };
  }

  const adaptiveStory = /^# Zaude Adaptive Story v1$/m.test(clean);
  if (adaptiveStory && shots.some((s,i) => {
    const prev = shots[i-1];
    return s.shotNumber !== i+1 || ![320,480,640,720].includes(s.resolution)
      || (s.refmodMode === 'continue' && (prev?.mode !== 'refmod' || !prev.refmods.length || !s.refmods.length
        || prev.resolution !== s.resolution || prev.aspect !== s.aspect || prev.fps !== s.fps));
  })) return {ok:false, error:'Invalid adaptive script: verify shot numbering, native resolution and compatible RefMod continuation.', shots:[]};

  return {
    ok: true,
    ...(adaptiveStory && {adaptiveStory}),
    cast: Array.from(cast.values()),
    backgroundLock,
    locationRefMod: backgroundLock.type === 'refmod' ? backgroundLock.value : '',
    shotCount: shots.length,
    shots,
  };
}

// Attaches a Location/Set RefMod to the next free mod_K slot (after <Subject 1..K>)
// without colliding with character RefMods (visual-only, voiceStrength=0).
function assignLocationRefModSlot(characterRefMods = [], locationRefMod = '') {
  const chars = (Array.isArray(characterRefMods) ? characterRefMods : []).filter((r) => r && r.file);
  const loc = String(locationRefMod || '').trim();
  const slots = chars.map((r) => ({ ...r }));
  if (!loc || slots.some((r) => r.file === loc) || slots.length >= 8) {
    return { slots, locationSlotIndex: null, modKey: null };
  }
  const slotIdx = slots.length + 1;
  slots.push({
    file: loc,
    name: 'Location Set',
    identityStrength: 1.0,
    voiceStrength: 0.0,
    isLocation: true,
  });
  return { slots, locationSlotIndex: slotIdx, modKey: `mod_${slotIdx}` };
}

// Builds a live, copy-ready Agent System Prompt customized to the user's numbered RefMod cast,
// chosen environment / BG Picture / Set RefMod, and strict 124-frame continuation + dialogue-safe cut rules.
function buildMultiShotAgentPrompt({
  cast = [],
  environment = '',
  bgPicture = '',
  bgRefmod = '',
  maxFrames = 124,
  fps = 24,
} = {}) {
  const maxSec = Number((maxFrames / fps).toFixed(1));
  const castList = (Array.isArray(cast) ? cast : []).filter((c) => c && c.file);
  const castLines = castList.length
    ? castList.map((c, idx) => `- <Subject ${idx + 1}>: refmod=${c.file} | name=${c.name || `Subject ${idx + 1}`} | identity=1.0 | voice=1.0`)
    : ['- <Subject 1>: refmod=<pick_refmod_slug> | name=<Name 1> | identity=1.0 | voice=1.0'];

  const bgLockLine = bgPicture
    ? `- background_lock: picture=${bgPicture}`
    : (bgRefmod ? `- background_lock: refmod=${bgRefmod}|Background Set|1.0|0.0` : '- background_lock: none');

  const envAnchor = String(environment || '').trim() || (bgPicture ? `Match the exact room, architecture, props, and lighting of <Picture 1> (${bgPicture})` : 'Keep a single consistent verbatim room & lighting anchor across all shots');

  const subjDefs = castList.length
    ? castList.map((c, idx) => `<Subject ${idx + 1}> is ${c.name || `Subject ${idx + 1}`} from RefMod (${c.file}): keep exact RefMod face, hair, and outfit (or explicitly write "NOT in default outfit, instead wearing: ...").`)
    : ['<Subject 1> is <Name 1> from RefMod (<slug>): keep exact RefMod face, hair, and outfit.'];

  return `SYSTEM INSTRUCTIONS FOR ZAUDE MULTI-SHOT CONTINUATION SCRIPT (MiniMax-H3 · Max ${maxFrames} Frames / ${maxSec}s Chunks):
Convert my story into a Zaude multi-shot script that Zaude will render sequentially and auto-stitch via latent continuation (\`mode: continue\`).

CRITICAL CHUNK LENGTH & DIALOGUE-SAFE CUT RULES (STRICTLY OBEY):
1. MAX ${maxFrames} FRAMES PER SHOT (${maxSec}s at ${fps}fps), NEVER LONGER — AND SHORTER IS GOOD!
   - You are NOT required to fill all ${maxFrames} frames. Any shot can be 2.0s, 2.5s, 3.0s, 3.5s, 4.0s, 4.5s, or 5.0s!
2. NEVER SPLIT A VOICE LINE ACROSS TWO GENERATIONS:
   - Plan dialogue at 2.0–2.5 words per second (never > 3.0 wps). Start the first line 0.2–0.3s in, and finish at least 0.25s before the shot ends.
   - Example: If Shot 1 has 2.8s of action and the next character has a 4.0s spoken line starting at t=3.0s (which would run past ${maxSec}s), CUT Shot 1 EARLY at 3.0s (fewer frames!) and start Shot 2 as \`mode: continue\` lasting 5.0s so the ENTIRE 4.0s voice line is spoken cleanly inside Shot 2!
   - One speaker per timed window. Never overlap two speakers.
3. AUTO-STITCH CONTINUATION CHAINING:
   - Shot 1 of a scene uses \`mode: refmod\`.
   - Every following shot in the SAME continuous scene uses \`mode: continue\` — Zaude automatically feeds Shot N's saved \`.h3latent.safetensors\` into Shot N+1 (do NOT add the 0.917s overlap yourself).
   - Only switch back to \`mode: refmod\` when jumping to a brand-new location or time jump.
4. CINEMATIC ACTION & CONTINUITY:
   - Strict physical action chains: Initial Posture -> Trigger -> Action -> Momentum -> Impact -> Final Pose.
   - Coordinate rules: screen-left/right, camera-left/right, subject left/right.
   - 33% face close-ups / 67% medium, OTS, or environmental/prop shots; obey 180° axis rule for dialogue.
   - Omit any <Subject N> from \`cast_in_shot\` and beats when they do not appear in that shot.
   - ENVIRONMENT ANCHOR (repeat verbatim in every shot): ${envAnchor}

RETURN THIS EXACT FORMAT (pasteable straight into Zaude's Multi-Shot tab):

zaude_cast:
${castLines.join('\n')}
${bgLockLine}

subject_definitions:
${subjDefs.join('\n')}

---

zaude_shot_config:
shot: 1
engine: tranklena
mode: refmod
cast_in_shot: ${castList.length ? castList.map((_, i) => `<Subject ${i + 1}>`).join(', ') : '<Subject 1>'}
speaking: <Subject 1>
background: ${bgPicture ? `picture:${bgPicture}` : (bgRefmod ? `refmod:${bgRefmod}` : 'keep')}
settings: 480p | ${fps}fps | 3s | 6 steps | 16:9

style_definitions:
keep same style, cinematic lighting, grounded camera mount, zero floating camera.

detailed_description:
${envAnchor}.

[Shot 1] <Framing, camera mount, 35mm/50mm lens> lasting 00:00.000–00:03.000.
summary: <One sentence of what happens ONLY in Shot 1 — cut cleanly BEFORE the next long voice line starts>.
00:00.250–00:02.600:
<Subject 1> (S1) <physical action>, <d>[English] <short complete line that finishes >=0.25s before cut></d>

overall_soundscape:
<Room tone, footsteps, foley, clean dialogue>.

non_diegetic_music:
None.

---

zaude_shot_config:
shot: 2
engine: tranklena
mode: continue
cast_in_shot: ${castList.length ? castList.map((_, i) => `<Subject ${i + 1}>`).join(', ') : '<Subject 1>'}
speaking: ${castList.length >= 2 ? '<Subject 2>' : '<Subject 1>'}
background: keep
settings: 480p | ${fps}fps | 5s | 7 steps | 16:9

[Shot 2] <Continuation framing> lasting 00:00.000–00:05.000.
summary: <Full 4-second spoken line delivered cleanly inside this single continuation chunk>.
00:00.250–00:04.500:
${castList.length >= 2 ? '<Subject 2> (S2)' : '<Subject 1> (S1)'} <physical action>, <d>[English] <complete 4-second voice line></d>

overall_soundscape:
<Matching room tone, clean dialogue>.

non_diegetic_music:
None.`;
}

module.exports = {
  parseMultiShotScript,
  parseTimestampToSeconds,
  assignLocationRefModSlot,
  buildMultiShotAgentPrompt,
};
