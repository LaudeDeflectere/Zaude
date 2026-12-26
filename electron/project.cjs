// Project folders: scanning a folder for media, and reading and writing the project file (zaude-project.json).
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PROJECT_FILE = 'zaude-project.json';
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];
const AUDIO_EXT = ['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg'];
const MAX_FILES = 2000;
const MAX_DEPTH = 24;
const PROBE_CONCURRENCY = 16;
// Folders that never contain user media and can be huge or permission-locked.
const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);

function kindOf(name) {
  const lower = String(name).toLowerCase();
  if (VIDEO_EXT.some((e) => lower.endsWith(e))) return 'video';
  if (AUDIO_EXT.some((e) => lower.endsWith(e))) return 'audio';
  if (/\.(png|jpe?g|webp)$/i.test(lower)) return 'image';
  return null;
}

// Reads ffprobe's JSON. Returns { duration, hasVideo, hasAudio, width, height }.
function parseProbe(json) {
  const streams = Array.isArray(json && json.streams) ? json.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(json && json.format && json.format.duration);
  const videoDuration = Number(video?.duration);
  const audioDuration = Number(audio?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) / 1000 : null,
    ...(Number.isFinite(videoDuration) && videoDuration > 0 ? { videoDuration } : {}),
    ...(Number.isFinite(audioDuration) && audioDuration > 0 ? { audioDuration } : {}),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    width: video ? Number(video.width) || null : null,
    height: video ? Number(video.height) || null : null,
  };
}

// Runs ffprobe on one file. Resolves to the parsed info, or null when ffprobe is not available.
function probeFile(file) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true });
    } catch {
      return resolve(null);
    }
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code !== 0) return resolve(null);
      try { resolve(parseProbe(JSON.parse(out))); } catch { resolve(null); }
    });
  });
}

// Recursively scrapes a folder and ALL of its subfolders for media files.
// Follows symlinks safely (realpath loop guard), skips hidden/junk folders and caps the total.
// opts.videosOnly limits the result to video files. Returns [{ path, name, kind, relDir, relPath }].
function collectMediaFiles(folder, { videosOnly = false } = {}) {
  const files = [];
  const seenDirs = new Set();
  const walk = (dir, depth, relDir) => {
    if (files.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let real;
    try { real = fs.realpathSync(dir); } catch { return; }
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.length >= MAX_FILES) break;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch { continue; }
      }
      if (isDir) {
        walk(full, depth + 1, relDir ? `${relDir}/${e.name}` : e.name);
      } else if (isFile) {
        const kind = kindOf(e.name);
        if (!kind || (videosOnly && kind !== 'video')) continue;
        files.push({
          path: full,
          name: e.name,
          kind,
          relDir,
          relPath: relDir ? `${relDir}/${e.name}` : e.name,
        });
      }
    }
  };
  walk(folder, 0, '');
  return files;
}

// Convenience scraper: only the video files inside a folder and all its subfolders.
function scrapeVideoFiles(folder) {
  return collectMediaFiles(folder, { videosOnly: true });
}

// Lists media files in a folder (recursively, through every subfolder) and probes each one.
// probe is injectable for tests. Returns { ok, media } or { ok: false, error }.
async function scanFolder(folder, probe = probeFile, opts = {}) {
  let stat;
  try {
    stat = fs.statSync(folder);
  } catch {
    return { ok: false, error: 'The folder does not exist.' };
  }
  if (!stat.isDirectory()) return { ok: false, error: 'That is not a folder.' };

  const files = collectMediaFiles(folder, opts);
  const media = new Array(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      const f = files[i];
      const [info, stats] = await Promise.all([
        probe(f.path), fs.promises.stat(f.path).catch(() => null),
      ]);
      media[i] = {
        ...f,
        sizeBytes: stats?.size ?? null,
        mtimeMs: stats?.mtimeMs ?? null,
        duration: f.kind === 'image' ? 5 : (info ? info.duration : null),
        hasVideo: f.kind === 'image' || (info ? info.hasVideo : f.kind === 'video'),
        hasAudio: f.kind === 'image' ? false : (info ? info.hasAudio : null),
        width: info ? info.width : null,
        height: info ? info.height : null,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, files.length) }, worker));
  media.sort((a, b) => a.name.localeCompare(b.name) || a.relPath.localeCompare(b.relPath));
  return { ok: true, media };
}

// Every text inside a project value, changed by fn (used for file paths at any depth).
function mapStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
}

const isFullPath = (s) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(s) && !s.includes('\n');

// The folder was copied or moved, maybe from Linux to Windows: files that lie inside it are found at their new place.
function relocate(data, folder, exists = fs.existsSync) {
  if (!data || typeof data !== 'object') return data;
  const known = new Map();
  const here = path.resolve(folder);
  const find = (s) => {
    if (!isFullPath(s) || s.startsWith(here + path.sep)) return s;
    const parts = s.split(/[\\/]/);
    for (let i = 1; i < parts.length; i += 1) { // the longest tail that exists in this folder wins
      const there = path.join(here, ...parts.slice(i));
      if (exists(there)) return there;
    }
    return s;
  };
  return mapStrings(data, (s) => { if (!isFullPath(s)) return s; if (!known.has(s)) known.set(s, find(s)); return known.get(s); });
}

// recipes/NAME.json belongs to shots/NAME.mp4: with it the shot can be made again.
function addRecipes(data, folder) {
  const dir = path.join(folder, 'recipes');
  if (!data || !Array.isArray(data.clips) || !fs.existsSync(dir)) return data;
  for (const c of data.clips) {
    if (c.kind !== 'video' || !c.path || c.recipe) continue;
    const file = path.join(dir, `${path.basename(c.path).replace(/\.\w+$/, '')}.json`);
    if (fs.existsSync(file)) c.recipe = file;
  }
  return data;
}

function loadProject(folder) {
  const file = path.join(folder, PROJECT_FILE);
  if (!fs.existsSync(file)) return { ok: true, data: null };
  try {
    return { ok: true, data: addRecipes(relocate(JSON.parse(fs.readFileSync(file, 'utf8')), folder), folder) };
  } catch (e) {
    return { ok: false, error: 'The project file is damaged: ' + e.message };
  }
}

// Writes the project file atomically. Only writes inside folders the user has opened.
function saveProject(folder, data, allowedFolders) {
  const resolved = path.resolve(folder);
  if (!allowedFolders.some((f) => path.resolve(f) === resolved)) {
    return { ok: false, error: 'Open this folder in Zaude before saving to it.' };
  }
  const file = path.join(resolved, PROJECT_FILE);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
    return { ok: true, file };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { mapStrings, isFullPath, relocate, PROJECT_FILE, kindOf, parseProbe, probeFile, collectMediaFiles, scrapeVideoFiles, scanFolder, loadProject, saveProject };
