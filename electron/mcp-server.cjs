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

const bridgeFile = () => process.env.ZAUDE_BRIDGE_FILE || path.join(configDir(), 'bridge.json');
const tipsFile = () => process.env.ZAUDE_TIPS_FILE || path.join(configDir(), 'ai-tips.json');

const TOOLS = [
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
  // ---------- Layered Compact Memory & Printer-Style GPU Spooler ----------
  {
    name: 'zaude_memory_index',
    description: '[Layer 0 — Compact ~300 tokens] Start here! Overview of what Zaude can make, 5 golden rules, and available memory categories (combat, romance, intimacy, camera, lighting, dialogue, continuity, audio, refmods) without context overload.',
    inputSchema: { type: 'object', properties: {} },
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
    description: '[Layer 2 — Goal-Guided Plan] Pass the user goal and character names to get the shortest, lowest-context step-by-step recipe of exact Zaude tools and memory categories to use.',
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

function callBridge(method, urlPath, bodyObj = null) {
  const bridge = readBridge();
  if (!bridge) {
    return Promise.resolve({ ok: false, error: 'Zaude desktop app is not running (no active bridge). Launch Zaude first.' });
  }
  return new Promise((resolve) => {
    const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: bridge.port,
      path: urlPath,
      method,
      headers: {
        'X-Zaude-Token': bridge.token,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
      timeout: 15000,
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

async function handleToolCall(name, args = {}) {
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
    const compiled = storyArchitect.compileDetailedStory(storyObj, { outputPath });
    if (!compiled.ok || (args && args.includeFull)) return compiled;
    // Compact default response (avoids 60KB+ MCP output token overflows on long stories)
    const totalDurationSec = (compiled.shots || []).reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
    return {
      ok: true,
      outputPath: compiled.outputPath,
      storyJsonPath: compiled.storyJsonPath,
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
  if (name === 'zaude_generate_room_tone') {
    const outPath = args.outPath || path.join(ROOT_DIR, 'outputs', 'audio', `room_${args.preset}_${Date.now()}.wav`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    return roomAcoustics.generateRoomToneBed({ preset: args.preset, durationSec: Number(args.durationSec) || 10, outPath });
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
  if (name === 'zaude_memory_category') {
    return layeredMemory.getMemoryCategory(args && args.category, { limit: args && args.limit });
  }
  if (name === 'zaude_goal_guide') {
    return layeredMemory.getGoalGuide(args || {});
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
            'Zaude MCP Server (CLI-first, Layered Memory, Printer-Style GPU Spooler).',
            'LOWEST-CONTEXT WORKFLOW: Start by calling zaude_goal_guide({ goal, characters }) or zaude_memory_index({}) — then load ONLY the 1-2 relevant categories via zaude_memory_category({ category }) (combat, romance, intimacy, camera, lighting, dialogue, continuity, audio, refmods) instead of reading all rules.',
            'GPU WAITLIST: Never manage GPU leases manually. Submit stories/shots via zaude_queue_story or zaude_generate_shot — Zaude GPU Spooler automatically waitlists jobs, takes over after 10 min of GPU idle, pauses/resumes if the user claims the GPU, and chains latents between shots.',
            'MEMORY & FEEDBACK: Save new filmmaking findings via zaude_add_rule, and whenever you hit friction or wish Zaude had a tool/feature, ALWAYS call zaude_leave_feedback before finishing.',
          ].join(' '),
        },
      };
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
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
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: res && res.ok === false,
        },
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    return { jsonrpc: '2.0', id, error: { code: -32603, message: err.message || String(err) } };
  }
}

function startStdioServer() {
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
        const reply = await handleRpcMessage(msg);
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

module.exports = { TOOLS, handleRpcMessage, handleToolCall };
