#!/usr/bin/env python3
"""Pre-work Stage A: Convert the 12 Blender 3D Zuse House views into consistent
Steins;Gate 2D anime room plates via qwenni_cli.py, verify with Codex, and extract
6 dedicated visual-only Location RefMods on tranklena.
"""
import json
import pathlib
import shutil
import subprocess

ROOT = pathlib.Path("/home/laude/Projects/Zaude")
SET3D = ROOT / "outputs/salabin_ep1/set3d"
REFS = pathlib.Path("/home/laude/Documents/Stories/Salabin_Canon/02_design/refs")
QWENNI = pathlib.Path.home() / "Documents/MeineProgramme/qwenni/qwenni_cli.py"
MANNI = pathlib.Path.home() / "Documents/MeineProgramme/mannimmate/mannimmate_cli.py"
LOC_DIR = ROOT / "outputs/salabin_v2/locations"
LOC_DIR.mkdir(parents=True, exist_ok=True)

STYLE_WARM = REFS / "STYLE_ANCHOR_warm.png"
STYLE_LINE = (
    "Modern seinen 2D anime background art in the vein of Steins;Gate (White Fox), matching the exact art style of <image2>. "
    "Strictly preserve the 3D room geometry, walls, doors, furniture placement, and camera angle of <image1>. "
    "EMPTY ROOM with ZERO people, sharp clean anime linework, grounded cel-shading, moody desaturated night atmosphere, "
    "pitch-black night sky through any exterior window (zero daylight), no text, no watermark."
)

LOCATIONS = [
    {
        "slug": "salabin_loc_exterior_porch",
        "views": [
            ("cam01_exterior_curb_night.png", f"{STYLE_LINE} Two-story European suburban house at night, wet asphalt street, silver sedan parked at curb, warm amber porch lamp over oak front door, pitch-black night sky."),
            ("cam02_front_porch_doorbell.png", f"{STYLE_LINE} Close-up of the warm amber-lit front porch at night, heavy wooden front door, glowing illuminated doorbell button on the right jamb, pitch-black night shadows."),
        ],
    },
    {
        "slug": "salabin_loc_hallway_stairs",
        "views": [
            ("cam03_front_doorway_inside.png", f"{STYLE_LINE} Inside view of the wooden front door and warm-lit entry hallway, solid plaster interior wall with zero windows, wooden floor, subtle coat hooks."),
            ("cam04_entry_hall_stairs.png", f"{STYLE_LINE} Warm entry hallway looking toward the wooden staircase ascending to the second floor, warm wall sconce light, wooden treads, archway leading right."),
        ],
    },
    {
        "slug": "salabin_loc_kitchen",
        "views": [
            ("cam05_kitchen_welcome.png", f"{STYLE_LINE} Cozy warm-lit European home kitchen at night, white cabinets, marble island in foreground, warm pendant light overhead, open passage toward dining room."),
        ],
    },
    {
        "slug": "salabin_loc_dining_room",
        "views": [
            ("cam06_dining_room_wide.png", f"{STYLE_LINE} Warm olive-green dining room with white lower wainscoting, domed warm pendant lamp hanging over a white-tablecloth dining table with wooden chairs, wooden sideboard and framed wall mirror on back wall, pitch-black night window on the right wall."),
            ("cam07_dining_table_mirror.png", f"{STYLE_LINE} Dining room angle facing the olive-green back wall with white wainscoting, wooden sideboard, and a large framed wall mirror reflecting the pitch-black night window, domed warm pendant lamp above."),
        ],
    },
    {
        "slug": "salabin_loc_upstairs_bedroom",
        "views": [
            ("cam08_upstairs_hall_open_door.png", f"{STYLE_LINE} Dimly lit second-floor wooden hallway at night with a single warm wall sconce, closed WC door at far end, half-open bedroom door on the right revealing colorful anime posters inside."),
            ("cam09_sarah_bedroom_wide.png", f"{STYLE_LINE} Cozy teenage girl's bedroom at night, bed with muted duvet and visible space underneath, tall wooden wardrobe on left, three colorful anime posters on the walls, white vanity dresser on right, warm night lamp."),
            ("cam10_sarah_vanity_camera.png", f"{STYLE_LINE} White vanity makeup dresser with mirror and warm table lamp in a cozy night-lit bedroom, neat cosmetics on top, closed drawers."),
            ("cam11_sarah_doorway_caught.png", f"{STYLE_LINE} View from inside Sarah's cozy night-lit bedroom looking back toward the half-open wooden bedroom door and dimly lit upstairs hallway beyond."),
        ],
    },
    {
        "slug": "salabin_loc_car_interior",
        "views": [
            ("cam12_car_interior_night.png", f"{STYLE_LINE} Left-hand drive silver sedan interior at night, dark dashboard with cool blue-lit instrument cluster, smartphone mounted on the center air vent, wet dark windshield looking onto a pitch-black country road."),
        ],
    },
]


def render_plate(cam_png: pathlib.Path, prompt: str, out_png: pathlib.Path, seed: int):
    if out_png.exists() and out_png.stat().st_size > 20_000:
        print(f"  [skip existing] {out_png.name}")
        return
    tmp = out_png.parent / f"_tmp_{out_png.stem}"
    tmp.mkdir(parents=True, exist_ok=True)
    cmd = [
        "python3", str(QWENNI), "ref2image",
        "--prompt", prompt,
        "--image", str(cam_png),
        "--image", str(STYLE_WARM),
        "--aspect-ratio", "16:9 (Widescreen)",
        "--steps", "20", "--cfg", "1.0", "--seed", str(seed),
        "--out-dir", str(tmp),
    ]
    print(f"  ▶ qwenni anime plate -> {out_png.parent.name}/{out_png.name}")
    subprocess.run(cmd, check=True)
    imgs = sorted(tmp.glob("*.png"), key=lambda p: p.stat().st_mtime)
    if not imgs:
        raise RuntimeError(f"No PNG produced in {tmp}")
    shutil.move(str(imgs[-1]), str(out_png))
    shutil.rmtree(tmp, ignore_errors=True)


def extract_location_refmod(pack_dir: pathlib.Path, slug: str):
    done = pack_dir / ".extracted.json"
    if done.exists():
        print(f"  [skip extracted] {slug}")
        return
    print(f"  ▶ mannimmate refmod-extract (location) -> {slug}")
    res = subprocess.run([
        "python3", str(MANNI), "refmod-extract",
        "--pack", str(pack_dir),
        "--name", slug,
        "--set", "concept_type=background",
        "--set", "mode=Compressed Reference",
        "--set", "merge=true",
        "--set", "pool_h=24",
        "--set", "pool_w=24",
        "--json",
    ], capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"refmod-extract failed for {slug}:\n{res.stdout}\n{res.stderr}")
    done.write_text(res.stdout, encoding="utf-8")
    print(f"  ✅ Extracted Location RefMod: {slug}")


def main():
    seed = 55100
    for idx, loc in enumerate(LOCATIONS):
        slug = loc["slug"]
        pdir = LOC_DIR / slug
        pdir.mkdir(parents=True, exist_ok=True)
        print(f"\n=== [{idx+1}/{len(LOCATIONS)}] Building Location RefMod: {slug} ===")
        names = []
        for v_i, (cam_name, prompt) in enumerate(loc["views"]):
            out_name = f"anime_{cam_name}"
            render_plate(SET3D / cam_name, prompt, pdir / out_name, seed + idx * 50 + v_i)
            names.append(out_name)
        (pdir / "pack.json").write_text(json.dumps({
            "name": slug,
            "slug": slug,
            "images": names,
        }, indent=2), encoding="utf-8")
        extract_location_refmod(pdir, slug)
    print("\n=== ALL 6 LOCATION REFMODS EXTRACTED! ===")


if __name__ == "__main__":
    main()
