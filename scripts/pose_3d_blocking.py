#!/usr/bin/env python3
"""Level 3 Pre-Work Escalation Tool: Pose articulated 3D character stand-ins
with explicit arm/hand choreography inside zuse_house_3d.blend so tricky shots
(handshake pull, nose boop, kiss + SD-card theft, 4-person dining table) have
100% locked spatial blocking before qwenni keyframe stylization -> video!

Usage:
    blender --background outputs/salabin_ep1/set3d/zuse_house_3d.blend \
      --python scripts/pose_3d_blocking.py -- --preset kiss_sd_theft --out outputs/salabin_v2/blocking/kiss_sd_theft_3d.png
"""
import math
import os
import sys
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
preset = "doorway_stare"
out_png = "outputs/salabin_v2/blocking/out.png"
for i, a in enumerate(argv):
    if a == "--preset" and i + 1 < len(argv):
        preset = argv[i + 1]
    elif a == "--out" and i + 1 < len(argv):
        out_png = argv[i + 1]
os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)


def mat(name, rgb):
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    m.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (*rgb, 1.0)
    return m


def part(name, loc, scale, material, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    o.data.materials.append(material)
    return o


def add_standin(name, base_xyz, yaw_deg=0.0, height=1.78, shirt_rgb=(0.15, 0.16, 0.18), hair_rgb=(0.08, 0.06, 0.05),
                left_arm_rot=(0, 0, 0), right_arm_rot=(0, 0, 0), sitting=False):
    """Build a clearly readable articulated 3D character stand-in with distinct left/right arms & head."""
    root = bpy.data.objects.new(f"StandIn_{name}", None)
    root.location = base_xyz
    root.rotation_euler = (0, 0, math.radians(yaw_deg))
    bpy.context.collection.objects.link(root)

    m_skin = mat(f"{name}_skin", (0.85, 0.68, 0.56))
    m_shirt = mat(f"{name}_shirt", shirt_rgb)
    m_pants = mat(f"{name}_pants", (0.12, 0.14, 0.22))
    m_hair = mat(f"{name}_hair", hair_rgb)

    s = height / 1.80
    hip_z = (0.55 if sitting else 0.92) * s
    torso_z = hip_z + 0.34 * s
    head_z = hip_z + 0.72 * s

    def child(obj):
        obj.parent = root
        return obj

    # Legs
    if sitting:
        child(part(f"{name}_legs", (0, 0.22 * s, hip_z - 0.10 * s), (0.36 * s, 0.50 * s, 0.22 * s), m_pants))
    else:
        child(part(f"{name}_legL", (-0.11 * s, 0, hip_z * 0.5), (0.15 * s, 0.16 * s, hip_z), m_pants))
        child(part(f"{name}_legR", (0.11 * s, 0, hip_z * 0.5), (0.15 * s, 0.16 * s, hip_z), m_pants))

    # Torso & Head + Hair cap
    child(part(f"{name}_torso", (0, 0, torso_z), (0.42 * s, 0.24 * s, 0.54 * s), m_shirt))
    child(part(f"{name}_head", (0, 0, head_z), (0.20 * s, 0.22 * s, 0.24 * s), m_skin))
    child(part(f"{name}_hair", (0, -0.02 * s, head_z + 0.06 * s), (0.22 * s, 0.24 * s, 0.16 * s), m_hair))

    # Left & Right Arms (pivoted near shoulders, pointing forward when x-rotated)
    l_sh = (-0.27 * s, 0.0, torso_z + 0.16 * s)
    r_sh = (0.27 * s, 0.0, torso_z + 0.16 * s)
    for side, sh, arot in [("L", l_sh, left_arm_rot), ("R", r_sh, right_arm_rot)]:
        piv = bpy.data.objects.new(f"{name}_armPiv_{side}", None)
        piv.location = sh
        piv.rotation_euler = tuple(math.radians(a) for a in arot)
        piv.parent = root
        bpy.context.collection.objects.link(piv)
        arm = part(f"{name}_arm_{side}", (0, 0, -0.26 * s), (0.11 * s, 0.11 * s, 0.52 * s), m_shirt)
        arm.parent = piv
        hand = part(f"{name}_hand_{side}", (0, 0, -0.54 * s), (0.09 * s, 0.11 * s, 0.10 * s), m_skin)
        hand.parent = piv
    return root


def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


PRESETS = {
    "doorway_stare": {
        "cam": ((2.25, 2.35, 1.58), (1.50, -0.10, 1.48), 32),
        "cast": [
            ("Konrad", (1.45, 0.55, 0.06), 165, 1.80, (0.35, 0.08, 0.10), (0.55, 0.55, 0.55), (10, 0, 0), (10, 0, 0), False),
            ("Sebastian", (1.55, -0.55, 0.16), -15, 1.85, (0.14, 0.15, 0.17), (0.07, 0.05, 0.04), (55, 0, 20), (15, 0, 0), False),
        ],
    },
    "handshake_pull": {
        "cam": ((2.35, 1.55, 1.52), (1.50, 0.10, 1.38), 38),
        "cast": [
            ("Konrad", (1.35, 0.48, 0.06), 155, 1.80, (0.35, 0.08, 0.10), (0.55, 0.55, 0.55), (10, 0, 0), (78, 0, -15), False),
            ("Sebastian", (1.62, -0.22, 0.12), -25, 1.85, (0.14, 0.15, 0.17), (0.07, 0.05, 0.04), (50, 0, 20), (75, 0, 15), False),
        ],
    },
    "dining_four_seated": {
        "cam": ((3.45, 5.15, 1.62), (5.70, 7.15, 1.18), 28),
        "cast": [
            ("Konrad", (4.80, 6.10, 0.06), 10, 1.80, (0.35, 0.08, 0.10), (0.55, 0.55, 0.55), (40, 0, 0), (45, 0, 0), True),
            ("Katerina", (6.20, 6.10, 0.06), -10, 1.68, (0.08, 0.12, 0.28), (0.78, 0.68, 0.42), (35, 0, 0), (35, 0, 0), True),
            ("Sarah", (6.15, 7.65, 0.06), 170, 1.68, (0.85, 0.80, 0.72), (0.58, 0.22, 0.10), (45, 0, 0), (45, 0, 0), True),
            ("Sebastian", (4.85, 7.65, 0.06), -165, 1.85, (0.14, 0.15, 0.17), (0.07, 0.05, 0.04), (40, 0, 0), (40, 0, 0), True),
        ],
    },
    "nose_boop": {
        "cam": ((4.70, 4.90, 4.25), (6.50, 4.95, 4.18), 42),
        "cast": [
            ("Sebastian", (6.30, 5.20, 2.88), -110, 1.85, (0.14, 0.15, 0.17), (0.07, 0.05, 0.04), (20, 0, 0), (20, 0, 0), False),
            ("Sarah", (6.80, 4.75, 2.88), 65, 1.68, (0.85, 0.80, 0.72), (0.58, 0.22, 0.10), (15, 0, 0), (95, 0, -10), False),
        ],
    },
    "kiss_sd_theft": {
        "cam": ((5.40, 5.35, 4.20), (7.15, 4.50, 3.95), 40),
        "cast": [
            # Sebastian left hand up cupping Sarah's chin (95 deg), right hand angled back/down toward vanity camera (-35 deg)
            ("Sebastian", (6.82, 4.72, 2.88), -130, 1.85, (0.14, 0.15, 0.17), (0.07, 0.05, 0.04), (95, 0, 15), (38, -25, -20), False),
            ("Sarah", (7.12, 4.42, 2.88), 50, 1.68, (0.85, 0.80, 0.72), (0.58, 0.22, 0.10), (65, 0, 10), (65, 0, -10), False),
        ],
    },
}


def main():
    cfg = PRESETS.get(preset, PRESETS["doorway_stare"])
    for args in cfg["cast"]:
        add_standin(*args)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    cd = bpy.data.cameras.new("BlockCam")
    cd.lens = cfg["cam"][2]
    cam = bpy.data.objects.new("BlockCam", cd)
    bpy.context.collection.objects.link(cam)
    cam.location = cfg["cam"][0]
    look_at(cam, cfg["cam"][1])
    scene.camera = cam
    scene.render.filepath = os.path.abspath(out_png)
    bpy.ops.render.render(write_still=True)
    print(f"Rendered 3D hand-blocking frame ({preset}): {out_png}")


if __name__ == "__main__":
    main()
