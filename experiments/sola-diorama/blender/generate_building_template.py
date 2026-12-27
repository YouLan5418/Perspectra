"""Build one Blender scene per slot, with the same local pivots as the Three.js dioramas."""
import argparse
import base64
import json
import math
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy
from mathutils import Vector


def project_dir():
    text = getattr(bpy.context.space_data, "text", None)
    script = bpy.path.abspath(text.filepath) if text and text.filepath else __file__
    return Path(script).resolve().parent.parent


def run_node(source, stdin=None):
    return subprocess.run(
        ["node", "--input-type=module", "-e", source], input=stdin,
        cwd=project_dir(), check=True, stdout=subprocess.PIPE, encoding="utf-8",
    ).stdout


def read_layouts():
    """Read the project's pure data module once, without bundling or loading the game."""
    source = """import { LANDMARKS, INTERIORS } from './src/world/zones.js'
    process.stdout.write(JSON.stringify([...LANDMARKS, ...INTERIORS]))"""
    return {row["slotId"]: row for row in json.loads(run_node(source))}


def size(row):
    if "exitDoor" in row:
        height = 5.21 if row["id"] == "interior:museum" else 4.6
        return row["width"], row["depth"], height, row["exitDoor"]["z"]
    height = {"plaza": 4.24, "road": 0.97}.get(row["id"], row["h"])
    return row["w"], row["d"], height, row["door"]["z"] - row["z"]


LAYOUTS = read_layouts()
SIZES = {key: size(row) for key, row in LAYOUTS.items()}

# Elevation studies only. X/Z centres, extents and interaction positions always come from zones.js.
OPEN_PARTS = {
    "bldg_plaza": (("Wing", 3.31), ("Bench", 0.91), ("Tree", 2.62),
                   ("Wing", 4.24), ("Bench", 0.91), ("Tree", 2.62)),
    "bldg_field": (("Stand", 1.16), ("Goal", 1.33), ("Goal", 1.33)),
    "bldg_gate": (("Pillar", 2.84), ("Pillar", 2.84), ("Kiosk", 1.96), ("Sign", 1.41)),
    "bldg_stop": (("Hut", 2.03), ("Railing", 0.91), ("Parasol", 2.32),
                  ("TerrainShelter", None), ("BusSign", 3.52)),
    "prop_road": (("Bench", 0.96), ("Railing", 0.97)),
    "bldg_station": (("Tram", 2.87), ("Gates", 1.26), ("Sign", 2.82), ("Poster", 2.72),
                     *([("CanopyPost", 5.12)] * 12)),
}

# Only the permanent architecture and furniture enter the file. Contact shadows, light
# shafts, the animated exit arrow and weather layers are siblings of these groups.
CUTAWAY = r"""
import * as T from 'three'
import { getInterior } from './src/world/zones.js'
import { buildInteriorDiorama } from './src/world/interiors.js'

function extract(id) {
  const spec = getInterior(id)
  const { root } = buildInteriorDiorama(spec)
  root.updateMatrixWorld(true)
  const result = {}
  const v = new T.Vector3(), normal = new T.Matrix3()
  const instance = new T.Matrix4(), world = new T.Matrix4(), color = new T.Color()
  for (const { id: key, x, z } of [{id: 'Cutaway', x: 0, z: 0}, ...spec.spots]) {
    const anchor = root.getObjectByName(key)
    if (!anchor || anchor.position.x !== x || anchor.position.z !== z) throw Error('Anchor drift: ' + key)
    const batches = new Map()
    anchor.traverse(mesh => {
      if (!mesh.isMesh) return
      const {geometry, material: mat} = mesh
      const {position, normal: normals, uv} = geometry.attributes
      const index = geometry.index
      for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
        world.copy(mesh.matrixWorld)
        color.copy(mat.color)
        if (mesh.isInstancedMesh) {
          mesh.getMatrixAt(i, instance)
          world.multiply(instance)
          if (mesh.instanceColor) mesh.getColorAt(i, color)
        }
        const tint = mat.userData.swatch ?? '#' + color.getHexString()
        const tag = mat.map?.uuid ?? tint + '/' + mat.opacity
        if (!batches.has(tag)) {
          const png = mat.map?.image?.toDataURL?.('image/png').split(',')[1]
          const label = mesh.name || (mat.map ? 'Canvas' : tint.slice(1))
          batches.set(tag, {label, tint, alpha: mat.opacity, png, vertices: [], normals: [], uv: [], faces: []})
        }
        const part = batches.get(tag), offset = part.vertices.length
        normal.getNormalMatrix(world)
        // Bake the complete instance transform, including the fitted footprint. Decomposing
        // it into Euler angles and scale would skew the piano lid and angled chair backs.
        for (let j = 0; j < position.count; j++) {
          v.fromBufferAttribute(position, j).applyMatrix4(world)
          part.vertices.push([v.x - x, z - v.z, v.y])
          v.fromBufferAttribute(normals, j).applyNormalMatrix(normal)
          part.normals.push([v.x, -v.z, v.y])
          part.uv.push(uv ? [uv.getX(j), uv.getY(j)] : [0, 0])
        }
        const vertex = j => offset + (index ? index.getX(j) : j)
        for (let j = 0; j < (index?.count ?? position.count); j += 3)
          part.faces.push([vertex(j), vertex(j + 1), vertex(j + 2)])
      }
    })
    result[key] = [...batches.values()]
  }
  return result
}
"""


def cutaway_data(row, chrome, folder):
    """Node returns geometry plus swatches. Optional headless Chrome also paints the UV sheets."""
    source = CUTAWAY + "\nconst data = JSON.stringify(extract(" + json.dumps(row["id"]) + "))\n"
    if not chrome:
        return json.loads(run_node(source + "process.stdout.write(data)"))
    # Bundle locally. No server, asset requests or user browser profile are needed.
    bundle = run_node("""
        import { buildSync } from 'esbuild'
        import { readFileSync } from 'node:fs'
        const contents = readFileSync(0, 'utf8')
        const options = {stdin: {contents, resolveDir: process.cwd()}, bundle:true, write:false,
                         format:'iife', platform:'browser', target:'es2022', minify:true}
        process.stdout.write(buildSync(options).outputFiles[0].contents)
    """, source + "document.body.textContent = data")
    (folder / "paint.js").write_text(bundle, encoding="utf-8")
    page = folder / "paint.html"
    page.write_text('<!doctype html><meta charset=utf-8><body><script src="paint.js"></script>', encoding="utf-8")
    html = subprocess.run(
        [str(chrome), "--headless", "--disable-background-networking", "--no-first-run", "--disable-extensions",
         "--disable-default-apps", "--disable-sync",
         "--user-data-dir=" + str(folder / "profile"), "--dump-dom", page.as_uri()],
        check=True, stdout=subprocess.PIPE, encoding="utf-8", timeout=120,
    ).stdout
    body = html.partition("<body>")[2].partition("</body>")[0]
    if not body.startswith("{"):
        raise RuntimeError("Chrome 没有返回室内几何与贴图，请查看上方脚本报错。")
    return json.loads(body)


def furnish(row, root, add, chrome):
    bounds = row["bounds"]
    root["boundsXZ"] = [float(bounds[k]) for k in ("left", "right", "back", "front")]
    root["spawnXZ"] = [float(row["spawn"][k]) for k in ("x", "z")]
    materials = {}
    with TemporaryDirectory(prefix="sola-cutaway-") as temp:
        folder = Path(temp)
        data = cutaway_data(row, chrome, folder)
        for key, parts in data.items():
            parent = add(key, parent=root)
            if key != "Cutaway":
                spot = next(p for p in row["spots"] if p["id"] == key)
                x, z = spot["x"], spot["z"]
                obstacle = next(o for o in row["obstacles"] if (o["x"], o["z"]) == (x, z))
                w, d = obstacle["w"], obstacle["d"]
                parent.location = (x, -z, 0)
                parent["aimXZ"] = [float(spot["aim"][k]) for k in ("x", "z")]
                parent["footprint"] = [float(w), float(d)]
                if any(abs(u) > w/2+1e-5 or abs(v) > d/2+1e-5
                       for part in parts for u, v, _ in part["vertices"]):
                    raise ValueError(f"家具超出阻挡框：{row['id']}/{key}")
            for index, part in enumerate(parts):
                label = f"{key}.{index:02}.{part['label']}"
                mesh = bpy.data.meshes.new(label)
                mesh.from_pydata(part["vertices"], [], part["faces"])
                mesh.update()
                mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
                mesh.normals_split_custom_set_from_vertices(part["normals"])
                uv = mesh.uv_layers.new(name="UVMap")
                uv.data.foreach_set("uv", [n for loop in mesh.loops for n in part["uv"][loop.vertex_index]])
                swatch = (part["tint"], part["alpha"])
                if part.get("png"):
                    path = folder / (label + ".png")
                    path.write_bytes(base64.b64decode(part["png"], validate=True))
                    mat = paint(label, "#ffffff", part["alpha"])
                    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
                    node.location = (-480, 280)
                    node.image = bpy.data.images.load(str(path), check_existing=False)
                    node.image.pack()
                    shader = mat.node_tree.nodes["Principled BSDF"]
                    mat.node_tree.links.new(node.outputs["Color"], shader.inputs["Base Color"])
                    if part["label"] == "WindowView":
                        mat.node_tree.links.new(node.outputs["Color"], shader.inputs["Emission Color"])
                        shader.inputs["Emission Strength"].default_value = 0.48
                else:
                    if swatch not in materials:
                        materials[swatch] = paint(label, *swatch)
                    mat = materials[swatch]
                mesh.materials.append(mat)
                obj = add(label, mesh, parent)
                # The view outside is painted on a plane behind the real window opening.
                # Only the sill, mullions and curtains should break up the sunbeam.
                obj.visible_shadow = part["label"] != "WindowView" and part["alpha"] >= 1


def arguments():
    parser = argparse.ArgumentParser(description="生成建筑或室内箱庭母版")
    parser.add_argument("--target", default="bldg_home", choices=["all", "interiors", *SIZES])
    parser.add_argument("--chrome", type=Path, help="选择 Chrome 可执行文件，把静态 Canvas 贴图打包到室内母版")
    parser.add_argument("--out", type=Path, default=Path("./out"))
    parser.add_argument("--export-glb", action="store_true")
    parser.add_argument("--save-blend", action="store_true")
    return parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])


def paint(name, colour, alpha=1.0):
    def channel(index):
        value = int(colour[index:index + 2], 16) / 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    rgba = (channel(1), channel(3), channel(5), alpha)
    material = bpy.data.materials.new(name)
    material.diffuse_color = rgba
    if bpy.app.version < (5, 0, 0):
        material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Alpha"].default_value = alpha
    if alpha < 1:
        material.surface_render_method = "BLENDED"
    shader.inputs["Roughness"].default_value = 0.86
    shader.inputs["Metallic"].default_value = 0.0
    return material


def preview(scene, add, width, depth, height, room_id):
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1000
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "Standard"
    scene.world = bpy.data.worlds.new(scene.name + "-Paper")
    scene.world.color = (0.77, 0.84, 0.82)
    lens = bpy.data.cameras.new("Diorama-28deg")
    lens.type = "PERSP"
    lens.sensor_fit = "VERTICAL"
    lens.sensor_height = 24
    lens.lens = lens.sensor_height / (2 * math.tan(math.radians(14)))
    if room_id:
        lens.shift_y = -0.054
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 32
        scene.cycles.use_denoising = True
        if bpy.app.version < (5, 0, 0):
            scene.world.use_nodes = True
        background = scene.world.node_tree.nodes["Background"]
        background.inputs["Color"].default_value = (0.75, 0.864, 0.82, 1.0)
        background.inputs["Strength"].default_value = 0.86
    yaw, pitch = math.radians(23), math.radians(35.5)
    eye = Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch)))
    along = width * math.sin(yaw) + depth * math.cos(yaw)
    across = width * math.cos(yaw) + depth * math.sin(yaw)
    visible = max(across / 1.6, height * math.cos(pitch) + along * math.sin(pitch))
    distance = visible * 0.56 / math.tan(math.radians(14)) + along * 0.43
    centre = Vector((0, 0, height * 0.42))
    camera = add("Preview-Camera", lens)
    camera.location = centre + distance * eye
    camera.rotation_euler = (-eye).to_track_quat("-Z", "Y").to_euler()
    scene.camera = camera
    if room_id:
        # Match windowLight's daytime X/Z displacement per metre of height in Blender axes.
        rear = room_id in ("interior:council", "interior:restaurant")
        sun = (5.3, 16.9, 10) if rear else (-16.9, 5.3, 10)
        lights = (("WarmKey", sun, 3.5, (1.0, 0.776, 0.505), 1.5),
                  ("SkyFill", (4, 5, 6), 0.95, (0.85, 0.903, 1.0), 28))
    else:
        lights = (("WarmKey", (-5, -6, 10), 2.25, (1.0, 0.87, 0.71), 15),
                  ("SkyFill", (4, 5, 6), 1.22, (0.69, 0.89, 1.0), 15))
    for name, location, energy, tint, angle in lights:
        light = bpy.data.lights.new(name, "SUN")
        light.energy = energy
        light.color = tint
        light.angle = math.radians(angle)
        obj = add("Preview-" + name, light)
        obj.location = location
        obj.rotation_euler = (-obj.location).to_track_quat("-Z", "Y").to_euler()


def make_template(slot_id, slot, chrome=None):
    row = LAYOUTS[slot_id]
    width, depth, height, door = SIZES[slot_id]
    interior = slot["kind"] == "interior"
    if slot["locationId"] != row["locationId"] or interior != ("exitDoor" in row):
        raise ValueError(f"资源清单与场景不匹配：{slot_id}")
    if bpy.data.objects.get("DoorAnchor"):
        raise RuntimeError("已有同名 DoorAnchor，请在空白 Blender 工程中运行。")
    scene = bpy.data.scenes.new(slot_id)
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    bpy.context.window.scene = scene

    def add(name, data=None, parent=None):
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.parent = parent
        return obj

    root = add(slot_id)
    root["slotId"] = slot_id
    root["glbUrl"] = slot["glbUrl"]
    root["footprint"] = [float(width), float(depth)]
    colours = row.get("palette", {})
    palette = {
        "Stone": "#ddcdb6", "Linen": colours.get("wall", row.get("wallColor")),
        "Trim": colours.get("trim", row.get("roofColor")), "Glass": colours.get("windowSky", "#9ec9df"),
        "Accent": colours.get("accent", row.get("accentColor")), "Floor": colours.get("floor", "#efe2c9"),
        "Wood": "#a97654", "Ink": "#425974",
    }
    if not interior:
        materials = {key: paint(slot_id + "-" + key, value) for key, value in palette.items()}

    def block(name, paint, x, y, z, w, d, h, parent=root):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(
            [(sx*w/2, sy*d/2, sz*h/2) for sz in (-1, 1)
             for sx, sy in [(-1, -1), (1, -1), (1, 1), (-1, 1)]],
            [],
            [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4),
             (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
        )
        mesh.update()
        obj = add(name, mesh, parent)
        obj.location = (x, y, z)
        mesh.materials.append(materials[paint])
        bevel = obj.modifiers.new("Soft paper edges", "BEVEL")
        bevel.width = min(0.062, min(w, d, h) * 0.16)
        bevel.segments = 2
        return obj

    if interior:
        furnish(row, root, add, chrome)
    else:
        block("Foundation", "Floor", 0, 0, -0.209, width, depth, 0.44)
    if not interior and not row["blocksWalk"]:
        for (name, h), obstacle in zip(OPEN_PARTS[slot_id], row["obstacles"], strict=True):
            x = obstacle["x"] - row["x"]
            y = row["z"] - obstacle["z"]
            w, d = obstacle["w"], obstacle["d"]
            if name == "TerrainShelter":
                # terrain.js owns the shelter, so the bus stop replacement must not duplicate it.
                reference = add(name, parent=root)
                reference.location = (x, y, 0)
                reference["footprint"] = [float(w), float(d)]
            elif name == "Gates":
                for j in (-1, 0, 1):
                    block("Gate", "Ink", x+j*w*0.39, y, h/2, w*0.16, d, h)
                block("PlatformRoof", "Accent", x, y, 3.18, w*1.35, d*1.56, 0.16)
                for side in (-1, 1):
                    block("AwningPost", "Ink", x+side*w*0.45, y+d*0.39, 1.6, 0.113, 0.114, 3.2)
            elif name == "Tram":
                block("Tracks", "Stone", x, y, 0.093, w, d, 0.17)
                block(name, "Linen", x-0.7, y, 1.52, w*0.83, d*0.73, h-0.17)
                block("Stripe", "Accent", x-0.7, y, 1.08, w*0.833, d*0.743, 0.38)
                for j in range(-4, 5):
                    block("Window", "Glass", x-0.7+j*1.45, y-d*0.367, 1.88, 1.14, 0.088, 0.91)
            elif name == "Goal":
                for side in (-1, 1):
                    block("Post", "Linen", x, y+side*(d/2-0.047), h/2, w*0.48, 0.091, h)
                block("Crossbar", "Linen", x, y, h, w*0.48, d, 0.082)
            elif name == "Parasol":
                block(name, "Wood", x, y, h/2, 0.094, 0.094, h)
                block("Canopy", "Accent", x, y, h, 2.1, 1.9, 0.14)
            else:
                block(name, "Trim" if name in ("Bench", "Stand", "Kiosk") else "Linen", x, y, h/2, w, d, h)
    elif not interior:
        block("Envelope", "Linen", 0, 0, (height-0.24)/2, width-0.4, depth-0.4, height-0.24)
        block("Roof", "Trim", 0, 0, height-0.12, width, depth, 0.24)
        block("Entrance", "Glass", 0, -depth/2+0.14, 1.08, 1.78, 0.15, 2.16)
        for side in (-1, 1):
            block("Window", "Glass", width*0.29*side, -depth/2+0.16, height*0.48,
                  width*0.21, 0.12, height*0.56)
        block("Lintel", "Accent", 0, -depth/2+0.09, 2.31, 2.31, 0.17, 0.14)
    anchor = add("DoorAnchor", parent=root)
    anchor.empty_display_type = "ARROWS"
    anchor.empty_display_size = 0.52
    anchor.location = (row["exitDoor"]["x"] if interior else row["door"]["x"] - row["x"], -door, 0)
    preview(scene, add, width, depth, height, row["id"] if interior else None)
    bpy.context.view_layer.update()
    return scene


def main():
    args = arguments()
    path = project_dir() / "assets" / "manifest.json"
    slots = json.loads(path.read_text(encoding="utf-8-sig"))["slots"]
    if args.target == "interiors":
        selected = [name for name, row in LAYOUTS.items() if "exitDoor" in row]
    else:
        selected = list(SIZES) if args.target == "all" else [args.target]
    if args.export_glb or args.save_blend:
        args.out.mkdir(parents=True, exist_ok=True)
    for i, name in enumerate(selected):
        scene = make_template(name, slots[name], args.chrome)
        stem = Path(slots[name]["glbUrl"]).stem
        if args.export_glb:
            result = bpy.ops.export_scene.gltf(
                filepath=str((args.out / (stem + ".glb")).resolve()),
                export_format="GLB", export_yup=True, use_active_scene=True, export_apply=True,
                export_cameras=False, export_lights=False,
            )
            if "FINISHED" not in result:
                raise RuntimeError(f"未能导出 {name}")
        if args.save_blend:
            bpy.data.libraries.write(str((args.out / (stem + ".blend")).resolve()), {scene}, fake_user=True)
        print(f"{name}  {SIZES[name]}  DoorAnchor={tuple(scene.objects['DoorAnchor'].location)}")
        # Blender names are file-global. Release the hooks after each isolated export.
        if i + 1 < len(selected):
            keys = ["DoorAnchor"]
            if "exitDoor" in LAYOUTS[name]:
                keys.extend(["Cutaway", *(spot["id"] for spot in LAYOUTS[name]["spots"])])
            for key in keys:
                scene.objects[key].name = name + "." + key


if __name__ == "__main__":
    main()
