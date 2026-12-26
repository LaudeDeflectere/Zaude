#!/usr/bin/env python3
"""Choreo Edit music analysis: splits a song into the parts a dancer listens to.

  choreo-music.py <audio file>   -> one JSON line on stdout

Parts: kick, snare and hi-hats (percussive layer, band split), vocals (whatever does not repeat
with the backing, REPET-SIM style), chords (beat-wise chord matching incl. suspended chords).
From these it builds one 3D path: the song moves straight ahead, drums and hats swing it on
x/y, vocals lift it on z, and suspended chords pull it off the line until they resolve.

Only numpy, scipy and ffmpeg are needed. This is signal processing, not a neural stem splitter,
so the parts are estimates.
"""
import json
import subprocess
import sys

import numpy as np
from scipy import ndimage, signal

SR = 22050
RATE = 100            # envelopes per second
N_FFT, HOP = 2048, 512
MAX_SEC = 360
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
QUALITIES = {'maj': (0, 4, 7), 'min': (0, 3, 7), 'sus2': (0, 2, 7), 'sus4': (0, 5, 7), 'dim': (0, 3, 6)}


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-t', str(MAX_SEC), '-vn', '-ac', '2',
                          '-ar', str(SR), '-f', 'f32le', 'pipe:1'], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2)


def stft(y):
    return signal.stft(y, SR, nperseg=N_FFT, noverlap=N_FFT - HOP, boundary='zeros', padded=True)[2]


def istft(Z, n):
    y = signal.istft(Z, SR, nperseg=N_FFT, noverlap=N_FFT - HOP, boundary=True)[1]
    return np.pad(y, (0, max(0, n - len(y))))[:n]


def band_env(y, lo, hi):
    """RMS envelope of one frequency band at RATE Hz."""
    if hi >= SR / 2 - 100:
        sos = signal.butter(4, lo, 'highpass', fs=SR, output='sos')
    else:
        sos = signal.butter(4, [lo, hi], 'bandpass', fs=SR, output='sos')
    p = signal.sosfiltfilt(sos, y) ** 2
    n = int(len(y) / SR * RATE)
    edges = (np.arange(n + 1) * SR / RATE).astype(int)
    c = np.concatenate([[0], np.cumsum(p, dtype=np.float64)])
    return np.sqrt(np.maximum(0, c[edges[1:]] - c[edges[:-1]]) / np.maximum(1, np.diff(edges)))


def norm(v, pct=98):
    top = np.percentile(v, pct) if len(v) else 0
    return np.clip(v / top, 0, 1) if top > 1e-7 else np.zeros_like(v)


def flux(env):
    logged = np.log1p(30 * norm(env, 99.5))
    return np.maximum(0, np.diff(logged, prepend=logged[:1]))


def onsets(env, gap=0.09, k=1.0):
    """[(time, strength 0..1)] of attacks in an envelope."""
    f = flux(env)
    if f.max() < 1e-6:
        return []
    f = f / np.percentile(f[f > 0], 99)
    floor = ndimage.uniform_filter1d(f, RATE) + k * 0.12
    peaks, _ = signal.find_peaks(f, height=floor, distance=max(1, int(gap * RATE)))
    level = norm(env)
    out = []
    for p in peaks:
        s = float(level[p:p + 6].max(initial=0))
        if s > 0.12:
            out.append((p / RATE, min(1.0, s)))
    return out


def separate_vocals(mid):
    """Backing music repeats, a voice does not: compare each frame with its most similar ones."""
    Z = stft(mid)
    S = np.abs(Z).astype(np.float32)
    frames = S.shape[1]
    F = np.log1p(S[3:N_FFT // 4] * 100)
    F = F - F.mean(axis=0, keepdims=True)
    F /= np.linalg.norm(F, axis=0, keepdims=True) + 1e-6
    k = max(5, min(40, frames // 40))
    near = int(1.5 * SR / HOP)
    back = np.empty_like(S)
    for a in range(0, frames, 256):
        b = min(frames, a + 256)
        sim = F[:, a:b].T @ F
        for i in range(a, b):
            sim[i - a, max(0, i - near):i + near + 1] = -1
        idx = np.argpartition(-sim, k, axis=1)[:, :k]
        for i in range(a, b):
            back[:, i] = np.median(S[:, idx[i - a]], axis=1)
    back = np.minimum(back, S)
    residual = np.maximum(0, S - back)
    # voices are sustained: keep the harmonic part of the residual only
    harm = ndimage.median_filter(residual, size=(1, 9))
    perc = ndimage.median_filter(residual, size=(17, 1))
    mask = residual ** 2 / (residual ** 2 + (2.0 * back) ** 2 + 1e-9) * harm ** 2 / (harm ** 2 + perc ** 2 + 1e-9)
    freqs = np.fft.rfftfreq(N_FFT, 1 / SR)
    mask[(freqs < 150) | (freqs > 6000)] = 0
    return S * mask, S


def vocal_pitch(V):
    """Melody contour in semitones above 80 Hz per STFT frame (harmonic-sum salience)."""
    freqs = np.fft.rfftfreq(N_FFT, 1 / SR)
    semis = np.arange(0, 45, 0.5)
    f0 = 80 * 2 ** (semis / 12)
    sal = np.zeros((len(f0), V.shape[1]), np.float32)
    logV = np.log1p(V * 200)
    for h, w in enumerate((1.0, 0.8, 0.6, 0.45, 0.3), start=1):
        pos = f0 * h / (SR / N_FFT)
        lo = np.floor(pos).astype(int)
        fr = (pos - lo)[:, None]
        sal += w * ((1 - fr) * logV[lo] + fr * logV[lo + 1])
    sal -= 0.02 * semis[:, None] * sal.max(axis=0, keepdims=True) / 45
    return ndimage.median_filter(semis[np.argmax(sal, axis=0)], size=9)


def track_beats(onset, tempo_hint=None):
    """Tempo by autocorrelation, then dynamic programming beat tracking (Ellis 2007)."""
    o = ndimage.gaussian_filter1d(onset, 1.0)
    o = o / (o.std() + 1e-9)
    ac = signal.correlate(o - o.mean(), o - o.mean(), mode='full', method='fft')[len(o) - 1:]
    lags = np.arange(int(RATE * 60 / 190), int(RATE * 60 / 62))
    lags = lags[lags * 4 < len(ac)]
    if not len(lags):
        return 120.0, np.arange(0, len(onset) / RATE, 0.5)
    bpm = 60 * RATE / lags
    score = (ac[lags] + 0.5 * ac[lags * 2] + 0.35 * ac[lags * 4]) * np.exp(-0.5 * (np.log2(bpm / 115) / 0.65) ** 2)
    i = int(np.argmax(score))
    # refine on four beats for sub-frame precision
    near = np.arange(lags[i] * 4 - 6, lags[i] * 4 + 7)
    near = near[(near > 0) & (near < len(ac))]
    period = near[np.argmax(ac[near])] / 4
    dp = o.copy()
    prev = np.full(len(o), -1)
    lo, hi = int(round(period * 0.5)), int(round(period * 2))
    offs = np.arange(-hi, -lo + 1)
    pen = -120 * np.log(-offs / period) ** 2
    for t in range(len(o)):
        idx = t + offs
        ok = idx >= 0
        if ok.any():
            cand = dp[idx[ok]] + pen[ok]
            j = int(np.argmax(cand))
            if cand[j] > 0:
                dp[t] += cand[j]
                prev[t] = idx[ok][j]
    tail = max(0, len(dp) - int(period * 1.5))
    t = tail + int(np.argmax(dp[tail:]))
    beats = []
    while t >= 0:
        beats.append(t)
        t = prev[t]
    beats = np.array(beats[::-1]) / RATE
    # fill the quiet intro so bars exist from the start of the song
    p = period / RATE
    while beats[0] - p > 0.02:
        beats = np.concatenate([[beats[0] - p], beats])
    return float(60 / np.median(np.diff(beats))), beats


def at(env, t, before=2, after=7):
    i = int(round(t * RATE))
    return float(env[max(0, i - before):i + after].max(initial=0))


def pick_downbeat(beats, kick, snare, chroma_change):
    """Which of every four beats is the 'one': kicks on 1/3, snares on 2/4, chords change on 1."""
    n = len(beats)
    k = np.array([at(kick, b) for b in beats])
    s = np.array([at(snare, b) for b in beats])
    c = norm(np.asarray(chroma_change), 95)
    best, phase = -1e9, 0
    for m in range(4):
        pos = (np.arange(n) - m) % 4
        g = lambda v, q: v[pos == q].mean() if (pos == q).any() else 0
        score = g(k, 0) + 0.4 * g(k, 2) - 0.4 * g(k, 1) - 0.4 * g(k, 3) \
            + 0.6 * (g(s, 1) + g(s, 3) - g(s, 0) - g(s, 2)) + 1.2 * (g(c, 0) - (g(c, 1) + g(c, 2) + g(c, 3)) / 3)
        if score > best:
            best, phase = score, m
    return phase


def beat_chroma(H, beats, dur):
    freqs = np.fft.rfftfreq(N_FFT, 1 / SR)
    sel = np.where((freqs > 90) & (freqs < 1800))[0]
    midi = 69 + 12 * np.log2(freqs[sel] / 440)
    pc = np.round(midi).astype(int) % 12
    weight = np.exp(-0.5 * ((midi - np.round(midi)) / 0.25) ** 2)
    C = np.zeros((12, H.shape[1]))
    np.add.at(C, pc, np.log1p(H[sel] * 100) * weight[:, None])
    edges = np.append(beats, dur)
    out = []
    for a, b in zip(edges[:-1], edges[1:]):
        i, j = int(a * SR / HOP), max(int(a * SR / HOP) + 1, int(b * SR / HOP))
        v = np.median(C[:, i:j], axis=1) if i < C.shape[1] else np.zeros(12)
        v = np.maximum(0, v - np.percentile(v, 30))
        out.append(v / (np.linalg.norm(v) + 1e-9))
    return np.array(out)


def chords(chroma):
    names, temps = [], []
    for q, iv in QUALITIES.items():
        for r in range(12):
            t = np.zeros(12)
            t[[(r + x) % 12 for x in iv]] = (1.0, 0.85, 0.9)
            names.append((r, q))
            temps.append(t / np.linalg.norm(t))
    T = np.array(temps)
    sus = np.array([q.startswith('sus') for _, q in names])
    dim = np.array([q == 'dim' for _, q in names])
    score = chroma @ T.T - 0.03 * sus - 0.05 * dim
    # Viterbi with a cost for changing chord, so single noisy beats do not flip it
    stay, cost = score[0].copy(), 0.16
    back = []
    for row in score[1:]:
        j = int(np.argmax(stay))
        move = stay[j] - cost
        back.append(np.where(stay >= move, np.arange(len(stay)), j))
        stay = np.maximum(stay, move) + row
    i = int(np.argmax(stay))
    path = [i]
    for b in reversed(back):
        i = int(b[i])
        path.append(i)
    path.reverse()
    tension = np.clip((score[:, sus].max(axis=1) - score[:, ~sus & ~dim].max(axis=1)) * 5 + 0.3, 0, 1)
    return [names[p] for p in path], tension


def phrases(level, lo=0.16, min_len=0.35, join=0.32):
    """Stretches where someone is singing."""
    on = ndimage.gaussian_filter1d(level, 6) > lo
    edges = np.flatnonzero(np.diff(np.concatenate([[0], on.astype(int), [0]])))
    out = []
    for a, b in zip(edges[::2] / RATE, edges[1::2] / RATE):
        if out and a - out[-1][1] < join:
            out[-1][1] = b
        else:
            out.append([a, b])
    return [p for p in out if p[1] - p[0] >= min_len]


def split_sections(F, min_bars=4, penalty=None):
    """Optimal partition of bar features into stretches that feel the same."""
    n = len(F)
    if n < 2 * min_bars:
        return [0, n]
    c1 = np.vstack([np.zeros(F.shape[1]), np.cumsum(F, axis=0)])
    c2 = np.concatenate([[0], np.cumsum((F ** 2).sum(axis=1))])
    cost = lambda a, b: c2[b] - c2[a] - ((c1[b] - c1[a]) ** 2).sum() / (b - a)
    penalty = 0.22 * F.shape[1] if penalty is None else penalty
    best, prev = [0.0] + [np.inf] * n, [0] * (n + 1)
    for b in range(min_bars, n + 1):
        for a in range(0, b - min_bars + 1):
            v = best[a] + cost(a, b) + penalty
            if v < best[b]:
                best[b], prev[b] = v, a
    edges = [n]
    while edges[-1] > 0:
        edges.append(prev[edges[-1]])
    return edges[::-1]


def feeling(bars, S, V, pitch, beats, chroma):
    """Where the song changes how it feels.

    sections  stretches of one intensity (0 calm .. 1 full), judged on the whole sound: loudness,
              brightness, bass and rhythm together, so busy drums in a quiet verse stay a quiet verse
    changes   section  the intensity moves to another level
              detour   the chords leave the progression that has been looping
              melody   the voice (or lead) enters or moves to another tune
    """
    if not bars:
        return [], []
    freqs = np.fft.rfftfreq(N_FFT, 1 / SR)
    fr = lambda b: slice(int(b['start'] * SR / HOP), max(int(b['start'] * SR / HOP) + 1, int(b['end'] * SR / HOP)))
    db = lambda X: np.array([20 * np.log10(np.sqrt((X[:, fr(b)] ** 2).mean() if X[:, fr(b)].size else 0) + 1e-7) for b in bars])
    raw = np.stack([db(S), db(S[freqs > 3000]), db(S[freqs < 150]),
                    np.sqrt([b['drums'] + b['hatDensity'] for b in bars])], axis=1)
    span = (20.0, 20.0, 26.0, None)   # at most this many dB below the song's loudest bars count
    F = np.zeros_like(raw)
    for i, width in enumerate(span):
        hi = np.percentile(raw[:, i], 92)
        lo = max(np.percentile(raw[:, i], 5), hi - width) if width else 0.0
        # a song that hardly changes must not look as if it does
        lo = min(lo, hi - (8.0 if width else 1.0))
        F[:, i] = np.clip((raw[:, i] - lo) / (hi - lo), 0, 1.1)
    weight = np.array([0.4, 0.3, 0.1, 0.2])
    edges = split_sections(F * np.sqrt(weight * 4) * 3)
    level = F @ weight
    sections = []
    for a, b in zip(edges[:-1], edges[1:]):
        value = float(np.clip(np.median(level[a:b]), 0, 1))
        if sections and abs(value - sections[-1]['intensity']) < 0.1:
            sections[-1].update(end=bars[b - 1]['end'], _b=b)
            sections[-1]['intensity'] = float(np.clip(np.median(level[sections[-1]['_a']:b]), 0, 1))
        else:
            sections.append({'start': bars[a]['start'], 'end': bars[b - 1]['end'], 'intensity': value, '_a': a, '_b': b})
    changes = [{'t': s['start'], 'kind': 'section', 's': 1.0} for s in sections[1:]]

    # the chord loop, and the bars that do not follow it
    B = np.array([chroma[(beats >= b['start'] - 1e-6) & (beats < b['end'] - 1e-6)].mean(axis=0) for b in bars])
    B /= np.linalg.norm(B, axis=1, keepdims=True) + 1e-9
    n = len(B)
    sims = {lag: float(np.mean((B[:-lag] * B[lag:]).sum(axis=1))) for lag in (2, 4, 8) if n > lag * 2}
    if sims:
        loop = min(l for l, v in sims.items() if v > max(sims.values()) - 0.015)
        follow = np.array([max([float(B[i] @ B[j]) for j in (i - loop, i + loop) if 0 <= j < n], default=1.0) for i in range(n)])
        mid = np.median(follow)
        floor = mid - max(0.08, 2.0 * 1.48 * np.median(np.abs(follow - mid)))
        for i in range(1, n):
            if follow[i] < floor and follow[i - 1] >= floor and level[i] > 0.1:
                changes.append({'t': bars[i]['start'], 'kind': 'detour', 's': float(np.clip((mid - follow[i]) * 3, 0.2, 1))})

    # the tune: which notes are sung in the four bars before and after each bar line
    power = np.sqrt((V ** 2).sum(axis=0))
    notes = np.zeros((n, 45))
    for i, b in enumerate(bars):
        q = fr(b)
        np.add.at(notes[i], np.clip(np.round(pitch[q]).astype(int), 0, 44), power[q])
    notes = ndimage.gaussian_filter1d(notes, 0.7, axis=1)
    sung = np.array([b['vocals'] for b in bars])
    new = np.zeros(n)
    for i in range(2, n - 1):
        before, after = notes[max(0, i - 4):i].sum(axis=0), notes[i:i + 4].sum(axis=0)
        same = before @ after / (np.linalg.norm(before) * np.linalg.norm(after) + 1e-9)
        enter = np.clip((sung[i:i + 2].mean() - sung[max(0, i - 2):i].mean()) * 2.5, 0, 1)
        new[i] = max((1 - same) * np.clip(sung[i:i + 4].mean() * 4, 0, 1), enter)
    floor = max(0.3, np.percentile(new, 80))
    for i in range(2, n - 1):
        if new[i] >= floor and new[i] == new[max(0, i - 2):i + 3].max():
            changes.append({'t': bars[i]['start'], 'kind': 'melody', 's': float(np.clip(new[i], 0, 1))})
    for s in sections:
        del s['_a'], s['_b']
    # one change per moment, the most important kind first
    rank = {'section': 0, 'detour': 1, 'melody': 2}
    kept = []
    for c in sorted(changes, key=lambda c: (rank[c['kind']], -c['s'])):
        if all(abs(c['t'] - k['t']) > 1.0 for k in kept):
            kept.append(c)
    return sections, sorted(kept, key=lambda c: c['t'])


def analyze(stereo):
    n = len(stereo)
    dur = n / SR
    mid = stereo.mean(axis=1)
    V, S = separate_vocals(mid)
    # percussive / harmonic split of the full mix
    Z = stft(mid)
    A = np.abs(Z)
    Hm = ndimage.median_filter(A, size=(1, 17))
    Pm = ndimage.median_filter(A, size=(17, 1))
    perc = istft(Z * (Pm ** 2 / (Hm ** 2 + Pm ** 2 + 1e-9)), n)
    kick, snare, hats = band_env(perc, 35, 120), band_env(perc, 200, 2500), band_env(perc, 7000, SR / 2)
    onset = 1.0 * flux(kick) + 0.8 * flux(snare) + 0.4 * flux(hats)
    bpm, beats = track_beats(onset)
    H = np.maximum(0, S - V) * (Hm ** 2 / (Hm ** 2 + Pm ** 2 + 1e-9))[:, :S.shape[1]]
    chroma = beat_chroma(H, beats, dur)
    change = np.concatenate([[0], 1 - np.sum(chroma[1:] * chroma[:-1], axis=1)])
    phase = pick_downbeat(beats, norm(kick), norm(snare), change)

    t_env = np.arange(len(kick)) / RATE
    t_fr = np.arange(V.shape[1]) * HOP / SR
    voc = np.interp(t_env, t_fr, np.sqrt((V ** 2).sum(axis=0)))
    mix = np.interp(t_env, t_fr, np.sqrt((S ** 2).sum(axis=0)))
    # loud relative to the song AND to the backing at that moment
    vocal_level = norm(voc) * np.clip(voc / (mix + 1e-9) / 0.35, 0, 1)
    pitch = np.interp(t_env, t_fr, vocal_pitch(V))

    kick_on, snare_on, hat_on = onsets(kick), onsets(snare), onsets(hats, gap=0.07, k=0.6)
    sung = phrases(vocal_level)
    voc_on = [(t, s) for t, s in onsets(ndimage.gaussian_filter1d(voc, 2), gap=0.18)
              if any(a - 0.05 <= t <= b for a, b in sung)]

    names, tension = chords(chroma)
    # a beat that is (nearly) silent or a lone stab has no chord worth reading
    loud = norm(mix)
    quiet = [loud[int(a * RATE):max(int(a * RATE) + 1, int(b * RATE))].mean() < 0.15
             for a, b in zip(beats, np.append(beats[1:], dur))]
    for i, q in enumerate(quiet):
        if q:
            tension[i] = 0
            if names[i][1].startswith('sus'):
                names[i] = (names[i][0], 'maj')
    chord_list = []
    for i, (r, q) in enumerate(names):
        end = float(beats[i + 1]) if i + 1 < len(beats) else dur
        if chord_list and chord_list[-1]['_k'] == (r, q):
            chord_list[-1]['end'] = end
            chord_list[-1]['_t'].append(tension[i])
        else:
            chord_list.append({'_k': (r, q), '_t': [tension[i]], 'start': float(beats[i]), 'end': end,
                               'name': NOTES[r] + {'maj': '', 'min': 'm'}.get(q, q),
                               'suspended': q.startswith('sus')})
    for c in chord_list:
        del c['_k']
        c['tension'] = float(np.mean(c.pop('_t')))

    # bars, and the eight hi-hat slots inside each bar
    bars = []
    first = beats[phase::4]
    for i, a in enumerate(first):
        b = float(first[i + 1]) if i + 1 < len(first) else float(a + 240 / bpm)
        if b > dur + 0.05:
            break
        inside = [float(x) for x in beats if a - 1e-6 <= x < b - 1e-6]
        slots = []
        for s in range(8):
            want = a + (b - a) * s / 8
            hit = min(hat_on, key=lambda h: abs(h[0] - want), default=None)
            real = hit is not None and abs(hit[0] - want) < 0.06
            slots.append({'n': s + 1, 't': float(hit[0]) if real else float(want),
                          'strength': float(hit[1]) if real else 0.0})
        m = slice(int(a * RATE), max(int(a * RATE) + 1, int(b * RATE)))
        dens = lambda ons: sum(s for t, s in ons if a - 0.03 <= t < b - 0.03)
        bars.append({'start': float(a), 'end': b, 'beats': inside, 'hats': slots,
                     'drums': float(dens(kick_on) + dens(snare_on)), 'hatDensity': float(dens(hat_on)),
                     'vocals': float(vocal_level[m].mean()), 'energy': float(norm(mix)[m].mean())})

    sections, changes = feeling(bars, S, V, np.interp(t_fr, t_env, pitch), beats, chroma)

    # --- the 3D path ---------------------------------------------------------------------------
    smooth = lambda v, sec: ndimage.gaussian_filter1d(v, sec * RATE)
    beat_pos = np.interp(t_env, beats, np.arange(len(beats)))
    drums = np.maximum(norm(kick), norm(snare))
    x = np.sin(np.pi * beat_pos) * (0.15 + 0.85 * smooth(drums, 0.12))
    y = 0.45 * np.sin(2 * np.pi * beat_pos) * (0.1 + 0.9 * smooth(norm(hats), 0.06))
    astray = np.zeros_like(x)
    for c in chord_list:
        if c['suspended']:
            astray[int(c['start'] * RATE):int(c['end'] * RATE)] = 0.5 + 0.5 * c['tension']
    astray = smooth(astray, 0.22)
    active = np.clip(smooth(vocal_level, 0.15) / 0.25, 0, 1)
    sung_pitch = pitch[vocal_level > 0.2]
    centre = float(np.median(sung_pitch)) if len(sung_pitch) else 0.0
    z = active * (0.35 + np.clip((smooth(pitch, 0.08) - centre) / 12, -0.35, 1)) + 0.4 * smooth(vocal_level, 0.1)

    r3 = lambda v: [round(float(q), 3) for q in v]
    step = RATE // 25
    ev = lambda ons: [{'t': round(t, 3), 's': round(s, 3)} for t, s in ons]
    return {
        'ok': True, 'duration': round(dur, 3), 'bpm': round(bpm, 2), 'beats': r3(beats), 'bars': bars,
        'kicks': ev(kick_on), 'snares': ev(snare_on), 'hats': ev(hat_on), 'vocalOnsets': ev(voc_on),
        'phrases': [{'start': round(a, 3), 'end': round(b, 3)} for a, b in sung],
        'chords': [{**c, 'start': round(c['start'], 3), 'end': round(c['end'], 3), 'tension': round(c['tension'], 3)}
                   for c in chord_list],
        'curves': {'rate': 25, 'kick': r3(norm(kick)[::step]), 'snare': r3(norm(snare)[::step]),
                   'hats': r3(norm(hats)[::step]), 'vocals': r3(vocal_level[::step]), 'energy': r3(norm(mix)[::step])},
        'sections': [{k: round(v, 3) for k, v in s.items()} for s in sections],
        'changes': [{**c, 't': round(c['t'], 3), 's': round(c['s'], 3)} for c in changes],
        'path': {'rate': 25, 'x': r3((x)[::step]), 'y': r3((y + astray)[::step]), 'z': r3(z[::step]),
                 'astray': r3(astray[::step])},
    }


if __name__ == '__main__':
    try:
        audio = decode(sys.argv[1])
        if len(audio) < SR * 4:
            raise ValueError('The song is shorter than four seconds.')
        print(json.dumps(analyze(audio)))
    except Exception as e:  # reported to the app as JSON
        print(json.dumps({'ok': False, 'error': f'{type(e).__name__}: {e}'}))
