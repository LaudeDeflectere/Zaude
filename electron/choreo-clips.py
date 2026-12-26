#!/usr/bin/env python3
"""Choreo Edit clip analysis: how every frame of a video moves.

  choreo-clips.py <video> [<video> ...]   -> one JSON line per video on stdout

Measures motion per frame at 24 fps, its on-screen direction and push in/out, brightness, where an
action can be entered or left without chopping it, how the clip begins and ends, and internal cuts (a file with a cut inside is treated as several shots). numpy, scipy and ffmpeg only.
"""
import json
import subprocess
import sys

import numpy as np
from scipy import ndimage

FPS, W, H = 24, 96, 54
MAX_SEC = 600


def frames(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-t', str(MAX_SEC), '-an',
                          '-vf', f'fps={FPS},scale={W}:{H}:flags=area', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
                         stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32) / 255


def zoom(a, b):
    """Push in (+) or pull out (-) from a to b: do the picture's halves move apart or together?"""
    halves = lambda f: (f[:, :W // 2], f[:, W // 2:], f[:H // 2], f[H // 2:])
    l, r, t, d = (shift(p, q) for p, q in zip(halves(a), halves(b)))
    return ((r[0] - l[0]) + (d[1] - t[1])) / 2


def entrances(motion, cuts, n):
    """[(frame, roughness 0..1)]: 0 where nothing is under way, 1 in the middle of a movement."""
    slow = ndimage.gaussian_filter1d(motion, 4)
    rough = lambda v: float(np.clip((v - 0.015) / (max(np.percentile(slow, 95), 0.045) - 0.015), 0, 1))   # small movements are easy to cut
    points = {0: 0.0, n: 0.0, **{c: 0.0 for c in cuts}}
    low = [i for i in range(6, n - 6) if slow[i] == slow[i - 6:i + 7].min()]
    for i in sorted(low, key=lambda i: slow[i]) + list(range(12, n - 6, 12)):
        if all(abs(i - p) >= 6 for p in points):
            points[i] = rough(slow[i])
    return [[int(p), round(v, 3)] for p, v in sorted(points.items())]


def shift(a, b):
    """Dominant screen movement a -> b as fractions of the frame (phase correlation)."""
    H, W = a.shape
    win = np.outer(np.hanning(H), np.hanning(W))
    X = np.fft.rfft2((b - b.mean()) * win) * np.conj(np.fft.rfft2((a - a.mean()) * win))
    c = np.fft.irfft2(X / (np.abs(X) + 1e-3), s=(H, W))
    y, x = np.unravel_index(np.argmax(c), c.shape)
    y, x = (y - H if y > H / 2 else y), (x - W if x > W / 2 else x)
    return (x / W, y / H) if abs(x) < W / 4 and abs(y) < H / 4 else (0.0, 0.0)


def analyze(path):
    r = lambda v, k=4: [round(float(q), k) for q in v]
    rgb = frames(path)
    n = len(rgb)
    if n < 6:
        raise ValueError('The video is too short to analyse.')
    g = rgb.mean(axis=3)
    diff = np.concatenate([[0], np.abs(np.diff(g, axis=0)).mean(axis=(1, 2))])
    # a cut changes the picture far more than its neighbours do AND changes the colour histogram
    hist = np.array([np.histogramdd(f.reshape(-1, 3), bins=(6, 6, 6), range=((0, 1),) * 3)[0].ravel() for f in rgb]) / (W * H)
    dh = np.concatenate([[0], np.abs(np.diff(hist, axis=0)).sum(axis=1) / 2])
    local = ndimage.median_filter(diff, size=9)
    cuts = [int(i) for i in np.flatnonzero((dh > 0.35) & (diff > 0.05) & (diff > 3 * local + 0.02)) if 4 < i < n - 4]
    edges = [0]
    for c in cuts + [n]:
        if c - edges[-1] >= 8:
            edges.append(c)
    edges[-1] = n
    # anime is often drawn on twos or threes, so held frames are averaged out
    clean = diff.copy()
    for c in cuts:
        clean[c] = local[c]
    motion = ndimage.gaussian_filter1d(ndimage.uniform_filter1d(clean, 3), 0.8)
    flow = np.array([(0.0, 0.0)] * 3 + [shift(g[i - 3], g[i]) for i in range(3, n)])
    flow = ndimage.uniform_filter1d(flow, 5, axis=0)
    push = ndimage.uniform_filter1d(np.array([0.0] * 6 + [zoom(g[i - 6], g[i]) / 2 for i in range(6, n)]), 9)
    small = lambda f: r(f.reshape(9, H // 9, 16, W // 16).mean(axis=(1, 3)).ravel(), 2)
    luma = g.mean(axis=(1, 2))
    # a coarse picture signature, to tell which shots belong to the same scene
    look = lambda a, b: r(np.histogramdd(rgb[a:b].reshape(-1, 3), bins=(4, 4, 4), range=((0, 1),) * 3)[0].ravel() / ((b - a) * W * H), 3)
    shots = []
    for a, b in zip(edges[:-1], edges[1:]):
        shots.append({'from': int(a), 'to': int(b), 'motion': round(float(motion[a:b].mean()), 4),
                      'luma': round(float(luma[a:b].mean()), 3), 'look': look(a, b)})
    return {'ok': True, 'path': path, 'fps': FPS, 'frames': n, 'motion': r(motion), 'dx': r(flow[:, 0], 3),
            'dy': r(flow[:, 1], 3), 'dz': r(push, 3),
            'points': entrances(motion, cuts, n), 'first': small(g[0]), 'last': small(g[-1]), 'luma': r(luma, 3), 'shots': shots}


for p in sys.argv[1:]:
    try:
        print(json.dumps(analyze(p)), flush=True)
    except Exception as e:
        print(json.dumps({'ok': False, 'path': p, 'error': f'{type(e).__name__}: {e}'}), flush=True)
