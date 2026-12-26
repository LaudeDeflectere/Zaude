'use strict';

/**
 * Zaude — Automated Batch RefMod Folder Workflow (Codex CLI / Antigravity handoff).
 *
 * Zaude does NOT generate the character reference images itself. Instead:
 *   1. Scans a user-picked root folder of character subdirectories (each containing
 *      a canonical character sheet image + a description TXT/MD file).
 *   2. Uses Zaude's evolving ruleset (shot-memory rules + production memory lessons)
 *      plus each character's description to write N numbered prompts into `Prompt.txt`
 *      and initialize `generation_manifest.json`, `Generated/`, `Rejected/`, `Review/`.
 *   3. Launches or hands off image generation to an external agent (Codex CLI or Antigravity).
 *   4. After images are generated, optionally attaches a user-picked voice WAV per character
 *      and extracts + registers each RefMod into Zaude's `refmods/` library.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const DESC_EXTS = new Set(['.txt', '.md']);

const POSE_TEMPLATES = [
  '[Neutral Front Full-Body] Standing straight facing forward in clear neutral daylight, relaxed canonical expression, full outfit and footwear clearly visible.',
  '[3/4 Medium Close-Up — Calm] Chest-up 3/4 angle in natural daylight, calm composed expression, crisp facial linework.',
  '[Left Side Profile — Walking] Clean left-side profile medium shot walking naturally, full silhouette and clothing folds clearly readable.',
  '[Right Side Profile — Observing] Clean right-side profile chest-up shot looking toward the distance in clear overcast light.',
  '[Rear 3/4 View — Walking Away] Full-body rear 3/4 view walking away, head turned slightly so hair and silhouette remain unmistakably recognizable.',
  '[Close-Up Face — Subtle Smile] Tight close-up of face in neutral light, understated genuine smile, exact canonical eyes and hair.',
  '[Close-Up Face — Serious / Focused] Tight close-up of face in crisp overcast light, focused determined gaze.',
  '[Close-Up Face — Surprised Reaction] Chest-up reaction shot, eyes widened in sudden surprise.',
  '[Seated at Table] Medium shot seated at a table, leaning slightly forward in natural conversation.',
  '[Speaking / Gesturing] Medium shot mid-explanation with one hand raised naturally.',
  '[Holding / Inspecting Prop] 3/4 medium shot holding or inspecting a character-appropriate object with both hands.',
  '[Crouching / Bending Pose] Full-body crouching or bending pose inspecting something low, face still clearly visible in 3/4 view.',
  '[Dynamic Turn — Over Shoulder] Medium shot mid-turn looking back over one shoulder, natural hair and clothing motion.',
  '[Action / Ready Stance] Full-body balanced action stance, tense focused expression, grounded proportions.',
  '[Rainy / Overcast Cool Lighting] Medium shot under overcast rain, cool desaturated lighting with hard-edged cel shadows.',
  '[Warm Rim / Night Lighting] Chest-up medium shot in warm lantern/firelight with deep cool night shadows — preserving crisp ink outlines.',
  '[Low-Angle Framing] Slight low-angle medium-full shot under dramatic overcast sky, wind moving hair and clothing.',
  '[High-Angle Looking Up] Slight high-angle medium shot tilting head upward, clean foreshortening.',
  '[Quiet / Tired Lean] Medium-full shot leaning back against a wall in late-afternoon light, quiet relaxed fatigue.',
  '[Neutral Studio Reference] Clean full-body 3/4 standing pose against a plain light-grey studio background, even neutral lighting, zero clutter.',
];

function slugify(name) {
  return String(name || 'character')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'character';
}

function listImages(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => !f.startsWith('.') && IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    .sort()
    .map((f) => path.join(dir, f));
}

/**
 * Load Zaude's evolving ruleset from shot-memory + production memory JSONL.
 */
function loadEvolvingRuleset(appRoot) {
  const lines = [];
  try {
    const shotMemory = require('./shot-memory.cjs');
    if (shotMemory && typeof shotMemory.formatRulesForSystemPrompt === 'function') {
      const block = shotMemory.formatRulesForSystemPrompt(appRoot, 25);
      if (block && block.trim()) lines.push(block.trim());
    }
  } catch { /* optional */ }

  const memFile = path.join(appRoot, 'memory', 'ep01_scene01_production_memory.jsonl');
  if (fs.existsSync(memFile)) {
    try {
      const raw = fs.readFileSync(memFile, 'utf8').split('\n').filter((l) => l.trim());
      const recent = raw.slice(-10).map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean);
      const lessons = recent
        .filter((r) => r.generalizability === 'generalizable_production_lesson' || r.category === 'conditioning_architecture')
        .map((r) => `- [${r.category}] ${r.description}`)
        .slice(-6);
      if (lessons.length) {
        lines.push('RECENT PRODUCTION MEMORY LESSONS:\n' + lessons.join('\n'));
      }
    } catch { /* ignore */ }
  }

  lines.push(
    'CORE REFMOD IMAGE DATASET RULES:\n'
    + '- One independent full-frame 16:9 image per numbered item (NO collages, NO split-screens, NO turnaround sheets, NO text/watermarks).\n'
    + '- Preserve canonical facial structure, eye/hair color, age, body proportions, outfit, and exact art style from the attached character sheet.\n'
    + '- Maintain sharp, consistent linework and cel shading even in dark, rainy, or night scenes (do not drift into soft painterly/3D rendering).\n'
    + '- Never add unrequested glasses, extra characters, or outfit redesigns unless explicitly asked in the item prompt.'
  );
  return lines.join('\n\n');
}

/**
 * Discover character subdirectories inside `rootDir`.
 */
function scanBatchFolder(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return { ok: false, error: 'Selected folder does not exist.' };
  }

  const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !['Generated', 'Rejected', 'Review'].includes(d.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const characters = [];
  for (const dirent of entries) {
    const dirPath = path.join(rootDir, dirent.name);
    const topFiles = fs.readdirSync(dirPath).filter((f) => !f.startsWith('.'));
    const topImages = topFiles
      .filter((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase()))
      .sort()
      .map((f) => path.join(dirPath, f));
    // Prefer a file named *sheet* / *ref* / *canonical* as the canonical character sheet
    const sheetImage = topImages.find((p) => /sheet|ref|canon|char/i.test(path.basename(p))) || topImages[0] || null;

    const descCandidates = topFiles
      .filter((f) => DESC_EXTS.has(path.extname(f).toLowerCase()) && !/^prompt\.txt$/i.test(f))
      .sort()
      .map((f) => path.join(dirPath, f));
    const descFile = descCandidates[0] || (fs.existsSync(path.join(dirPath, 'Prompt.txt')) ? path.join(dirPath, 'Prompt.txt') : null);

    const generatedDir = path.join(dirPath, 'Generated');
    const generatedImages = listImages(generatedDir);
    // Also support pre-populated folders (like BulkDownload/Aurelia) where all images sit directly in the folder
    const fallbackImages = generatedImages.length ? generatedImages : (topImages.length > 1 ? topImages : []);

    characters.push({
      name: dirent.name,
      slug: slugify(dirent.name),
      dirPath,
      sheetImage,
      descFile,
      hasPromptTxt: fs.existsSync(path.join(dirPath, 'Prompt.txt')),
      generatedDir,
      generatedCount: fallbackImages.length,
      generatedImages: fallbackImages,
      status: sheetImage ? 'READY' : 'MISSING_SHEET',
    });
  }

  return {
    ok: true,
    rootDir,
    characters,
    totalCharacters: characters.length,
  };
}

/**
 * Build N numbered prompts for a character using its description + Zaude's evolving ruleset.
 */
function buildCharacterPromptText({ charName, descriptionText, rulesetText, count = 20 }) {
  const n = Math.max(1, Math.min(40, Number(count) || 20));
  const shots = [];
  for (let i = 0; i < n; i++) {
    const num = String(i + 1).padStart(2, '0');
    const tmpl = POSE_TEMPLATES[i % POSE_TEMPLATES.length];
    const extra = i >= POSE_TEMPLATES.length ? ` (Variation ${Math.floor(i / POSE_TEMPLATES.length) + 1})` : '';
    shots.push(`${num}. ${tmpl}${extra}`);
  }

  return [
    `# ZAUDE REFMOD IMAGE GENERATION PROMPT — ${charName}`,
    `Requested independent images: ${n}`,
    '',
    '=== CHARACTER DESCRIPTION (AUTHORITATIVE) ===',
    (descriptionText || `Match ${charName} strictly from the attached canonical character sheet.`).trim(),
    '',
    '=== EVOLVING ZAUDE PRODUCTION RULESET ===',
    rulesetText.trim(),
    '',
    `=== ${n} INDEPENDENT IMAGE SPECIFICATIONS (ONE FILE PER ITEM: Generated/01.png .. Generated/${String(n).padStart(2, '0')}.png) ===`,
    ...shots,
    '',
  ].join('\n');
}

/**
 * Prepare Prompt.txt, generation_manifest.json, subdirectories, and agent handoff prompt.
 */
function prepareBatchPrompts({ rootDir, appRoot, imagesPerCharacter = 20, agent = 'codex' }) {
  const scan = scanBatchFolder(rootDir);
  if (!scan.ok) return scan;
  if (!scan.characters.length) {
    return { ok: false, error: 'No character subdirectories found in the selected folder.' };
  }

  const n = Math.max(1, Math.min(40, Number(imagesPerCharacter) || 20));
  const rulesetText = loadEvolvingRuleset(appRoot);
  const prepared = [];

  for (const ch of scan.characters) {
    const genDir = path.join(ch.dirPath, 'Generated');
    const rejDir = path.join(ch.dirPath, 'Rejected');
    const revDir = path.join(ch.dirPath, 'Review');
    fs.mkdirSync(genDir, { recursive: true });
    fs.mkdirSync(rejDir, { recursive: true });
    fs.mkdirSync(revDir, { recursive: true });

    const descText = ch.descFile && fs.existsSync(ch.descFile)
      ? fs.readFileSync(ch.descFile, 'utf8')
      : `Canonical character: ${ch.name}. Match the attached character sheet strictly.`;

    const promptPath = path.join(ch.dirPath, 'Prompt.txt');
    const promptBody = buildCharacterPromptText({
      charName: ch.name,
      descriptionText: descText,
      rulesetText,
      count: n,
    });
    fs.writeFileSync(promptPath, promptBody, 'utf8');

    const manifestPath = path.join(ch.dirPath, 'generation_manifest.json');
    const existingManifest = fs.existsSync(manifestPath)
      ? (() => { try { return JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { return null; } })()
      : null;

    const half = Math.ceil(n / 2);
    const items = [];
    for (let i = 1; i <= n; i++) {
      const num = String(i).padStart(2, '0');
      const outPath = path.join(genDir, `${num}.png`);
      const prevItem = existingManifest && Array.isArray(existingManifest.images)
        ? existingManifest.images.find((x) => x.image_number === num)
        : null;
      const exists = fs.existsSync(outPath);
      items.push({
        character_name: ch.name,
        image_number: num,
        reference_image_path: ch.sheetImage,
        assigned_subagent: i <= half ? 'Subagent_A' : 'Subagent_B',
        output_path: outPath,
        provider: agent,
        attempt_count: prevItem ? prevItem.attempt_count : 0,
        status: exists ? 'ACCEPTED' : (prevItem ? prevItem.status : 'PENDING'),
        qa_verdict: exists ? 'PASS' : (prevItem ? prevItem.qa_verdict : null),
        failures: prevItem ? prevItem.failures : [],
        correction_instructions: prevItem ? prevItem.correction_instructions : '',
      });
    }

    const manifest = {
      character_name: ch.name,
      slug: ch.slug,
      root_dir: ch.dirPath,
      reference_image: ch.sheetImage,
      prompt_file: promptPath,
      requested_count: n,
      agent,
      updated_at: new Date().toISOString(),
      images: items,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    prepared.push({ ...ch, promptPath, manifestPath, requestedCount: n });
  }

  const handoffPrompt = [
    `# ZAUDE — Automated RefMod Batch Image Generation (${agent.toUpperCase()})`,
    '',
    `Root directory: ${rootDir}`,
    `Images per character: ${n}`,
    `Characters discovered (${prepared.length}): ${prepared.map((c) => c.name).join(', ')}`,
    '',
    'Instructions for the image generation agent:',
    `1. For each character folder under "${rootDir}", read its canonical sheet image, Prompt.txt, and generation_manifest.json.`,
    `2. Launch 2 generation subagents per character: Subagent A for 01..${String(Math.ceil(n / 2)).padStart(2, '0')} and Subagent B for ${String(Math.ceil(n / 2) + 1).padStart(2, '0')}..${String(n).padStart(2, '0')}.`,
    '3. Generate ONE independent PNG per numbered prompt into Generated/01.png .. Generated/NN.png conditioned on the original canonical character sheet. Never create collages or overwrite already ACCEPTED files.',
    '4. Inspect each image against the character sheet (move failures to Rejected/ and retry up to 3x with targeted fixes), update generation_manifest.json, save a contact sheet to Review/ContactSheet.jpg, and write BATCH_REPORT.md in the root directory.',
  ].join('\n');

  const handoffPath = path.join(rootDir, agent === 'antigravity' ? 'ANTIGRAVITY_BATCH_JOB.md' : 'CODEX_BATCH_JOB.md');
  fs.writeFileSync(handoffPath, handoffPrompt + '\n', 'utf8');

  return {
    ok: true,
    rootDir,
    agent,
    imagesPerCharacter: n,
    handoffPath,
    handoffPrompt,
    characters: prepared,
  };
}

/**
 * Launch external image-generation agent (Codex CLI or Antigravity handoff).
 */
function launchImageAgent({ rootDir, agent = 'codex', handoffPrompt = '', onEvent = () => {} }) {
  const promptText = handoffPrompt || (() => {
    const p = path.join(rootDir, agent === 'antigravity' ? 'ANTIGRAVITY_BATCH_JOB.md' : 'CODEX_BATCH_JOB.md');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  })();
  if (!promptText) {
    return Promise.resolve({ ok: false, error: 'Prepare prompts first before launching the agent.' });
  }

  if (agent === 'antigravity') {
    const jobPath = path.join(rootDir, 'ANTIGRAVITY_BATCH_JOB.md');
    onEvent({ stage: 'handoff', message: `Prepared Antigravity batch job at ${jobPath}` });
    return Promise.resolve({
      ok: true,
      mode: 'handoff',
      agent: 'antigravity',
      jobPath,
      promptText,
      message: 'Antigravity batch job written & copied to clipboard. Run it in Antigravity, then click "3. Build & Add RefMods".',
    });
  }

  // Codex CLI execution
  return new Promise((resolve) => {
    const logPath = path.join(rootDir, 'codex_batch_agent.log');
    const logStream = fs.createWriteStream(logPath, { flags: 'a' });
    onEvent({ stage: 'running', message: 'Launching Codex CLI batch image generation agent...' });
    const child = spawn('codex', ['exec', '--ephemeral', '--skip-git-repo-check', '-'], {
      cwd: rootDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.write(promptText);
    child.stdin.end();

    child.stdout.on('data', (chunk) => {
      const s = chunk.toString();
      logStream.write(s);
      onEvent({ stage: 'log', message: s.trim().slice(-240) });
    });
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString();
      logStream.write(s);
    });
    child.on('error', (err) => {
      logStream.end();
      resolve({ ok: false, error: `Failed to spawn codex CLI: ${err.message}`, logPath });
    });
    child.on('close', (code) => {
      logStream.end();
      onEvent({ stage: 'done', message: `Codex CLI exited with code ${code}` });
      resolve({ ok: code === 0, exitCode: code, agent: 'codex', logPath });
    });
  });
}

/**
 * Extract and register RefMods for every character with generated images + optional voice.
 */
async function buildRefModsFromBatch({
  rootDir,
  refmodsRoot,
  baseUrl = 'http://127.0.0.1:8189',
  voiceByCharacter = {},
  folder = 'General',
  onEvent = () => {},
}) {
  const refmodsLib = require('./refmods.cjs');
  const scan = scanBatchFolder(rootDir);
  if (!scan.ok) return scan;

  const built = [];
  const skipped = [];
  for (let i = 0; i < scan.characters.length; i++) {
    const ch = scan.characters[i];
    const imgs = ch.generatedImages.length ? ch.generatedImages : (ch.sheetImage ? [ch.sheetImage] : []);
    if (!imgs.length) {
      skipped.push({ name: ch.name, reason: 'No images found in Generated/ or folder.' });
      continue;
    }
    const voicePath = voiceByCharacter[ch.name] || voiceByCharacter[ch.slug] || '';
    onEvent({
      stage: 'building',
      character: ch.name,
      index: i + 1,
      total: scan.characters.length,
      message: `Building RefMod ${i + 1}/${scan.characters.length}: ${ch.name} (${imgs.length} images${voicePath ? ' + voice' : ''})...`,
    });

    const res = await refmodsLib.buildRefModOnComfy({
      refmodsRoot,
      name: `${ch.slug}_batch`,
      displayName: ch.name,
      category: 'Characters',
      conceptType: 'identity',
      imagePaths: imgs.slice(0, 16),
      audioPath: voicePath,
      saveLayout: 'separate_files',
      baseUrl,
      onEvent: (ev) => onEvent({ stage: 'comfy', character: ch.name, ...ev }),
    });
    if (res && res.ok) {
      if (folder && res.entry && res.entry.slug) {
        try { refmodsLib.setRefModFolder(refmodsRoot, { slug: res.entry.slug, folder }); } catch { /* ignore */ }
      }
      built.push({ name: ch.name, slug: res.entry && res.entry.slug, imageCount: imgs.length, hasVoice: Boolean(voicePath) });
    } else {
      skipped.push({ name: ch.name, reason: (res && res.error) || 'Extraction failed' });
    }
  }

  return { ok: built.length > 0, built, skipped };
}

module.exports = {
  loadEvolvingRuleset,
  scanBatchFolder,
  buildCharacterPromptText,
  prepareBatchPrompts,
  launchImageAgent,
  buildRefModsFromBatch,
};
