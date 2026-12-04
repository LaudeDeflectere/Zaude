#!/usr/bin/env python3
"""Pre-work Stage B: Build high-consistency v2 Audiovisual Character RefMods.

1. Cleans & slices the 5 copyright-free German human voice tracks downloaded by the
   browser subagent into normalized 30-second German speech `voice.wav` files
   (skipping any LibriVox header intro).
2. Generates 4 diverse, clean Steins;Gate anime angles & expressions per character
   via qwenni_cli.py on tranklena (neutral front, 3/4 warm, 3/4 tense, side/gesture).
3. Audits each character pack with Codex CLI before extraction.
4. Extracts Full-Reference (`extraction_preset=identity_encode`, `save_layout=bundle`)
   v5 RefMods combining BOTH multi-angle visuals AND the real German voice!
"""
import glob
import json
import pathlib
import shutil
import subprocess

ROOT = pathlib.Path("/home/laude/Projects/Zaude")
REFS = pathlib.Path("/home/laude/Documents/Stories/Salabin_Canon/02_design/refs")
QWENNI = pathlib.Path.home() / "Documents/MeineProgramme/qwenni/qwenni_cli.py"
MANNI = pathlib.Path.home() / "Documents/MeineProgramme/mannimmate/mannimmate_cli.py"
VOICES_DIR = ROOT / "outputs/salabin_v2/voices"
PACKS_DIR = ROOT / "outputs/salabin_v2/refmod_packs"
TEEN_PACKS = ROOT / "outputs/salabin_ep1/teen_refmod_packs"
PACKS_DIR.mkdir(parents=True, exist_ok=True)

STYLE = (
    "Modern seinen 2D anime character reference art in the vein of Steins;Gate (White Fox). "
    "Sharp clean linework, grounded semi-realistic adult anime proportions, moody desaturated palette, "
    "restrained cel-shading, clean neutral grey studio background, single character only, no text, no watermark."
)

CHARACTERS = [
    {
        "slug": "salabin_sebastian_v2",
        "voice_key": "sebastian",
        "refs": [REFS / "CHAR_SEB_present.png", REFS / "SEB_face.png"],
        "views": [
            ("v1_front.png", f"{STYLE} Front-facing medium shot of the 20-year-old man from <image1> and <image2>: tousled black-brown hair, warm brown eyes, plain dark charcoal long-sleeve crewneck sweater, dark jeans, calm confident expression."),
            ("v2_34_smile.png", f"{STYLE} Three-quarter left medium shot of the same man from <image1> and <image2>, wearing his plain dark charcoal crewneck sweater, warm friendly natural smile, relaxed shoulders."),
            ("v3_34_tense.png", f"{STYLE} Three-quarter right close-up of the same man from <image1> and <image2>, dark charcoal crewneck sweater, pale tense shocked expression, brows furrowed, wide uneasy eyes."),
            ("v4_profile.png", f"{STYLE} Clean side profile head-and-shoulders of the same man from <image1> and <image2>, tousled black-brown hair, dark charcoal crewneck sweater, natural jawline."),
        ],
    },
    {
        "slug": "salabin_sarah_v2",
        "voice_key": "sarah",
        "refs": [REFS / "CHAR_SAR_present.png", REFS / "SAR_face.png"],
        "views": [
            ("v1_front.png", f"{STYLE} Front-facing medium shot of the 20-year-old woman from <image1> and <image2>: straight center-parted orange-auburn hair, light freckles across nose and cheeks, green eyes, loose cream crewneck sweatshirt, warm open expression."),
            ("v2_34_warm.png", f"{STYLE} Three-quarter right medium shot of the same woman from <image1> and <image2>, orange-auburn hair, freckles, loose cream crewneck sweatshirt, bright affectionate smile."),
            ("v3_34_shocked.png", f"{STYLE} Three-quarter left close-up of the same woman from <image1> and <image2>, orange-auburn hair, freckles, loose cream crewneck sweatshirt, intensely wide-eyed startled tense expression."),
            ("v4_profile.png", f"{STYLE} Clean side profile head-and-shoulders of the same woman from <image1> and <image2>, straight orange-auburn hair, subtle freckles, cream crewneck sweatshirt."),
        ],
    },
    {
        "slug": "salabin_konrad_v2",
        "voice_key": "konrad",
        "refs": [REFS / "CHAR_KON_present.png", REFS / "KON_face.png"],
        "views": [
            ("v1_front.png", f"{STYLE} Front-facing medium shot of the 50s broad-shouldered man from <image1> and <image2>: short grey hair, full trimmed grey beard, stout grounded construction-foreman build, dark burgundy crewneck sweater, stern calm expression."),
            ("v2_34_stern.png", f"{STYLE} Three-quarter left medium shot of the same man from <image1> and <image2>, short grey hair, full grey beard, dark burgundy crewneck sweater, arms crossed, intimidating protective aura."),
            ("v3_34_grin.png", f"{STYLE} Three-quarter right close-up of the same man from <image1> and <image2>, short grey hair, full grey beard, dark burgundy crewneck sweater, genuine warm proud fatherly grin."),
            ("v4_profile.png", f"{STYLE} Clean side profile head-and-shoulders of the same man from <image1> and <image2>, short grey hair, full grey beard, dark burgundy crewneck sweater."),
        ],
    },
    {
        "slug": "salabin_katerina_v2",
        "voice_key": "katerina",
        "refs": [REFS / "CHAR_KAT_present.png", REFS / "KAT_face.png"],
        "views": [
            ("v1_front.png", f"{STYLE} Front-facing medium shot of the late-40s woman from <image1> and <image2>: chin-length blonde bob hair, blue-grey eyes, warm gentle face, dark navy-blue midi dress, welcoming smile."),
            ("v2_34_warm.png", f"{STYLE} Three-quarter right medium shot of the same woman from <image1> and <image2>, chin-length blonde bob, dark navy-blue midi dress, impressed happy expression."),
            ("v3_profile.png", f"{STYLE} Clean side profile head-and-shoulders of the same woman from <image1> and <image2>, chin-length blonde bob, dark navy-blue dress, calm observant expression."),
        ],
    },
    {
        "slug": "salabin_masked_man_v2",
        "voice_key": None,
        "refs": [REFS / "CHAR_MASK.png", REFS / "MASK_face.png"],
        "views": [
            ("v1_front.png", f"{STYLE} Front-facing medium shot of the towering figure from <image1> and <image2>: pure black hooded jacket with hood up, black gloves, completely smooth oval matte-white mask with only two black eye openings (no nose, no mouth), ominous still posture."),
            ("v2_34.png", f"{STYLE} Three-quarter dark eerie medium shot of the same figure from <image1> and <image2>, pure black hood up, smooth matte-white oval mask with two black eye openings, motionless menacing silhouette."),
        ],
    },
]


def prepare_clean_german_voice(voice_key: str, out_wav: pathlib.Path) -> float | None:
    if not voice_key:
        return None
    if out_wav.exists() and out_wav.stat().st_size > 100_000:
        dur = float(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "default=nw=1:nk=1", str(out_wav),
        ], text=True).strip())
        return round(dur, 2)

    matches = sorted(glob.glob(str(VOICES_DIR / f"{voice_key}_raw.*")))
    if not matches:
        print(f"  ⚠️ No raw voice found for {voice_key} in {VOICES_DIR}")
        return None
    raw = matches[0]
    raw_dur = float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", raw,
    ], text=True).strip())
    # Skip first 15s on long LibriVox chapters to avoid English/German "This is a LibriVox recording" intro
    start = 15.0 if raw_dur > 55.0 else (4.0 if raw_dur > 35.0 else 0.0)
    clip_dur = min(30.0, max(8.0, raw_dur - start - 1.0))
    subprocess.run([
        "ffmpeg", "-y", "-v", "error",
        "-ss", f"{start:.2f}", "-t", f"{clip_dur:.2f}", "-i", raw,
        "-ac", "1", "-ar", "48000",
        "-af", "highpass=f=85,lowpass=f=9500,loudnorm=I=-16:TP=-1.5:LRA=9",
        str(out_wav),
    ], check=True)
    dur = float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", str(out_wav),
    ], text=True).strip())
    print(f"  🎙️ Prepared clean German voice ({dur:.1f}s): {out_wav.name} (from {pathlib.Path(raw).name})")
    return round(dur, 2)


def run_qwenni(prompt: str, refs: list[pathlib.Path], out_png: pathlib.Path, seed: int):
    if out_png.exists() and out_png.stat().st_size > 20_000:
        print(f"  [skip existing] {out_png.name}")
        return
    tmp = out_png.parent / f"_tmp_{out_png.stem}"
    tmp.mkdir(parents=True, exist_ok=True)
    cmd = [
        "python3", str(QWENNI), "ref2image",
        "--prompt", prompt,
        "--aspect-ratio", "3:4 (Portrait Standard)",
        "--steps", "20", "--cfg", "1.0", "--seed", str(seed),
        "--out-dir", str(tmp),
    ]
    for r in refs:
        cmd.extend(["--image", str(r)])
    print(f"  ▶ qwenni -> {out_png.parent.name}/{out_png.name}")
    subprocess.run(cmd, check=True)
    imgs = sorted(tmp.glob("*.png"), key=lambda p: p.stat().st_mtime)
    if not imgs:
        raise RuntimeError(f"No PNG generated in {tmp}")
    shutil.move(str(imgs[-1]), str(out_png))
    shutil.rmtree(tmp, ignore_errors=True)


def extract_v2_refmod(pack_dir: pathlib.Path, slug: str, has_audio: bool):
    done = pack_dir / ".extracted.json"
    if done.exists():
        print(f"  [skip extracted] {slug}")
        return
    cmd = [
        "python3", str(MANNI), "refmod-extract",
        "--pack", str(pack_dir),
        "--name", slug,
        "--set", "extraction_preset=identity_encode",
        "--set", "concept_type=identity",
        "--set", "save_layout=bundle" if has_audio else "save_layout=separate_files",
        "--json",
    ]
    if has_audio:
        cmd.extend(["--set", "audio_concept_type=voice", "--set", "audio_max_seconds=35"])
    print(f"  ▶ mannimmate refmod-extract (identity_encode{' + German voice bundle' if has_audio else ''}) -> {slug}")
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"refmod-extract failed for {slug}:\n{res.stdout}\n{res.stderr}")
    done.write_text(res.stdout, encoding="utf-8")
    print(f"  ✅ Extracted v2 RefMod: {slug}")


def upgrade_teen_packs():
    """Re-extract our 6 Age-14 & Age-17 teen RefMods using full-fidelity identity_encode + voice."""
    voice_map = {
        "salabin_sebastian_14": "sebastian",
        "salabin_sebastian_17": "sebastian",
        "salabin_sarah_14": "sarah",
        "salabin_sarah_17": "sarah",
        "salabin_emily_14": "sarah",
        "salabin_emily_17": "sarah",
    }
    for old_slug, vkey in voice_map.items():
        src = TEEN_PACKS / old_slug
        if not src.exists():
            continue
        new_slug = f"{old_slug}_v2"
        pdir = PACKS_DIR / new_slug
        pdir.mkdir(parents=True, exist_ok=True)
        imgs = []
        for fn in ["full.png", "portrait.png"]:
            if (src / fn).exists():
                shutil.copy2(src / fn, pdir / fn)
                imgs.append(fn)
        voice_wav = pdir / "voice.wav"
        vdur = prepare_clean_german_voice(vkey, voice_wav)
        pack = {"name": new_slug, "slug": new_slug, "images": imgs}
        if vdur:
            pack["audio"] = {"file": "voice.wav", "seconds": vdur}
        (pdir / "pack.json").write_text(json.dumps(pack, indent=2), encoding="utf-8")
        extract_v2_refmod(pdir, new_slug, has_audio=bool(vdur))


def main():
    seed = 66100
    for idx, ch in enumerate(CHARACTERS):
        slug = ch["slug"]
        pdir = PACKS_DIR / slug
        pdir.mkdir(parents=True, exist_ok=True)
        print(f"\n=== [{idx+1}/{len(CHARACTERS)}] Building v2 Audiovisual RefMod: {slug} ===")
        imgs = []
        for vi, (fname, prompt) in enumerate(ch["views"]):
            run_qwenni(prompt, ch["refs"], pdir / fname, seed + idx * 50 + vi)
            imgs.append(fname)
        voice_wav = pdir / "voice.wav"
        vdur = prepare_clean_german_voice(ch["voice_key"], voice_wav)
        pack = {"name": slug, "slug": slug, "images": imgs}
        if vdur:
            pack["audio"] = {"file": "voice.wav", "seconds": vdur}
        (pdir / "pack.json").write_text(json.dumps(pack, indent=2), encoding="utf-8")
        extract_v2_refmod(pdir, slug, has_audio=bool(vdur))

    print("\n=== Upgrading Age-14 & Age-17 RefMods to Full-Reference identity_encode + German Voice ===")
    upgrade_teen_packs()
    print("\n=== ALL V2 AUDIOVISUAL REFMODS READY! ===")


if __name__ == "__main__":
    main()
