#!/usr/bin/env python3
"""Generate Age-14 & Age-17 anime character sheets via qwenni_cli.py on tranklena,
extract them into real MiniMax-H3 RefMods via mannimmate_cli.py refmod-extract,
and render the crisp readable German smartphone cliffhanger UI insert.
"""
import json
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path("/home/laude/Projects/Zaude")
REFS = pathlib.Path("/home/laude/Documents/Stories/Salabin_Canon/02_design/refs")
QWENNI = pathlib.Path.home() / "Documents/MeineProgramme/qwenni/qwenni_cli.py"
MANNI = pathlib.Path.home() / "Documents/MeineProgramme/mannimmate/mannimmate_cli.py"
PACKS_DIR = ROOT / "outputs/salabin_ep1/teen_refmod_packs"
PACKS_DIR.mkdir(parents=True, exist_ok=True)

STYLE = (
    "Modern seinen 2D anime character design sheet in the vein of Steins;Gate (White Fox). "
    "Sharp clean linework, grounded semi-realistic anime proportions, moody desaturated color palette, "
    "restrained cel-shading, neutral soft grey studio background, no text, no watermark."
)

CHARACTERS = [
    {
        "slug": "salabin_sebastian_14",
        "refs": [REFS / "CHAR_SEB_child.png", REFS / "CHAR_SEB_present.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} 14-year-old teenage version of the boy from <image1> growing into <image2>. "
                "Slender early-teen boy, tousled black-brown hair, warm brown eyes, youthful 14-year-old face. "
                "Wearing a red-white-red horizontal striped football jersey (rot-weiss-rotes Fussballleiberl), "
                "dark blue jeans, and white sneakers. Full body standing front-three-quarter pose, clean studio background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 14-year-old boy bridging <image1> and <image2>. "
                "Tousled black-brown hair, warm brown eyes, wearing the red-white-red striped football jersey collar, "
                "relaxed friendly 14-year-old expression, neutral grey background."
            ),
        ],
    },
    {
        "slug": "salabin_sarah_14",
        "refs": [REFS / "CHAR_SAR_child.png", REFS / "CHAR_SAR_present.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} 14-year-old teenage version of the girl from <image1> growing into <image2>. "
                "Straight center-parted orange-auburn hair, light freckles across nose and cheeks, green eyes, "
                "athletic early-teen build. Wearing a casual cream-grey zip hoodie and dark jeans, white sneakers. "
                "Full body front-three-quarter pose, clean neutral grey background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 14-year-old girl bridging <image1> and <image2>. "
                "Straight center-parted orange-auburn hair, subtle freckles, bright green eyes, warm 14-year-old smile, "
                "cream-grey hoodie collar, neutral grey background."
            ),
        ],
    },
    {
        "slug": "salabin_emily_14",
        "refs": [REFS / "CHAR_EMI.png", REFS / "STYLE_ANCHOR_warm.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} Younger 14-year-old version of the blonde girl in <image1>, matching the anime style of <image2>. "
                "Shoulder-length straight blonde hair, green eyes, youthful 14-year-old face and slender early-teen build. "
                "Wearing a light casual white summer t-shirt, denim shorts, and sneakers. Full body front-three-quarter pose, neutral grey background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 14-year-old version of the blonde girl in <image1>. "
                "Shoulder-length straight blonde hair, green eyes, sweet friendly 14-year-old expression, neutral grey background."
            ),
        ],
    },
    {
        "slug": "salabin_sebastian_17",
        "refs": [REFS / "CHAR_SEB_present.png", REFS / "CHAR_SEB_child.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} 17-year-old late-teen version of the young man in <image1> (slightly younger than 20, older than <image2>). "
                "Tall lean 17-year-old boy, tousled black-brown hair, warm brown eyes. Wearing a dark charcoal zip hoodie "
                "over a plain grey t-shirt, dark blue jeans, and white sneakers. Full body front-three-quarter pose, neutral grey background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 17-year-old version of <image1>. "
                "Tousled black-brown hair, brown eyes, dark charcoal hoodie, slightly younger sharper jawline than 20, neutral grey background."
            ),
        ],
    },
    {
        "slug": "salabin_sarah_17",
        "refs": [REFS / "CHAR_SAR_present.png", REFS / "CHAR_SAR_child.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} 17-year-old late-teen version of the young woman in <image1> (slightly younger than 20, older than <image2>). "
                "Straight center-parted orange-auburn hair, light freckles, green eyes, athletic 17-year-old build. "
                "Wearing a casual light cream sweater and dark jeans. Full body front-three-quarter pose, neutral grey background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 17-year-old version of <image1>. "
                "Orange-auburn hair, freckles, green eyes, youthful 17-year-old face, neutral grey background."
            ),
        ],
    },
    {
        "slug": "salabin_emily_17",
        "refs": [REFS / "CHAR_EMI.png", REFS / "STYLE_ANCHOR_warm.png"],
        "views": [
            (
                "full.png",
                f"{STYLE} 17-year-old late-teen version of the blonde girl in <image1>, matching the anime style of <image2>. "
                "Shoulder-length straight blonde hair, green eyes, wearing a white summer dress under an open light-blue denim jacket. "
                "Full body front-three-quarter pose, neutral grey background."
            ),
            (
                "portrait.png",
                f"{STYLE} Close-up head-and-shoulders portrait of the 17-year-old blonde girl in <image1>. "
                "Shoulder-length straight blonde hair, green eyes, gentle warm expression, light-blue denim jacket over white dress, neutral grey background."
            ),
        ],
    },
]


def run_qwenni(prompt: str, ref_paths: list[pathlib.Path], out_png: pathlib.Path, seed: int):
    if out_png.exists() and out_png.stat().st_size > 20_000:
        print(f"  [skip existing] {out_png.name}")
        return
    tmp_dir = out_png.parent / f"_tmp_{out_png.stem}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "python3", str(QWENNI), "ref2image",
        "--prompt", prompt,
        "--aspect-ratio", "3:4 (Portrait Standard)",
        "--steps", "20", "--cfg", "1.0", "--seed", str(seed),
        "--out-dir", str(tmp_dir),
    ]
    for rp in ref_paths:
        cmd.extend(["--image", str(rp)])
    print(f"  ▶ qwenni -> {out_png.parent.name}/{out_png.name}")
    subprocess.run(cmd, check=True)
    imgs = sorted(tmp_dir.glob("*.png"), key=lambda p: p.stat().st_mtime)
    if not imgs:
        raise RuntimeError(f"qwenni produced no PNG in {tmp_dir}")
    shutil.move(str(imgs[-1]), str(out_png))
    shutil.rmtree(tmp_dir, ignore_errors=True)


def extract_refmod(pack_dir: pathlib.Path, slug: str):
    done_marker = pack_dir / ".extracted.json"
    if done_marker.exists():
        print(f"  [skip already extracted] {slug}")
        return
    print(f"  ▶ mannimmate refmod-extract -> {slug}")
    res = subprocess.run([
        "python3", str(MANNI), "refmod-extract",
        "--pack", str(pack_dir),
        "--name", slug,
        "--json",
    ], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"  ✗ refmod-extract failed for {slug}:\n{res.stdout}\n{res.stderr}")
        raise RuntimeError(f"refmod-extract failed for {slug}")
    done_marker.write_text(res.stdout, encoding="utf-8")
    print(f"  ✅ Extracted RefMod: {slug}")


def build_phone_insert():
    from PIL import Image, ImageDraw, ImageFont

    ins_dir = ROOT / "outputs/salabin_ep1/inserts"
    ins_dir.mkdir(parents=True, exist_ok=True)
    out = ins_dir / "phone_deleted_2018.png"
    W, H = 1280, 720
    img = Image.new("RGB", (W, H), (8, 12, 22))
    draw = ImageDraw.Draw(img)

    # Dark car cabin vignette + glowing phone bezel centered
    px0, py0, px1, py1 = 430, 36, 850, 684
    draw.rounded_rectangle((px0 - 8, py0 - 8, px1 + 8, py1 + 8), radius=38, fill=(24, 30, 44), outline=(70, 95, 130), width=3)
    draw.rounded_rectangle((px0, py0, px1, py1), radius=30, fill=(14, 18, 28))

    def font(sz, bold=False):
        for p in [
            "/usr/share/fonts/noto/NotoSans-Bold.ttf" if bold else "/usr/share/fonts/noto/NotoSans-Regular.ttf",
            "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/TTF/DejaVuSans.ttf",
        ]:
            if pathlib.Path(p).exists():
                return ImageFont.truetype(p, sz)
        return ImageFont.load_default()

    # Status bar + Chat header
    draw.text((px0 + 28, py0 + 18), "23:42", fill=(195, 210, 235), font=font(18, True))
    draw.text((px1 - 85, py0 + 18), "4G  68%", fill=(170, 190, 220), font=font(16))
    draw.rectangle((px0, py0 + 52, px1, py0 + 108), fill=(22, 30, 46))
    draw.text((px0 + 26, py0 + 68), "<  Mama", fill=(240, 246, 255), font=font(24, True))

    # Empty void at top + stark red/amber warning pill
    draw.rounded_rectangle((px0 + 36, py0 + 150, px1 - 36, py0 + 252), radius=14, fill=(42, 22, 28), outline=(210, 82, 92), width=2)
    draw.text((px0 + 58, py0 + 168), "VERLAUF ENDET HIER", fill=(255, 125, 132), font=font(18, True))
    draw.text((px0 + 58, py0 + 198), "Keine Nachrichten vor 2018", fill=(245, 235, 238), font=font(20, True))
    draw.text((px0 + 58, py0 + 225), "(Alle älteren Chats gelöscht)", fill=(195, 165, 170), font=font(15))

    # Date pill: 14. Juni 2018 (graduation year, age 19)
    draw.rounded_rectangle((px0 + 115, py0 + 292, px1 - 115, py0 + 324), radius=12, fill=(32, 42, 62))
    draw.text((px0 + 148, py0 + 299), "14. JUNI 2018", fill=(180, 205, 240), font=font(16, True))

    # First surviving message bubble
    draw.rounded_rectangle((px0 + 26, py0 + 344, px1 - 86, py0 + 422), radius=16, fill=(30, 42, 64))
    draw.text((px0 + 42, py0 + 358), "Gratuliere zur Matura, Schatz!", fill=(235, 242, 252), font=font(17))
    draw.text((px0 + 42, py0 + 386), "Wir sind so stolz auf dich.", fill=(205, 220, 240), font=font(16))

    draw.rounded_rectangle((px0 + 96, py0 + 442, px1 - 26, py0 + 506), radius=16, fill=(34, 88, 156))
    draw.text((px0 + 114, py0 + 458), "Danke Mama! Bin gleich daheim.", fill=(245, 250, 255), font=font(17))

    # Date pill: 2019
    draw.rounded_rectangle((px0 + 150, py0 + 532, px1 - 150, py0 + 562), radius=12, fill=(32, 42, 62))
    draw.text((px0 + 188, py0 + 538), "2019", fill=(180, 205, 240), font=font(16, True))

    draw.rounded_rectangle((px0 + 26, py0 + 580, px1 - 76, py0 + 640), radius=16, fill=(30, 42, 64))
    draw.text((px0 + 42, py0 + 596), "Wie war deine erste Woche an der Uni?", fill=(225, 235, 248), font=font(16))

    img.save(out)
    print(f"✅ Built readable German phone cliffhanger insert: {out}")


def main():
    build_phone_insert()
    base_seed = 44100
    for idx, ch in enumerate(CHARACTERS):
        slug = ch["slug"]
        pdir = PACKS_DIR / slug
        pdir.mkdir(parents=True, exist_ok=True)
        print(f"\n=== [{idx+1}/{len(CHARACTERS)}] Building {slug} ===")
        img_names = []
        for v_idx, (fname, prompt) in enumerate(ch["views"]):
            run_qwenni(prompt, ch["refs"], pdir / fname, seed=base_seed + idx * 100 + v_idx)
            img_names.append(fname)
        (pdir / "pack.json").write_text(json.dumps({
            "name": slug,
            "slug": slug,
            "images": img_names,
        }, indent=2), encoding="utf-8")
        extract_refmod(pdir, slug)
    print("\n=== ALL 6 TEEN REFMODS (AGE 14 & AGE 17) EXTRACTED! ===")


if __name__ == "__main__":
    main()
