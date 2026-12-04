#!/usr/bin/env python3
"""Build Sarah & Konrad's 2-story 3D house (Zuse Family House, Night) in Blender 5.2
and render consistent 16:9 room-to-room camera views for Salabin Episode 1.

Run:
    blender --background --python scripts/build_zuse_house_3d.py -- --out outputs/salabin_ep1/set3d
"""
import math
import os
import sys
import bpy
from mathutils import Vector

# Parse --out argument after "--"
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out_dir = "outputs/salabin_ep1/set3d"
for i, a in enumerate(argv):
    if a == "--out" and i + 1 < len(argv):
        out_dir = argv[i + 1]
os.makedirs(out_dir, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, roughness=0.75, metallic=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and emission_strength > 0:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def add_box(name, loc, scale, mat, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    obj.data.materials.append(mat)
    return obj


def add_light(name, ltype, loc, energy, color=(1.0, 0.86, 0.65), size=0.4, rot=(0, 0, 0)):
    ldata = bpy.data.lights.new(name=name, type=ltype)
    ldata.energy = energy
    ldata.color = color
    if ltype == 'AREA':
        ldata.size = size
    elif ltype == 'POINT':
        ldata.shadow_soft_size = size
    obj = bpy.data.objects.new(name=name, object_data=ldata)
    obj.location = loc
    obj.rotation_euler = rot
    bpy.context.collection.objects.link(obj)
    return obj


def look_at(obj, target):
    direction = Vector(target) - obj.location
    rot_quat = direction.to_track_quat('-Z', 'Y')
    obj.rotation_euler = rot_quat.to_euler()


def build_house():
    clear_scene()
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'

    # Dark moody night world (NO bright daylight anywhere!)
    world = bpy.data.worlds.new("NightWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.008, 0.014, 0.032, 1.0)
    bg.inputs["Strength"].default_value = 0.35

    # Materials (locked to Salabin STYLE_GUIDE.md)
    m_asphalt = make_mat("Asphalt", (0.03, 0.035, 0.045), roughness=0.45)
    m_grass = make_mat("Grass", (0.03, 0.06, 0.035), roughness=0.95)
    m_stucco = make_mat("ExteriorStucco", (0.28, 0.25, 0.22), roughness=0.85)
    m_roof = make_mat("RoofTile", (0.12, 0.07, 0.06), roughness=0.7)
    m_wood_dark = make_mat("WoodDark", (0.14, 0.08, 0.045), roughness=0.55)
    m_wood_floor = make_mat("WoodFloor", (0.22, 0.13, 0.07), roughness=0.45)
    m_hall_wall = make_mat("HallWall", (0.48, 0.44, 0.37), roughness=0.85)
    m_olive_wall = make_mat("DiningOlive", (0.19, 0.27, 0.17), roughness=0.8)
    m_white_trim = make_mat("WhiteWainscot", (0.78, 0.76, 0.72), roughness=0.6)
    m_kitchen_cab = make_mat("KitchenCab", (0.75, 0.74, 0.70), roughness=0.4)
    m_marble = make_mat("Marble", (0.82, 0.81, 0.79), roughness=0.25)
    m_tablecloth = make_mat("Tablecloth", (0.84, 0.82, 0.78), roughness=0.85)
    m_mirror = make_mat("Mirror", (0.75, 0.82, 0.88), roughness=0.05, metallic=0.95)
    m_glass_night = make_mat("NightGlass", (0.015, 0.025, 0.05), roughness=0.08, metallic=0.2)
    m_bed_wall = make_mat("SarahWall", (0.34, 0.31, 0.38), roughness=0.85)
    m_duvet = make_mat("Duvet", (0.45, 0.32, 0.38), roughness=0.9)
    m_poster1 = make_mat("Poster1", (0.22, 0.48, 0.72), roughness=0.6)
    m_poster2 = make_mat("Poster2", (0.72, 0.28, 0.32), roughness=0.6)
    m_poster3 = make_mat("Poster3", (0.65, 0.52, 0.22), roughness=0.6)
    m_lamp_warm = make_mat("WarmLamp", (1.0, 0.85, 0.55), emission=(1.0, 0.82, 0.5), emission_strength=6.0)
    m_car_silver = make_mat("SilverCar", (0.45, 0.48, 0.52), roughness=0.22, metallic=0.8)
    m_car_dash = make_mat("CarDash", (0.04, 0.045, 0.055), roughness=0.6)
    m_blue_glow = make_mat("BlueCluster", (0.15, 0.55, 1.0), emission=(0.15, 0.55, 1.0), emission_strength=4.0)
    m_bell_glow = make_mat("BellGlow", (1.0, 0.8, 0.3), emission=(1.0, 0.8, 0.3), emission_strength=8.0)

    # ==========================================================
    # EXTERIOR GROUND, ROAD, LAWN & SEBASTIAN'S SILVER SEDAN
    # ==========================================================
    add_box("Lawn", (4.0, 4.0, -0.1), (26.0, 26.0, 0.2), m_grass)
    add_box("Street", (4.0, -7.5, -0.05), (26.0, 6.0, 0.12), m_asphalt)
    add_box("Walkway", (1.5, -2.5, -0.02), (1.6, 5.2, 0.08), m_asphalt)
    add_box("PorchStep", (1.5, -0.6, 0.08), (2.6, 1.4, 0.16), m_stucco)
    add_box("PorchCanopy", (1.5, -0.7, 2.55), (2.8, 1.5, 0.12), m_wood_dark)

    # Sebastian's Silver Sedan parked at the curb (y = -5.2)
    add_box("SedanBody", (4.8, -5.2, 0.55), (4.4, 1.8, 0.72), m_car_silver)
    add_box("SedanCabin", (4.6, -5.2, 1.15), (2.2, 1.55, 0.58), m_car_silver)
    add_box("SedanGlass", (4.6, -5.2, 1.15), (2.26, 1.58, 0.45), m_glass_night)

    # ==========================================================
    # HOUSE SHELL (x: 0..8.0, y: 0..9.5, 2 stories: z=0..2.8 & 2.8..5.6)
    # ==========================================================
    # Floors & Ceilings
    add_box("Floor_GF", (4.0, 4.75, 0.0), (8.2, 9.7, 0.12), m_wood_floor)
    add_box("Floor_2F", (4.0, 4.75, 2.8), (8.2, 9.7, 0.16), m_wood_floor)
    add_box("Ceiling_2F", (4.0, 4.75, 5.6), (8.2, 9.7, 0.16), m_white_trim)
    # Pitched Roof
    add_box("RoofL", (4.0, 2.3, 6.6), (8.8, 5.8, 0.18), m_roof, rot=(math.radians(24), 0, 0))
    add_box("RoofR", (4.0, 7.2, 6.6), (8.8, 5.8, 0.18), m_roof, rot=(math.radians(-24), 0, 0))

    # Exterior Walls (Front y=0 with front door opening at x=1.0..2.0)
    add_box("Wall_Front_L", (0.5, 0.0, 2.8), (1.0, 0.22, 5.6), m_stucco)
    add_box("Wall_Front_DoorTop", (1.5, 0.0, 3.9), (1.0, 0.22, 3.4), m_stucco)
    add_box("Wall_Front_R", (5.0, 0.0, 2.8), (6.0, 0.22, 5.6), m_stucco)
    # Front Door (slightly ajar / closed frame + illuminated doorbell)
    add_box("FrontDoor", (1.5, 0.05, 1.1), (0.96, 0.08, 2.15), m_wood_dark)
    add_box("Doorbell", (2.12, -0.12, 1.28), (0.06, 0.04, 0.10), m_bell_glow)
    add_box("PorchLampFixture", (0.85, -0.15, 2.15), (0.18, 0.18, 0.25), m_lamp_warm)

    # Left Exterior Wall (x=0, SOLID — no impossible daylight window behind Konrad!)
    add_box("Wall_Left", (0.0, 4.75, 2.8), (0.22, 9.5, 5.6), m_hall_wall)
    # Right Exterior Wall (x=8.0) with pitch-black night window in Dining Room (y=6.2..7.8, z=1.0..2.2)
    add_box("Wall_Right_Front", (8.0, 3.1, 2.8), (0.22, 6.2, 5.6), m_olive_wall)
    add_box("Wall_Right_Back", (8.0, 8.65, 2.8), (0.22, 1.7, 5.6), m_olive_wall)
    add_box("Wall_Right_WinBot", (8.0, 7.0, 0.5), (0.22, 1.6, 1.0), m_white_trim)
    add_box("Wall_Right_WinTop", (8.0, 7.0, 3.9), (0.22, 1.6, 3.4), m_olive_wall)
    add_box("Dining_NightWindow", (8.02, 7.0, 1.6), (0.05, 1.56, 1.18), m_glass_night)
    # Back Exterior Wall (y=9.5)
    add_box("Wall_Back", (4.0, 9.5, 2.8), (8.0, 0.22, 5.6), m_olive_wall)

    # ==========================================================
    # GROUND FLOOR INTERIOR PARTITIONS & FURNITURE
    # ==========================================================
    # Hallway/Kitchen+Dining divider at x=3.0 (with open archways at y=1.5..2.8 and y=5.8..7.2)
    add_box("GF_Div_1", (3.0, 0.75, 1.4), (0.16, 1.5, 2.8), m_hall_wall)
    add_box("GF_Div_2", (3.0, 4.3, 1.4), (0.16, 3.0, 2.8), m_hall_wall)
    add_box("GF_Div_3", (3.0, 8.35, 1.4), (0.16, 2.3, 2.8), m_hall_wall)
    # Kitchen / Dining divider at y=4.5 (open passage at x=4.5..6.5)
    add_box("GF_KitDin_L", (3.75, 4.5, 1.4), (1.5, 0.16, 2.8), m_kitchen_cab)
    add_box("GF_KitDin_R", (7.25, 4.5, 1.4), (1.5, 0.16, 2.8), m_kitchen_cab)

    # Staircase along left hallway wall (x=0.2..1.2, y=3.2..7.8, ascending z=0 -> 2.8)
    for step in range(14):
        sy = 3.2 + step * 0.32
        sz = 0.10 + step * 0.195
        add_box(f"Stair_{step}", (0.72, sy, sz), (1.1, 0.34, 0.18), m_wood_dark)

    # Kitchen (x=3.1..7.9, y=0.2..4.4): white cabinets + marble island + warm pendant
    add_box("Kit_Cab_Back", (5.5, 0.55, 0.45), (4.4, 0.7, 0.9), m_kitchen_cab)
    add_box("Kit_Counter", (5.5, 0.55, 0.92), (4.45, 0.74, 0.06), m_marble)
    add_box("Kit_Island", (5.5, 2.4, 0.45), (2.2, 0.95, 0.9), m_kitchen_cab)
    add_box("Kit_IslandTop", (5.5, 2.4, 0.93), (2.28, 1.02, 0.06), m_marble)
    add_box("Kit_Pendant", (5.5, 2.4, 2.25), (0.35, 0.35, 0.22), m_lamp_warm)

    # Dining Room (x=3.1..7.9, y=4.6..9.3): olive walls + white wainscoting + table + sideboard + WALL MIRROR!
    add_box("Din_Wainscot_Back", (5.5, 9.35, 0.55), (4.8, 0.05, 1.1), m_white_trim)
    add_box("Din_Table", (5.5, 6.9, 0.74), (2.1, 1.15, 0.08), m_tablecloth)
    add_box("Din_TableBase", (5.5, 6.9, 0.36), (1.7, 0.85, 0.70), m_wood_dark)
    for cx, cy in [(4.8, 6.1), (6.2, 6.1), (4.8, 7.7), (6.2, 7.7), (4.2, 6.9)]:
        add_box(f"Chair_{cx}_{cy}", (cx, cy, 0.45), (0.45, 0.45, 0.9), m_wood_dark)
    add_box("Din_Pendant", (5.5, 6.9, 2.15), (0.48, 0.48, 0.26), m_lamp_warm)
    # Sideboard + Wall Mirror on back wall (y=9.15) facing dining table & night window
    add_box("Din_Sideboard", (5.6, 9.05, 0.45), (2.0, 0.5, 0.9), m_wood_dark)
    add_box("Din_MirrorFrame", (5.6, 9.32, 1.65), (1.35, 0.06, 0.95), m_wood_dark)
    add_box("Din_MirrorGlass", (5.6, 9.28, 1.65), (1.22, 0.03, 0.82), m_mirror)

    # ==========================================================
    # SECOND FLOOR: UPSTAIRS HALLWAY + WC + SARAH'S BEDROOM
    # ==========================================================
    # Hallway/Bedroom divider at x=3.0 (z=2.8..5.6) with HALF-OPEN bedroom door at y=4.3..5.2
    add_box("2F_Div_Front", (3.0, 2.15, 4.2), (0.16, 4.3, 2.8), m_hall_wall)
    add_box("2F_Div_Back", (3.0, 7.35, 4.2), (0.16, 4.3, 2.8), m_hall_wall)
    add_box("2F_DoorTop", (3.0, 4.75, 5.25), (0.16, 0.9, 0.7), m_hall_wall)
    # Half-open bedroom door swung inward into Sarah's room
    add_box("SarahDoor", (3.35, 4.45, 3.85), (0.85, 0.06, 2.05), m_wood_dark, rot=(0, 0, math.radians(-38)))
    # WC door at far end of 2F hallway (x=1.5, y=9.35)
    add_box("WC_Door", (1.5, 9.35, 3.85), (0.88, 0.08, 2.05), m_wood_dark)
    add_box("Hall2F_Sconce", (0.18, 5.5, 4.55), (0.12, 0.16, 0.24), m_lamp_warm)

    # Sarah's Bedroom (x=3.1..7.9, y=3.0..8.5, z=2.8..5.6)
    add_box("Sarah_FrontWall", (5.5, 3.0, 4.2), (4.8, 0.16, 2.8), m_bed_wall)
    add_box("Sarah_BackWall", (5.5, 8.5, 4.2), (4.8, 0.16, 2.8), m_bed_wall)
    # Bed (with visible gap underneath!)
    add_box("Sarah_BedFrame", (6.3, 6.8, 3.18), (1.5, 2.05, 0.22), m_wood_dark)
    add_box("Sarah_Mattress", (6.3, 6.8, 3.42), (1.42, 1.98, 0.28), m_duvet)
    add_box("Sarah_Pillow", (6.3, 7.6, 3.62), (1.1, 0.42, 0.16), m_white_trim)
    # Wardrobe / Kleiderkasten on left-back wall
    add_box("Sarah_Wardrobe", (3.65, 7.6, 3.85), (0.75, 1.35, 2.05), m_wood_dark)
    # White Vanity / Makeup Dresser on right wall (where the cracked digital camera is hidden!)
    add_box("Sarah_Vanity", (7.45, 4.4, 3.25), (0.58, 1.45, 0.85), m_white_trim)
    add_box("Sarah_VanityMirror", (7.82, 4.4, 4.15), (0.05, 0.95, 0.78), m_mirror)
    add_box("Sarah_Lamp", (7.45, 3.85, 3.92), (0.18, 0.18, 0.35), m_lamp_warm)
    # Anime Posters on back & right walls (visible from hallway through half-open door!)
    add_box("AnimePoster_1", (5.0, 8.38, 4.45), (0.75, 0.02, 1.05), m_poster1)
    add_box("AnimePoster_2", (6.1, 8.38, 4.55), (0.68, 0.02, 0.95), m_poster2)
    add_box("AnimePoster_3", (7.86, 6.0, 4.45), (0.02, 0.72, 0.98), m_poster3)

    # ==========================================================
    # CAR INTERIOR STUDIO BOX (off to x=16 so camera is 100% isolated)
    # ==========================================================
    add_box("CarInt_Floor", (16.0, 0.0, 0.0), (1.7, 2.4, 0.1), m_car_dash)
    add_box("CarInt_Roof", (16.0, 0.0, 1.35), (1.7, 2.4, 0.1), m_car_dash)
    add_box("CarInt_Dash", (16.0, 0.95, 0.65), (1.6, 0.45, 0.45), m_car_dash)
    add_box("CarInt_Cluster", (15.62, 0.72, 0.78), (0.36, 0.04, 0.14), m_blue_glow)
    add_box("CarInt_Phone", (16.02, 0.72, 0.84), (0.10, 0.03, 0.18), m_blue_glow)
    add_box("CarInt_Windshield", (16.0, 1.15, 1.05), (1.55, 0.04, 0.55), m_glass_night, rot=(math.radians(28), 0, 0))

    # ==========================================================
    # PRACTICAL NIGHT LIGHTING (Warm interiors, cold blue-dark outside!)
    # ==========================================================
    add_light("L_Porch", 'POINT', (1.2, -0.8, 2.1), 160, (1.0, 0.78, 0.48), size=0.25)
    add_light("L_StreetMoon", 'AREA', (3.0, -9.0, 7.5), 240, (0.35, 0.52, 0.95), size=4.0, rot=(math.radians(48), 0, 0))
    add_light("L_HallGF", 'POINT', (1.8, 2.2, 2.4), 140, (1.0, 0.84, 0.60), size=0.35)
    add_light("L_Kitchen", 'POINT', (5.5, 2.4, 2.1), 220, (1.0, 0.88, 0.68), size=0.4)
    add_light("L_Dining", 'POINT', (5.5, 6.9, 2.0), 260, (1.0, 0.84, 0.58), size=0.45)
    add_light("L_Hall2F", 'POINT', (1.4, 5.5, 4.7), 95, (1.0, 0.80, 0.52), size=0.3)
    add_light("L_SarahBed", 'POINT', (6.8, 4.2, 4.1), 145, (1.0, 0.80, 0.55), size=0.35)
    add_light("L_SarahFill", 'POINT', (5.2, 6.5, 4.9), 75, (0.75, 0.72, 0.92), size=0.6)
    add_light("L_CarDash", 'POINT', (15.8, 0.4, 0.85), 28, (0.28, 0.58, 1.0), size=0.2)

    # Save the master 3D .blend file!
    blend_path = os.path.join(out_dir, "zuse_house_3d.blend")
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend_path))
    print(f"Saved 3D house: {blend_path}")

    # ==========================================================
    # RENDER ALL 12 CONSISTENT ROOM-TO-ROOM CAMERA VIEWS
    # ==========================================================
    cam_data = bpy.data.cameras.new("MainCam")
    cam_data.lens = 32
    cam_obj = bpy.data.objects.new("MainCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    cameras = [
        ("cam01_exterior_curb_night",     (1.8, -8.8, 1.75), (3.2, 0.5, 2.2), 28),
        ("cam02_front_porch_doorbell",    (2.6, -2.1, 1.55), (1.55, 0.0, 1.42), 35),
        ("cam03_front_doorway_inside",    (2.2, 2.6, 1.55),  (1.5, -0.2, 1.45), 32),
        ("cam04_entry_hall_stairs",       (2.5, 0.8, 1.60),  (1.1, 4.8, 1.65), 28),
        ("cam05_kitchen_welcome",         (3.4, 3.8, 1.55),  (5.8, 1.6, 1.25), 30),
        ("cam06_dining_room_wide",        (3.4, 5.1, 1.65),  (6.2, 7.6, 1.25), 28),
        ("cam07_dining_table_mirror",     (4.2, 5.2, 1.55),  (5.8, 9.2, 1.55), 35),
        ("cam08_upstairs_hall_open_door", (1.5, 2.2, 4.35),  (3.2, 5.4, 4.25), 32),
        ("cam09_sarah_bedroom_wide",      (4.1, 3.6, 4.35),  (6.2, 7.0, 3.85), 26),
        ("cam10_sarah_vanity_camera",     (5.3, 5.6, 4.25),  (7.5, 4.3, 3.65), 38),
        ("cam11_sarah_doorway_caught",    (6.4, 5.6, 4.25),  (3.3, 4.6, 4.10), 32),
        ("cam12_car_interior_night",      (16.2, -0.55, 0.98), (15.75, 0.95, 0.82), 28),
    ]

    for name, loc, target, lens in cameras:
        cam_obj.location = loc
        cam_data.lens = lens
        look_at(cam_obj, target)
        out_png = os.path.join(out_dir, f"{name}.png")
        scene.render.filepath = os.path.abspath(out_png)
        bpy.ops.render.render(write_still=True)
        print(f"Rendered 3D view: {out_png}")


if __name__ == "__main__":
    build_house()
