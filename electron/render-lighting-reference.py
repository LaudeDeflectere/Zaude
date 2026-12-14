#!/usr/bin/env python3
"""Render a validated, minimal Zaude lighting reference scene in Blender/Cycles.

Invocation:
  blender --background --factory-startup --python-exit-code 1 \
    --python electron/render-lighting-reference.py -- INPUT_JSON OUTPUT_PNG

Input positions and mesh vertices use Three.js Y-up coordinates. The script
converts them to Blender's Z-up coordinates and creates no implicit lights.
"""
import json
import math
import os
import sys
import traceback

import bpy
from mathutils import Vector


MAX_INPUT_BYTES = 64 * 1024 * 1024
MAX_MESHES = 128
MAX_TOTAL_VERTICES = 250_000
MAX_TOTAL_TRIANGLES = 250_000
MAX_LIGHTS = 64
MAX_COORD = 10_000.0
RENDER_SAMPLES = 32
MAX_RENDER_PIXELS = 512 * 288


def fail(message):
    raise ValueError(message)


def number(value, name, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        fail(f"{name} must be a finite number")
    result = float(value)
    if not math.isfinite(result):
        fail(f"{name} must be a finite number")
    if minimum is not None and result < minimum:
        fail(f"{name} must be at least {minimum}")
    if maximum is not None and result > maximum:
        fail(f"{name} must be at most {maximum}")
    return result


def vector(value, name, minimum=None, maximum=None):
    if not isinstance(value, list) or len(value) != 3:
        fail(f"{name} must be a three-number array")
    return tuple(number(v, f"{name}[{i}]", minimum, maximum) for i, v in enumerate(value))


def rgb(value, name, maximum=100.0):
    return vector(value, name, 0.0, maximum)


def three_to_blender(coords):
    x, y, z = coords
    return (x, -z, y)


def validate(data):
    if not isinstance(data, dict) or isinstance(data.get("version"), bool) or data.get("version") != 1:
        fail("input must be a JSON object with version: 1")
    camera = data.get("camera")
    if not isinstance(camera, dict):
        fail("camera must be an object")
    position = vector(camera.get("position"), "camera.position", -MAX_COORD, MAX_COORD)
    target = vector(camera.get("target"), "camera.target", -MAX_COORD, MAX_COORD)
    if all(abs(position[i] - target[i]) < 1e-9 for i in range(3)):
        fail("camera.position and camera.target must differ")
    focal = number(camera.get("focalMm"), "camera.focalMm", 1.0, 300.0)
    aspect = camera.get("aspect")
    if aspect not in ("16:9", "9:16"):
        fail("camera.aspect must be '16:9' or '9:16'")

    exposure = number(data.get("exposureEV"), "exposureEV", -20.0, 20.0)
    world_strength = number(data.get("worldStrength"), "worldStrength", 0.0, 10.0)
    meshes = data.get("meshes")
    lights = data.get("lights")
    if not isinstance(meshes, list) or not meshes or len(meshes) > MAX_MESHES:
        fail(f"meshes must contain 1 to {MAX_MESHES} entries")
    if not isinstance(lights, list) or len(lights) > MAX_LIGHTS:
        fail(f"lights must be an array of at most {MAX_LIGHTS} entries")

    total_vertices = 0
    total_triangles = 0
    for mi, mesh in enumerate(meshes):
        prefix = f"meshes[{mi}]"
        if not isinstance(mesh, dict):
            fail(f"{prefix} must be an object")
        vertices = mesh.get("vertices")
        triangles = mesh.get("triangles")
        if not isinstance(vertices, list) or len(vertices) < 3:
            fail(f"{prefix}.vertices must contain at least 3 points")
        if not isinstance(triangles, list) or not triangles:
            fail(f"{prefix}.triangles must contain at least 1 triangle")
        total_vertices += len(vertices)
        total_triangles += len(triangles)
        if total_vertices > MAX_TOTAL_VERTICES or total_triangles > MAX_TOTAL_TRIANGLES:
            fail("geometry exceeds the vertex or triangle limit")
        for vi, point in enumerate(vertices):
            vector(point, f"{prefix}.vertices[{vi}]", -MAX_COORD, MAX_COORD)
        for ti, tri in enumerate(triangles):
            if not isinstance(tri, list) or len(tri) != 3:
                fail(f"{prefix}.triangles[{ti}] must contain 3 vertex indices")
            if any(isinstance(i, bool) or not isinstance(i, int) for i in tri):
                fail(f"{prefix}.triangles[{ti}] indices must be integers")
            if any(i < 0 or i >= len(vertices) for i in tri) or len(set(tri)) != 3:
                fail(f"{prefix}.triangles[{ti}] has invalid indices")
        rgb(mesh.get("color"), f"{prefix}.color", 1.0)
        number(mesh.get("roughness"), f"{prefix}.roughness", 0.0, 1.0)
        rgb(mesh.get("emissive"), f"{prefix}.emissive")
        number(mesh.get("emission"), f"{prefix}.emission", 0.0, 100.0)

    for li, light in enumerate(lights):
        prefix = f"lights[{li}]"
        if not isinstance(light, dict):
            fail(f"{prefix} must be an object")
        kind = light.get("kind")
        if kind not in ("point", "sun"):
            fail(f"{prefix}.kind must be 'point' or 'sun'")
        vector(light.get("position"), f"{prefix}.position", -MAX_COORD, MAX_COORD)
        if kind == "sun":
            position = vector(light.get("position"), f"{prefix}.position", -MAX_COORD, MAX_COORD)
            target = vector(light.get("target"), f"{prefix}.target", -MAX_COORD, MAX_COORD)
            if all(abs(position[i] - target[i]) < 1e-9 for i in range(3)):
                fail(f"{prefix}.position and target must differ")
        number(light.get("power"), f"{prefix}.power", 0.0, 1e9)
        number(light.get("kelvin"), f"{prefix}.kelvin", 1000.0, 40_000.0)
        radius = number(light.get("radius"), f"{prefix}.radius", 0.001, 100.0 if kind == "point" else 45.0)
        if kind == "sun" and radius <= 0.0:
            fail(f"{prefix}.radius must be positive")
        if kind == "point" and radius <= 0.0:
            fail(f"{prefix}.radius must be positive")

    return {
        "camera": {"position": position, "target": target, "focalMm": focal, "aspect": aspect},
        "exposureEV": exposure,
        "worldStrength": world_strength,
        "meshes": meshes,
        "lights": lights,
    }


def srgb_to_linear(channel):
    channel = max(0.0, min(1.0, channel))
    if channel <= 0.04045:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def kelvin_rgb(kelvin):
    """Approximate blackbody chromaticity, converted to linear RGB."""
    temp = kelvin / 100.0
    if temp <= 66.0:
        red = 255.0
        green = 99.4708025861 * math.log(temp) - 161.1195681661
        blue = 0.0 if temp <= 19.0 else 138.5177312231 * math.log(temp - 10.0) - 305.0447927307
    else:
        red = 329.698727446 * ((temp - 60.0) ** -0.1332047592)
        green = 288.1221695283 * ((temp - 60.0) ** -0.0755148492)
        blue = 255.0
    encoded = [max(0.0, min(1.0, c / 255.0)) for c in (red, green, blue)]
    linear = [srgb_to_linear(c) for c in encoded]
    scale = max(linear) or 1.0
    return tuple(c / scale for c in linear)


def make_material(mesh_data, index):
    material = bpy.data.materials.new(name=f"ReferenceSurface_{index:03d}")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    output = nodes.get("Material Output")
    color = tuple(float(x) for x in mesh_data["color"])
    emissive = tuple(float(x) for x in mesh_data["emissive"])
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Roughness"].default_value = float(mesh_data["roughness"])
    emission_color = shader.inputs.get("Emission Color") or shader.inputs.get("Emission")
    if emission_color:
        emission_color.default_value = (*emissive, 1.0)
    emission_strength = shader.inputs.get("Emission Strength")
    if emission_strength:
        emission_strength.default_value = float(mesh_data["emission"])
    if shader.outputs.get("BSDF") and output.inputs.get("Surface"):
        material.node_tree.links.new(shader.outputs["BSDF"], output.inputs["Surface"])
    return material


def create_mesh(mesh_data, index):
    verts = [three_to_blender(tuple(point)) for point in mesh_data["vertices"]]
    faces = [tuple(tri) for tri in mesh_data["triangles"]]
    data = bpy.data.meshes.new(f"ReferenceMesh_{index:03d}")
    data.from_pydata(verts, [], faces)
    data.update()
    obj = bpy.data.objects.new(f"ReferenceSurface_{index:03d}", data)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(make_material(mesh_data, index))
    return obj


def create_light(spec, index):
    kind = spec["kind"]
    light_data = bpy.data.lights.new(f"Reference_{kind.title()}_{index:03d}", kind.upper())
    light_data.color = kelvin_rgb(float(spec["kelvin"]))
    light_data.energy = float(spec["power"])
    if kind == "point":
        light_data.shadow_soft_size = float(spec["radius"])
    else:
        light_data.angle = math.radians(float(spec["radius"]))
    obj = bpy.data.objects.new(light_data.name, light_data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = three_to_blender(tuple(spec["position"]))
    if kind == "sun":
        target = Vector(three_to_blender(tuple(spec["target"])))
        # Blender emits along the light object's local -Z axis.
        direction = target - obj.location
        if direction.length < 1e-9:
            fail(f"sun light {index} position and target must differ")
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return obj


def configure_scene(spec):
    scene = bpy.context.scene
    # --factory-startup still creates a default cube, camera and light. Remove
    # all objects explicitly so the authored scene contains no implicit sources.
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = RENDER_SAMPLES
    scene.cycles.use_denoising = True
    if hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 4
    scene.cycles.volume_bounces = 0
    scene.render.resolution_percentage = 100
    if spec["camera"]["aspect"] == "16:9":
        width, height = 512, 288
    else:
        width, height = 288, 512
    if width * height > MAX_RENDER_PIXELS:
        fail("render dimensions exceed configured pixel limit")
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.film_transparent = False
    scene.render.use_file_extension = True
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = float(spec["exposureEV"])
    scene.view_settings.gamma = 1.0
    scene.render.image_settings.color_depth = "8"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = min(8, max(1, (os.cpu_count() or 2) // 2))

    world = bpy.data.worlds.new("ReferenceWorld")
    world.use_nodes = True
    world_nodes = world.node_tree.nodes
    background = world_nodes.get("Background")
    output = world_nodes.get("World Output")
    background.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    background.inputs["Strength"].default_value = float(spec["worldStrength"])
    world.node_tree.links.new(background.outputs["Background"], output.inputs["Surface"])
    scene.world = world

    camera_spec = spec["camera"]
    camera_data = bpy.data.cameras.new("ReferenceCamera")
    camera_data.lens = float(camera_spec["focalMm"])
    camera_data.sensor_fit = "VERTICAL"
    camera_data.sensor_height = 24.0
    camera_obj = bpy.data.objects.new("ReferenceCamera", camera_data)
    scene.collection.objects.link(camera_obj)
    camera_obj.location = three_to_blender(camera_spec["position"])
    target = Vector(three_to_blender(camera_spec["target"]))
    direction = target - camera_obj.location
    if direction.length < 1e-9:
        fail("camera.position and camera.target must differ")
    camera_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = camera_obj

    for i, mesh in enumerate(spec["meshes"]):
        create_mesh(mesh, i)
    for i, light in enumerate(spec["lights"]):
        create_light(light, i)
    return scene


def cli_paths():
    if "--" not in sys.argv:
        fail("expected INPUT_JSON OUTPUT_PNG after Blender's -- separator")
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 2:
        fail("expected exactly INPUT_JSON OUTPUT_PNG after Blender's -- separator")
    return args


def main():
    input_path, output_path = cli_paths()
    if not os.path.isfile(input_path):
        fail(f"input JSON does not exist: {input_path}")
    if os.path.getsize(input_path) > MAX_INPUT_BYTES:
        fail("input JSON exceeds 64 MiB")
    with open(input_path, "r", encoding="utf-8") as stream:
        spec = validate(json.load(stream))
    output_path = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    scene = configure_scene(spec)
    scene.render.filepath = output_path
    bpy.ops.render.render(write_still=True)
    if not os.path.isfile(output_path) or os.path.getsize(output_path) <= 0:
        fail("Blender completed without writing a PNG")
    print(f"ZAUDE_RENDER_OK {output_path} {os.path.getsize(output_path)} bytes")


try:
    main()
except Exception as exc:
    print(f"ZAUDE_RENDER_ERROR {exc}", file=sys.stderr)
    traceback.print_exc()
    raise
