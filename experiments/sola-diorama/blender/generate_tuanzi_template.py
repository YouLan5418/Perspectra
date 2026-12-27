"""在 Blender 的 Scripting 中运行，或用命令行批量制作角色母版。

blender --background --python generate_tuanzi_template.py -- --character all --out ./out --export-glb --save-blend
无导出选项时仅在当前会话内生成。各角色使用独立场景，不清空已打开的工程。
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

PI = math.pi
TAU = math.tau
# 纯头母版的尺寸不包含发冠、耳朵或挂点。
PILLOW = {"width": 0.98, "height": 0.68, "depth": 0.86}


def radius(angle, power):
    return (abs(math.sin(angle))**power + abs(math.cos(angle))**power)**(-1 / power)


def smooth(x, lo, hi):
    x = min(1.0, max(0.0, (x - lo) / (hi - lo)))
    return x * x * (3 - 2 * x)


def xyz(x, y, z):
    # 建模参数沿用运行时坐标。Blender 内部为 Z 向上、-Y 朝前。
    return (x, -z, y)


def script_dir():
    # 文本编辑器打开已保存脚本时，优先取文本块的实际文件路径。
    text = getattr(bpy.context.space_data, "text", None)
    if text and text.filepath:
        return Path(bpy.path.abspath(text.filepath)).resolve().parent
    return Path(__file__).resolve().parent


def arguments():
    parser = argparse.ArgumentParser(description="第二索拉团子母版")
    parser.add_argument("--character", default="rover-m", help="角色 ID 或 all")
    parser.add_argument("--out", type=Path, default=Path("./out"))
    parser.add_argument("--export-glb", action="store_true")
    parser.add_argument("--save-blend", action="store_true")
    return parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])


def material(name, hex_color):
    # 角色表使用 sRGB，Blender 的节点颜色需要线性值。
    def linear(i):
        v = int(hex_color[i:i+2], 16) / 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    color = (linear(1), linear(3), linear(5), 1.0)
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Roughness"].default_value = 0.72
    return mat


def make_template(spec, standard):
    cid = spec["id"]
    scene = bpy.data.scenes.new("Tuanzi-" + cid)
    bpy.context.window.scene = scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    collection = bpy.data.collections.new(cid)
    scene.collection.children.link(collection)
    milk = cid == "abu"
    skin = "#fff8ed" if milk else spec["skin"]
    hair = {"rover-m": "#464d53", "rover-f": "#383e45", "cart": "#f2d8b7"}.get(cid, spec["hairColor"])
    palette = {
        "Skin": skin, "Face": skin, "Hair": hair, "Tip": spec["hairSecondary"],
        "Peach": "#fff8ef" if milk else "#ffc6b6", "Cream": "#fff8ed",
        "Gold": "#edbb64", "Dark": "#312837", "Leaf": "#93da66", "Sky": "#bcdcff",
        "Blue": "#558fda", "Red": "#ce2a41", "Silver": "#d4e2ff",
    }
    mats = {key: material(cid + "-" + key, value) for key, value in palette.items()}
    rx = standard["width"] / 2
    rz = standard["depth"] / 2
    half = (standard["height"] + 0.012) / 2

    def add(name, data=None, parent=None):
        obj = bpy.data.objects.new(name, data)
        collection.objects.link(obj)
        obj.parent = parent
        return obj

    def surface(name, point, key, columns=48, rows=24, face=False, parent=None):
        # 经度从左至右，纬度从头顶到底部。UV 在接缝处分开，极点合并。
        vertices, faces, uv = [], [], []
        rings = []
        for j in range(rows + 1):
            ring = []
            for i in range(columns + 1):
                p = point(i / columns, j / rows)
                if i == columns and not face:
                    ring.append(ring[0])
                elif i and (Vector(p) - Vector(vertices[ring[0]])).length < 1e-7:
                    ring.append(ring[0])
                else:
                    ring.append(len(vertices))
                    vertices.append(p)
            rings.append(ring)
        for j in range(rows):
            for i in range(columns):
                indices = []
                coords = []
                for a, b in ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)):
                    index = rings[b][a]
                    if index not in indices:
                        indices.append(index)
                        if face:
                            x, _, z = vertices[index]
                            coords.append((0.5 + x / 0.8, z / 0.56))
                        else:
                            coords.append((a / columns, 1.0 - b / rows))
                if len(indices) >= 3:
                    faces.append(indices)
                    uv.extend(coords)
        data = bpy.data.meshes.new(name)
        data.from_pydata(vertices, [], faces)
        data.update()
        data.materials.append(mats[key])
        layer = data.uv_layers.new(name="UVMap")
        for loop, coord in zip(layer.data, uv):
            loop.uv = coord
        for poly in data.polygons:
            poly.use_smooth = True
        return add(name, data, parent)

    def profile(u, v, face=False):
        a = (2 * u - 1) * (11 * PI / 28 if face else PI)
        t = (0.3 + 0.5 * v if face else v) * PI
        d = math.sin(t) * radius(t, 2.85) * radius(a, 2.45)
        y = max(0.0, half - 0.012 + half * radius(t, 2.85) * math.cos(t))
        return xyz(rx * d * math.sin(a), y, rz * d * math.cos(a) + (0.004 if face else 0))

    def cap(u, v):
        a = (u * 2 - 1) * PI
        back = smooth(abs(a), 0.59, 1.32)
        comb = math.cos(12 * a + 0.52 * math.sin(4 * v))
        part = 0.185 * (1 - smooth(abs(a), 0, 0.38)) if cid == "cart" else 0
        length = 0.793 if cid in ("cart", "chisa", "phoebe") else 0.669
        t = v * (1.36 - part + back * (length + 0.041 * comb))
        r = radius(a, 2.45) * math.sin(t) * radius(t, 2.85)
        r *= 1 - 0.087 * smooth(v, 0.87, 1) + 0.007 * (1 - comb) * v
        return xyz(0.553 * r * math.sin(a), 0.341 + 0.411 * radius(t, 2.85) * math.cos(t),
                   0.488 * r * math.cos(a))

    def oval(name, key, pos, dims, tilt=0, parent=None):
        def point(u, v):
            r = math.sin(PI * v)
            return xyz(dims[0] * r * math.sin(TAU * u) / 2, dims[1] * math.cos(PI * v) / 2,
                       dims[2] * r * math.cos(TAU * u) / 2)
        obj = surface(name, point, key, 20, 14, parent=parent)
        obj.location = xyz(*pos)
        obj.rotation_euler.y = -tilt
        return obj

    def strand(name, key, points, width, flat=0.78, parent=None):
        # 由三个控制点确定的收尖发绺。首尾收拢为单点，可直接在编辑模式调整。
        a, b, c = (Vector(xyz(*p)) for p in points)

        def point(u, v):
            center = a.lerp(b, v).lerp(b.lerp(c, v), v)
            tangent = (b - a).lerp(c - b, v).normalized()
            axis = tangent.cross(Vector((0, 1, 0))).normalized()
            depth = tangent.cross(axis)
            size = width * max(0, math.sin(PI * v))**0.74
            return center + size * (math.sin(TAU * u) * axis + flat * math.cos(TAU * u) * depth)
        return surface(name, point, key, 12, 15, parent=parent)

    surface("Body", profile, "Skin", 56, 20)
    surface("Face", lambda u, v: profile(u, v, True), "Face", 22, 10, face=True)
    for s, label in ((-1, "LeftArm"), (1, "RightArm")):
        arm = add(label)
        arm.empty_display_size = 0.03
        arm.location = xyz(s * {"cart": 0.23, "rover-m": 0.265}.get(cid, 0.277), 0.105, 0.395 if cid == "cart" else 0.368)
        oval(label + "Palm", "Peach", (0, 0, 0), (0.1726, 0.1812, 0.1874), parent=arm)
        oval(label + "Glint", "Cream", (-0.024, 0.042, 0.083), (0.017, 0.02, 0.009), -0.44, arm)

    if not milk:
        surface("HairCap", cap, "Hair", 64, 18)
        locks = add("Locks")
        locks.empty_display_size = 0.045
        for s in (-1, 1):
            end = 0.041 if cid in ("cart", "chisa", "phoebe") else 0.131
            strand("Temple", "Hair", [(s * 0.32, 0.62, 0.223), (s * 0.52, 0.304, 0.352),
                                     (s * 0.351, end, 0.372)], 0.103, parent=locks)
            strand("Point", "Hair", [(s * 0.378, 0.582, 0.161), (s * 0.521, 0.243, 0.232),
                                    (s * 0.621, 0.272, 0.134)], 0.066, parent=locks)
        if cid == "cart":
            fringe = [(0.02 * s, 0.219 * s, 0.428 * s, 0.326, 0.124) for s in (-1, 1)]
        elif cid in ("phoebe", "chisa"):
            fringe = [(0.07 * s, 0.09 * s, 0.094 * s, 0.31, 0.078) for s in range(-3, 4)]
        else:
            fringe = [(-0.16, -0.393, -0.255, 0.234, 0.094), (-0.088, -0.201, -0.048, 0.202, 0.096),
                      (0.121, 0.331, 0.261, 0.281, 0.087), (0.086, 0.214, 0.109, 0.253, 0.084),
                      (-0.042, -0.119, 0.079, 0.19, 0.141)]
        for i, (base, bend, x, low, width) in enumerate(fringe):
            def bang(u, v):
                t = v**1.22
                a = (u * 2 - 1) * PI
                arc = math.sin(v**1.18 * PI)**0.91 * (1 - 0.34 * smooth(v, 0.58, 1))
                px = base * (1 - t)**2 + 2 * bend * t * (1 - t) + x * t**2 + width * arc * math.sin(a)
                y = 0.688 + (low - 0.688) * (v + 0.67 * v**4 * (1 - v))
                d = max(0, 1 - abs((y - 0.341) / 0.411)**2.85)**(1 / 2.85)
                z = 0.488 * max(0, d**2.45 - abs(px / 0.553)**2.45)**(1 / 2.45)
                return xyz(px, y, z - 0.024 + 0.042 * arc * math.cos(a) + i * 0.003
                           - 0.061 * (1 - smooth(v, 0.04, 0.38)))
            surface("Fringe", bang, "Hair", 12, 16, parent=locks)

    gear = add("Headgear")
    gear.empty_display_size = 0.06
    kind = spec["headgear"]
    gear["type"] = kind

    def accessory(label, key, pos, dims, tilt=0):
        return oval(label, key, pos, dims, tilt, gear)

    def tuft(label, key, points, width, flat=0.76):
        return strand(label, key, points, width, flat, gear)

    if cid in ("rover-m", "rover-f") or kind == "horns":
        side = 1 if cid == "rover-m" else -1
        tuft("Forelock", "Hair", [(-0.012, 0.706, 0.023), (-0.076 * side, 0.889, 0.014),
                                 (0.124 * side, 0.872, 0.003)], 0.036)
    if kind == "baseball-cap":
        accessory("Crown", "Sky", (0, 0.612, 0), (1.074, 0.532, 1.025))
        accessory("Visor", "Sky", (0, 0.596, 0.417), (0.969, 0.072, 0.496))
        accessory("HatButton", "Blue", (0, 0.876, 0), (0.083, 0.043, 0.087))
        tuft("Ponytail", "Hair", [(-0.296, 0.57, -0.342), (-0.488, 0.723, -0.308),
                                 (-0.635, 0.613, -0.239)], 0.051)
    elif kind == "beret":
        accessory("GoldRim", "Gold", (-0.078, 0.683, -0.051), (0.953, 0.242, 0.933), 0.209)
        accessory("Crown", "Cream", (-0.078, 0.718, -0.051), (0.961, 0.302, 0.951), 0.209)
        accessory("Ribbon", "Red", (-0.461, 0.47, 0.313), (0.22, 0.077, 0.063), 0.31)
        tuft("Streamer", "Red", [(-0.439, 0.489, 0.314), (-0.551, 0.287, 0.306),
                                  (-0.549, 0.126, 0.254)], 0.026)
    elif kind == "headphones":
        accessory("SideBun", "Hair", (0.301, 0.739, -0.075), (0.299, 0.277, 0.268))
        accessory("HairBead", "Gold", (0.395, 0.784, 0.033), (0.102, 0.099, 0.1))
    elif kind == "sunglasses":
        accessory("TopBun", "Hair", (0, 0.765, -0.073), (0.229, 0.178, 0.213))
        accessory("Bridge", "Gold", (0, 0.606, 0.483), (0.12, 0.026, 0.022))
    elif kind == "leaves":
        tuft("Ponytail", "Hair", [(0.408, 0.354, 0.084), (0.689, 0.104, 0.149),
                                 (0.475, 0.049, 0.22)], 0.096)
    elif kind == "black-bow":
        tuft("Ponytail", "Tip", [(0, 0.67, -0.113), (-0.744, 1.274, -0.22),
                                 (-0.593, 0.175, -0.141)], 0.168)
        accessory("Curl", "Hair", (-0.664, 0.235, -0.113), (0.295, 0.283, 0.252))
    if kind in ("headphones", "cross-ribbon", "leaves"):
        def arch(u, v):
            a = PI * v
            d = radius(a, 2.85)
            r = 0.032 * math.cos(TAU * u)
            return xyz((0.54 * d + r) * math.cos(a), 0.339 + (0.404 * d + r) * math.sin(a),
                       0.164 + 0.058 * math.sin(TAU * u))
        key = {"headphones": "Dark", "leaves": "Cream", "cross-ribbon": "Blue"}[kind]
        surface("Headband", arch, key, 12, 36, parent=gear)

    for s in (-1, 1):
        if kind in ("baseball-cap", "horns"):
            tuft("ElfEar", "Skin", [(s * 0.401, 0.333, 0.237), (s * 0.534, 0.353, 0.25),
                                     (s * 0.69, 0.417 if cid == "cart" else 0.286, 0.184)], 0.076)
        if kind == "wing-ears":
            tuft("Crest", "Hair", [(0, 0.645, 0.026), (s * 0.111, 0.771, 0.034),
                                   (s * 0.108, 0.877 if s < 0 else 0.782, 0.021)], 0.053)
            for j in range(3):
                tuft("WingEar", "Hair" if not j else "Tip",
                     [(s * 0.31, 0.485, 0.027), (s * 0.539, 0.382 - j * 0.063, 0.08),
                      (s * (0.938 - j * 0.107), 0.473 - j * 0.132, 0.069)], 0.086)
            accessory("Pendant", "Gold", (s * 0.652, 0.213, 0.09), (0.092, 0.15, 0.087))
            tuft("Tassel", "Cream", [(s * 0.653, 0.176, 0.097), (s * 0.672, 0.058, 0.121),
                                     (s * 0.553, 0.041, 0.128)], 0.046)
        elif kind == "horns":
            tuft("Horn", "Dark", [(s * 0.223, 0.646, 0.035), (s * 0.554, 0.838, 0.041),
                                  (s * 0.249, 1.047 if s > 0 else 0.958, 0.02)], 0.066)
        elif kind == "headphones":
            accessory("EarCup", "Dark", (s * 0.531, 0.348, 0.103), (0.231, 0.354, 0.332))
            accessory("EarTrim", "Gold", (s * 0.613, 0.348, 0.104), (0.102, 0.275, 0.246))
        elif kind == "leaves":
            accessory("Leaf", "Leaf", (-0.332 + s * 0.077, 0.778 + s * 0.042, 0.199),
                      (0.127, 0.241, 0.078), 0.61 - s * 0.73)
        elif kind == "sunglasses":
            accessory("Lens", "Dark", (s * 0.143, 0.582, 0.471), (0.255, 0.176, 0.052))
            accessory("Gem", "Red", (s * 0.451, 0.282, 0.365), (0.076, 0.078, 0.069))
            tuft("Tassel", "Cream", [(s * 0.45, 0.271, 0.37), (s * 0.48, 0.168, 0.379),
                                     (s * 0.435, 0.052, 0.373)], 0.042)
        elif kind in ("black-bow", "star-bow", "cross-ribbon"):
            x, y, z = {"black-bow": (0.04, 0.796, 0.173), "star-bow": (0.291, 0.608, -0.346),
                       "cross-ribbon": (-0.421, 0.57, 0.281)}[kind]
            accessory("Bow", "Blue" if kind == "cross-ribbon" else "Dark",
                      (x + s * 0.109, y, z), (0.262, 0.176, 0.094), s * 0.25)
            if cid == "phoebe":
                tuft("Ringlet", "Hair", [(s * 0.343, 0.475, 0.284), (s * 0.538, 0.269, 0.464),
                                         (s * 0.442, 0.072, 0.394)], 0.069)
        elif cid == "galbrena":
            tuft("InnerLocks", "Tip", [(s * 0.394, 0.407, 0.229), (s * 0.486, 0.177, 0.275),
                                       (s * 0.519, 0.087, 0.244)], 0.074)
            accessory("Stud", "Silver", (s * 0.436, 0.218, 0.358), (0.045, 0.045, 0.045))

    bpy.context.view_layer.update()
    top = max((obj.matrix_world @ v.co).z for obj in collection.objects
              if obj.type == "MESH" for v in obj.data.vertices)
    socket = add("HeadTopSocket")
    socket.empty_display_type = "PLAIN_AXES"
    socket.empty_display_size = 0.093
    socket.location.z = top
    bpy.context.view_layer.update()
    print(f"{cid}  HeadTopSocket={top:.4f}m")
    return scene, collection


def main():
    args = arguments()
    roster = json.loads((script_dir().parent / "assets" / "roster.json").read_text(encoding="utf-8-sig"))
    selected = [s for s in roster["characters"] if args.character in ("all", s["id"])]
    if not selected:
        raise ValueError(f"角色 ID 不存在 {args.character!r}")
    if args.export_glb or args.save_blend:
        args.out.mkdir(parents=True, exist_ok=True)
    for i, spec in enumerate(selected):
        cid = spec["id"]
        scene, collection = make_template(spec, PILLOW)
        if args.export_glb:
            status = bpy.ops.export_scene.gltf(
                filepath=str((args.out / (cid + ".glb")).resolve()),
                use_active_scene=True, export_yup=True, export_apply=True, export_format="GLB")
            if "FINISHED" not in status:
                raise RuntimeError(f"{cid} 导出未完成")
        if args.save_blend:
            # 只写该角色及其依赖，避免带出用户已打开的场景。
            bpy.data.libraries.write(str((args.out / (cid + ".blend")).resolve()), {scene}, fake_user=True)
        if i < len(selected)-1:
            # 对象名在同一工程中全局唯一，上一套导出后才加前缀。
            for obj in list(collection.objects):
                obj.name = cid + "." + obj.name


if __name__ == "__main__":
    main()

