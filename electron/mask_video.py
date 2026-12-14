#!/usr/bin/env python3
"""AI subject cutout for Zaude: removes background from a video or image using rembg
and outputs a transparent VP9 WebM (yuva420p) or PNG with alpha channel.
Emits JSON progress lines on stdout: {"progress": 0..1, "frame": i, "total": n}
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from rembg import new_session, remove


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def probe_video(path):
    cmd = [
        "ffprobe", "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,nb_frames:stream_side_data=rotation:format=duration",
        "-of", "json",
        path,
    ]
    out = subprocess.check_output(cmd, text=True)
    info = json.loads(out)
    stream = (info.get("streams") or [{}])[0]
    w = int(stream.get("width") or 0)
    h = int(stream.get("height") or 0)
    rot = 0
    for sd in stream.get("side_data_list") or []:
        if "rotation" in sd:
            rot = int(sd["rotation"])
    if abs(rot) in (90, 270):
        w, h = h, w
    fps_str = stream.get("r_frame_rate") or "24/1"
    if "/" in fps_str:
        num, den = fps_str.split("/", 1)
        fps = float(num) / max(1.0, float(den))
    else:
        fps = float(fps_str)
    dur = float((info.get("format") or {}).get("duration") or 0)
    nb = stream.get("nb_frames")
    total = int(nb) if (nb and str(nb).isdigit()) else max(1, int(round(dur * fps)))
    return w, h, fps, dur, total


def refine_mask(mask_img, feather=0, erode=0):
    m = mask_img.convert("L")
    arr = np.asarray(m, dtype=np.float32)
    # Suppress faint background ghosting (<15) and solidify foreground (>235)
    arr = np.clip((arr - 15.0) * (255.0 / 220.0), 0.0, 255.0)
    m = Image.fromarray(arr.astype(np.uint8), mode="L")
    if erode > 0:
        size = max(3, int(erode) * 2 + 1)
        m = m.filter(ImageFilter.MinFilter(size=size))
    elif erode < 0:
        size = max(3, int(-erode) * 2 + 1)
        m = m.filter(ImageFilter.MaxFilter(size=size))
    if feather > 0:
        m = m.filter(ImageFilter.GaussianBlur(radius=float(feather)))
    return m


def process_image(in_path, out_path, session, feather, erode):
    emit({"progress": 0.1, "frame": 0, "total": 1, "message": "Cutting out subject..."})
    img = Image.open(in_path).convert("RGBA")
    mask = remove(img, session=session, only_mask=True)
    mask = refine_mask(mask, feather=feather, erode=erode)
    r, g, b, _ = img.split()
    out_img = Image.merge("RGBA", (r, g, b, mask))
    out_img.save(out_path, format="PNG")
    emit({"progress": 1.0, "frame": 1, "total": 1, "message": "Done"})


def process_video(in_path, out_path, session, feather, erode):
    w, h, fps, dur, total = probe_video(in_path)
    if w <= 0 or h <= 0:
        raise RuntimeError(f"Could not probe video dimensions for {in_path}")
    # Ensure even dimensions for yuva420p
    ew = w - (w % 2)
    eh = h - (h % 2)

    dec_cmd = [
        "ffmpeg", "-v", "error", "-i", in_path,
        "-vf", f"scale={ew}:{eh}",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    enc_cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{ew}x{eh}", "-r", f"{fps:.6f}", "-i", "-",
        "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p",
        "-auto-alt-ref", "0", "-crf", "24", "-b:v", "0",
        "-deadline", "good", "-cpu-used", "4",
        "-an", out_path,
    ]

    dec = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE)
    enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE)
    frame_bytes = ew * eh * 3
    idx = 0
    try:
        while True:
            raw = dec.stdout.read(frame_bytes)
            if not raw or len(raw) < frame_bytes:
                break
            rgb = Image.frombytes("RGB", (ew, eh), raw)
            mask = remove(rgb, session=session, only_mask=True)
            mask = refine_mask(mask, feather=feather, erode=erode)
            rgba = rgb.convert("RGBA")
            rgba.putalpha(mask)
            enc.stdin.write(rgba.tobytes())
            idx += 1
            if idx == 1 or idx % 5 == 0 or idx >= total:
                emit({
                    "progress": min(0.98, idx / max(1, total)),
                    "frame": idx,
                    "total": max(idx, total),
                    "message": f"Masking frame {idx}/{max(idx, total)}",
                })
    finally:
        if dec.stdout:
            dec.stdout.close()
        if enc.stdin:
            enc.stdin.close()
        dec.wait()
        rc = enc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg VP9 alpha encode failed with exit code {rc}")
    emit({"progress": 1.0, "frame": idx, "total": idx, "message": "Done"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--model", default="birefnet-general")
    ap.add_argument("--feather", type=float, default=1.0)
    ap.add_argument("--erode", type=int, default=0)
    args = ap.parse_args()

    emit({"progress": 0.02, "frame": 0, "total": 1, "message": f"Loading {args.model}..."})
    session = new_session(args.model)

    ext = Path(args.input).suffix.lower()
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp"):
        process_image(args.input, args.output, session, args.feather, args.erode)
    else:
        process_video(args.input, args.output, session, args.feather, args.erode)


if __name__ == "__main__":
    main()
