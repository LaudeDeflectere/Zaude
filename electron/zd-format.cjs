// Self-contained .zd project archive format for Zaude (similar to a .dwg bundle).
// Bundles the project JSON (timeline, clips, filters, HSL, transitions, bin metadata)
// AND all referenced video/audio files into a single portable .zd file using streaming I/O
// so saving/opening multi-gigabyte projects uses minimal RAM.
//
// Binary layout:
//   [0..7]   Magic: "ZAUDEZD1" (8 bytes ASCII)
//   [8..15]  Manifest byte length (BigUInt64LE)
//   [16..]   UTF-8 JSON manifest: { version: 1, project, assets: [{ id, name, size, offset }] }
//   [..]     Concatenated raw asset bytes in exact manifest order
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { mapStrings, isFullPath } = require('./project.cjs');

const MAGIC = Buffer.from('ZAUDEZD1', 'ascii');
const HEADER_LEN = 16;

function streamCopyRange(srcPath, start, end, outStream) {
  return new Promise((resolve, reject) => {
    const opts = end !== null ? { start, end, highWaterMark: 64 * 1024 } : { highWaterMark: 64 * 1024 };
    const rs = fs.createReadStream(srcPath, opts);
    rs.on('error', reject);
    rs.on('end', resolve);
    rs.pipe(outStream, { end: false });
  });
}

function sanitizeAssetName(name, fallback) {
  const base = path.basename(String(name || fallback || 'media.bin')).replace(/[^A-Za-z0-9._ -]/g, '_');
  return base || 'media.bin';
}

// Media players and the media server pick the decoder from the file extension, so an asset must
// keep one. Older archives named assets after the clip label ("E1 shot 01"); recover the
// extension from the file's magic bytes when the stored name has none.
const KNOWN_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|wav|mp3|m4a|aac|flac|ogg|oga|opus|png|jpe?g|webp|gif)$/i;
function sniffExtension(head) {
  if (!head || head.length < 12) return '';
  const s = (a, b) => head.toString('latin1', a, b);
  if (s(4, 8) === 'ftyp') return /qt {2}/.test(s(8, 12)) ? '.mov' : (/M4A /.test(s(8, 12)) ? '.m4a' : '.mp4');
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE') return '.wav';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'AVI ') return '.avi';
  if (s(0, 4) === 'fLaC') return '.flac';
  if (s(0, 4) === 'OggS') return '.ogg';
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return '.webm';
  if (s(0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return '.mp3';
  if (head[0] === 0x89 && s(1, 4) === 'PNG') return '.png';
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return '.webp';
  return '';
}

function readHead(filePath, start, len = 16) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, start);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

// Collects all unique existing media files referenced by clips and bin media,
// and returns { assets, pathToAssetId }.
function collectAssets(clips, media, cast = []) {
  const pathToAssetId = new Map();
  const assets = [];
  let idx = 0;

  const register = (filePath, name) => {
    if (!filePath || typeof filePath !== 'string') return;
    const resolved = path.resolve(filePath);
    if (pathToAssetId.has(resolved)) return;
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const id = `m${idx++}`;
    pathToAssetId.set(resolved, id);
    // Name the asset after the real file (keeps its extension); clip labels are display text.
    const label = name && KNOWN_EXT.test(String(name)) ? name : path.basename(resolved);
    assets.push({
      id,
      name: sanitizeAssetName(label, `${id}.bin`),
      sourcePath: resolved,
      size: stat.size,
    });
  };

  for (const c of Array.isArray(clips) ? clips : []) {
    if (c && c.path) register(c.path, c.name);
  }
  for (const m of Array.isArray(media) ? media : []) {
    if (m && m.path) register(m.path, m.name);
  }
  // recordings of the lines, their character voices, the picture before an improvement, the characters themselves
  mapStrings([clips, cast], (s) => { if (isFullPath(s) && KNOWN_EXT.test(s)) register(s); return s; });
  return { assets, pathToAssetId };
}

// The recipes of the shots (how to make them again) with the pictures and voices they use.
const RECIPE = /[\\/]recipes[\\/][^\\/]+\.json$/;
function collectRecipes(clips) {
  const recipes = new Map();
  mapStrings(clips, (s) => {
    if (!isFullPath(s) || !RECIPE.test(s) || recipes.has(s)) return s;
    try {
      const recipe = JSON.parse(fs.readFileSync(s, 'utf8'));
      recipes.set(s, { ...recipe, inputs: Object.fromEntries(Object.entries(recipe.inputs || {}).map(([k, f]) => [k, path.resolve(path.dirname(s), f)])) });
    } catch { /* without a recipe the shot is still a shot */ }
    return s;
  });
  return recipes;
}

// Writes a self-contained .zd archive atomically via streaming.
async function writeZdFile(outPath, projectData, onProgress = null) {
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const clips = Array.isArray(projectData.clips) ? projectData.clips : [];
  const media = Array.isArray(projectData.media) ? projectData.media : [];
  const recipes = collectRecipes(clips);
  const { assets, pathToAssetId } = collectAssets(clips, media, [projectData.cast || [], [...recipes.values()].map((x) => x.inputs)]);

  const mapPath = (p) => {
    if (!p || typeof p !== 'string' || !isFullPath(p)) return p;
    if (recipes.has(p)) return `zd-recipe://${path.basename(p)}`;
    const id = pathToAssetId.get(path.resolve(p));
    return id ? `zd://${id}` : p;
  };

  let offset = 0;
  const manifestAssets = assets.map((a) => {
    const entry = { id: a.id, name: a.name, size: a.size, offset };
    offset += a.size;
    return entry;
  });

  const manifest = {
    version: 1,
    savedAt: new Date().toISOString(),
    project: {
      name: projectData.name || path.basename(resolvedOut, '.zd') || 'Untitled',
      format: projectData.format || 'MP4',
      resolution: projectData.resolution || '1920 × 1080',
      clips: mapStrings(clips, mapPath),
      media: media.map((m) => (m && m.path ? { ...m, path: mapPath(m.path) } : { ...m })),
      ...(projectData.set3d ? { set3d: projectData.set3d } : {}),
      ...(projectData.cast ? { cast: mapStrings(projectData.cast, mapPath) } : {}),
      ...(projectData.projectRefmods ? { refmods: projectData.projectRefmods } : {}),
      ...(projectData.circle ? { circle: projectData.circle } : {}),
      ...(Array.isArray(projectData.tracks) ? { tracks: projectData.tracks } : {}),
      ...(projectData.beats ? { beats: projectData.beats } : {}),
      ...(projectData.notes ? { notes: projectData.notes } : {}),
    },
    ...(recipes.size ? { recipes: Object.fromEntries([...recipes].map(([file, x]) => [path.basename(file), { ...x, inputs: mapStrings(x.inputs, mapPath) }])) } : {}),
    assets: manifestAssets,
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
  const header = Buffer.alloc(HEADER_LEN);
  MAGIC.copy(header, 0);
  header.writeBigUInt64LE(BigInt(manifestBuf.length), 8);

  const tmpPath = `${resolvedOut}.${process.pid}.tmp`;
  const ws = fs.createWriteStream(tmpPath, { highWaterMark: 64 * 1024 });

  try {
    await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.write(header);
      ws.write(manifestBuf, (err) => (err ? reject(err) : resolve()));
    });

    let written = 0;
    for (const [i, a] of assets.entries()) {
      if (a.size > 0) {
        await streamCopyRange(a.sourcePath, 0, a.size - 1, ws);
      }
      written += a.size;
      if (onProgress) onProgress({ phase: 'save', done: i + 1, total: assets.length, bytes: written, totalBytes: offset });
    }

    await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.end(resolve);
    });

    fs.renameSync(tmpPath, resolvedOut);
    return {
      ok: true,
      filePath: resolvedOut,
      assetCount: assets.length,
      totalBytes: HEADER_LEN + manifestBuf.length + offset,
    };
  } catch (err) {
    ws.destroy();
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    return { ok: false, error: err.message || String(err) };
  }
}

// Reads only the header + JSON manifest of a .zd file.
function readZdManifest(zdPath) {
  const fd = fs.openSync(zdPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < HEADER_LEN) throw new Error('File is too small to be a valid .zd project.');
    const header = Buffer.alloc(HEADER_LEN);
    fs.readSync(fd, header, 0, HEADER_LEN, 0);
    if (!header.subarray(0, 8).equals(MAGIC)) {
      throw new Error('Not a valid Zaude (.zd) project file.');
    }
    const manifestLen = Number(header.readBigUInt64LE(8));
    if (!Number.isFinite(manifestLen) || manifestLen <= 0 || HEADER_LEN + manifestLen > stat.size) {
      throw new Error('The .zd project header is corrupted.');
    }
    const manifestBuf = Buffer.alloc(manifestLen);
    fs.readSync(fd, manifestBuf, 0, manifestLen, HEADER_LEN);
    const manifest = JSON.parse(manifestBuf.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || !manifest.project || !Array.isArray(manifest.assets)) {
      throw new Error('The .zd project manifest is invalid.');
    }
    return { manifest, payloadStart: HEADER_LEN + manifestLen, fileSize: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

// Everything done in an opened .zd is also kept in its unpacked folder. When the .zd is opened again unchanged,
// the work goes on there, so a recording is not lost when nobody pressed "Save .zd".
const SESSION = 'zd-session.json';
function markSession(dir, zdPath) {
  const stat = fs.statSync(zdPath);
  fs.writeFileSync(path.join(dir, SESSION), JSON.stringify({ zd: path.resolve(zdPath), mtimeMs: stat.mtimeMs, size: stat.size }));
}
function findSession(root, zdPath) {
  let names = []; try { names = fs.readdirSync(root); } catch { return null; }
  const stat = fs.statSync(zdPath);
  for (const name of names) {
    const dir = path.join(path.resolve(root), name);
    try {
      const mark = JSON.parse(fs.readFileSync(path.join(dir, SESSION), 'utf8'));
      if (mark.zd !== zdPath || mark.mtimeMs !== stat.mtimeMs || mark.size !== stat.size) continue;
      const { refmods, ...project } = JSON.parse(fs.readFileSync(path.join(dir, 'zaude-project.json'), 'utf8'));
      const files = []; mapStrings(project.clips, (s) => { if (isFullPath(s) && s.startsWith(dir + path.sep)) files.push(s); return s; });
      if (Array.isArray(project.clips) && files.every((f) => fs.existsSync(f))) return { dir, project: { ...project, media: project.media || [], ...(refmods ? { refmods } : {}) } };
    } catch { /* not this one */ }
  }
  return null;
}

// Opens a .zd archive, streams embedded media files into extractRoot/<sessionHash>/,
// and returns the hydrated project + media with real local file paths.
async function readZdFile(zdPath, extractRoot, onProgress = null) {
  try {
    const resolvedZd = path.resolve(zdPath);
    const { manifest, payloadStart, fileSize } = readZdManifest(resolvedZd);
    const before = findSession(extractRoot, resolvedZd);
    if (before) return { ok: true, filePath: resolvedZd, sessionDir: before.dir, project: before.project, assetCount: manifest.assets.length, continued: true };
    const stat = fs.statSync(resolvedZd);
    const hash = crypto.createHash('sha1').update(`${resolvedZd}|${stat.mtimeMs}|${stat.size}`).digest('hex').slice(0, 12);
    const sessionDir = path.join(path.resolve(extractRoot), `zd-${hash}`);
    fs.mkdirSync(sessionDir, { recursive: true });

    const idToPath = new Map();
    const totalBytes = manifest.assets.reduce((s, a) => s + Math.max(0, a.size), 0);
    let doneBytes = 0;
    let lastReport = 0;
    for (const [i, a] of manifest.assets.entries()) {
      const start = payloadStart + a.offset;
      const end = start + a.size - 1;
      if (a.size < 0 || start + a.size > fileSize) {
        throw new Error(`Embedded media "${a.name}" is truncated or corrupted.`);
      }
      let safeName = `${a.id}-${sanitizeAssetName(a.name, `${a.id}.bin`)}`;
      if (!KNOWN_EXT.test(safeName) && a.size > 0) safeName += sniffExtension(readHead(resolvedZd, start));
      const destPath = path.join(sessionDir, safeName);
      // Reuse already-extracted file if exact size matches
      let needsExtract = true;
      try {
        if (fs.statSync(destPath).size === a.size) needsExtract = false;
      } catch { /* not extracted yet */ }

      if (needsExtract) {
        if (a.size === 0) {
          fs.writeFileSync(destPath, Buffer.alloc(0));
        } else {
          const ws = fs.createWriteStream(destPath, { highWaterMark: 64 * 1024 });
          await streamCopyRange(resolvedZd, start, end, ws);
          await new Promise((resolve, reject) => {
            ws.once('error', reject);
            ws.end(resolve);
          });
        }
      }
      idToPath.set(`zd://${a.id}`, destPath);
      doneBytes += Math.max(0, a.size);
      const now = Date.now();
      if (onProgress && (now - lastReport > 100 || i === manifest.assets.length - 1)) {
        lastReport = now;
        onProgress({ phase: 'open', done: i + 1, total: manifest.assets.length, bytes: doneBytes, totalBytes });
      }
    }

    const unmapPath = (p) => (typeof p === 'string' && idToPath.has(p) ? idToPath.get(p) : p);
    for (const [name, recipe] of Object.entries(manifest.recipes || {})) {
      const file = path.join(sessionDir, 'recipes', sanitizeAssetName(name, 'recipe.json')); fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ ...recipe, inputs: mapStrings(recipe.inputs || {}, unmapPath) }));
      idToPath.set(`zd-recipe://${name}`, file);
    }
    const proj = manifest.project;
    if (proj.notes && !fs.existsSync(path.join(sessionDir, 'zaude-notes.md'))) fs.writeFileSync(path.join(sessionDir, 'zaude-notes.md'), proj.notes);
    markSession(sessionDir, resolvedZd);
    const clips = mapStrings(Array.isArray(proj.clips) ? proj.clips : [], unmapPath);
    const media = (Array.isArray(proj.media) ? proj.media : []).map((m) => (m && m.path ? { ...m, path: unmapPath(m.path) } : { ...m }));

    return {
      ok: true,
      filePath: resolvedZd,
      sessionDir,
      project: {
        name: proj.name || path.basename(resolvedZd, '.zd'),
        format: proj.format || 'MP4',
        resolution: proj.resolution || '1920 × 1080',
        clips,
        media,
        ...(proj.set3d ? { set3d: proj.set3d } : {}),
        ...(proj.cast ? { cast: mapStrings(proj.cast, unmapPath) } : {}),
        ...(proj.refmods ? { refmods: proj.refmods } : {}),
        ...(proj.circle ? { circle: proj.circle } : {}),
        ...(proj.tracks ? { tracks: proj.tracks } : {}),
        ...(proj.beats ? { beats: proj.beats } : {}),
      },
      assetCount: manifest.assets.length,
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

module.exports = { markSession, MAGIC, writeZdFile, readZdManifest, readZdFile };
