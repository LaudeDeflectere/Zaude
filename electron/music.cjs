// Music import/recognition for the desktop editor. All commands use argv, never a shell.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const project = require('./project.cjs');

function youtubeUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) return null;
    if (host === 'youtu.be') return /^[\w-]{11}$/.test(url.pathname.slice(1)) ? url.href : null;
    if (url.pathname !== '/watch' && !url.pathname.startsWith('/shorts/')) return null;
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.split('/')[2];
    return /^[\w-]{11}$/.test(id || '') ? `https://www.youtube.com/watch?v=${id}` : null;
  } catch { return null; }
}

function spotifyTrackUrl(raw) {
  const text = String(raw || '').trim();
  const uriMatch = text.match(/^spotify:track:([A-Za-z0-9]{22})$/);
  if (uriMatch) return { id: uriMatch[1], url: `https://open.spotify.com/track/${uriMatch[1]}` };
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'open.spotify.com') return null;
    const m = url.pathname.match(/^\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})(?:\/|$)/);
    if (!m) return null;
    return { id: m[1], url: `https://open.spotify.com/track/${m[1]}` };
  } catch { return null; }
}

function isAllowedMusicExternalUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'open.spotify.com' || host === 'www.shazam.com' || host === 'shazam.com';
  } catch { return false; }
}

let cachedSpotifyToken = { token: null, expiresAt: 0 };

async function getSpotifyToken(clientId, clientSecret, fetchImpl) {
  if (!clientId || !clientSecret) return null;
  if (cachedSpotifyToken.token && Date.now() < cachedSpotifyToken.expiresAt - 30_000) {
    return cachedSpotifyToken.token;
  }
  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetchImpl('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.access_token) return null;
  cachedSpotifyToken = {
    token: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return cachedSpotifyToken.token;
}

function mapSpotifyTrack(t) {
  if (!t || !t.name) return null;
  const artists = Array.isArray(t.artists) ? t.artists.map((a) => a?.name).filter(Boolean).join(', ') : '';
  const images = t.album?.images || [];
  return {
    id: String(t.id || ''),
    title: String(t.name || ''),
    artist: artists,
    album: String(t.album?.name || ''),
    releaseDate: String(t.album?.release_date || ''),
    durationSec: t.duration_ms ? Math.round(Number(t.duration_ms) / 1000) : null,
    isrc: String(t.external_ids?.isrc || ''),
    coverArt: String(images[0]?.url || ''),
    spotifyUrl: String(t.external_urls?.spotify || (t.id ? `https://open.spotify.com/track/${t.id}` : '')),
    previewUrl: String(t.preview_url || ''),
  };
}

/**
 * Look up official track metadata on Spotify (read-only metadata & link; never downloads DRM streams).
 */
async function checkSpotify({ query = '', url = '', isrc = '', clientId, clientSecret, fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const cid = clientId ?? process.env.SPOTIFY_CLIENT_ID ?? '';
  const csec = clientSecret ?? process.env.SPOTIFY_CLIENT_SECRET ?? '';
  const spTrack = spotifyTrackUrl(url || query);

  if (typeof doFetch === 'function' && cid && csec) {
    try {
      const token = await getSpotifyToken(cid, csec, doFetch);
      if (token) {
        if (spTrack) {
          const res = await doFetch(`https://api.spotify.com/v1/tracks/${spTrack.id}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const track = mapSpotifyTrack(await res.json());
            if (track) return { ok: true, source: 'spotify-api', track, tracks: [track], spotifyUrl: track.spotifyUrl };
          }
        }
        const searchQ = isrc ? `isrc:${String(isrc).trim()}` : String(query || '').trim().slice(0, 120);
        if (searchQ.length >= 2) {
          const res = await doFetch(`https://api.spotify.com/v1/search?type=track&limit=5&q=${encodeURIComponent(searchQ)}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            const tracks = (data?.tracks?.items || []).map(mapSpotifyTrack).filter(Boolean);
            if (tracks.length) {
              return { ok: true, source: 'spotify-api', track: tracks[0], tracks, spotifyUrl: tracks[0].spotifyUrl };
            }
          }
        }
      }
    } catch {
      // Fall through to public oEmbed / search link fallback
    }
  }

  // Zero-key official Spotify oEmbed lookup when a Spotify track URL is supplied
  if (spTrack && typeof doFetch === 'function') {
    try {
      const res = await doFetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(spTrack.url)}`);
      if (res.ok) {
        const data = await res.json();
        const title = String(data?.title || '').trim();
        const track = {
          id: spTrack.id,
          title,
          artist: '',
          album: '',
          releaseDate: '',
          durationSec: null,
          isrc: '',
          coverArt: String(data?.thumbnail_url || ''),
          spotifyUrl: spTrack.url,
          previewUrl: '',
        };
        return { ok: true, source: 'spotify-oembed', track, tracks: [track], spotifyUrl: spTrack.url };
      }
    } catch {
      // Fall through
    }
    return {
      ok: true,
      source: 'spotify-link',
      track: { id: spTrack.id, title: '', artist: '', spotifyUrl: spTrack.url },
      tracks: [],
      spotifyUrl: spTrack.url,
    };
  }

  const cleanQ = String(query || '').trim().slice(0, 120);
  if (cleanQ.length < 2) return { ok: false, error: 'Provide a song title/artist or a Spotify track link to check Spotify.' };
  const searchUrl = `https://open.spotify.com/search/${encodeURIComponent(cleanQ)}`;
  return {
    ok: true,
    source: 'spotify-link',
    track: null,
    tracks: [],
    spotifyUrl: searchUrl,
    note: 'Open in Spotify directly, or set SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET for full in-app Spotify catalog metadata.',
  };
}

function run(bin, args, { timeout = 120000, maxOutput = 2_000_000 } = {}) {
  return new Promise((resolve) => {
    let child, stdout = '', stderr = '', settled = false;
    const finish = (result) => { if (!settled) { settled = true; resolve(result); } };
    try { child = spawn(bin, args, { windowsHide: true }); }
    catch (e) { return finish({ ok: false, error: `${bin}: ${e.message}` }); }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ ok: false, error: `${bin} timed out.` }); }, timeout);
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > maxOutput) child.kill('SIGKILL'); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-6000); });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: `${bin}: ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code === 0 && stdout.length <= maxOutput
        ? { ok: true, stdout, stderr }
        : { ok: false, error: (stderr || `${bin} exited ${code}`).trim().slice(-800) });
    });
  });
}

async function download(url, outputDir) {
  if (spotifyTrackUrl(url)) {
    return {
      ok: false,
      error: 'Spotify tracks are DRM-protected and cannot be downloaded directly. Use "Check Spotify" to look up the song, then sync from YouTube/YouTube Music or import your own local audio file.',
    };
  }
  const safeUrl = youtubeUrl(url);
  if (!safeUrl) return { ok: false, error: 'Paste a single YouTube or YouTube Music video link.' };
  fs.mkdirSync(outputDir, { recursive: true });
  const result = await run('yt-dlp', [
    '--ignore-config', '--no-playlist', '--no-progress', '--restrict-filenames',
    '--max-filesize', '100M', '--match-filter', 'duration <= 600',
    '-f', 'bestaudio', '-x', '--audio-format', 'wav',
    '-o', path.join(outputDir, '%(title).100s-%(id)s.%(ext)s'),
    '--print', 'after_move:filepath', safeUrl,
  ], { timeout: 600000 });
  if (!result.ok) return result;
  const filePath = result.stdout.trim().split(/\r?\n/).at(-1);
  if (!filePath || !fs.existsSync(filePath) || path.extname(filePath).toLowerCase() !== '.wav') {
    return { ok: false, error: 'yt-dlp did not produce a WAV file.' };
  }
  const info = await project.probeFile(filePath);
  return { ok: true, path: filePath, name: path.basename(filePath), dur: info?.duration || 0 };
}

async function search(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 3) return { ok: false, error: 'A song title and artist are needed.' };
  const result = await run('yt-dlp', [
    '--ignore-config', '--no-playlist', '--flat-playlist', '--dump-single-json',
    `ytsearch5:${q}`,
  ], { timeout: 90000 });
  if (!result.ok) return result;
  try {
    const entries = JSON.parse(result.stdout).entries || [];
    return { ok: true, results: entries.filter((e) => /^[\w-]{11}$/.test(e.id || '')).map((e) => ({
      title: String(e.title || ''), channel: String(e.channel || e.uploader || ''),
      url: `https://www.youtube.com/watch?v=${e.id}`, duration: Number(e.duration) || null,
    })) };
  } catch { return { ok: false, error: 'Could not read the YouTube search results.' }; }
}

async function recognize(videoPath, python, opts = {}) {
  if (!fs.existsSync(videoPath)) return { ok: false, error: 'Video file is missing.' };
  const args = [scriptPath('music-recognize.py'), videoPath];
  const hasStart = Number.isFinite(Number(opts?.startSec)) && Number(opts.startSec) > 0;
  const hasDur = Number.isFinite(Number(opts?.durationSec)) && Number(opts.durationSec) > 0;
  const hasFocus = opts?.focusSec != null && Number.isFinite(Number(opts.focusSec)) && Number(opts.focusSec) >= 0;
  if (hasStart || hasDur || hasFocus) {
    args.push(hasStart ? String(Number(opts.startSec)) : '0');
    if (hasDur || hasFocus) {
      args.push(hasDur ? String(Number(opts.durationSec)) : '');
      if (hasFocus) args.push(String(Number(opts.focusSec)));
    }
  }
  const result = await run(python, args, { timeout: 90000 });
  if (!result.ok) return result;
  try { return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)); }
  catch { return { ok: false, error: 'Music recognition returned an invalid answer.' }; }
}

async function align(videoPath, audioPath, python, opts = {}) {
  if (!fs.existsSync(videoPath) || !fs.existsSync(audioPath)) return { ok: false, error: 'Video or music file is missing.' };
  const args = [scriptPath('music-align.py'), videoPath, audioPath];
  const hasStart = Number.isFinite(Number(opts?.startSec)) && Number(opts.startSec) > 0;
  const hasDur = Number.isFinite(Number(opts?.durationSec)) && Number(opts.durationSec) > 0;
  const hasSample = opts?.sampleSec != null && Number.isFinite(Number(opts.sampleSec)) && Number(opts.sampleSec) >= 0;
  if (hasStart || hasDur || hasSample) {
    args.push(hasStart ? String(Number(opts.startSec)) : '0');
    if (hasDur || hasSample) {
      args.push(hasDur ? String(Number(opts.durationSec)) : '');
      if (hasSample) args.push(String(Number(opts.sampleSec)));
    }
  }
  const result = await run(python, args, { timeout: 120000 });
  if (!result.ok) return result;
  try { return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)); }
  catch { return { ok: false, error: 'Music alignment returned an invalid answer.' }; }
}

function scriptPath(name) {
  const file = path.join(__dirname, name);
  return file.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1');
}

function resetSpotifyTokenCache() {
  cachedSpotifyToken = { token: null, expiresAt: 0 };
}

module.exports = {
  youtubeUrl,
  spotifyTrackUrl,
  isAllowedMusicExternalUrl,
  checkSpotify,
  resetSpotifyTokenCache,
  run,
  download,
  search,
  recognize,
  align,
  scriptPath,
};
