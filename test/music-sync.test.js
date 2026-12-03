import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const music = require('../electron/music.cjs');

test('spotifyTrackUrl parses track links and URIs and rejects invalid inputs', () => {
  assert.deepEqual(
    music.spotifyTrackUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc123'),
    { id: '4cOdK2wGLETKBW3PvgPWqT', url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' },
  );
  assert.deepEqual(
    music.spotifyTrackUrl('https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT'),
    { id: '4cOdK2wGLETKBW3PvgPWqT', url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' },
  );
  assert.deepEqual(
    music.spotifyTrackUrl('spotify:track:4cOdK2wGLETKBW3PvgPWqT'),
    { id: '4cOdK2wGLETKBW3PvgPWqT', url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' },
  );
  assert.equal(music.spotifyTrackUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'), null);
  assert.equal(music.spotifyTrackUrl('https://evil.example.com/track/4cOdK2wGLETKBW3PvgPWqT'), null);
});

test('isAllowedMusicExternalUrl only permits HTTPS Spotify and Shazam links', () => {
  assert.equal(music.isAllowedMusicExternalUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'), true);
  assert.equal(music.isAllowedMusicExternalUrl('https://www.shazam.com/track/12345'), true);
  assert.equal(music.isAllowedMusicExternalUrl('http://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'), false);
  assert.equal(music.isAllowedMusicExternalUrl('https://example.com/music'), false);
  assert.equal(music.isAllowedMusicExternalUrl('javascript:alert(1)'), false);
});

test('download refuses Spotify DRM links with a helpful message', async () => {
  const res = await music.download('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', '/tmp');
  assert.equal(res.ok, false);
  assert.match(res.error, /DRM-protected/i);
});

test('checkSpotify resolves track via official Spotify Web API when credentials are provided', async () => {
  music.resetSpotifyTokenCache();
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' });
    if (url.includes('accounts.spotify.com/api/token')) {
      return { ok: true, json: async () => ({ access_token: 'tok-123', expires_in: 3600 }) };
    }
    if (url.includes('api.spotify.com/v1/search')) {
      return {
        ok: true,
        json: async () => ({
          tracks: {
            items: [{
              id: '4cOdK2wGLETKBW3PvgPWqT',
              name: 'Never Gonna Give You Up',
              artists: [{ name: 'Rick Astley' }],
              album: { name: 'Whenever You Need Somebody', release_date: '1987-11-12', images: [{ url: 'https://i.scdn.co/image/cover' }] },
              duration_ms: 213573,
              external_ids: { isrc: 'GBARL9300135' },
              external_urls: { spotify: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' },
            }],
          },
        }),
      };
    }
    return { ok: false, json: async () => ({}) };
  };

  const res = await music.checkSpotify({
    query: 'Rick Astley Never Gonna Give You Up',
    isrc: 'GBARL9300135',
    clientId: 'cid',
    clientSecret: 'csec',
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.source, 'spotify-api');
  assert.equal(res.track.title, 'Never Gonna Give You Up');
  assert.equal(res.track.artist, 'Rick Astley');
  assert.equal(res.track.durationSec, 214);
  assert.equal(res.spotifyUrl, 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  assert.ok(calls.some((c) => c.url.includes('isrc%3AGBARL9300135')));
});

test('checkSpotify falls back to zero-key Spotify oEmbed for track links and search link for queries', async () => {
  const mockFetch = async (url) => {
    if (url.startsWith('https://open.spotify.com/oembed')) {
      return { ok: true, json: async () => ({ title: 'Daft Punk - Get Lucky', thumbnail_url: 'https://i.scdn.co/image/thumb' }) };
    }
    return { ok: false, json: async () => ({}) };
  };

  const oembedRes = await music.checkSpotify({
    url: 'https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof',
    clientId: '',
    clientSecret: '',
    fetchImpl: mockFetch,
  });
  assert.equal(oembedRes.ok, true);
  assert.equal(oembedRes.source, 'spotify-oembed');
  assert.equal(oembedRes.track.title, 'Daft Punk - Get Lucky');
  assert.equal(oembedRes.track.coverArt, 'https://i.scdn.co/image/thumb');

  const linkRes = await music.checkSpotify({
    query: 'Daft Punk Get Lucky',
    clientId: '',
    clientSecret: '',
    fetchImpl: mockFetch,
  });
  assert.equal(linkRes.ok, true);
  assert.equal(linkRes.source, 'spotify-link');
  assert.equal(linkRes.spotifyUrl, 'https://open.spotify.com/search/Daft%20Punk%20Get%20Lucky');
});

test('music-recognize.py parses shazamio dict results and AudD results accurately', () => {
  const venvPy = path.resolve('.venv-music/bin/python');
  const python = fs.existsSync(venvPy) ? venvPy : 'python3';
  const script = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("mr", "electron/music-recognize.py")
mr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mr)

shazam_dict = {
  "matches": [{"id": "1", "offset": 42.35}],
  "track": {
    "title": "Blinding Lights",
    "subtitle": "The Weeknd",
    "url": "https://www.shazam.com/track/489143949",
    "isrc": "USUG11904206",
    "images": {"coverart": "https://is1-ssl.mzstatic.com/cover.jpg"},
    "genres": {"primary": "Pop"},
    "sections": [{"type": "SONG", "metadata": [
      {"title": "Album", "text": "After Hours"},
      {"title": "Released", "text": "2019"}
    ]}],
    "hub": {"providers": [{"type": "SPOTIFY", "actions": [{"uri": "spotify:track:0VjIjW4GlUZAMYd2vXMi3b"}]}]}
  }
}
s = mr.parse_shazam_result(shazam_dict, 12.5)
a = mr.parse_audd_result({
  "result": {
    "title": "Starboy",
    "artist": "The Weeknd",
    "album": "Starboy",
    "release_date": "2016-11-25",
    "spotify": {
      "uri": "spotify:track:7MXVkk9YMctZqd1Srtv4MB",
      "external_urls": {"spotify": "https://open.spotify.com/track/7MXVkk9YMctZqd1Srtv4MB"},
      "external_ids": {"isrc": "USUG11600976"},
      "album": {"name": "Starboy", "images": [{"url": "https://i.scdn.co/starboy.jpg"}]}
    }
  }
}, 5.0)
w_short = mr.choose_windows("/nonexistent.mp4", 8.0)
print(json.dumps({"shazam": s, "audd": a, "w_short": w_short}))
`;
  const out = execFileSync(python, ['-c', script], { encoding: 'utf8' });
  const parsed = JSON.parse(out);

  assert.equal(parsed.shazam.ok, true);
  assert.equal(parsed.shazam.provider, 'shazam');
  assert.equal(parsed.shazam.title, 'Blinding Lights');
  assert.equal(parsed.shazam.artist, 'The Weeknd');
  assert.equal(parsed.shazam.album, 'After Hours');
  assert.equal(parsed.shazam.year, '2019');
  assert.equal(parsed.shazam.isrc, 'USUG11904206');
  assert.equal(parsed.shazam.spotifyUrl, 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b');
  assert.equal(parsed.shazam.matchOffsetSec, 42.35);

  assert.equal(parsed.audd.ok, true);
  assert.equal(parsed.audd.provider, 'audd');
  assert.equal(parsed.audd.spotifyUrl, 'https://open.spotify.com/track/7MXVkk9YMctZqd1Srtv4MB');
  assert.deepEqual(parsed.w_short, [0.0]);
});
