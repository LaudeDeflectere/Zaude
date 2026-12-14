"""Identify the recorded song from adaptive high-energy windows of a video.

Uses Shazam (via shazamio) as the primary acoustic fingerprinter with adaptive
loudness-based window selection and optional room-noise filtering, falling back
to AudD when Shazam does not return a confident match.
"""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse

import aiohttp


def _get(obj, key, default=None):
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def probe_duration(video):
    """Return video duration in seconds, or None if unavailable."""
    try:
        proc = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                video,
            ],
            capture_output=True, text=True, timeout=15,
        )
        if proc.returncode == 0:
            val = float(proc.stdout.strip())
            if val > 0:
                return val
    except Exception:
        pass
    return None


def choose_windows(video, duration, max_windows=5, window_sec=12.0, start_offset=0.0):
    """Pick up to max_windows start offsets (seconds) prioritizing loud music sections."""
    base = max(0.0, float(start_offset or 0.0))
    if duration is None or duration <= 0:
        return [base, base + 15.0, base + 35.0]
    if duration <= window_sec + 1.5:
        return [round(base, 2)]

    max_start = max(0.0, duration - window_sec)
    # Build evenly spaced candidate start times across the clip range
    num_candidates = min(10, max(3, int(duration // 8)))
    if num_candidates == 1:
        rel_candidates = [0.0]
    else:
        step = max_start / (num_candidates - 1)
        rel_candidates = [round(i * step, 2) for i in range(num_candidates)]

    # Fast single-pass RMS energy profile at 8kHz mono to prefer audible music over silence/intro
    try:
        import numpy as np
        scan_dur = min(duration, 1800.0)
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-ss", f"{base:.2f}", "-i", video,
                "-t", f"{scan_dur:.2f}",
                "-vn", "-ac", "1", "-ar", "8000",
                "-f", "s16le", "-",
            ],
            capture_output=True, timeout=20,
        )
        if proc.returncode == 0 and len(proc.stdout) >= 16000:
            samples = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0
            sr = 8000
            win_len = int(window_sec * sr)
            scored = []
            for start in rel_candidates:
                idx = int(start * sr)
                chunk = samples[idx:idx + win_len]
                if len(chunk) < sr * 2:
                    continue
                rms = float(np.sqrt(np.mean(chunk * chunk)))
                # Mildly prefer middle sections where chorus/music is usually clearest
                pos_bonus = 1.0 + 0.15 * (1.0 - abs((start / max(max_start, 1.0)) - 0.5) * 2.0)
                scored.append((rms * pos_bonus, rms, round(base + start, 2)))
            if scored:
                scored.sort(key=lambda item: item[0], reverse=True)
                chosen = []
                for _score, rms, start in scored:
                    if rms < 0.002 and chosen:
                        continue
                    if all(abs(start - prev) >= 5.0 for prev in chosen):
                        chosen.append(start)
                    if len(chosen) >= max_windows:
                        break
                if chosen:
                    return chosen
    except Exception:
        pass

    # Fallback: spread evenly across the clip
    candidates = [round(base + s, 2) for s in rel_candidates]
    if len(candidates) <= max_windows:
        return candidates
    idxs = [round(i * (len(candidates) - 1) / (max_windows - 1)) for i in range(max_windows)]
    return [candidates[i] for i in dict.fromkeys(idxs)]


def extract_window(video, start, out_wav, window_sec=12.0, clean=False):
    """Extract a mono 44.1kHz WAV window, optionally with room-noise filtering."""
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-ss", f"{start:.2f}", "-i", video,
        "-t", f"{window_sec:.2f}", "-vn",
        "-ac", "1", "-ar", "44100",
    ]
    if clean:
        cmd += ["-af", "highpass=f=70,lowpass=f=12000,dynaudnorm=f=150:g=15"]
    cmd.append(out_wav)
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    return proc.returncode == 0 and os.path.exists(out_wav) and os.path.getsize(out_wav) >= 80000


def _spotify_url_from_uri(uri):
    if not uri or not isinstance(uri, str):
        return None
    if uri.startswith("https://open.spotify.com/"):
        return uri
    if uri.startswith("spotify:track:"):
        track_id = uri.split(":")[2].split("?")[0]
        if track_id:
            return f"https://open.spotify.com/track/{track_id}"
    if uri.startswith("spotify:search:"):
        query = urllib.parse.unquote(uri[len("spotify:search:"):])
        if query:
            return f"https://open.spotify.com/search/{urllib.parse.quote(query)}"
    return None


def parse_shazam_result(result, sample_start):
    """Normalize shazamio dict/object response into Zaude's song metadata dict."""
    track = _get(result, "track")
    title = _get(track, "title")
    if not track or not title:
        return None

    artist = _get(track, "subtitle") or ""
    images = _get(track, "images") or {}
    cover_art = _get(images, "coverart") or _get(images, "background") or ""
    shazam_url = _get(track, "url") or ""
    isrc = _get(track, "isrc") or ""
    genres = _get(track, "genres") or {}
    genre = _get(genres, "primary") or ""

    album = ""
    year = ""
    for section in (_get(track, "sections") or []):
        if _get(section, "type") == "SONG":
            for meta in (_get(section, "metadata") or []):
                m_title = str(_get(meta, "title") or "").lower()
                m_text = str(_get(meta, "text") or "").strip()
                if m_title == "album" and m_text:
                    album = m_text
                elif m_title in ("released", "release date", "year") and m_text:
                    year = m_text

    spotify_uri = ""
    spotify_url = ""
    hub = _get(track, "hub") or {}
    for provider in (_get(hub, "providers") or []):
        ptype = str(_get(provider, "type") or "").upper()
        if ptype == "SPOTIFY":
            for action in (_get(provider, "actions") or []):
                uri = _get(action, "uri") or ""
                if uri:
                    spotify_uri = uri
                    url = _spotify_url_from_uri(uri)
                    if url:
                        spotify_url = url
                        break
            if spotify_url:
                break

    if not spotify_url and (artist or title):
        q = f"{artist} {title}".strip()
        spotify_url = f"https://open.spotify.com/search/{urllib.parse.quote(q)}"

    match_offset = None
    matches = _get(result, "matches") or []
    if matches:
        off = _get(matches[0], "offset")
        if isinstance(off, (int, float)):
            match_offset = round(float(off), 3)

    return {
        "ok": True,
        "provider": "shazam",
        "title": str(title),
        "artist": str(artist),
        "album": album,
        "year": year,
        "genre": str(genre),
        "isrc": str(isrc),
        "coverArt": str(cover_art),
        "shazamUrl": str(shazam_url),
        "spotifyUri": spotify_uri,
        "spotifyUrl": spotify_url,
        "sampleStart": sample_start,
        "matchOffsetSec": match_offset,
    }


def parse_audd_result(payload, sample_start):
    """Normalize AudD JSON response into Zaude's song metadata dict."""
    match = (payload or {}).get("result") or {}
    title = match.get("title")
    if not title:
        return None
    artist = match.get("artist") or ""
    spotify = match.get("spotify") or {}
    sp_ext = (spotify.get("external_urls") or {}).get("spotify") or ""
    sp_album = spotify.get("album") or {}
    sp_images = sp_album.get("images") or []
    cover_art = sp_images[0].get("url", "") if sp_images and isinstance(sp_images[0], dict) else ""
    if not sp_ext and (artist or title):
        sp_ext = f"https://open.spotify.com/search/{urllib.parse.quote(f'{artist} {title}'.strip())}"
    return {
        "ok": True,
        "provider": "audd",
        "title": str(title),
        "artist": str(artist),
        "album": str(match.get("album") or sp_album.get("name") or ""),
        "year": str((match.get("release_date") or "")[:4]),
        "genre": "",
        "isrc": str((spotify.get("external_ids") or {}).get("isrc") or ""),
        "coverArt": str(cover_art),
        "shazamUrl": "",
        "spotifyUri": str(spotify.get("uri") or ""),
        "spotifyUrl": str(sp_ext),
        "sampleStart": sample_start,
        "matchOffsetSec": None,
    }


async def _recognize_audd(sample_path, start):
    token = os.environ.get("AUDD_API_TOKEN", "test")
    timeout = aiohttp.ClientTimeout(total=12)
    with open(sample_path, "rb") as audio:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            form = aiohttp.FormData()
            form.add_field("api_token", token)
            form.add_field("return", "spotify")
            form.add_field("file", audio, filename="sample.wav", content_type="audio/wav")
            async with session.post("https://api.audd.io/", data=form) as response:
                payload = await response.json()
    return parse_audd_result(payload, start)


async def identify(video, start_sec=0.0, duration_sec=None, focus_sec=None):
    try:
        from shazamio import Shazam
    except ImportError:
        return {
            "ok": False,
            "error": "Song recognition needs shazamio. Install the optional Music Sync Python dependencies.",
        }

    total_duration = probe_duration(video)
    base = max(0.0, float(start_sec or 0.0))
    if duration_sec is not None and float(duration_sec) > 0:
        eff_duration = float(duration_sec)
        if total_duration is not None:
            eff_duration = min(eff_duration, max(0.0, total_duration - base))
    elif total_duration is not None:
        eff_duration = max(0.0, total_duration - base)
    else:
        eff_duration = None
    windows = choose_windows(video, eff_duration, max_windows=5, window_sec=12.0, start_offset=base)
    if focus_sec is not None and float(focus_sec) >= 0:
        f_abs = round(base + float(focus_sec), 2)
        if eff_duration is None or float(focus_sec) < max(0.0, eff_duration - 4.0):
            windows = [f_abs] + [w for w in windows if abs(w - f_abs) >= 6.0][:4]

    with tempfile.TemporaryDirectory(prefix="zaude-recognize-") as temp:
        async with Shazam() as shazam:
            # Pass 1: Direct high-fidelity 44.1kHz Shazam fingerprinting across loudest windows
            extracted = []
            for idx, start in enumerate(windows):
                if idx > 0:
                    await asyncio.sleep(0.6)
                sample = os.path.join(temp, f"raw_{idx}.wav")
                if not extract_window(video, start, sample, window_sec=12.0, clean=False):
                    continue
                extracted.append((start, sample))
                try:
                    result = await asyncio.wait_for(
                        shazam.recognize(sample, max_skew=0.05), timeout=15
                    )
                    parsed = parse_shazam_result(result, start)
                    if parsed:
                        return parsed
                except Exception:
                    pass

            # Pass 2: Room-noise filtered pass on the top 3 windows (helps phone/room recordings)
            for idx, (start, _raw) in enumerate(extracted[:3]):
                await asyncio.sleep(0.6)
                cleaned = os.path.join(temp, f"clean_{idx}.wav")
                if not extract_window(video, start, cleaned, window_sec=12.0, clean=True):
                    continue
                try:
                    result = await asyncio.wait_for(shazam.recognize(cleaned), timeout=15)
                    parsed = parse_shazam_result(result, start)
                    if parsed:
                        return parsed
                except Exception:
                    pass

            # Pass 3: AudD fallback on the top 2 loudest windows
            for start, sample in extracted[:2]:
                try:
                    parsed = await _recognize_audd(sample, start)
                    if parsed:
                        return parsed
                except Exception:
                    pass

    return {
        "ok": False,
        "error": "No confident song match across the video. Try a clip with clearer music, paste a link, or import a local audio file.",
    }


if __name__ == "__main__":
    try:
        start_arg = float(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] != "" else 0.0
        dur_arg = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] != "" else None
        focus_arg = float(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != "" else None
        print(json.dumps(asyncio.run(identify(sys.argv[1], start_sec=start_arg, duration_sec=dur_arg, focus_sec=focus_arg))))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
