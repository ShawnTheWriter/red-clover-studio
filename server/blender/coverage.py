"""Red Clover Coverage Generator — the Blender half.

Run headless by server/coverage.js (coverage renders, and the location builder's room
check: a camera with `ortho` is an orthographic top-down view rendered without the ceiling):
  Blender --background --factory-startup --python coverage.py -- --job <job.json>

The job says everything: the room (rcs-room/1 JSON: boxes, cylinders, a hinge,
lights, landmarks), preset overrides, the characters' marks + poses, and the
camera setups. This script builds the set, places jointed capsule mannequins
(nose cone = eyeline), puts one named camera per setup, and for each setup
renders:
  <id>_layout.png  the figures in the room (for placement and pose)
  <id>_empty.png   the same frame without people (background plate)
  <id>_wide.png    a wide room map from behind that camera, empty, so a
                   restyle can't flip the room
then MEASURES what each frame sees (which landmarks and people sit at frame
left / centre / right, by projection plus a line-of-sight ray) into
coverage.json, and saves coverage.blend with every camera (CAM_<id>).

Proven method: ~/Developer/blender-previz/shots/FH_S1E1_dialogue/build_dialogue.py
(2026-10-21) and the blender-previz skill. Geometry comes from the job, never
from this file.
"""
import argparse, json, math, os, sys
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

a = argparse.ArgumentParser()
a.add_argument("--job", required=True)
args = a.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
JOB = json.load(open(args.job))
OUT = JOB["out"]; os.makedirs(OUT, exist_ok=True)
ROOM = JOB["room"]; POSES = JOB["poses"]; MARKS = JOB.get("marks", []); SETUPS = JOB["setups"]
KINDS = JOB.get("kinds", ["layout", "empty", "wide"])
OVR = JOB.get("objects", {})


def say(*p):
    print("COV", *p, flush=True)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
SET = bpy.data.collections.new("Set"); scene.collection.children.link(SET)
PROX = bpy.data.collections.new("Proxies"); scene.collection.children.link(PROX)
CAMS = bpy.data.collections.new("Cameras"); scene.collection.children.link(CAMS)


def move(o, coll):
    for c in list(o.users_collection):
        c.objects.unlink(o)
    coll.objects.link(o)


M = {}


def mat(name, spec):
    rgb = spec[:3]; rough = spec[3] if len(spec) > 3 else 0.8; emit = spec[4] if len(spec) > 4 else 0.0
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*rgb, 1)
        b.inputs["Emission Strength"].default_value = emit
    m.diffuse_color = (*rgb, 1)
    M[name] = m
    return m


for k, spec in ROOM.get("materials", {}).items():
    mat(k, spec)
if "default" not in M:
    mat("default", [0.5, 0.5, 0.5])

# ---------------------------------------------------------------- the room
OBJ = {}
for spec in ROOM.get("objects", []):
    name = spec["name"]; o = None
    if "hinge" in spec:
        bpy.ops.object.empty_add(location=spec["hinge"]); o = bpy.context.active_object
    elif "b" in spec:
        x0, x1, y0, y1, z0, z1 = spec["b"]
        bpy.ops.mesh.primitive_cube_add(location=((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
        o = bpy.context.active_object; o.scale = ((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2)
        if spec.get("rot") and spec.get("fp"):  # a turned piece: b is its bounding box, fp the real footprint
            o.scale = (spec["fp"][0] / 2, spec["fp"][1] / 2, (z1 - z0) / 2); o.rotation_euler[2] = math.radians(spec["rot"])
    elif "c" in spec:
        x, y, z0, z1, r = spec["c"]
        bpy.ops.mesh.primitive_cylinder_add(vertices=spec.get("verts", 16), radius=r, depth=z1 - z0, location=(x, y, (z0 + z1) / 2))
        o = bpy.context.active_object
    if o is None:
        continue
    o.name = name
    if spec.get("scale"):
        o.scale = (o.scale[0] * spec["scale"][0], o.scale[1] * spec["scale"][1], o.scale[2] * spec["scale"][2])
    if o.type == "MESH":
        o.data.materials.append(M.get(spec.get("m"), M["default"]))
    move(o, SET); OBJ[name] = o
# parents after every object exists (a door hangs on its hinge)
for spec in ROOM.get("objects", []):
    if spec.get("parent") and spec["name"] in OBJ and spec["parent"] in OBJ:
        c, p = OBJ[spec["name"]], OBJ[spec["parent"]]
        c.parent = p; c.matrix_parent_inverse = p.matrix_world.inverted()
for spec in ROOM.get("objects", []):
    if "rotZ" in spec and spec["name"] in OBJ:
        OBJ[spec["name"]].rotation_euler[2] = math.radians(spec["rotZ"])
# preset / scene-state overrides: { name: { rotZ, hidden, at:[x,y] } }
for name, o in OVR.items():
    t = OBJ.get(name)
    if not t:
        continue
    if "rotZ" in o: t.rotation_euler[2] = math.radians(o["rotZ"])
    if o.get("hidden"): t.hide_render = True; t.hide_viewport = True
    if "at" in o: t.location.x, t.location.y = o["at"][0], o["at"][1]


def light(spec):
    d = bpy.data.lights.new(spec["name"], spec.get("type", "POINT")); d.energy = spec.get("energy", 50)
    d.color = spec.get("color", [1, 1, 1])
    if d.type in ("POINT", "SPOT"): d.shadow_soft_size = spec.get("size", 0.1)
    if d.type == "AREA": d.size = spec.get("size", 1)
    o = bpy.data.objects.new(spec["name"], d); o.location = spec["loc"]; SET.objects.link(o)
    if spec.get("rot"): o.rotation_euler = [math.radians(x) for x in spec["rot"]]
    if spec.get("aim"): o.rotation_euler = (Vector(spec["aim"]) - o.location).to_track_quat("-Z", "Y").to_euler()


for spec in ROOM.get("lights", []):
    light(spec)
w = bpy.data.worlds.new("World"); w.use_nodes = True
bg = next(n for n in w.node_tree.nodes if n.type == "BACKGROUND")
bg.inputs["Color"].default_value = (*ROOM.get("world", [0.05, 0.05, 0.05]), 1); bg.inputs["Strength"].default_value = 1
scene.world = w

# ---------------------------------------------------------------- figures
def capsule(name, p, q, r, m):
    p, q = Vector(p), Vector(q); d = q - p
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=r, depth=max(d.length, 0.01), location=(p + q) / 2)
    o = bpy.context.active_object; o.name = name
    o.rotation_mode = "QUATERNION"; o.rotation_quaternion = d.to_track_quat("Z", "Y")
    o.data.materials.append(m); move(o, PROX)
    for end in (p, q):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=r, location=end)
        s = bpy.context.active_object; s.name = name + "_j"; s.data.materials.append(m); move(s, PROX)


BONES = [("hipL", "kneeL", .07), ("kneeL", "footL", .06), ("hipR", "kneeR", .07), ("kneeR", "footR", .06),
         ("hipL", "hipR", .12), ("shL", "shR", .12), ("pelvis", "chest", .15),
         ("shL", "elL", .05), ("elL", "haL", .045), ("shR", "elR", .05), ("elR", "haR", .045), ("chest", "neck", .06)]


def face_deg(mk):
    f = mk.get("face", 90)
    if isinstance(f, dict) and f.get("toward"):
        t = next((m for m in MARKS if m["key"] == f["toward"]), None)
        if t and (t["x"], t["y"]) != (mk["x"], mk["y"]):
            return math.degrees(math.atan2(t["y"] - mk["y"], t["x"] - mk["x"]))
        return 90
    try:
        return float(f)
    except (TypeError, ValueError):
        return 90


JOINTS = {}
for mk in MARKS:
    pose = (POSES.get(mk.get("pose")) or POSES["STAND"])["joints"]
    ang = math.radians(face_deg(mk))
    fwd = Vector((math.cos(ang), math.sin(ang), 0)); right = Vector((fwd.y, -fwd.x, 0)); root = Vector((mk["x"], mk["y"], 0))
    JOINTS[mk["key"]] = {k: root + right * j[0] + fwd * j[1] + Vector((0, 0, j[2])) for k, j in pose.items()}
for mk in MARKS:
    J = JOINTS[mk["key"]]; key = mk["key"]
    m = mat("p_" + key, mk.get("color", [0.8, 0.8, 0.8]))
    for i, (p, q, r) in enumerate(BONES):
        capsule(f"{key}_{i}", J[p], J[q], r, m)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.11, location=J["head"]); h = bpy.context.active_object
    h.name = key + "_head"; h.scale = (0.9, 0.9, 1.1); h.data.materials.append(m); move(h, PROX)
    ang = math.radians(face_deg(mk))
    tgt = JOINTS[mk["look"]]["head"] if mk.get("look") in JOINTS and mk.get("look") != key else J["head"] + Vector((math.cos(ang), math.sin(ang), 0))
    d = (tgt - J["head"]).normalized()
    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=0.035, depth=0.08, location=J["head"] + d * 0.12)
    n = bpy.context.active_object; n.name = key + "_nose"
    n.rotation_mode = "QUATERNION"; n.rotation_quaternion = d.to_track_quat("Z", "Y"); n.data.materials.append(m); move(n, PROX)

# ---------------------------------------------------------------- render setup
r = scene.render
aw, ah = JOB.get("aspect", [9, 16]); short = int(JOB.get("res", 540))
if aw >= ah:
    r.resolution_y = short; r.resolution_x = round(short * aw / ah)
else:
    r.resolution_x = short; r.resolution_y = round(short * ah / aw)
engines = [i.identifier for i in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
r.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else ("BLENDER_EEVEE" if "BLENDER_EEVEE" in engines else engines[0])
try:
    scene.eevee.taa_render_samples = int(JOB.get("samples", 32))
except AttributeError:
    pass
scene.view_settings.view_transform = "AgX"; scene.view_settings.exposure = 1.0
r.image_settings.file_format = "PNG"

W_, D_ = ROOM["size"]["w"], ROOM["size"]["d"]
BD = ROOM.get("bounds") or {"x0": 0, "x1": W_, "y0": 0, "y1": D_}  # the room, plus any outside ground


def make_cam(name, pos, tgt, lens, ortho=None):
    cd = bpy.data.cameras.new(name); cd.sensor_width = 36; cd.clip_start = 0.05; cd.lens = lens
    cd.clip_end = float(ROOM.get("clipEnd", 100))  # an open exterior needs its far landmarks and horizon in range
    if ortho:  # the location builder's top-down plan view
        cd.type = "ORTHO"; cd.ortho_scale = float(ortho); cd.clip_end = 200
    c = bpy.data.objects.new(name, cd); CAMS.objects.link(c)
    c.location = pos; c.rotation_euler = (Vector(tgt) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
    return c


def pull_back(pos, tgt):
    """The wide room map: from behind the setup's camera, as far back as the room
    allows (0.3 m off the wall), same heading, a wider lens."""
    p = Vector(pos); d = Vector(tgt) - p; d.z = 0
    if d.length < 1e-6:
        d = Vector((0, 1, 0))
    d.normalize()
    room_t = []  # distance to each wall plane going backwards (-d)
    if d.x > 1e-6: room_t.append((p.x - BD["x0"] - 0.3) / d.x)
    if d.x < -1e-6: room_t.append((BD["x1"] - 0.3 - p.x) / -d.x)
    if d.y > 1e-6: room_t.append((p.y - BD["y0"] - 0.3) / d.y)
    if d.y < -1e-6: room_t.append((BD["y1"] - 0.3 - p.y) / -d.y)
    back = max(0.0, min(room_t) if room_t else 0.0)
    back = min(back, float(ROOM.get("maxPullBack", back)))  # a big lot: the wide map stays near the camera
    z = min(max(p.z + 0.25, 1.1), ROOM["size"]["h"] - 0.35)
    # Stop short of furniture behind the camera too (a camera inside a bed or a
    # chimney renders a slab or a black wedge). People don't count: the wide is
    # rendered empty.
    global dg
    dg = dg or bpy.context.evaluated_depsgraph_get()
    for zz in (z, 0.4):
        o = Vector((p.x, p.y, zz)); left = back + 0.3
        while left > 0:
            hit, loc, _n, _i, obj, _m = scene.ray_cast(dg, o, -d, distance=left)
            if not hit:
                break
            if obj and obj.name in PROX.all_objects:
                step = (loc - o).length + 0.01; o = o - d * step; left -= step; continue
            back = min(back, max(0.0, (Vector((loc.x, loc.y, 0)) - Vector((p.x, p.y, 0))).length - 0.3))
            break
    np_ = p - d * back; np_.z = z
    t = Vector(tgt); look = Vector((t.x, t.y, min(t.z, np_.z - 0.1)))
    lens = 20 if back >= 0.6 else 16
    return list(np_), list(look), lens, back


dg = None


def visible(cam, point, owner_names):
    """Line of sight from the camera to a point: the first thing hit must belong
    to the owner (or the ray reaches the point unobstructed)."""
    global dg
    dg = dg or bpy.context.evaluated_depsgraph_get()
    o = cam.matrix_world.translation; d = point - o; dist = d.length
    hit, loc, _n, _i, obj, _m = scene.ray_cast(dg, o, d.normalized(), distance=dist + 0.05)
    if not hit:
        return True
    if obj and (obj.name in owner_names or any(obj.name.startswith(n + "_") for n in owner_names)):
        return True
    return (loc - o).length >= dist - 0.12


def samples(o):
    """Centre plus the eight shrunken bounding-box corners, in world space."""
    if o.type != "MESH":
        return [o.matrix_world.translation.copy()]
    cs = [o.matrix_world @ Vector(c) for c in o.bound_box]
    ctr = sum(cs, Vector()) / 8
    return [ctr] + [ctr + (c - ctr) * 0.8 for c in cs]


def measure(cam, people_visible):
    """What the frame sees: [{name, kind, x, y, visible}] with x/y in 0..1 of
    the frame (x from the left, y from the bottom)."""
    seen = []
    for lm in ROOM.get("landmarks", []):
        o = OBJ.get(lm["object"])
        if not o or o.hide_render:
            continue
        pts = []
        for s in samples(o):
            c = world_to_camera_view(scene, cam, s)
            if c.z > 0 and 0 <= c.x <= 1 and 0 <= c.y <= 1 and visible(cam, s, {o.name}):
                pts.append(c)
        if pts:
            seen.append({"name": lm["name"], "kind": "landmark", "x": round(sum(p.x for p in pts) / len(pts), 3),
                         "y": round(sum(p.y for p in pts) / len(pts), 3), "share": round(len(pts) / 9, 2)})
    if people_visible:
        inframe = lambda q: q.z > 0 and 0 <= q.x <= 1 and 0 <= q.y <= 1
        for mk in MARKS:
            J = JOINTS[mk["key"]]; hd = J["head"]; c = world_to_camera_view(scene, cam, hd)
            if inframe(c):
                seen.append({"name": mk.get("name", mk["key"]), "key": mk["key"], "kind": "person", "x": round(c.x, 3),
                             "y": round(c.y, 3), "face": True, "clear": visible(cam, hd, {mk["key"]})})
                continue
            # Head out of frame: a shoulder or body in it (an OTS foreground) still counts, as a part.
            for j in ("shL", "shR", "chest", "pelvis", "elL", "elR"):
                q = world_to_camera_view(scene, cam, J[j])
                if inframe(q):
                    seen.append({"name": f"{mk.get('name', mk['key'])} (shoulder, foreground)" if j.startswith("sh") or j == "chest" else f"{mk.get('name', mk['key'])} (body only)",
                                 "key": mk["key"], "kind": "person", "x": round(q.x, 3), "y": round(q.y, 3), "face": False})
                    break
    return seen


CEILING = [OBJ[x["name"]] for x in ROOM.get("objects", []) if x.get("ceiling") and x["name"] in OBJ]


def render(cam, path, people, no_ceiling=False):
    PROX.hide_render = not people
    hidden = [o for o in CEILING if not o.hide_render] if no_ceiling else []
    for o in hidden:
        o.hide_render = True
    scene.camera = cam; r.filepath = path
    bpy.ops.render.render(write_still=True)
    for o in hidden:
        o.hide_render = False


results = []
only = set(JOB.get("only") or [])
say("START", len(SETUPS))
for s in SETUPS:
    sid = s["id"]
    cam = make_cam("CAM_" + sid, s["pos"], s["target"], s["lens"], s.get("ortho"))
    if only and sid not in only:
        continue
    res = {"id": sid, "files": {}, "camera": {"pos": s["pos"], "target": s["target"], "lens": s["lens"]}}
    if "layout" in KINDS:
        f = f"{sid}_layout.png"; render(cam, os.path.join(OUT, f), True); res["files"]["layout"] = f; say("RENDERED", sid, "layout")
    if "empty" in KINDS:
        f = f"{sid}_empty.png"; render(cam, os.path.join(OUT, f), False, bool(s.get("ortho"))); res["files"]["empty"] = f; say("RENDERED", sid, "empty")
    res["frame"] = measure(cam, True)
    if "wide" in KINDS:
        wp, wt, wl, back = pull_back(s["pos"], s["target"])
        wcam = make_cam("CAM_" + sid + "_wide", wp, wt, wl)
        f = f"{sid}_wide.png"; render(wcam, os.path.join(OUT, f), False); res["files"]["wide"] = f
        res["wide"] = {"pos": [round(x, 3) for x in wp], "target": [round(x, 3) for x in wt], "lens": wl, "pulledBack": round(back, 2),
                       "frame": measure(wcam, False)}
        say("RENDERED", sid, "wide")
    results.append(res)

out = {"format": "rcs-coverage/1", "room": ROOM.get("id"), "resolution": [r.resolution_x, r.resolution_y],
       "blender": bpy.app.version_string, "engine": r.engine, "setups": results}
json.dump(out, open(os.path.join(OUT, "coverage.json"), "w"), indent=1)
PROX.hide_render = False
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "coverage.blend"))
say("DONE", len(results))
