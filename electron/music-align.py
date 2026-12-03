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


def match(video, music, start_sec=0.0, duration_sec=None):
    import numpy as np
    from scipy import signal
    max_room = min(float(duration_sec), 300.0) if (duration_sec and float(duration_sec) > 0) else 180.0
    room = features(pcm(video, max_room, start_sec=start_sec))
    clean = features(pcm(music, 600.0, start_sec=0.0))
    min_frames = int(6 * RATE / HOP)
    if room.shape[1] < min_frames or clean.shape[1] < min_frames:
        return {"ok": False, "error": "Need at least 6 seconds of recorded music and clean audio."}

    # Full overlap yields a stable match; allow the music to begin later in the video
    # or for the video clip to be longer than the clean track.
    min_overlap = min(int(8 * RATE / HOP), room.shape[1] // 2, clean.shape[1] // 2)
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
    weighted = np.where(overlap >= min_overlap, raw_score * (0.45 + 0.55 * ov_weight), -1.0)
    best = int(np.argmax(weighted))
    confidence = float(raw_score[best])
    if not np.isfinite(confidence) or confidence < 0.14:
        return {
            "ok": False,
            "error": "Could not align confidently. Place the downloaded track manually and adjust it by ear.",
            "score": round(confidence, 3) if np.isfinite(confidence) else 0,
        }
    return {
        "ok": True,
        "offsetSec": round(float(lags[best] * HOP / RATE), 3),
        "score": round(confidence, 3),
    }


if __name__ == "__main__":
    try:
        start_arg = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] != "" else 0.0
        dur_arg = float(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != "" else None
        print(json.dumps(match(sys.argv[1], sys.argv[2], start_sec=start_arg, duration_sec=dur_arg)))
    except ImportError:
        print(json.dumps({"ok": False, "error": "Alignment needs numpy and scipy. Install the optional Music Sync Python dependencies."}))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
