#!/usr/bin/env node
// Zaude MCP (Model Context Protocol) server over stdio (JSON-RPC 2.0, zero dependencies).
// Allows Antigravity, Claude Code, Codex, and OpenCode to inspect and edit the live Zaude
// timeline, filters, HSL, transforms, export settings, and write tips to the Help page.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const tipsStore = require('./tips.cjs');
const combatMemory = require('./combat-memory.cjs');
const storyArchitect = require('./story-architect.cjs');
const agentFeedback = require('./agent-feedback.cjs');
const shotMemory = require('./shot-memory.cjs');
const music = require('./music.cjs');
const roomAcoustics = require('./room-acoustics.cjs');
const maskTool = require('./mask.cjs');
const lightingRef = require('./lighting-reference.cjs');
const combatAgent = require('./combat-agent.cjs');
const layeredMemory = require('./layered-memory.cjs');
const crystallizedMemory = require('./crystallized-memory.cjs');
const { scenePlan } = require('./continuity-plan.cjs');
const h3Research = require('./h3-research.json');
const knowledgeRetrieval = require('./knowledge-retrieval.cjs');
const { validateKnowledgePreflight } = require('./knowledge-preflight.cjs');
const castVoice = require('./cast-voice.cjs');
const acousticEngine = require('./acoustic-engine.cjs');
const krea2 = require('./krea2.cjs');
const shotComposer = require('./shot-composer.cjs');
const motionSpeed = require('./motion-speed.cjs');
const { createOnboarding, required } = require('./agent-onboarding.cjs');
const agentGuide = require('../src/agent-guide.json');

const ROOT_DIR = path.join(__dirname, '..');
function resolveMusicPython() {
  const rel = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  const local = path.join(ROOT_DIR, '.venv-music', rel);
  return fs.existsSync(local) ? local : 'python3';
}

// The desktop app writes bridge.json / ai-tips.json / pending-queue.json into Electron's userData
// folder, which is derived from the product name ("Zaude"). Older installs and docs use lowercase
// "zaude", and Linux filesystems are case-sensitive, so a fixed lowercase path silently misses the
// running app. Resolve lazily and prefer the folder that actually holds a live bridge.json.
function candidateConfigDirs() {
  const dirs = [];
  if (process.env.ZAUDE_CONFIG_DIR) dirs.push(process.env.ZAUDE_CONFIG_DIR);
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  dirs.push(path.join(xdg, 'zaude'));
  try {
    for (const entry of fs.readdirSync(xdg, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.toLowerCase() !== 'zaude') continue;
      const full = path.join(xdg, entry.name);
      if (!dirs.includes(full)) dirs.push(full);
    }
  } catch { /* no config dir yet */ }
  return dirs;
}

function configDir() {
  const dirs = candidateConfigDirs();
  return dirs.find((d) => fs.existsSync(path.join(d, 'bridge.json'))) || dirs[0];
}

// Zaude's configured output folder (Settings → outDir), so MCP-made images land inside the app's media roots.
function zaudeOutDir() {
  for (const dir of candidateConfigDirs()) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, 'zaude-settings.json'), 'utf8'));
      if (s && s.outDir) return s.outDir;
    } catch { /* try next */ }
  }
  return path.join(os.homedir(), 'Videos', 'Zaude');
}

const bridgeFile = () => process.env.ZAUDE_BRIDGE_FILE || path.join(configDir(), 'bridge.json');
const tipsFile = () => process.env.ZAUDE_TIPS_FILE || path.join(configDir(), 'ai-tips.json');

const shotTools = require('./shot-tools-mcp.cjs');
const TOOLS = [
  ...shotTools.TOOLS,
  {
    name: 'zaude_read_agent_guide',
    description: 'Read Help & Tips -> Agent Start Here. Required before any other Zaude tool.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_acknowledge_agent_guide',
    description: 'Answer the Agent Start Here checkpoint to unlock Zaude tools for this MCP connection.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        revision: { type: 'string' },
        answer: { type: 'string' },
      },
      required: ['sessionId', 'revision', 'answer'],
    },
  },
  { name: 'zaude_episode_review', description: 'Read filtered Episode 1 state, cuts, trials, holds and validation. Search by shot or finding.',
    inputSchema:{type:'object',properties:{view:{type:'string',enum:Object.keys(require('./episode-review.cjs').views)},query:{type:'string'},offset:{type:'integer'},limit:{type:'integer'}}}},
  {
    name: 'zaude_get_state',
    description: 'Read the live Zaude editor state: timeline clips, playhead time, selected clips, imported bin media, and export settings.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_seek',
    description: 'Move the Zaude timeline playhead to a specific timestamp in seconds.',
    inputSchema: { type: 'object', properties: { time: { type: 'number', description: 'Time in seconds (>= 0)' } }, required: ['time'] },
  },
  {
    name: 'zaude_select_clips',
    description: 'Select one or more clips on the timeline by their IDs.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] },
  },
  {
    name: 'zaude_add_from_bin',
    description: 'Insert a media file from the Bin onto the timeline at the given time (or current playhead).',
    inputSchema: {
      type: 'object',
      properties: {
        nameOrPath: { type: 'string', description: 'Filename or full path of a file in the Bin' },
        time: { type: 'number', description: 'Optional start time in seconds (defaults to playhead)' },
      },
      required: ['nameOrPath'],
    },
  },
  {
    name: 'zaude_choreo_edit',
    description: 'Build a dance-style music edit on the timeline (replaces it; undo restores). Cuts just after drum hits, on the 3rd/7th hi-hat, or with the vocals, and speed-ramps each clip to the curve of the leading part. Import the song and clips with zaude_import_media first. The first run takes minutes when a local vision model labels the shots.',
    inputSchema: {
      type: 'object',
      properties: {
        musicPath: { type: 'string' },
        clipPaths: { type: 'array', items: { type: 'string' }, description: 'Default: every video in the Bin' },
        duration: { type: 'number', description: 'Seconds, default 30' },
        start: { type: 'number', description: 'Seconds into the song; omit to pick the most varied part' },
        lead: { type: 'string', enum: ['auto', 'drums', 'hats', 'vocals'] },
        delayMs: { type: 'number', description: 'Picture change after the hit, default 50' },
        useAi: { type: 'boolean', description: 'Label shots with a local Ollama vision model, default true' },
      },
      required: ['musicPath'],
    },
  },
  {
    name: 'zaude_split',
    description: 'Split timeline clips at a given timestamp in seconds (or at the current playhead if omitted).',
    inputSchema: { type: 'object', properties: { time: { type: 'number' } } },
  },
  {
    name: 'zaude_trim',
    description: 'Set a clip duration in seconds or trim its end to a timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        duration: { type: 'number', description: 'New clip length in seconds' },
        endTime: { type: 'number', description: 'Alternative: trim clip end to this timeline timestamp' },
      },
      required: ['clipId'],
    },
  },
  {
    name: 'zaude_move_clip',
    description: 'Move a clip (or array of clipIds) along its track by deltaSec or to an exact start time.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        clipIds: { type: 'array', items: { type: 'string' } },
        deltaSec: { type: 'number' },
        start: { type: 'number', description: 'Exact target start time in seconds (for single clipId)' },
      },
    },
  },
  {
    name: 'zaude_delete_clips',
    description: 'Delete one or more clips by ID (optionally ripple-deleting to close the gap).',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        ripple: { type: 'boolean', description: 'If true, shift later clips left to close the gap (single clip)' },
      },
      required: ['ids'],
    },
  },
  {
    name: 'zaude_set_filters',
    description: 'Adjust integer filter/color/audio properties on a clip. Brightness/contrast/saturation are 0..100 (50=neutral); exposure/dynamics/temperature/tint are -100..100 (0=neutral); hue is -180..180; vignette/sharpen/denoise/blur are 0..100; opacity is 0..1; volume is 0..2.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string', description: 'Clip ID (defaults to currently selected clip)' },
        brightness: { type: 'number' },
        contrast: { type: 'number' },
        saturation: { type: 'number' },
        exposure: { type: 'number' },
        dynamics: { type: 'number' },
        temperature: { type: 'number' },
        hue: { type: 'number' },
        tint: { type: 'number' },
        vignette: { type: 'number' },
        sharpen: { type: 'number' },
        denoise: { type: 'number' },
        blur: { type: 'number' },
        opacity: { type: 'number' },
        volume: { type: 'number' },
        muted: { type: 'boolean' },
        reset: { type: 'boolean', description: 'Reset all filters to default' },
      },
    },
  },
  {
    name: 'zaude_set_voice_space',
    description: 'Place a dry (studio) voice clip into a scene: environment reverb, distance, left/right direction, facing, occlusion, voice FX and studio-mic cleanup. Applied on export; preview in Inspector > Audio > Voice Space. env: dry|studio|small_room|office|car|tavern|corridor|cave|throne_hall|cathedral|heaven|town_street|forest|open_field. fx: none|phone|radio|helmet|megaphone|inner_voice|monster.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string', description: 'Clip ID (defaults to selected clip)' },
        clipIds: { type: 'array', items: { type: 'string' }, description: 'Apply the same settings to several clips' },
        enabled: { type: 'boolean' },
        env: { type: 'string' },
        distance: { type: 'number', description: 'metres from camera, 0.2..40' },
        preset: { type: 'string', description: 'Start from a preset: telephone | forest | office_door (or a user preset id user_*). Other args override it.' },
        azimuth: { type: 'number', description: '0 front, -90 left, 90 right, +-180 behind the listener' },
        facing: { type: 'number', description: '0 toward camera .. 180 turned away' },
        occlusion: { type: 'number', description: '0 clear .. 1 behind a wall/door' },
        size: { type: 'number', description: 'room size multiplier 0.4..2.5' },
        bright: { type: 'number', description: 'surface brightness 0 dark (wood/cloth) .. 1 bright (stone/tile)' },
        reverbDb: { type: 'number', description: 'room level trim -24..12 dB' },
        width: { type: 'number', description: 'reverb stereo width 0..1' },
        micClean: { type: 'boolean', description: 'condenser close-mic cleanup (de-boom, de-ess, compression)' },
        micDistanceCm: { type: 'number' },
        fx: { type: 'string' },
        gainDb: { type: 'number' },
        reset: { type: 'boolean', description: 'Remove Voice Space from the clip(s)' },
      },
    },
  },
  {
    name: 'zaude_set_transform',
    description: 'Set video transform on a clip: scale (10..400%), rotation (-180..180 deg), posX (-100..100%), posY (-100..100%), flipH, flipV, fill, or reset.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        scale: { type: 'number' },
        rotation: { type: 'number' },
        posX: { type: 'number' },
        posY: { type: 'number' },
        flipH: { type: 'boolean' },
        flipV: { type: 'boolean' },
        fill: { type: 'boolean' },
        reset: { type: 'boolean' },
      },
    },
  },
  {
    name: 'zaude_set_hsl',
    description: 'Add or adjust a selective HSL color band on a video clip (up to 8 colors simultaneously).',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        hex: { type: 'string', description: 'Target color hex code, e.g. #3b82f6' },
        hue: { type: 'number', description: 'Hue shift -180..180' },
        sat: { type: 'number', description: 'Saturation shift -100..100' },
        light: { type: 'number', description: 'Lightness shift -100..100' },
        range: { type: 'number', description: 'Hue range 1..100 (default 35)' },
        addNew: { type: 'boolean', description: 'Add as a new color slot instead of modifying the active one' },
        reset: { type: 'boolean' },
      },
    },
  },
  {
    name: 'zaude_set_transition',
    description: 'Set a clip transition: none, dissolve, fade-black, fade-white, or slide-left, plus duration in seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        type: { type: 'string', enum: ['none', 'dissolve', 'fade-black', 'fade-white', 'slide-left'] },
        duration: { type: 'number' },
      },
      required: ['type'],
    },
  },
  {
    name: 'zaude_separate_audio',
    description: 'Detach a video clip internal audio track onto a free Audio track (A1/A2) and mute the video.',
    inputSchema: { type: 'object', properties: { clipId: { type: 'string' } } },
  },
  {
    name: 'zaude_set_export',
    description: 'Configure Zaude Export settings (platform preset, aspect ratio, resolution tier, fps, quality, format, custom range) and optionally open the Export panel or start rendering.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', enum: ['youtube', 'youtube4k', 'tiktok', 'square', 'cinema', 'preview'] },
        aspect: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:5', '21:9'] },
        resTier: { type: 'string', enum: ['720', '1080', '2160'] },
        fps: { type: 'number', enum: [24, 30, 60] },
        quality: { type: 'string', enum: ['draft', 'standard', 'high', 'ultra'] },
        format: { type: 'string', enum: ['MP4', 'MOV'] },
        rangeMode: { type: 'string', enum: ['full', 'custom'] },
        rangeStart: { type: 'number' },
        rangeEnd: { type: 'number' },
        openPanel: { type: 'boolean' },
        startRender: { type: 'boolean' },
      },
    },
  },
  {
    name: 'zaude_list_tips',
    description: 'List all editing tips and tricks currently saved on Zaude Help & Tips page.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_add_tip',
    description: 'Write a helpful editing tip or workflow trick onto Zaude Help & Tips page so the user can reference it anytime.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short descriptive title for the tip' },
        category: { type: 'string', description: 'Category such as Color, Timeline, Audio, Export, AI, or Controls' },
        author: { type: 'string', description: 'AI name (e.g. Antigravity, Claude, Codex, OpenCode)' },
        body: { type: 'string', description: 'Clear, actionable tip text' },
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'zaude_get_combat_memory',
    description: 'Read Zaude Combat & Combat Memory: verified MiniMax H3 combat methods, LoRA stacks, atomic move library (with tested angles, directions, and hit-feedback), export wins, and formatted agent system prompt.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_list_combat_presets',
    description: 'List all verified MiniMax H3 Combat Method presets (Hybrid Champion M4, Combat+Flow M1, Fast Wushu 8-Step M2, CROWN Sakuga M3, Boss Fight 640p) and individual Combat LoRAs with recommended strengths.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_add_combat_move',
    description: 'Save or update a verified atomic combat move in Zaude Combat Memory so future generations and agents can reuse it across angles and directions.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Descriptive move name (e.g. Backward Combat Roll Evade)' },
        category: { type: 'string', description: 'strike | evasion | grapple | special | boss' },
        description: { type: 'string' },
        entryState: { type: 'string' },
        exitState: { type: 'string' },
        hitFeedback: { type: 'string', description: 'Concrete physical reaction on impact' },
        promptTemplate: { type: 'string', description: 'Reusable prompt template' },
        anglesTested: { type: 'array', items: { type: 'string' } },
        directionsTested: { type: 'array', items: { type: 'string' } },
      },
      required: ['name', 'promptTemplate'],
    },
  },
  {
    name: 'zaude_story_questions',
    description: 'Start a 2-stage story workflow (Rough Plot -> Detailed Plot). Returns the mandatory Continuity Questionnaire (lighting/time-of-day presets, workplace/outdoor consistency, strict per-shot visibleCharacters & RefMod omission rules, camera framing/mustShow specs, dialogue headroom) plus available local RefMods.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_validate_story',
    description: 'Validate a Detailed Story JSON (inline via story OR from disk via storyPath) before compiling/generating. Required shape: { title, styleAnchor, cast:[{id,name,refmod?,visualDescription}], locations:[{id,name,interiorOrExterior,timeOfDay,lightingPreset}], scenes:[{id,locationId,shots:[{id,visibleCharacters:[],framing,mustShow:[],action,dialogue?:[{speaker,line}],durationSec,entryState,exitState}]}] }. Catches RefMod leakage, lighting contradictions, tight framing, and dialogue headroom bugs.',
    inputSchema: {
      type: 'object',
      properties: {
        story: { type: 'object', description: 'Inline Detailed Story JSON (optional if storyPath is provided)' },
        storyPath: { type: 'string', description: 'Path to a .story.json file on disk (avoids re-sending large JSON)' },
      },
    },
  },
  {
    name: 'zaude_compile_story',
    description: 'Validate and compile a Detailed Story JSON (inline via story OR from disk via storyPath) into a Zaude Multi-Shot .md script with strict per-shot cast_in_shot RefMod omission, locked scene lighting syntax, room acoustics, and camera framing. Automatically saves <slug>.md and <slug>.story.json into outputs/stories/. Returns a compact summary by default (pass includeFull:true to include full markdown).',
    inputSchema: {
      type: 'object',
      properties: {
        story: { type: 'object', description: 'Inline Detailed Story JSON (optional if storyPath is provided)' },
        storyPath: { type: 'string', description: 'Path to a .story.json file on disk (avoids re-sending large JSON)' },
        outputPath: { type: 'string', description: 'Optional .md file path (defaults to outputs/stories/<slug>.md)' },
        includeFull: { type: 'boolean', description: 'If true, include full compiled markdown and parsedScript in response (default false to keep tool output compact)' },
      },
    },
  },
  {
    name: 'zaude_launch_app',
    description: 'Launch the Zaude desktop app in the background if not already running and wait for its live MCP bridge to become ready.',
    inputSchema: {
      type: 'object',
      properties: {
        waitSec: { type: 'number', description: 'Max seconds to wait for bridge readiness (default 10)' },
      },
    },
  },
  {
    name: 'zaude_queue_story',
    description: 'Queue shots from a compiled Zaude Multi-Shot .md script directly into the live Zaude render queue so they render automatically and appear on the timeline. If Zaude desktop is not running, can auto-launch or save to pending-queue.json for next startup.',
    inputSchema: {
      type: 'object',
      properties: {
        scriptPath: { type: 'string', description: 'Path to the compiled .md script (returned as outputPath by zaude_compile_story)' },
        markdown: { type: 'string', description: 'Optional raw .md script text if not passing scriptPath' },
        shotNumbers: { type: 'array', items: { type: 'number' }, description: 'Optional subset of shot numbers to queue (defaults to all shots)' },
        backend: { type: 'string', enum: ['remote', 'local', 'modal'], description: 'Optional render backend override (defaults to remote Tranklena)' },
        dryRun: { type: 'boolean', description: 'If true, dry-run without spending GPU time' },
        autoLaunch: { type: 'boolean', description: 'If true and Zaude is not running, attempt to launch Zaude desktop first (default false)' },
      },
    },
  },
  // ---------- Full Zaude CLI-First & Render Capabilities ----------
  {
    name: 'zaude_generate_shot',
    description: 'Queue a single AI video shot directly into Zaude render queue (T2V, RefMod, FL2V, FrameContinue, Stylize, Coverage, or Combat Multi-LoRA).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Full generation prompt' },
        mode: { type: 'string', description: 'text-render | refmod | fl2v | auto | coverage' },
        refmodMode: { type: 'string', description: 'generate | continue' },
        backend: { type: 'string', enum: ['remote', 'local', 'modal'] },
        refmods: { type: 'array', items: { type: 'object' }, description: 'Per-shot RefMods (omit off-screen characters!)' },
        locationRefMod: { type: 'string' },
        combatMethod: { type: 'string', description: 'Optional combat preset ID (e.g. m4_hybrid_champion, m2_denomix_8step_wushu)' },
        seconds: { type: 'number' },
        quality: { type: 'string', description: '360 | 480 | 540 | 640 | 720' },
        aspect: { type: 'string', description: '16:9 | 9:16 | 1:1' },
        steps: { type: 'number' },
        seed: { type: 'number' },
        dryRun: { type: 'boolean' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'zaude_queue_status',
    description: 'Inspect Zaude live render queue (active job, queued shots, ETAs).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_cancel_job',
    description: 'Cancel the active render job or remove a queued job by ID.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Job ID (omit to cancel active job)' } } },
  },
  {
    name: 'zaude_list_refmods',
    description: '[CLI-first] List all local RefMods installed in Zaude refmods/ directory with character/location categories and audio presence.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_list_rules',
    description: '[CLI-first] Read Zaude persistent filmmaking & generation memory rules (memory/rules.json).',
    inputSchema: { type: 'object', properties: { category: { type: 'string' } } },
  },
  {
    name: 'zaude_add_rule',
    description: '[CLI-first] Save a newly learned filmmaking, prompting, or continuity rule into Zaude memory/rules.json.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        pattern: { type: 'string' },
        fix: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        confidence: { type: 'number' },
        learnedByAgent: { type: 'string' },
      },
      required: ['pattern', 'fix'],
    },
  },
  {
    name: 'zaude_music_recognize',
    description: '[CLI-first] Shazam/AudD identify the song playing in a local video file (supports trimmed clip range startSec/durationSec).',
    inputSchema: {
      type: 'object',
      properties: {
        videoPath: { type: 'string' },
        startSec: { type: 'number' },
        durationSec: { type: 'number' },
      },
      required: ['videoPath'],
    },
  },
  {
    name: 'zaude_music_search',
    description: '[CLI-first] Search YouTube / YouTube Music for clean audio candidates via yt-dlp CLI.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'zaude_music_check_spotify',
    description: '[CLI-first] Look up official Spotify track metadata & link (read-only; never downloads DRM streams).',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, url: { type: 'string' }, isrc: { type: 'string' } } },
  },
  {
    name: 'zaude_music_download_and_align',
    description: '[CLI-first] Download a YouTube/YouTube Music WAV track via yt-dlp and spectrally align it against a video clip (with automatic early song-ending detection).',
    inputSchema: {
      type: 'object',
      properties: {
        videoPath: { type: 'string' },
        youtubeUrl: { type: 'string' },
        outputDir: { type: 'string' },
        startSec: { type: 'number' },
        durationSec: { type: 'number' },
      },
      required: ['videoPath', 'youtubeUrl'],
    },
  },
  {
    name: 'zaude_list_room_presets',
    description: '[CLI-first] List all spatial room acoustics presets (car_interior, outdoor_night, hallway_stairs, dining_kitchen, bedroom, etc.).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_acoustic_render',
    description: '[CLI-first] Physically based, listener-centric voice acoustics (Acoustic Engine on the Xeon CPU): give the main character (listener) and speaking characters 3D positions/head rotations (optionally keyframed tracks for movement and head turns), the environment (preset furnished_room|closet|office|stone_hall|cave|tavern|corridor|car|forest|open_field|town_street, or dimensions + wall/floor/ceiling materials), connections (doors/walls between rooms) and obstacles. Renders a binaural 48 kHz WAV: 1/r distance, propagation delay, air absorption, talker directivity, image-source early reflections, Sabine/Eyring late reverb, HRTF direction incl. behind/elevation, door/wall transmission. Output is not normalised. Scene format: zaude-voice/acoustic_engine/README.md.',
    inputSchema: {
      type: 'object',
      properties: {
        scene: { type: 'object', description: '{listener:{position,head_rotation_deg,track?}, speaker|speakers:[{position,head_rotation_deg,voice_file,vocal_effort,start_s,track?}], environment|environments+connections, obstacles?, render:{output:binaural|stereo|mono}}' },
        outPath: { type: 'string' },
        gainDb: { type: 'number', description: 'one fixed output gain (default 0)' },
      },
      required: ['scene'],
    },
  },
  {
    name: 'zaude_generate_room_tone',
    description: '[CLI-first] Generate a seamless spatial room-tone WAV bed directly via FFmpeg CLI.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', description: 'Preset ID from zaude_list_room_presets' },
        durationSec: { type: 'number' },
        outPath: { type: 'string' },
      },
      required: ['preset', 'durationSec'],
    },
  },
  {
    name: 'zaude_mask_cutout',
    description: '[CLI-first] Run AI subject cutout/background removal on a video or image directly via Zaude rembg CLI.',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: { type: 'string' },
        outputPath: { type: 'string' },
        model: { type: 'string' },
      },
      required: ['inputPath'],
    },
  },
  {
    name: 'zaude_render_lighting_ref',
    description: '[CLI-first] Render a headless Blender 3D lighting reference plate from a scene geometry+lights definition.',
    inputSchema: {
      type: 'object',
      properties: {
        definition: { type: 'object' },
        outputDir: { type: 'string' },
      },
      required: ['definition'],
    },
  },
  {
    name: 'zaude_combat_audit',
    description: '[CLI-first] Audit a generated combat video clip against its prompt for move execution, physical hit-feedback, and angle accuracy.',
    inputSchema: {
      type: 'object',
      properties: {
        clipPath: { type: 'string' },
        prompt: { type: 'string' },
        recipe: { type: 'object' },
      },
      required: ['clipPath', 'prompt'],
    },
  },
  // ---------- Krea 2 image generation (tranklena RTX 3090) ----------
  {
    name: 'zaude_krea2_generate',
    description: '[CLI-first] Generate images with Krea 2 (12B DiT) on the tranklena RTX 3090 via ComfyUI. Turbo (default): 8 steps, ~1024-2048 px/side. Supports style LoRAs, prompt enhancer, img2img (initImage+denoise), up to 3 style reference images, Raw model, upscale. Returns PNG paths; by default also adds them to the open Zaude Media Bin.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Natural-language prompt; long, detailed prompts work best' },
        model: { type: 'string', enum: ['turbo', 'raw', 'raw-turbo'], description: 'turbo (default, best) | raw (52 steps cfg 3.5, <=1024px, for research) | raw-turbo (raw + turbo LoRA, 8 steps)' },
        aspect: { type: 'string', description: '1:1 | 16:9 | 9:16 | 3:2 | 2:3 | 4:3 | 3:4 | 4:5 | 5:4 | 21:9 | 2.35:1 | W:H' },
        megapixels: { type: 'number', description: 'Total size, e.g. 1, 2.25, 4. Default: short side 1024 (turbo)' },
        width: { type: 'number' }, height: { type: 'number' },
        seed: { type: 'number' }, steps: { type: 'number' }, cfg: { type: 'number' },
        sampler: { type: 'string' }, scheduler: { type: 'string' },
        mu: { type: 'number', description: 'Pin timestep shift (Krea recommends 1.15 for turbo)' },
        negative: { type: 'string', description: 'Negative prompt (only effective with cfg>1, i.e. raw)' },
        styles: { type: 'array', items: { type: ['string', 'object'] }, description: 'Official style LoRAs: darkbrush, dotmatrix, kidsdrawing, neondrip, rainywindow, retroanime, softwatercolor, sunsetblur, vintagetarot. String or {name, strength}. Trigger words are appended automatically.' },
        loras: { type: 'array', items: { type: ['string', 'object'] }, description: 'Other LoRA files on the box: "file.safetensors" or {name, strength}' },
        noTrigger: { type: 'boolean' },
        enhance: { type: 'boolean', description: 'Expand the prompt with the Krea prompt enhancer (Qwen3-VL) first' },
        think: { type: 'boolean', description: 'Enhancer thinking mode' },
        initImage: { type: 'string', description: 'Absolute path for img2img' },
        denoise: { type: 'number', description: 'img2img strength 0-1 (default 0.6)' },
        styleRefs: { type: 'array', items: { type: 'string' }, description: 'Up to 3 absolute image paths used as style references' },
        refStrength: { type: 'number' },
        count: { type: 'number', description: 'Number of images (1-16, sequential seeds)' },
        upscale: { type: 'string', description: 'Upscale model name, e.g. RealESRGAN_x2plus.pth' },
        outDir: { type: 'string' }, name: { type: 'string' },
        addToBin: { type: 'boolean', description: 'Add results to the running Zaude Media Bin (default true)' },
        addToTimeline: { type: 'boolean', description: 'Also place the first image at the playhead (default false)' },
        noLease: { type: 'boolean', description: 'Skip the shared GPU-broker lease (not recommended)' },
        dryRun: { type: 'boolean', description: 'Return the resolved parameters and ComfyUI graph without running' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'zaude_krea2_enhance',
    description: '[CLI-first] Rewrite a short image prompt into a detailed Krea 2 prompt using the official Krea prompt-enhancer instruction (runs Qwen3-VL on tranklena). Returns the enhanced prompt only.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' }, think: { type: 'boolean' }, tokens: { type: 'number' }, seed: { type: 'number' } },
      required: ['prompt'],
    },
  },
  {
    name: 'zaude_krea2_info',
    description: '[CLI-first] Krea 2 setup info: what=models (presets, installed files, upscalers, aspects + style LoRAs), doctor (tunnel/ComfyUI/nodes/models/GPU-broker health), status (queue + VRAM), history (recent generations).',
    inputSchema: {
      type: 'object',
      properties: { what: { type: 'string', enum: ['models', 'doctor', 'status', 'history'] }, n: { type: 'number' } },
    },
  },
  {
    name: 'zaude_import_media',
    description: 'Import existing image/video/audio files into the running Zaude Media Bin (optionally placing the first at the playhead). Folder paths are scraped recursively: every subfolder is searched for videos and other media.',
    inputSchema: {
      type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' } }, addToTimeline: { type: 'boolean' } },
      required: ['paths'],
    },
  },
  // ---------- Layered Compact Memory & Printer-Style GPU Spooler ----------
  {
    name: 'zaude_memory_index',
    description: '[Layer 0 — Compact ~300 tokens] Start here! Overview of what Zaude can make, 5 golden rules, and available memory categories (combat, romance, intimacy, camera, lighting, dialogue, continuity, audio, refmods) without context overload.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_list_compositions',
    description: '[Shot Composer] List Zaude curated shot compositions (framing, lens, depth layers, lighting, subject limits) and style anchors for cohesive prompting.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_list_motion_presets',
    description: '[Motion Speed] List Zaude movement speed presets (quick_slide 0.5s, sprint_with_prerun, explosive_dash, vault_burst, punch_snap, aerial_kick, measured_walk) and speed profiles.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_build_motion_timing',
    description: '[Motion Speed] Build deterministic pre-run -> core action -> recovery -> settle phase timings with exact 24fps frame counts and anti-stretch negative guards (e.g., a 0.5s slide inside a 4s shot, or a sprint starting with a quick pre-run).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Movement description, e.g. "Ren slides under the pipe"' },
        duration: { type: 'number', description: 'Total shot duration in seconds (default 4.0)' },
        preset: { type: 'string', description: 'quick_slide | sprint_with_prerun | explosive_dash | vault_burst | punch_snap | aerial_kick | measured_walk' },
        speed: { description: 'Speed profile (ultra_fast | fast | normal | deliberate | slow_motion) or numeric multiplier 0.25..4.0' },
        preRunSec: { type: 'number', description: 'Override anticipation / pre-run duration in seconds' },
        actionSec: { type: 'number', description: 'Override core action duration in seconds (e.g. 0.5 for half-second slide)' },
        recoverySec: { type: 'number', description: 'Override recovery duration in seconds' },
        fps: { type: 'number', description: 'Frame rate (default 24)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'zaude_compose_shot',
    description: '[Shot Composer] Build a validated, cohesive video prompt from a simple action + cast + scene. Locks style, one lens, one camera movement, foreground/midground/background depth layers, blocking, eyeline, lighting and negative rules. Optional remember:true saves the tested structure to the Prompt DB and memory/rules.json.',
    inputSchema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string', description: 'Composition id (omit to auto-pick from action/mood; see zaude_list_compositions)' },
        style: { type: 'string', description: 'preferred_anime | cinematic_live_action | ink_storybook' },
        mode: { type: 'string', description: 'text-render (default) or refmod' },
        subjects: { type: 'array', items: { type: 'string' }, description: 'Cast list, e.g. "Mira, a young woman with a short black bob and yellow raincoat" or "Mira — description"' },
        action: { type: 'string', description: 'What physically happens in the shot' },
        mood: { type: 'string' },
        duration: { type: 'number' },
        movementPreset: { type: 'string', description: 'Optional motion preset (quick_slide, sprint_with_prerun, explosive_dash, vault_burst, punch_snap, aerial_kick, measured_walk)' },
        motionSpeed: { description: 'Optional speed profile (ultra_fast | fast | normal | deliberate | slow_motion) or multiplier 0.25..4.0' },
        preRunSec: { type: 'number', description: 'Optional explicit pre-run/anticipation duration in seconds' },
        actionSec: { type: 'number', description: 'Optional explicit core action duration in seconds (e.g. 0.5 for a half-second slide)' },
        recoverySec: { type: 'number', description: 'Optional explicit recovery duration in seconds' },
        scene: {
          type: 'object',
          properties: {
            location: { type: 'string' }, timeOfDay: { type: 'string' }, weather: { type: 'string' },
            props: { type: 'string' }, lighting: { type: 'string' }, practical: { type: 'string' }, palette: { type: 'string' },
          },
        },
        beats: { type: 'array', description: 'Optional timed beats: strings or { start, end, action }' },
        avoid: { type: 'array', items: { type: 'string' } },
        remember: { type: 'boolean', description: 'Save the composed prompt to Prompt DB + memory/rules.json (use after a tested render)' },
        title: { type: 'string' },
        notes: { type: 'string' },
        rating: { type: 'number' },
      },
      required: ['action'],
    },
  },
  {
    name: 'zaude_plan_shot_sequence',
    description: '[Shot Composer] Plan a varied non-repeating composition for every shot in a sequence, sharing locked style and scene anchors for cohesive prompting. Shots accept action/subjects/scene/compositionId overrides.',
    inputSchema: {
      type: 'object',
      properties: {
        style: { type: 'string' },
        mode: { type: 'string' },
        duration: { type: 'number' },
        subjects: { type: 'array', items: { type: 'string' } },
        scene: { type: 'object' },
        shots: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string' }, subjects: { type: 'array', items: { type: 'string' } },
              compositionId: { type: 'string' }, scene: { type: 'object' }, duration: { type: 'number' },
            },
            required: ['action'],
          },
        },
      },
      required: ['shots'],
    },
  },
  {
    name: 'zaude_plan_continuity',
    description: 'Translate English dialogue into 24 fps H3 prompts. Cast in screen order. Use script lines like [5s] Mira: Did you hear that? or structured turns. Supply a movement. Forest is the tested walk. Cross and teleport require explicit destination slots. Planning only.',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['characters','scene'],
      properties: {
        scene: {type:'string', maxLength:500},
        movement: {type:'string', enum:['forest','walk','stand','sit','run'], default:'forest'},
        characters: {type:'array', minItems:2, maxItems:8, items:{
          type:'object', required:['id','appearance'], properties:{id:{type:'string'}, appearance:{type:'string'}}
        }},
        script: {type:'string', description:'One [Ns] Name: words line per turn, N from 1 to 5.'},
        turns: {type:'array', minItems:1, maxItems:120, items:{
          type:'object', required:['speaker','seconds','text'], properties:{
            speaker:{type:'string'}, seconds:{type:'integer', minimum:1, maximum:5}, text:{type:'string'},
            event:{type:'object',required:['kind','actor','description'],properties:{
              kind:{type:'string',enum:['gesture','power','cross','teleport']},actor:{type:'string'},
              description:{type:'string'},toSlot:{type:'integer',minimum:1,description:'One-based final slot from left'},
              after:{type:'string',description:'Persistent visible state of actor, empty to clear'}
            }}
          }
        }}
      }
    }
  },
  {
    name: 'zaude_h3_research',
    description: 'Read the dated MiniMax H3 research snapshot and evaluation guidance. Optional problem P01 lighting, P02 topology, P03 materials, P04 occlusion, P05 contact, P06 walking dialogue or P07 expressions. Advisory only.',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      problem: { type: 'string', enum: Object.keys(h3Research.topics) },
    } },
  },
  {
    name: 'zaude_knowledge_preflight',
    description: 'Advisory deterministic checks only; unknown fields are inconclusive and passing is not render readiness. References are checked on this host.',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: { type: 'object', properties: { durationSec: {type:'number'}, fps: {type:'number'}, frames: {type:'number'}, width: {type:'number'}, height: {type:'number'}, references: {type:'array',items:{type:'string'}}, dialogue: {type:'object',properties:{endSec:{type:'number'},tailSec:{type:'number'}}}, audio: {type:'object',properties:{durationSec:{type:'number'},mustCoverShot:{type:'boolean'}}}, contactSheet: {type:'object',properties:{sampleCount:{type:'number'},availableSamples:{type:'number'}}} } },
  },
  {
    name: 'zaude_knowledge_shadow',
    description: 'Read-only comparison of the unchanged legacy category with an incomplete review draft. Never use draft as production replacement; unmapped rules and source identity remain unverified.',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: { type: 'object', properties: { category: { type: 'string' }, limit: { type: 'number' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['category'] },
  },
  {
    name: 'zaude_memory_category',
    description: '[Layer 1 — Targeted Drill-Down] Load ONLY the rules and verified presets for ONE memory category (combat, romance, intimacy, camera, lighting, dialogue, continuity, audio, refmods).',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['combat', 'romance', 'intimacy', 'camera', 'lighting', 'dialogue', 'continuity', 'audio', 'refmods'] },
        limit: { type: 'number', description: 'Max rules to return (default 15)' },
      },
      required: ['category'],
    },
  },
  {
    name: 'zaude_goal_guide',
    description: '[Layer 2 — Goal-Guided Plan] Pass the user goal and character names to get the shortest, lowest-context step-by-step recipe of exact Zaude tools and memory categories to use (includes crystallizedCore).',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'What the user wants to make (e.g. "isekai parody story with Sebastian and Sarah")' },
        characters: { type: 'array', items: { type: 'string' }, description: 'Optional character names involved' },
      },
      required: ['goal'],
    },
  },
  {
    name: 'zaude_crystallized_memory',
    description: '[Always-On Short-Term Core] Returns Zaude\'s crystallized system-wide data structure: RefMod limits & wardrobe-swap settings, background/character/logic consistency pillars, 3D spatial modifier schema, latent chaining law (continue_latent vs fresh on bg change), NEVER 12fps + 1-second lip-dubbing rule, and 1m Quality -> 2-3m Economy -> 1m Quality cadence.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_modifiers',
    description: 'Read or update Zaude\'s composable memory modifiers (3D spatial placement, street axis perpendicular/parallel, character rotation/yawDeg, wardrobe overrides, 1s lip-dub presets).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'upsert'], description: 'Default "list"' },
        modifier: {
          type: 'object',
          description: 'Required when action="upsert": { id, type, label, params, promptFragment }',
        },
      },
    },
  },
  {
    name: 'zaude_analyze_script',
    description: 'Analyze a user script before generation: ranks script detail (0-100), maps scene transitions (fresh latent vs continue_latent), schedules 1m Quality -> 2-3m Economy -> 1m Quality blocks, flags 1-second lip-dub dialogue scenes, checks Zaude Q&A memory for already-answered questions, and lists unanswered questions for multi-agent 320p verification.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'Full or rough user script text' },
        targetMinutes: { type: 'number', description: 'Target episode runtime in minutes (default 5)' },
      },
      required: ['script'],
    },
  },
  {
    name: 'zaude_explore_question',
    description: 'For an unanswered script/production question, consults Codex CLI, Claude CLI, and Antigravity CLI, picks one proposal at random, and returns the fast 320p (576x320 @ 24fps) preview generation recipe.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        context: { type: 'string' },
        dryRun: { type: 'boolean', description: 'Return deterministic dry-run proposals without invoking external CLIs' },
      },
      required: ['question'],
    },
  },
  {
    name: 'zaude_score_320p_preview',
    description: 'Inspects a 320p preview frame/clip using the strict reviewer priority chain (Codex CLI -> Antigravity CLI -> Claude CLI), scores composition, character consistency, character count, and 3D spatial alignment, and saves the verified answer + modifiers into Zaude Q&A memory.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        previewPath: { type: 'string', description: 'Local path to 320p preview image/frame/clip' },
        expectedCharacters: { type: 'array', items: { type: 'string' } },
        expectedSpatial3D: { type: 'string' },
        proposedAnswer: { type: 'string', description: 'Winning approach to persist in memory/qa_cache.json' },
        modifiers: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        dryRun: { type: 'boolean' },
      },
      required: ['question', 'previewPath'],
    },
  },
  {
    name: 'zaude_cast_voices',
    description: 'List the cloned cast voices on the Tranklena Zaude Voice Server (characters, variants A/B/C = weighted reference-clip mixes + pitch/formant/EQ) and server health.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_voice_line',
    description: 'Generate N ASR-verified takes of one dialogue line in a character\'s cloned voice (Tranklena Voice Server, Qwen3-TTS voice blend). Returns local WAV paths + per-take transcript, exact-match flag, duration, F0 and intonation range. Use the best take as the locked dialogue track of a RefMod shot; regenerate to fix a line.',
    inputSchema: {
      type: 'object',
      properties: {
        character: { type: 'string', description: 'Cast id, e.g. kenji, elara, lyra' },
        variant: { type: 'string', description: 'Voice variant (A, B, C ...). Default A' },
        text: { type: 'string', description: 'Exact line to speak' },
        takes: { type: 'number', description: 'Number of takes (default 3)' },
        seed: { type: 'number' },
        outDir: { type: 'string', description: 'Optional local output folder' },
      },
      required: ['character', 'text'],
    },
  },
  {
    name: 'zaude_list_latents',
    description: 'List saved .h3latent.safetensors from previous stories/shots so new stories can continue visually from prior latents.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional filter text' } } },
  },
  {
    name: 'zaude_gpu_status',
    description: 'Check Tranklena GPU utilization, idle timer (auto-starts waitlist after 10 min idle), active render job, and printer-style GPU waitlist.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'zaude_gpu_control',
    description: 'Control Zaude printer-style GPU spooler: claim_user (user takes GPU -> cancels active shot and queues it to resume next), release_user (hand GPU back), pause, resume, cancel_job, retry_job, or set_idle_minutes.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'claim_user', 'release_user', 'cancel_job', 'retry_job', 'set_idle_minutes'] },
        jobId: { type: 'string' },
        idleMinutes: { type: 'number' },
        forceNow: { type: 'boolean' },
        startImmediately: { type: 'boolean' },
        reason: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'zaude_gpu_leases',
    description: '[CLI-first] Inspect or release orphaned/stale Tranklena GPU broker leases via mannimmate gpu_guard so dead jobs never block new renders.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'release', 'release_stale'], description: 'Default: status' },
        jobId: { type: 'string', description: 'Specific lease job_id to release (required for action=release)' },
      },
    },
  },
  // ---------- Agent Feedback Loop ----------
  {
    name: 'zaude_leave_feedback',
    description: 'Log friction, a bug, or a feature/tool you wish Zaude had while working. Zaude reviews this feedback daily and implements improvements automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Your agent name (e.g. claude, codex, antigravity, opencode)' },
        category: { type: 'string', enum: ['feature', 'bug', 'cli', 'mcp', 'workflow', 'ux'] },
        priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        title: { type: 'string', description: 'Short summary of what you wished Zaude had' },
        description: { type: 'string', description: 'Detailed explanation of what blocked you or what would make your job faster/cheaper' },
        missingCapability: { type: 'string', description: 'Specific tool, CLI command, or parameter that was missing' },
        context: { type: 'string', description: 'What task you were trying to accomplish' },
      },
      required: ['title', 'description'],
    },
  },
  {
    name: 'zaude_list_feedback',
    description: 'List agent feedback items logged in memory/agent-feedback.json (open, resolved, or all).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['all', 'open', 'resolved', 'wontfix'] },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'zaude_resolve_feedback',
    description: 'Mark an agent feedback item as resolved with a note describing the implemented feature/fix.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        resolution: { type: 'string' },
        status: { type: 'string', enum: ['resolved', 'wontfix'] },
      },
      required: ['id', 'resolution'],
    },
  },
];

function readBridge() {
  try {
    const info = JSON.parse(fs.readFileSync(bridgeFile(), 'utf8'));
    if (info && info.port && info.token) return info;
  } catch { /* Zaude not running */ }
  return null;
}

let bridgeSession = null;

function requestBridge(bridge, method, urlPath, bodyObj = null, sessionId = undefined) {
  return new Promise((resolve) => {
    const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: bridge.port,
      path: urlPath,
      method,
      headers: {
        'X-Zaude-Token': bridge.token,
        ...(sessionId ? { 'X-Zaude-Agent-Session': sessionId } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
      timeout: bodyObj && bodyObj.tool === 'zaude_choreo_edit' ? 900000 : 15000,
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve({ ok: false, error: `Invalid bridge response (HTTP ${res.statusCode})` });
        }
      });
    });
    req.on('error', (err) => resolve({ ok: false, error: `Could not reach Zaude app: ${err.message}` }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timed out waiting for Zaude app.' }); });
    if (payload) req.write(payload);
    req.end();
  });
}

async function connectBridgeSession(bridge) {
  const entry = await requestBridge(bridge, 'GET', '/api/agent/guide');
  if (!entry || !entry.ok || !entry.sessionId) {
    return entry && entry.ok === false ? entry : { ok: false, error: 'Could not load the Zaude agent guide.' };
  }
  const ack = await requestBridge(bridge, 'POST', '/api/agent/acknowledge', {
    sessionId: entry.sessionId,
    revision: agentGuide.revision,
    answer: agentGuide.checkpoint.answer,
  });
  if (!ack || !ack.ok) return ack || { ok: false, error: 'Could not acknowledge the Zaude agent guide.' };
  return { ok: true, sessionId: entry.sessionId };
}

async function callBridge(method, urlPath, bodyObj = null) {
  const bridge = readBridge();
  if (!bridge) {
    return { ok: false, error: 'Zaude desktop app is not running (no active bridge). Launch Zaude first.' };
  }
  if (!bridgeSession || bridgeSession.token !== bridge.token) {
    bridgeSession = { token: bridge.token, connection: connectBridgeSession(bridge) };
  }
  const session = await bridgeSession.connection;
  if (!session.ok) {
    if (bridgeSession?.token === bridge.token) bridgeSession = null;
    return session;
  }
  const result = await requestBridge(bridge, method, urlPath, bodyObj, session.sessionId);
  if (result && result.code !== required.code) return result;
  // The bridge rejected the request before dispatch, so retrying cannot repeat work.
  if (bridgeSession?.token === bridge.token) bridgeSession = null;
  const renewed = await connectBridgeSession(bridge);
  if (!renewed.ok) return renewed;
  bridgeSession = { token: bridge.token, connection: Promise.resolve(renewed) };
  return requestBridge(bridge, method, urlPath, bodyObj, renewed.sessionId);
}

async function handleToolCall(name, args = {}) {
  if (shotTools.TOOLS.some((t) => t.name === name)) return shotTools.call(name, args, callBridge);
  if (name === 'zaude_list_tips') {
    const tips = tipsStore.loadTips(tipsFile());
    return { ok: true, count: tips.length, tips };
  }
  if (name === 'zaude_add_tip') {
    // Prefer going through the live bridge so the open UI updates immediately; fall back to direct disk write.
    const viaBridge = await callBridge('POST', '/api/tips', args);
    if (viaBridge && viaBridge.ok) return viaBridge;
    return tipsStore.addTip(tipsFile(), args);
  }
  if (name === 'zaude_get_combat_memory') {
    const memory = combatMemory.loadCombatMemory();
    return { ok: true, memory, promptBlock: combatMemory.formatCombatMemoryForPrompt() };
  }
  if (name === 'zaude_list_combat_presets') {
    const memory = combatMemory.loadCombatMemory();
    return { ok: true, methods: memory.methods, loras: memory.loras };
  }
  if (name === 'zaude_add_combat_move') {
    const res = combatMemory.upsertMove(args);
    return { ok: true, move: res.move };
  }
  if (name === 'zaude_story_questions') {
    let availableRefmods = [];
    try {
      const refDir = path.join(__dirname, '..', 'refmods');
      if (fs.existsSync(refDir)) {
        availableRefmods = fs.readdirSync(refDir).filter((f) => !f.startsWith('.')).sort();
      }
    } catch { /* ignore */ }
    return storyArchitect.getContinuityQuestionnaire({ availableRefmods });
  }
  if (name === 'zaude_validate_story') {
    let storyObj = args && args.story ? args.story : args;
    if (args && args.storyPath) {
      const p = path.isAbsolute(args.storyPath) ? args.storyPath : path.join(ROOT_DIR, args.storyPath);
      if (!fs.existsSync(p)) return { ok: false, error: `Story JSON not found: ${p}` };
      try { storyObj = JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (err) { return { ok: false, error: `Invalid JSON in ${p}: ${err.message}` }; }
    }
    return storyArchitect.validateDetailedStory(storyObj);
  }
  if (name === 'zaude_compile_story') {
    let storyObj = args && args.story ? args.story : args;
    if (args && args.storyPath) {
      const p = path.isAbsolute(args.storyPath) ? args.storyPath : path.join(ROOT_DIR, args.storyPath);
      if (!fs.existsSync(p)) return { ok: false, error: `Story JSON not found: ${p}` };
      try { storyObj = JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (err) { return { ok: false, error: `Invalid JSON in ${p}: ${err.message}` }; }
    }
    const outputPath = args && args.outputPath ? String(args.outputPath) : '';
    const compiled = await storyArchitect.compileStory(storyObj, { outputPath });
    if (!compiled.ok || (args && args.includeFull)) return compiled;
    // Compact default response (avoids 60KB+ MCP output token overflows on long stories)
    const totalDurationSec = (compiled.shots || []).reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
    return {
      ok: true,
      outputPath: compiled.outputPath,
      storyJsonPath: compiled.storyJsonPath,
      ...(compiled.resolutionPlan && { resolutionPlan: compiled.resolutionPlan }),
      shotCount: compiled.shots.length,
      totalDurationSec: Number(totalDurationSec.toFixed(2)),
      validation: compiled.validation,
      shots: compiled.shots.map((s) => ({
        shotNumber: s.shotNumber,
        shotId: s.shotId,
        locationId: s.locationId,
        lightingPreset: s.lightingPreset,
        framing: s.framing,
        durationSec: s.durationSec,
        activeRefmods: (s.activeRefmods || []).map((r) => r.name),
        omittedRefmods: (s.omittedRefmods || []).map((r) => r.name),
      })),
    };
  }
  if (name === 'zaude_launch_app') {
    const existing = await callBridge('GET', '/api/state');
    if (existing && existing.ok !== false) {
      return { ok: true, alreadyRunning: true, message: 'Zaude desktop app is already running and bridge is live.' };
    }
    const electronBin = path.join(ROOT_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron');
    const bin = fs.existsSync(electronBin) ? electronBin : 'npm';
    const spawnArgs = fs.existsSync(electronBin) ? [ROOT_DIR] : ['run', 'desktop'];
    try {
      const child = spawn(bin, spawnArgs, {
        cwd: ROOT_DIR,
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
      });
      child.unref();
    } catch (err) {
      return { ok: false, error: `Could not launch Zaude desktop: ${err.message}` };
    }
    const maxMs = Math.min(20000, Math.max(2000, (Number(args && args.waitSec) || 10) * 1000));
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 600));
      const ping = await callBridge('GET', '/api/state');
      if (ping && ping.ok !== false) {
        return { ok: true, launched: true, message: 'Zaude desktop launched and MCP bridge is ready.' };
      }
    }
    return { ok: false, launched: true, error: 'Launched Zaude desktop, but bridge did not become ready within timeout. Try again in a few seconds.' };
  }
  if (name === 'zaude_queue_story') {
    let res = await callBridge('POST', '/api/story/queue', args || {});
    if (res && res.ok) return res;
    if (args && args.autoLaunch) {
      const launched = await handleToolCall('zaude_launch_app', { waitSec: 12 });
      if (launched && launched.ok) {
        res = await callBridge('POST', '/api/story/queue', args || {});
        if (res && res.ok) return res;
      }
    }
    // Offline fallback ONLY when Zaude desktop bridge is genuinely unreachable (not on live 4xx/5xx errors)
    const errMsg = String((res && res.error) || '');
    const isOffline = !res || /not running|ECONNREFUSED|ECONNRESET|bridge\.json|socket hang up|fetch failed/i.test(errMsg);
    if (isOffline && args && (args.scriptPath || args.markdown)) {
      const pendingFile = path.join(configDir(), 'pending-queue.json');
      try {
        fs.mkdirSync(configDir(), { recursive: true });
        let pending = [];
        try { pending = JSON.parse(fs.readFileSync(pendingFile, 'utf8')); } catch { pending = []; }
        if (!Array.isArray(pending)) pending = [];
        pending.push({ queuedAt: new Date().toISOString(), ...args });
        fs.writeFileSync(pendingFile, JSON.stringify(pending, null, 2), 'utf8');
        return {
          ok: true,
          queuedOffline: true,
          pendingFile,
          message: 'Zaude desktop is not running. Saved story to pending-queue.json — it will auto-queue as soon as Zaude opens (or call zaude_launch_app).',
        };
      } catch { /* fall through */ }
    }
    return res;
  }
  if (name === 'zaude_generate_shot') {
    return callBridge('POST', '/api/ai/generate', args || {});
  }
  if (name === 'zaude_queue_status') {
    return callBridge('GET', '/api/ai/queue');
  }
  if (name === 'zaude_cancel_job') {
    return callBridge('POST', '/api/ai/cancel', args || {});
  }
  if (name === 'zaude_list_refmods') {
    const refDir = path.join(ROOT_DIR, 'refmods');
    if (!fs.existsSync(refDir)) return { ok: true, count: 0, refmods: [] };
    const entries = fs.readdirSync(refDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => {
        const dir = path.join(refDir, d.name);
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { /* ignore */ }
        return {
          slug: d.name,
          name: meta.name || d.name,
          category: meta.category || (/_loc_|location/i.test(d.name) ? 'location' : 'character'),
          folder: meta.folder || '',
          hasVoice: fs.existsSync(path.join(dir, 'voice.wav')),
        };
      });
    return { ok: true, count: entries.length, refmods: entries };
  }
  if (name === 'zaude_list_rules') {
    let rules = shotMemory.loadRules(ROOT_DIR);
    if (args && args.category) {
      const cat = String(args.category).toLowerCase();
      rules = rules.filter((r) => String(r.category || '').toLowerCase() === cat);
    }
    return { ok: true, count: rules.length, rules };
  }
  if (name === 'zaude_add_rule') {
    return { ok: true, rule: shotMemory.upsertRule(ROOT_DIR, args || {}) };
  }
  if (name === 'zaude_list_compositions') {
    return {
      ok: true,
      count: shotComposer.COMPOSITIONS.length,
      compositions: shotComposer.listCompositions(),
      styles: Object.values(shotComposer.STYLE_ANCHORS).map((a) => ({ id: a.id, label: a.label, tags: a.tags })),
    };
  }
  if (name === 'zaude_list_motion_presets') {
    return {
      ok: true,
      presets: motionSpeed.listPresets(),
      speedProfiles: motionSpeed.listSpeedProfiles(),
      defaultFps: motionSpeed.DEFAULT_FPS,
    };
  }
  if (name === 'zaude_build_motion_timing') {
    return motionSpeed.buildMotionTiming(args || {});
  }
  if (name === 'zaude_compose_shot') {
    const composed = shotComposer.composeShot(args || {});
    if (!composed.ok || !(args && args.remember)) return composed;
    const dbFile = process.env.ZAUDE_PROMPT_DB || path.join(configDir(), 'prompt-db.json');
    const saved = shotComposer.rememberTestedPrompt({
      dbFilePath: dbFile,
      rulesFile: path.join(ROOT_DIR, 'memory', 'rules.json'),
      compositionId: composed.compositionId,
      title: (args && args.title) || `Composed Shot — ${composed.compositionName}`,
      originalDraft: composed.originalDraft,
      prompt: composed.prompt,
      notes: (args && args.notes) || 'Composed via Zaude Shot Composer.',
      rating: Number(args && args.rating) || 5,
      tags: composed.tags,
      mode: args && args.mode ? args.mode : 'text-render',
    });
    return { ...composed, remembered: { ok: Boolean(saved.ok), exampleId: saved.example && saved.example.id, ruleId: saved.rule && saved.rule.id } };
  }
  if (name === 'zaude_plan_shot_sequence') {
    return shotComposer.planSequence(args || {});
  }
  if (name === 'zaude_music_recognize') {
    return music.recognize(args.videoPath, resolveMusicPython(), { startSec: args.startSec, durationSec: args.durationSec });
  }
  if (name === 'zaude_music_search') {
    return music.search(args.query);
  }
  if (name === 'zaude_music_check_spotify') {
    return music.checkSpotify(args || {});
  }
  if (name === 'zaude_music_download_and_align') {
    const outDir = args.outputDir || path.join(ROOT_DIR, 'outputs', 'music');
    const dl = await music.download(args.youtubeUrl, outDir);
    if (!dl || !dl.ok) return dl || { ok: false, error: 'Download failed.' };
    const aligned = await music.align(args.videoPath, dl.path, resolveMusicPython(), { startSec: args.startSec, durationSec: args.durationSec });
    return { ok: Boolean(aligned && aligned.ok), downloaded: dl, alignment: aligned };
  }
  if (name === 'zaude_list_room_presets') {
    return { ok: true, presets: roomAcoustics.listRoomPresets() };
  }
  if (name === 'zaude_acoustic_render') {
    return acousticEngine.renderScene({ scene: args.scene, outPath: args.outPath, gainDb: args.gainDb });
  }
  if (name === 'zaude_generate_room_tone') {
    const outPath = args.outPath || path.join(ROOT_DIR, 'outputs', 'audio', `room_${args.preset}_${Date.now()}.wav`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    return roomAcoustics.generateRoomToneBed({ preset: args.preset, durationSec: Number(args.durationSec) || 10, outPath });
  }
  if (name === 'zaude_krea2_generate') {
    const opts = { ...(args || {}) };
    if (!opts.outDir) opts.outDir = path.join(zaudeOutDir(), 'images', 'krea2');
    const res = await krea2.generate(opts).promise;
    if (res && res.ok && Array.isArray(res.files) && res.files.length && args.addToBin !== false && !args.dryRun) {
      const imp = await callBridge('POST', '/api/tool', { tool: 'zaude_import_media', args: { paths: res.files, addToTimeline: Boolean(args.addToTimeline) } });
      res.bin = imp && imp.ok ? imp.summary : `not added to Bin: ${(imp && imp.error) || 'unknown'}`;
    }
    if (res) delete res.log;
    return res;
  }
  if (name === 'zaude_krea2_enhance') {
    return krea2.enhance(args || {});
  }
  if (name === 'zaude_krea2_info') {
    const what = String((args && args.what) || 'models');
    if (what === 'doctor') return krea2.doctor();
    if (what === 'status') return krea2.status();
    if (what === 'history') return krea2.history(args.n || 10);
    return krea2.info();
  }
  if (name === 'zaude_mask_cutout') {
    return maskTool.cutoutSubject({ inputPath: args.inputPath, outputPath: args.outputPath, model: args.model });
  }
  if (name === 'zaude_render_lighting_ref') {
    const outDir = args.outputDir || path.join(ROOT_DIR, 'outputs', 'lighting');
    return lightingRef.renderLightingReference(args.definition, outDir);
  }
  if (name === 'zaude_combat_audit') {
    return combatAgent.auditGeneration({ clipPath: args.clipPath, prompt: args.prompt, recipe: args.recipe || {} });
  }
  if (name === 'zaude_memory_index') {
    return layeredMemory.getMemoryIndex();
  }
  if (name === 'zaude_plan_continuity') {
    try { return { ok: true, ...scenePlan(args) }; }
    catch (error) { return { ok: false, error: error.message }; }
  }
  if (name === 'zaude_h3_research') {
    const { problem } = args;
    const { topics, ...summary } = h3Research;
    if (problem !== undefined && (typeof problem !== 'string' || !Object.hasOwn(topics, problem))) {
      return { ok: false, error: 'Choose P01 through P07 or omit problem for all topics.' };
    }
    return { ok: true, ...summary, topics: problem ? { [problem]: topics[problem] } : topics };
  }
  if (name === 'zaude_knowledge_preflight') {
    return validateKnowledgePreflight(args);
  }
  if (name === 'zaude_knowledge_shadow') {
    const category = String(args.category || '').toLowerCase().trim();
    let legacy;
    if (category === 'combat') {
      // The legacy combat loader seeds files on read failure. Reproduce its
      // result from read-only snapshots instead of invoking that writing path.
      const meta = layeredMemory.MEMORY_CATEGORIES.combat;
      const rules = (shotMemory.loadRules(ROOT_DIR) || []).filter(r => {
        const hay = `${r.category || ''} ${r.pattern || ''} ${r.fix || ''} ${(r.tags || []).join(' ')}`.toLowerCase();
        return r.active !== false && (String(r.category || '').toLowerCase() === category || meta.keywords.some(kw => hay.includes(kw)));
      }).sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0)).slice(0, Math.max(1, Number(args.limit) || 15)).map(r => ({ id: r.id, pattern: r.pattern, fix: r.fix, confidence: r.confidence }));
      const base = combatMemory.defaultCombatMemory();
      let cm;
      try { cm = JSON.parse(fs.readFileSync(combatMemory.COMBAT_MEMORY_FILE, 'utf8')); } catch { cm = {}; }
      const methods = Array.isArray(cm.methods) && cm.methods.length ? cm.methods : base.methods;
      const moves = Array.isArray(cm.moves) ? cm.moves : base.moves;
      legacy = { ok: true, layer: 1, category, label: meta.label, description: meta.description, ruleCount: rules.length, rules,
        methods: methods.map(m => ({ id: m.id, label: m.label, badge: m.badge, steps: m.steps, sampler: `${m.sampler}/${m.scheduler}` })),
        moves: moves.slice(0, 12).map(m => ({ id: m.id, name: m.name, category: m.category, entryState: m.entryState, exitState: m.exitState, hitFeedback: m.hitFeedback })) };
    } else {
      legacy = layeredMemory.getMemoryCategory(args.category, { limit: args.limit });
    }
    const shadow = knowledgeRetrieval.retrieveFiles({ knowledgePath: path.join(ROOT_DIR, 'memory', 'consolidated-knowledge-draft.json'), rulesPath: path.join(ROOT_DIR, 'memory', 'rules.json'), tags: args.tags });
    const unresolvedCount = Array.isArray(shadow.unresolved) ? shadow.unresolved.length : null;
    return { ok: true, legacy, shadow, unresolvedCount, warning: 'Incomplete review draft; never replace the legacy result. Unmapped rules require review; matching IDs do not verify source identity or contents. Full original rules remain in shadow.fallbackRules when readable.' };
  }
  if (name === 'zaude_memory_category') {
    return layeredMemory.getMemoryCategory(args && args.category, { limit: args && args.limit });
  }
  if (name === 'zaude_goal_guide') {
    return layeredMemory.getGoalGuide(args || {});
  }
  if (name === 'zaude_crystallized_memory') {
    return {
      ok: true,
      crystallizedCore: crystallizedMemory.getCrystallizedCore({ appRoot: ROOT_DIR }),
      modifiers: crystallizedMemory.loadModifiers(ROOT_DIR),
      qaCacheCount: crystallizedMemory.loadQaCache(ROOT_DIR).length,
    };
  }
  if (name === 'zaude_modifiers') {
    const action = (args && args.action) || 'list';
    if (action === 'upsert') {
      return crystallizedMemory.upsertModifier(args && args.modifier, { appRoot: ROOT_DIR });
    }
    return { ok: true, modifiers: crystallizedMemory.loadModifiers(ROOT_DIR) };
  }
  if (name === 'zaude_analyze_script') {
    return crystallizedMemory.analyzeScript({
      script: args && args.script,
      targetMinutes: args && args.targetMinutes,
      appRoot: ROOT_DIR,
    });
  }
  if (name === 'zaude_explore_question') {
    return crystallizedMemory.exploreUnansweredQuestion({
      question: args && args.question,
      context: args && args.context,
      dryRun: Boolean(args && args.dryRun),
    });
  }
  if (name === 'zaude_score_320p_preview') {
    return crystallizedMemory.score320pPreview({
      question: args && args.question,
      previewPath: args && args.previewPath,
      expectedCharacters: (args && args.expectedCharacters) || [],
      expectedSpatial3D: (args && args.expectedSpatial3D) || '',
      proposedAnswer: (args && args.proposedAnswer) || '',
      modifiers: (args && args.modifiers) || [],
      tags: (args && args.tags) || [],
      dryRun: Boolean(args && args.dryRun),
      appRoot: ROOT_DIR,
    });
  }
  if (name === 'zaude_cast_voices') {
    const [hl, v] = await Promise.all([castVoice.health(), castVoice.listVoices()]);
    return { ok: hl.ok && v.ok, server: castVoice.baseUrl(), health: hl, cast: v.ok ? v : null, error: hl.ok ? v.error : hl.error };
  }
  if (name === 'zaude_voice_line') {
    return castVoice.voiceLine(args || {});
  }
  if (name === 'zaude_list_latents') {
    const q = args && args.query ? `?query=${encodeURIComponent(String(args.query))}` : '';
    const viaBridge = await callBridge('GET', `/api/latents${q}`);
    if (viaBridge && viaBridge.ok) return viaBridge;
    // Offline fallback: read latent-names.json directly from Zaude config dir
    const query = String((args && args.query) || '').toLowerCase();
    const items = [];
    for (const dir of candidateConfigDirs()) {
      const lf = path.join(dir, 'latent-names.json');
      if (!fs.existsSync(lf)) continue;
      try {
        const map = JSON.parse(fs.readFileSync(lf, 'utf8'));
        for (const [latentPath, label] of Object.entries(map || {})) {
          if (query && !`${label} ${latentPath}`.toLowerCase().includes(query)) continue;
          items.push({ path: latentPath, label: String(label || path.basename(latentPath)), exists: fs.existsSync(latentPath) });
        }
        break;
      } catch { /* ignore */ }
    }
    return { ok: true, offline: true, count: items.length, latents: items.slice(0, 60) };
  }
  if (name === 'zaude_gpu_status') {
    return callBridge('GET', '/api/gpu/status');
  }
  if (name === 'zaude_gpu_control') {
    return callBridge('POST', '/api/gpu/control', args || {});
  }
  if (name === 'zaude_gpu_leases') {
    const action = String((args && args.action) || 'status').toLowerCase();
    const jobId = String((args && args.jobId) || '').trim();
    const mmDir = path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate');
    const pyScript = `
import json, sys, os
sys.path.insert(0, ${JSON.stringify(mmDir)})
import gpu_guard
act = ${JSON.stringify(action)}
jid = ${JSON.stringify(jobId)}
if act == 'status':
    print(json.dumps({"ok": True, "broker": gpu_guard.broker_call("status")}))
elif act == 'release':
    if not jid:
        print(json.dumps({"ok": False, "error": "Provide jobId to release"}))
    else:
        print(json.dumps({"ok": True, "released": jid, "broker": gpu_guard.broker_call("release", job_id=jid)}))
elif act == 'release_stale':
    st = gpu_guard.broker_call("status")
    active = (st.get("active_lease") or st.get("lease") or {}) if isinstance(st, dict) else {}
    cur_id = active.get("job_id") if isinstance(active, dict) else None
    if cur_id and active.get("expired"):
        res = gpu_guard.broker_call("release", job_id=cur_id)
        print(json.dumps({"ok": True, "released": cur_id, "broker": res}))
    else:
        print(json.dumps({"ok": True, "released": None, "broker": st}))
else:
    print(json.dumps({"ok": False, "error": f"Unknown action: {act}"}))
`;
    const r = spawnSync('python3', ['-c', pyScript], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (r.status !== 0) return { ok: false, error: (r.stderr || r.stdout || 'gpu_guard failed').trim().slice(-400) };
    try { return JSON.parse((r.stdout || '').trim().split(/\r?\n/).at(-1)); }
    catch { return { ok: false, error: 'Invalid JSON from gpu_guard' }; }
  }
  if (name === 'zaude_leave_feedback') {
    return agentFeedback.addFeedback(args || {});
  }
  if (name === 'zaude_list_feedback') {
    return agentFeedback.listFeedback(args || {});
  }
  if (name === 'zaude_resolve_feedback') {
    return agentFeedback.resolveFeedback(args.id, { resolution: args.resolution, status: args.status });
  }
  if (name === 'zaude_episode_review') return require('./episode-review.cjs').readReview(args);
  if (name === 'zaude_get_state') {
    return callBridge('GET', '/api/state');
  }
  return callBridge('POST', '/api/tool', { tool: name, args });
}

// Pure JSON-RPC handler (exported for unit tests).
async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;
  if (method === 'notifications/initialized' || id === undefined) return null;

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'zaude-mcp', version: '0.2.0' },
          instructions: [
            'REQUIRED FIRST: call zaude_read_agent_guide, then zaude_acknowledge_agent_guide with its checkpoint answer before any other Zaude tool. Help & Tips -> Agent Start Here contains the optimized workflow for a consistent anime series.',
            'Zaude MCP Server (CLI-first, Crystallized Short-Term Memory, Composable 3D Modifiers, Script Detail Analyzer, Printer-Style GPU Spooler).',
            'For multi-character English dialogue, use zaude_plan_continuity with cast in screen order, then check actual movement, transitions and speaker identity.',
            'For stronger shot composition, call zaude_list_compositions / zaude_compose_shot / zaude_plan_shot_sequence to lock style, one lens, one motivated camera move, foreground-midground-background depth, blocking, lighting and negative rules.',
            'For MiniMax H3 troubleshooting, zaude_h3_research offers dated findings and evaluation checks. These are advisory only.',
            'CRYSTALLIZED CORE: Always load zaude_crystallized_memory({}) or zaude_goal_guide({ goal, characters }) first, and run zaude_analyze_script({ script }) before generating.',
            'HARD RULES: NEVER generate 12 fps (always 24 fps; use 1s 24fps clips + lip-dub for A/B dialogue). Use continue_latent when background stays the same; generate fresh when background changes, then chain latents. Follow 1m QUALITY -> 2-3m ECONOMY -> 1m QUALITY hook cadence. Track characters in 3D space via zaude_modifiers. Answer new questions via zaude_explore_question (Codex/Claude/Antigravity) -> 320p test -> zaude_score_320p_preview (Codex -> Antigravity -> Claude).',
            'GPU WAITLIST & FEEDBACK: Never manage GPU leases manually (use zaude_queue_story / zaude_generate_shot), and call zaude_leave_feedback whenever you hit friction.',
          ].join(' '),
        },
      };
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: process.env.ZAUDE_CIRCLE === '1' ? TOOLS.filter((x) => !/agent_guide$/.test(x.name)) : TOOLS } };
    }
    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      if (!TOOLS.some((t) => t.name === toolName)) {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
      }
      const res = await handleToolCall(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: Array.isArray(res && res.pictures) ? shotTools.content(res) : [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: res && res.ok === false,
        },
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    return { jsonrpc: '2.0', id, error: { code: -32603, message: err.message || String(err) } };
  }
}

function createAgentRpcHandler() {
  const onboarding = createOnboarding();
  let activeSessionId = null;
  return async (msg) => {
    if (msg?.method !== 'tools/call' || msg.id === undefined) return handleRpcMessage(msg);
    const { name, arguments: args } = msg.params || {};
    if (!TOOLS.some((t) => t.name === name)) return handleRpcMessage(msg);
    let result;
    if (name === 'zaude_read_agent_guide') {
      result = onboarding.read();
    } else if (name === 'zaude_acknowledge_agent_guide') {
      result = onboarding.acknowledge(args || {});
      if (result.ok) activeSessionId = result.sessionId;
    } else if (onboarding.allows(activeSessionId)) {
      return handleRpcMessage(msg);
    } else {
      result = required;
    }
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        isError: !result.ok,
      },
    };
  };
}

function startStdioServer() {
  // The Claude circle gets its guide from Zaude itself at the start (electron/knowledge/circle.md); every other agent has to read the guide first.
  const handleAgentRpc = process.env.ZAUDE_CIRCLE === '1' ? handleRpcMessage : createAgentRpcHandler();
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        const reply = await handleAgentRpc(msg);
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      }
    }
  });
}

if (require.main === module) {
  startStdioServer();
}

module.exports = { TOOLS, handleRpcMessage, handleToolCall, createAgentRpcHandler };
