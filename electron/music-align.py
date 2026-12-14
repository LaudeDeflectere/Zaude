"""Match a room recording to its clean music track using spectral patterns."""
import json
import subprocess
import sys


RATE = 11025
HOP = 256


def pcm(file, max_seconds, start_sec=0.0):
    import numpy as np
    cmd = ["ffmpeg", "-v", "error"]
    if start_sec and start_sec > 0:
        cmd += ["-ss", f"{float(start_sec):.3f}"]
    cmd += [
        "-i", file, "-t", f"{float(max_seconds):.3f}",
        "-vn", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=60)
    if proc.returncode:
        raise RuntimeError(proc.stderr.decode(errors="replace")[-400:] or "ffmpeg could not read audio")
    return np.frombuffer(proc.stdout, dtype="<f4").copy()


def features(samples):
    import numpy as np
    from scipy import signal
    _, _, z = signal.stft(samples, fs=RATE, nperseg=1024, noverlap=1024 - HOP, boundary=None)
    magnitude = np.abs(z)
    freqs = np.fft.rfftfreq(1024, 1 / RATE)
    bands = ((120, 280), (280, 550), (550, 1000), (1000, 1800), (1800, 3200))
    out = []
    for lo, hi in bands:
        energy = np.log1p(1000 * magnitude[(freqs >= lo) & (freqs < hi)].mean(axis=0))
        # Differencing emphasizes musical hits and reduces room/microphone coloration.
        flux = np.maximum(0, np.diff(energy, prepend=energy[0]))
        flux -= flux.mean()
        out.append(flux / (flux.std() + 1e-6))
    return np.asarray(out)


def detect_active_span(clean, room, lag, min_corr=0.09, sustain_sec=2.0):
    """Find the exact [activeStartSec, activeEndSec] inside the overlap where the
    room recording is actually playing the clean track (detects early skips/stops).
    Returns offsets in seconds relative to room time 0 (the clip's start_sec).
    """
    import numpy as np

    fps = RATE / HOP
    # Overlapping slice in room coordinates [r0, r1) and clean coordinates [c0, c1)
    r0 = max(0, -lag)
    c0 = max(0, lag)
    ov = min(room.shape[1] - r0, clean.shape[1] - c0)
    if ov < int(4 * fps):
        return round(r0 / fps, 3), round((r0 + ov) / fps, 3), False

    a = clean[:, c0:c0 + ov].astype(np.float64)
    b = room[:, r0:r0 + ov].astype(np.float64)

    win = max(int(3.0 * fps), 16)
    step = max(int(0.25 * fps), 4)
    if ov <= win:
        return round(r0 / fps, 3), round((r0 + ov) / fps, 3), False

    centers = []
    scores = []
    for pos in range(0, ov - win + 1, step):
        sa = a[:, pos:pos + win]
        sb = b[:, pos:pos + win]
        num = np.sum(sa * sb, axis=1)
        den = np.sqrt(np.maximum(np.sum(sa * sa, axis=1), 1e-6) * np.maximum(np.sum(sb * sb, axis=1), 1e-6))
        centers.append((r0 + pos + win * 0.5) / fps)
        scores.append(float(np.mean(num / den)))

    scores_arr = np.asarray(scores, dtype=np.float64)
    peak = float(np.max(scores_arr)) if len(scores_arr) else 0.0
    if peak < min_corr:
        return round(r0 / fps, 3), round((r0 + ov) / fps, 3), False

    # Adaptive threshold: stay active while local correlation is above max(min_corr, 22% of peak)
    thresh = max(min_corr, peak * 0.22)
    active = scores_arr >= thresh
    # Require >= 2 consecutive active steps to filter isolated random spikes
    sustained = np.zeros_like(active, dtype=bool)
    for i in range(len(active) - 1):
        if active[i] and active[i + 1]:
            sustained[i] = True
            sustained[i + 1] = True
    if not np.any(sustained):
        sustained = active

    # Group sustained active windows into contiguous blocks, bridging brief quiet breaks
    # (<= max_gap_sec) inside a song, but NEVER bridging long dead gaps after a song stopped.
    max_gap_steps = max(2, int(round(8.0 / (step / fps))))
    blocks = []
    idx_list = np.flatnonzero(sustained)
    b_start = int(idx_list[0])
    b_end = int(idx_list[0])
    for idx in idx_list[1:]:
        idx = int(idx)
        if idx - b_end <= max_gap_steps:
            b_end = idx
        else:
            blocks.append((b_start, b_end))
            b_start = idx
            b_end = idx
    blocks.append((b_start, b_end))

    # Pick the strongest block (highest cumulative positive correlation)
    best_block = max(blocks, key=lambda b: float(np.sum(np.maximum(scores_arr[b[0]:b[1] + 1], 0.0))))
    start_idx, end_idx = best_block

    # Expand slightly to window edges, clamped to the overlap bounds
    ov_start_sec = r0 / fps
    ov_end_sec = (r0 + ov) / fps
    half_w = (win * 0.5) / fps
    act_start = max(ov_start_sec, centers[start_idx] - half_w) if start_idx > 0 else ov_start_sec
    act_end = min(ov_end_sec, centers[end_idx] + half_w) if end_idx < len(active) - 1 else ov_end_sec
    early_end = (ov_end_sec - act_end) > 1.5
    return round(act_start, 3), round(act_end, 3), early_end


def match(video, music, start_sec=0.0, duration_sec=None, sample_sec=None):
    import numpy as np
    from scipy import signal
    max_room = min(float(duration_sec), 3600.0) if (duration_sec and float(duration_sec) > 0) else 600.0
    room = features(pcm(video, max_room, start_sec=start_sec))
    clean = features(pcm(music, 600.0, start_sec=0.0))
    min_frames = int(6 * RATE / HOP)
    if room.shape[1] < min_frames or clean.shape[1] < min_frames:
        return {"ok": False, "error": "Need at least 6 seconds of recorded music and clean audio."}

    fps = RATE / HOP
    # Full overlap yields a stable match; allow the music to begin later in the video
    # or for the video clip to be longer than the clean track.
    min_overlap = min(int(8 * fps), room.shape[1] // 2, clean.shape[1] // 2)
    score = None
    ones_b = np.ones(room.shape[1], dtype=np.float64)
    ones_a = np.ones(clean.shape[1], dtype=np.float64)
    for a, b in zip(clean, room):
        a64 = a.astype(np.float64)
        b64 = b.astype(np.float64)
        corr = signal.correlate(a64, b64, mode="full", method="fft")
        # Energy of each signal inside the overlapping region for every lag
        win_a = signal.correlate(a64 * a64, ones_b, mode="full", method="fft")
        win_b = signal.correlate(ones_a, b64 * b64, mode="full", method="fft")
        denom = np.sqrt(np.maximum(win_a, 1e-6) * np.maximum(win_b, 1e-6))
        part = corr / denom
        score = part if score is None else score + part

    lags = signal.correlation_lags(clean.shape[1], room.shape[1], mode="full")
    overlap = np.minimum(clean.shape[1], lags + room.shape[1]) - np.maximum(0, lags)
    max_ov = float(min(clean.shape[1], room.shape[1]))
    # Penalize tiny edge overlaps where a short coincidence can beat a full-song match
    ov_weight = np.clip(overlap / max(max_ov * 0.35, float(min_overlap)), 0.0, 1.0)
    raw_score = score / room.shape[0]
    valid = overlap >= min_overlap
    # If Shazam identified the song at sample_sec (relative to clip start), require the
    # aligned song's overlap in room coordinates to cover sample_sec (within ±15s).
    if sample_sec is not None and np.isfinite(float(sample_sec)) and float(sample_sec) >= 0:
        s_frame = float(sample_sec) * fps
        r0_arr = np.maximum(0, -lags)
        r1_arr = r0_arr + overlap
        margin = 15.0 * fps
        near_sample = (r0_arr <= s_frame + margin) & (r1_arr >= s_frame - margin)
        if np.any(valid & near_sample):
            valid = valid & near_sample
    weighted = np.where(valid, raw_score * (0.45 + 0.55 * ov_weight), -1.0)
    best = int(np.argmax(weighted))
    confidence = float(raw_score[best])
    eff_score = float(weighted[best])
    if not np.isfinite(confidence) or confidence < 0.14 or eff_score < 0.125:
        return {
            "ok": False,
            "error": "Could not align confidently. Place the downloaded track manually and adjust it by ear.",
            "score": round(confidence, 3) if np.isfinite(confidence) else 0,
        }
    best_lag = int(lags[best])
    act_start, act_end, early_end = detect_active_span(clean, room, best_lag)
    if sample_sec is not None and np.isfinite(float(sample_sec)) and float(sample_sec) >= 0:
        s_sec = float(sample_sec)
        if s_sec < act_start - 20.0 or s_sec > act_end + 20.0:
            return {
                "ok": False,
                "error": "Aligned audio did not match the section where the song was identified (likely a different cover or version).",
                "score": round(confidence, 3),
            }
    return {
        "ok": True,
        "offsetSec": round(float(best_lag * HOP / RATE), 3),
        "score": round(confidence, 3),
        "activeStartSec": act_start,
        "activeEndSec": act_end,
        "earlyEnd": early_end,
    }


if __name__ == "__main__":
    try:
        start_arg = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] != "" else 0.0
        dur_arg = float(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != "" else None
        sample_arg = float(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] != "" else None
        print(json.dumps(match(sys.argv[1], sys.argv[2], start_sec=start_arg, duration_sec=dur_arg, sample_sec=sample_arg)))
    except ImportError:
        print(json.dumps({"ok": False, "error": "Alignment needs numpy and scipy. Install the optional Music Sync Python dependencies."}))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
