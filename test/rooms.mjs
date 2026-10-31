// Location builder (step L1): the room draft → rcs-room/1 compiler, its
// clean-up and size flags, and the server flow (sessions, Claude's draft as a
// proposal, edits + undo, save with history, link to the location card)
// against a FAKE Anthropic server (no network, no key, no cost).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const ROOT = await fs.mkdtemp(path.join(os.tmpdir(), "rcs-rooms-"));
process.env.RCS_PROJECT_ROOT = ROOT;
process.env.RCS_SETTINGS_FILE = path.join(ROOT, "settings.json");
process.env.ANTHROPIC_API_KEY = "test-key-not-real";
delete process.env.OPENROUTER_API_KEY;

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `  ${detail}`}`); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

const { sanitizeDraft, compileRoom, scaleFlags, doorParts, openingGeometry, roomCheckSetups, slug, outsideBounds } = await import("../shared/rooms.js");
const { FURNITURE, pieceFromCatalog, rescaleDraft, halfExtents, MATERIAL_KEYS, EXTERIOR_TEMPLATES, EXTERIOR_FURNITURE, bearingVec, compassWord } = await import("../shared/rooms.js");
const { proposeSetups, doorNotes, sanitizeMarks, applySetupPatch, renderSig, doorLeaf, facingName, cameraLine, exteriorBrief, boundsOf } = await import("../shared/coverage.js");
const poses0 = JSON.parse(await fs.readFile(new URL("../shared/poses.json", import.meta.url), "utf8"));

console.log("rooms: draft clean-up");
{
  const { draft, fixes } = sanitizeDraft({});
  check("an empty draft gets a usable default room", draft.size.w === 4 && draft.size.d === 5 && draft.size.h === 2.6 && draft.walls.S === "the front wall" && draft.lighting === "interior" && !fixes.length);
  const big = sanitizeDraft({ size: { w: 90, d: 0.5, h: 30 } });
  check("room size is limited and the fix is named", big.draft.size.w === 40 && big.draft.size.d === 1.5 && big.draft.size.h === 12 && big.fixes.some((f) => /limited/.test(f)), JSON.stringify(big));
  const ops = sanitizeDraft({ size: { w: 5, d: 8, h: 2.5 }, openings: [
    { kind: "door", wall: "S", from: 4.6, to: 5.6, label: "the front door" },
    { kind: "window", wall: "S", from: 4.0, to: 4.9, label: "the window" },
    { kind: "door", wall: "Q", from: 1, to: 2 },
    { kind: "door", wall: "W", from: 1, to: 1.9, hinge: "E", label: "the side door" },
  ] });
  const d0 = ops.draft.openings[0];
  check("an opening past the wall's end is moved to fit, and named", d0.to <= 4.95 && d0.to - d0.from >= 0.3 && ops.fixes.some((f) => /front door was moved/.test(f)), JSON.stringify(d0));
  check("an overlapping opening in the same wall is dropped, and named", !ops.draft.openings.some((o) => o.label === "the window") && ops.fixes.some((f) => /overlapped/.test(f)));
  check("an opening with no real wall is dropped, and named", ops.draft.openings.length === 2 && ops.fixes.some((f) => /no valid wall/.test(f)));
  check("a hinge must be an end of its wall (W/E wall → S or N)", ops.draft.openings[1].hinge === "S");
  check("a door has no sill; a window gets one", d0.sill === 0 && sanitizeDraft({ openings: [{ kind: "window", wall: "N", from: 1, to: 2 }] }).draft.openings[0].sill === 0.9);
  const pcs = sanitizeDraft({ size: { w: 4, d: 4, h: 2.5 }, pieces: [
    { label: "the sofa", x: 3.9, y: 2, w: 2, d: 0.9, h: 0.8 },
    { label: "lamp", shape: "cylinder", x: 1, y: 1, w: 0.4, d: 3, h: 1.6, id: "dup" },
    { label: "", x: 1, y: 1 },
    { label: "side table", x: 1, y: 2, id: "dup", h: 9 },
  ] });
  const sofa = pcs.draft.pieces[0];
  check("a piece outside the room is moved inside, and named", near(sofa.x, 3) && pcs.fixes.some((f) => /sofa was outside/.test(f)), JSON.stringify(sofa));
  check("a cylinder is round (d = w)", pcs.draft.pieces[1].d === 0.4);
  check("a piece with no label is dropped, and named", pcs.draft.pieces.length === 3 && pcs.fixes.some((f) => /no label/.test(f)));
  check("ids stay unique", new Set(pcs.draft.pieces.map((p) => p.id)).size === 3);
  check("a piece can't go through the ceiling", pcs.draft.pieces[2].z0 + pcs.draft.pieces[2].h <= 2.5);
  check("unknown materials fall back", sanitizeDraft({ floor: "lava", pieces: [{ label: "x", material: "lava" }] }).draft.pieces[0].material === "wood_mid");
  check("slug", slug("Overlock's house (interior)") === "overlock_s_house_interior" && slug("") === "location");
}

console.log("rooms: size flags");
{
  const { draft } = sanitizeDraft({ size: { w: 5, d: 8, h: 5 }, openings: [{ kind: "door", wall: "S", from: 1, to: 1.5, height: 2 }, { kind: "door", wall: "N", from: 1, to: 3, height: 2.1, label: "the double doors" }], pieces: [
    { label: "Overlock's bed", x: 1.65, y: 7.4, w: 3.2, d: 0.95, h: 0.5 },
    { label: "Serge's bed", x: 4.4, y: 1.2, w: 0.95, d: 1.95, h: 0.42 },
    { label: "the coffee table", x: 2, y: 3, w: 1, d: 0.6, h: 0.45 },
    { label: "the dining table", x: 2, y: 5, w: 1.6, d: 0.9, h: 1.2 },
    { label: "the rug by Serge's bed", x: 4, y: 2, w: 0.6, d: 1.6, h: 0.02 },
  ] });
  const f = scaleFlags(draft);
  check("a 3.2 m bed is flagged with the usual range", f.some((x) => /Overlock's bed is 3.2 m long \(a bed is usually 1.8–2.3 m\)/.test(x.text)), JSON.stringify(f));
  check("a normal bed is not flagged", !f.some((x) => /Serge's bed/.test(x.text)));
  check("a rug by a bed is not judged as a bed", !f.some((x) => /rug/.test(x.text)));
  check("a coffee table is judged as a low table, not a dining table", !f.some((x) => /coffee/.test(x.text)));
  check("a 1.2 m dining table is flagged", f.some((x) => /dining table is 1.2 m high/.test(x.text)));
  check("a 0.5 m door is flagged; 2 m double doors are not", f.some((x) => /door is 0.5 m wide/.test(x.text)) && !f.some((x) => /double doors/.test(x.text)));
  check("a 5 m ceiling is flagged, as a warning", f.some((x) => x.id === null && /ceiling is 5 m/.test(x.text)));
}

console.log("rooms: doors");
{
  const base = { size: { w: 5, d: 8, h: 2.45 } };
  const { draft } = sanitizeDraft({ ...base, openings: [{ kind: "door", wall: "S", from: 2.5, to: 3.35, height: 1.93, hinge: "W", swing: "in", open: 100, label: "the front door" }] });
  const p = doorParts(draft, draft.openings[0]);
  check("Overlock's front door compiles exactly as the hand-built room (hinge, leaf, +100°)",
    JSON.stringify(p.hinge) === JSON.stringify([2.5, -0.02, 0]) && JSON.stringify(p.leaf) === JSON.stringify([2.5, 3.35, -0.07, -0.02, 0, 1.93]) && p.rotZ === 100, JSON.stringify(p));
  let all = true; const bad = [];
  for (const wall of ["S", "N", "W", "E"]) for (const hinge of wall === "S" || wall === "N" ? ["W", "E"] : ["S", "N"]) for (const swing of ["in", "out"]) {
    const { draft: dd } = sanitizeDraft({ ...base, openings: [{ kind: "door", wall, from: 1, to: 1.9, hinge, swing, open: 90 }] });
    const o = dd.openings[0], q = doorParts(dd, o), g = openingGeometry(dd, o);
    const L = 0.9, alongX = q.leaf[1] - q.leaf[0] >= q.leaf[3] - q.leaf[2];
    const b0 = alongX ? ((q.leaf[0] + q.leaf[1]) / 2 >= q.hinge[0] ? 0 : Math.PI) : ((q.leaf[2] + q.leaf[3]) / 2 >= q.hinge[1] ? Math.PI / 2 : -Math.PI / 2);
    const a = b0 + (q.rotZ * Math.PI) / 180, end = [Math.cos(a) * L, Math.sin(a) * L];
    const dot = end[0] * g.inward[0] + end[1] * g.inward[1];
    const hingeOk = (hinge === "W" && near(q.hinge[0], 1)) || (hinge === "E" && near(q.hinge[0], 1.9)) || (hinge === "S" && near(q.hinge[1], 1)) || (hinge === "N" && near(q.hinge[1], 1.9));
    if (!((swing === "in" ? dot > 0.8 : dot < -0.8) && hingeOk)) { all = false; bad.push(`${wall}/${hinge}/${swing} dot=${dot.toFixed(2)} hinge=${q.hinge}`); }
  }
  check("every wall × hinge end × swing opens the right way from the right end", all, bad.join("; "));
}

console.log("rooms: compile");
const DRAFT = {
  name: "Test flat", size: { w: 5, d: 8, h: 2.45 }, lighting: "day",
  walls: { S: "the front wall (door, window)", N: "the back wall (bed)", W: "the west wall (fireplace)", E: "the east wall" },
  openings: [
    { kind: "door", wall: "S", from: 2.5, to: 3.35, height: 1.93, hinge: "W", swing: "in", open: 100, label: "the front door" },
    { kind: "window", wall: "S", from: 1.3, to: 1.9, sill: 0.9, height: 0.8, label: "the shuttered window" },
  ],
  pieces: [
    { id: "bed", label: "the bed", x: 1.65, y: 7.4, w: 2, d: 0.95, h: 0.5, material: "fabric_light", landmark: true },
    { id: "fire", label: "the fireplace", x: 0.28, y: 5.9, w: 0.55, d: 1.6, h: 1.3, material: "stone", landmark: true },
    { id: "stool", label: "stool", shape: "cylinder", x: 1.5, y: 3, w: 0.4, h: 0.5 },
  ],
};
{
  const { draft } = sanitizeDraft(DRAFT);
  const room = compileRoom(draft, { id: "test_flat", prev: { presets: [{ id: "p1", name: "kept" }] } });
  const walls = room.objects.filter((o) => o.wall);
  const sWalls = walls.filter((o) => o.name.startsWith("WallS"));
  const covers = (x, z) => sWalls.some((o) => o.b[0] <= x && x <= o.b[1] && o.b[4] <= z && z <= o.b[5]);
  check("the front wall is open at the door below its height, closed above", !covers(2.9, 1.0) && covers(2.9, 2.2));
  check("the window has a sill below and a lintel above, glass in between", covers(1.6, 0.5) && covers(1.6, 2.0) && !covers(1.6, 1.3) && room.objects.some((o) => o.name.startsWith("Window_") && o.m === "glass"));
  check("solid wall either side of the openings", covers(0.5, 1.2) && covers(2.2, 1.2) && covers(4.5, 1.2));
  check("the other three walls are whole", ["N", "W", "E"].every((k) => walls.filter((o) => o.name.startsWith(`Wall${k}`)).length === 1));
  const hinge = room.objects.find((o) => o.hinge), leaf = room.objects.find((o) => o.parent);
  check("the door is a leaf on a hinge, open 100°", hinge && leaf && leaf.parent === hinge.name && hinge.rotZ === 100);
  check("landmarks: the door, the window and the landmark pieces (not the stool)", JSON.stringify(room.landmarks.map((l) => l.name).sort()) === JSON.stringify(["the bed", "the fireplace", "the front door", "the shuttered window"]));
  check("a cylinder piece compiles to `c`", room.objects.some((o) => o.label === "stool" && o.c && near(o.c[4], 0.2)));
  check("the draft rides along and the previous presets are kept", room.draft.name === "Test flat" && room.presets[0].id === "p1" && room.format === "rcs-room/1");
  check("every material used is defined", room.objects.every((o) => !o.m || room.materials[o.m]));
  check("day lighting: a key light, one at the window, one over the ground outside", room.lights.length === 3 && room.lights.some((l) => l.name.startsWith("Sun_")) && room.lights.some((l) => l.name === "OutsideKey"));
  const marks = [{ key: "a", name: "A", x: 2, y: 3, pose: "STAND", face: 0 }, { key: "b", name: "B", x: 3, y: 3, pose: "STAND", face: 180 }];
  const poses = JSON.parse(await fs.readFile(new URL("../shared/poses.json", import.meta.url), "utf8"));
  const setups = proposeSetups(room, marks, poses, { side: 1 });
  check("the coverage proposal works in a compiled room (cameras inside it)", setups.length >= 5 && setups.every((s) => s.pos[0] > 0 && s.pos[0] < 5 && s.pos[1] > 0 && s.pos[1] < 8), JSON.stringify(setups.map((s) => s.pos)));
  const cam = { pos: [2.5, 6, 1.6], target: [2.9, 0, 1.2] };
  const notes = doorNotes(room, {}, cam, [{ kind: "landmark", name: "the front door" }]);
  check("the door notes read the compiled door (open INTO the room)", notes.some((n) => /The front door is open about 100°.*INTO the room/.test(n)), JSON.stringify(notes));
  const views = roomCheckSetups(draft);
  check("room check: a view from each wall, one from outside the door wall, and a top-down plan", views.length === 6 && views.filter((v) => v.id.startsWith("from_")).length === 4 && views.some((v) => v.id === "out_S") && views.find((v) => v.id === "top").ortho > 5);
  check("room-check cameras stand inside the room (outside views, outside it)", views.filter((v) => !v.ortho && !v.id.startsWith("out_")).every((v) => v.pos[0] > 0 && v.pos[0] < 5 && v.pos[1] > 0 && v.pos[1] < 8 && v.pos[2] < 2.45));
}

// ---------------------------------------------------------------- server flow
console.log("rooms: outside ground");
{
  const open = sanitizeDraft({ size: { w: 4, d: 4.4, h: 2.4 }, openings: [{ kind: "door", wall: "N", from: 3, to: 3.9, hinge: "E", swing: "out", open: 70, label: "the alley door" }] });
  check("a draft with no `outside` gets 3 m beyond each door wall, and says so", open.draft.outside.N === 3 && open.draft.outside.S === 0 && open.fixes.some((f) => /Added 3 m of ground outside/.test(f)), JSON.stringify(open));
  const sealed = sanitizeDraft({ size: { w: 4, d: 4.4, h: 2.4 }, outside: { S: 0, N: 0, W: 0, E: 0 }, openings: [{ kind: "door", wall: "N", from: 3, to: 3.9 }] });
  check("an explicit 0 on every side seals the room (no bounds, no ground)", !outsideBounds(sealed.draft) && !sealed.fixes.length && compileRoom(sealed.draft, { id: "t" }).bounds === null && !compileRoom(sealed.draft, { id: "t" }).objects.some((o) => o.name === "Ground"));
  const room = compileRoom(open.draft, { id: "w" });
  check("bounds run from the room to the ground beyond the north wall's outer face", JSON.stringify(room.bounds) === JSON.stringify({ x0: 0, x1: 4, y0: 0, y1: 7.6 }), JSON.stringify(room.bounds));
  const g = room.objects.find((o) => o.name === "Ground");
  check("a ground slab covers it, below the floor", g && g.b[3] >= 7.6 && g.b[4] < -0.02 && room.materials[open.draft.ground]);
  check("outside is clamped to 0–30 m", sanitizeDraft({ outside: { N: 99, S: -4, W: "x" } }).draft.outside.N === 30 && sanitizeDraft({ outside: { N: 99, S: -4 } }).draft.outside.S === 0);
  const marks = sanitizeMarks(room, [{ key: "a", name: "A", x: 3.5, y: 6.0, pose: "STAND", face: 270 }, { key: "b", name: "B", x: 9, y: 9, pose: "STAND", face: 90 }], poses0);
  check("people may stand outside the door (inside the bounds), not beyond them", marks[0].y === 6 && marks[1].x === 3.85 && marks[1].y === 7.45, JSON.stringify(marks));
  const sealedRoom = compileRoom(sealed.draft, { id: "s" });
  check("in a sealed room people are still kept inside", sanitizeMarks(sealedRoom, [{ key: "a", x: 3, y: 9, pose: "STAND" }], poses0)[0].y === 4.25);
  const st = proposeSetups(room, [{ key: "a", name: "A", x: 3.45, y: 6.1, pose: "STAND", face: 270 }, { key: "b", name: "B", x: 3.45, y: 4.9, pose: "STAND", face: 90 }], poses0, { side: 1 });
  check("coverage cameras for someone outside the door can stand outside too", st.some((c) => c.pos[1] > 4.6) && st.every((c) => c.pos[1] < 7.6 && c.pos[0] > 0 && c.pos[0] < 4), JSON.stringify(st.map((c) => c.pos)));
  const patched = applySetupPatch(room, st[0], { pos: [2, 7.3] });
  check("a camera can be dragged outside; not past the ground", patched.pos[1] === 7.3 && applySetupPatch(room, st[0], { pos: [2, 50] }).pos[1] === 7.5);
  check("a coverage render's signature changes when the room is edited, and not before", renderSig(st[0], marks, {}, "abc") !== renderSig(st[0], marks, {}, "abd") && renderSig(st[0], marks, {}) === renderSig(st[0], marks, {}, undefined) && !/"h"/.test(renderSig(st[0], marks, {})));
  const dl = doorLeaf(room.objects.find((o) => o.hinge), room.objects.find((o) => o.parent), -70);
  check("the plan draws the north-wall east-hinged door swinging OUT, hinge at its east jamb", near(dl.hinge[0], 3.9) && dl.hinge[1] > 4.4 && dl.open[1] > 5 && dl.shut[0] < 3.9 && near(dl.L, 0.9, 0.01), JSON.stringify(dl));
  const ov = doorLeaf({ hinge: [2.5, -0.02, 0] }, { b: [2.5, 3.35, -0.07, -0.02, 0, 1.93] }, 100);
  check("…and Overlock's south-wall door still opens into the room", ov.shut[0] > 3.3 && ov.open[1] > 0.7 && ov.ccw);
  const side = doorLeaf({ hinge: [5.02, 1, 0] }, { b: [5.02, 5.07, 1, 1.9, 0, 2] }, 90);
  check("a door on a side wall runs along y (length from y, not x)", near(side.L, 0.9, 0.01) && near(side.shut[1], 1.9, 0.01));
}

console.log("rooms: L2 (angled pieces, catalog, rescale, lights)");
{
  const base = sanitizeDraft({ size: { w: 5, d: 8, h: 2.5 }, openings: [{ kind: "door", wall: "S", from: 2, to: 2.9, label: "door" }, { kind: "window", wall: "W", from: 3, to: 4, label: "window" }],
    pieces: [{ label: "a bed", x: 4.8, y: 7.8, w: 1, d: 2, rot: 45, h: 0.5 }, { label: "box", x: 2, y: 4, w: 1, d: 0.5, h: 1, rot: 270 }] }).draft;
  const bed = base.pieces[0], [hw, hd] = halfExtents(1, 2, 45);
  check("a turned piece is kept inside the room by its turned bounding box", near(bed.x, 5 - hw, 0.02) && near(bed.y, 8 - hd, 0.02) && bed.rot === 45, JSON.stringify(bed));
  check("rotation is normalised to (-180, 180]", base.pieces[1].rot === -90);
  check("a cylinder never rotates", sanitizeDraft({ pieces: [{ label: "pot", shape: "cylinder", w: 0.4, rot: 30 }] }).draft.pieces[0].rot === 0);
  const room = compileRoom(base, { id: "t" });
  const o = room.objects.find((x) => x.label === "a bed");
  check("a turned box compiles to its bounding box plus rot and the real footprint", o.rot === 45 && JSON.stringify(o.fp) === "[1,2]" && near(o.b[1] - o.b[0], 2 * hw, 0.02), JSON.stringify(o));
  const flat = compileRoom(sanitizeDraft({ pieces: [{ label: "q", x: 2, y: 2, w: 1, d: 1, h: 1 }] }).draft, { id: "t" }).objects.find((x) => x.label === "q");
  check("a square-on piece compiles as before (no rot, no fp)", !("rot" in flat) && !("fp" in flat));
  const bad = FURNITURE.map((f) => ({ f, d: sanitizeDraft({ size: { w: 6, d: 6, h: 2.6 }, pieces: [{ label: f.label, shape: f.shape || "box", x: 3, y: 3, w: f.w, d: f.d, z0: f.z0 || 0, h: f.h, material: f.material }] }).draft }))
    .filter(({ d }) => scaleFlags(d).length);
  check("every starter piece passes the size check, and none is moved or clipped", bad.length === 0, bad.map((b) => b.f.key).join());
  check("every starter piece uses a defined material", FURNITURE.every((f) => MATERIAL_KEYS.includes(f.material)) && new Set(FURNITURE.map((f) => f.key)).size === FURNITURE.length);
  const np = pieceFromCatalog(base, "sofa", 2, 2);
  check("a catalog piece gets a unique id and real size", np.id === "sofa1" && np.w === 2 && pieceFromCatalog({ ...base, pieces: [...base.pieces, np] }, "sofa", 1, 1).id === "sofa2");
  const rs = rescaleDraft(base, { w: 10, d: 4 });
  const win = rs.openings.find((x) => x.kind === "window"), dr = rs.openings.find((x) => x.kind === "door");
  check("rescale stretches positions, keeps piece sizes", near(rs.pieces[1].x, 4) && near(rs.pieces[1].y, 2) && rs.pieces[1].w === 1 && rs.size.w === 10 && rs.size.d === 4 && rs.size.h === 2.5);
  check("rescale keeps opening widths and moves them along their own wall", near(dr.to - dr.from, 0.9) && near((dr.from + dr.to) / 2, 4.9) && near(win.to - win.from, 1) && near((win.from + win.to) / 2, 1.75));
  const wallHug = rescaleDraft(sanitizeDraft({ size: { w: 5.7, d: 7.3, h: 2.4 }, pieces: [{ label: "fireplace", x: 0.48, y: 4.95, w: 0.95, d: 2, h: 1.3 }] }).draft, { w: 5, d: 8 });
  check("rescale keeps a wall-hugging piece against its wall, with nothing to clean up", near(wallHug.pieces[0].x, 0.475) && sanitizeDraft(wallHug).fixes.length === 0, JSON.stringify(wallHug.pieces[0]));
  for (const l of ["overcast", "dawn", "night", "day", "interior"]) {
    const r = compileRoom(sanitizeDraft({ lighting: l, openings: [{ kind: "window", wall: "S", from: 1, to: 2 }] }).draft, { id: "t" });
    check(`lighting "${l}" compiles to lights and a world colour`, r.lights.length >= 1 && r.world.length === 3);
  }
  check("an unknown lighting falls back to interior", sanitizeDraft({ lighting: "disco" }).draft.lighting === "interior");
}

console.log("rooms: server flow (fake Claude)");
const seen = [];
let nextReply = null;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const json = JSON.parse(body || "{}");
    seen.push(json);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_test", type: "message", role: "assistant", model: json.model, stop_reason: "end_turn", stop_details: null,
      content: [{ type: "text", text: JSON.stringify(nextReply(json)) }],
      usage: { input_tokens: 14000, output_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.RCS_ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;

const store = await import("../server/store.js");
const llm = await import("../server/llm.js");
const rooms = await import("../server/rooms.js");
const coverage = await import("../server/coverage.js");
const { newEpisode, newAsset } = await import("../shared/schema.js");

const SERIES = "Show", EP = "Show/E1";
await fs.mkdir(path.join(ROOT, EP), { recursive: true });
await fs.writeFile(path.join(ROOT, SERIES, "series.json"), JSON.stringify({ name: "Show", registry: [] }));
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
await fs.mkdir(path.join(ROOT, EP, "02_assets"), { recursive: true });
await fs.writeFile(path.join(ROOT, EP, "02_assets", "flat_a.png"), png);
await fs.writeFile(path.join(ROOT, EP, "02_assets", "flat_b.png"), png);
const ep = newEpisode({ name: "rooms", dir: EP });
const cardA = Object.assign(newAsset({ type: "location", name: "Test flat", path: `${EP}/02_assets/flat_a.png` }), { id: "LA", identityHold: "A small cold-water flat, bare boards." });
const cardB = Object.assign(newAsset({ type: "location", name: "Test flat", path: `${EP}/02_assets/flat_b.png` }), { id: "LB", angle: "window side" });
const other = Object.assign(newAsset({ type: "location", name: "Street", path: `${EP}/02_assets/flat_a.png` }), { id: "ST" });
ep.assets = [cardA, cardB, other];
ep.ledger = { budgetCapUSD: 50, spentUSD: 0, entries: [] };
await store.saveEpisode(EP, ep);

const s0 = await rooms.open(EP, { assetId: "LA" });
check("open for a location card picks that card's images (every angle, not other locations)", JSON.stringify(s0.sources.images) === JSON.stringify(["LA", "LB"]) && !s0.draft);
check("opening the same card again returns the same session", (await rooms.open(EP, { assetId: "LA" })).key === s0.key);
const key = s0.key;

let threw = null;
await rooms.setSources(EP, key, { images: [] });
try { await llm.draftRoom(EP, { session: await rooms.getSession(EP, key), materials: MATERIAL_KEYS }); } catch (e) { threw = e; }
check("no plan, images or note → refused before any call", threw && /floor plan, a reference image or a note/.test(threw.message) && seen.length === 0);
await rooms.setSources(EP, key, { images: ["LA", "LB", "nope"], note: "Ground floor, front door on the street side." });

const up = await rooms.uploadPlan(EP, key, "plan.png", png);
check("the floor plan is saved next to the series rooms", up.sources.plan === path.join(SERIES, "_RedClover", "rooms", "sources", "plan.png"), up.sources.plan);
threw = null;
try { await rooms.uploadPlan(EP, "no_such_session", "orphan.png", png); } catch (e) { threw = e; }
const orphan = await fs.access(path.join(ROOT, SERIES, "_RedClover", "rooms", "sources", "orphan.png")).then(() => true, () => false);
check("an upload to a closed session is refused and saves no file", threw && threw.status === 404 && !orphan);
check("unknown image ids are dropped from the sources", JSON.stringify(up.sources.images) === JSON.stringify(["LA", "LB"]));

const claudeAnswer = { ...JSON.parse(JSON.stringify(DRAFT)), reply: "Drafted from the plan.", notes: ["The plan shows no ceiling height."], floor: "wood_mid", wall: "plaster_dark", ceiling: true,
  layoutNote: "Door and window in the front wall.", scaleBasis: "door width 0.85 m", assumptions: ["ceiling 2.45 m"] };
claudeAnswer.openings = claudeAnswer.openings.map((o, i) => ({ id: `o${i}`, sill: 0, hinge: "W", swing: "in", open: 0, ...o }));
claudeAnswer.pieces = [...claudeAnswer.pieces.map((p, i) => ({ id: `p${i}`, shape: "box", z0: 0, d: p.w, material: "wood_dark", landmark: false, ...p })), { id: "giant", label: "the giant bed", shape: "box", x: 3.5, y: 4, w: 3.4, d: 1.5, z0: 0, h: 0.5, material: "fabric_light", landmark: false }];
nextReply = () => claudeAnswer;
const r1 = await llm.draftRoom(EP, { session: await rooms.getSession(EP, key), materials: MATERIAL_KEYS });
const req = seen[0];
const imgs = req.messages[0].content.filter((b) => b.type === "image");
const labels = req.messages[0].content.filter((b) => b.type === "text").map((b) => b.text);
check("Claude gets the plan first, then the card's photos (3 images, labelled)", imgs.length === 3 && /Image 1 \(floor plan\)/.test(labels[0]) && /reference photo.*window side/.test(labels[2]), labels.slice(0, 3).join(" | "));
const brief = JSON.parse(labels[labels.length - 1]);
check("the brief carries the card's continuity hold, the note and the opening ask", /cold-water flat/.test(brief.location.continuity_hold) && /street side/.test(brief.creator_note) && /Draft the location/.test(brief.creator_says) && brief.current_draft === null);
check("the room schema goes as the output format", req.output_config.format.schema.required.includes("openings") && req.output_config.format.schema.properties.floor.enum.includes("stone"));
const led = (await store.loadEpisode(EP)).ledger;
check("the call is charged to the ledger as a location draft", led.entries.some((e) => /location draft Test flat/.test(e.task || e.label || JSON.stringify(e))) && led.spentUSD > 0.1, JSON.stringify(led.entries.slice(-1)));

const prop = await rooms.propose(EP, key, r1.data, { usd: r1.usd, model: r1.model, message: "Draft the location." });
check("the answer becomes a proposal, cleaned, with its size flags", prop.draft.pieces.length === 4 && prop.flags.some((f) => /giant bed is 3.4 m long/.test(f.text)) && prop.reply === "Drafted from the plan.");
check("…and nothing is applied yet", !(await rooms.getSession(EP, key)).draft);
const acc = await rooms.decide(EP, key, "accept");
check("ACCEPT makes it the working draft", acc.draft && acc.draft.name === "Test flat" && !acc.proposal);

// A known size (the plan wasn't to scale): every answer is rescaled to it.
await rooms.setSources(EP, key, { size: { w: 4, d: 10 } });
check("a known size is stored (width and depth together)", (await rooms.getSession(EP, key)).sources.size.d === 10);
const ks = await rooms.propose(EP, key, claudeAnswer, {});
check("an answer is rescaled to the known size, named, furniture kept at size", ks.draft.size.w === 4 && ks.draft.size.d === 10 && ks.fixes.some((f) => /Rescaled from 5 × 8 m to your known size 4 × 10 m/.test(f)) && ks.draft.pieces.find((p) => p.id === "bed").w === 2, JSON.stringify(ks.fixes));
const kb = JSON.parse((await llm.roomBrief(EP, await rooms.getSession(EP, key))).brief ? JSON.stringify((await llm.roomBrief(EP, await rooms.getSession(EP, key))).brief) : "{}");
check("the brief carries the known size", kb.known_size && kb.known_size.w === 4);
await rooms.setSources(EP, key, { size: { w: 4 } });
check("width without depth clears the known size", (await rooms.getSession(EP, key)).sources.size === null);
await rooms.decide(EP, key, "discard");

const moved = JSON.parse(JSON.stringify(acc.draft)); moved.pieces[0].x = 2.2;
const e1 = await rooms.edit(EP, key, moved);
check("a hand edit is cleaned and undoable", e1.draft.pieces[0].x === 2.2 && e1.canUndo);
const u1 = await rooms.undo(EP, key);
check("UNDO restores the draft before the edit", u1.draft.pieces[0].x === acc.draft.pieces[0].x);

nextReply = (json) => { const d = JSON.parse(json.messages[0].content.at(-1).text).current_draft; return { ...claudeAnswer, ...d, reply: "Moved the fireplace.", notes: [], layoutNote: "x", scaleBasis: "x", assumptions: [], openings: d.openings.map((o) => ({ hinge: "W", swing: "in", open: 0, ...o })), pieces: d.pieces.map((p) => (p.label === "the fireplace" ? { ...p, y: 3 } : p)) }; };
threw = null;
try { await llm.draftRoom(EP, { session: await rooms.getSession(EP, key), materials: MATERIAL_KEYS }); } catch (e) { threw = e; }
check("asking again with an empty message is refused (a draft exists)", threw && /type what you want changed/.test(threw.message));
const r2 = await llm.draftRoom(EP, { session: await rooms.getSession(EP, key), message: "Move the fireplace nearer the front.", materials: MATERIAL_KEYS });
check("a revision sends the current draft and the ask", JSON.parse(seen.at(-1).messages[0].content.at(-1).text).current_draft.name === "Test flat");
await rooms.propose(EP, key, r2.data, { message: "Move the fireplace nearer the front." });
const nudge = JSON.parse(JSON.stringify((await rooms.getSession(EP, key)).draft)); nudge.size.h = 2.6;
await rooms.edit(EP, key, nudge);
threw = null;
try { await rooms.decide(EP, key, "accept"); } catch (e) { threw = e; }
check("ACCEPT is refused when the draft changed after the proposal (409)", threw && threw.status === 409);
await rooms.decide(EP, key, "discard");
check("the conversation is kept", (await rooms.getSession(EP, key)).turns.length === 4);

const sv = await rooms.save(EP, key);
const file = path.join(ROOT, SERIES, "_RedClover", "rooms", "test_flat.room.json");
const saved = JSON.parse(await fs.readFile(file, "utf8"));
check("SAVE writes the room into the series rooms folder", sv.id === "test_flat" && saved.format === "rcs-room/1" && saved.draft.size.h === 2.6);
const listed = await coverage.listRooms(EP);
check("coverage lists it and can start from it", listed.some((r) => r.id === "test_flat") && coverage.startFromRoom(listed.find((r) => r.id === "test_flat"), "__empty").roomId === "test_flat");
const ep2 = await store.loadEpisode(EP);
check("both angles of the location card are linked to the room; others aren't", ep2.assets.filter((a) => a.roomId === "test_flat").map((a) => a.id).sort().join() === "LA,LB");
const h2 = JSON.parse(JSON.stringify((await rooms.getSession(EP, key)).draft)); h2.size.h = 2.8;
await rooms.edit(EP, key, h2);
await rooms.save(EP, key);
const hist = await fs.readdir(path.join(ROOT, SERIES, "_RedClover", "rooms", ".history"));
const old = JSON.parse(await fs.readFile(path.join(ROOT, SERIES, "_RedClover", "rooms", ".history", hist[0]), "utf8"));
check("saving again keeps the previous file in .history and the same id", hist.length === 1 && old.draft.size.h === 2.6 && JSON.parse(await fs.readFile(file, "utf8")).draft.size.h === 2.8);
await rooms.close(EP, key);
const re = await rooms.open(EP, { roomId: "test_flat" });
check("a saved room opens again with its draft", re.draft && re.draft.size.h === 2.8 && re.roomId === "test_flat");
await fs.writeFile(path.join(ROOT, SERIES, "_RedClover", "rooms", "hand.room.json"), JSON.stringify({ format: "rcs-room/1", id: "hand", name: "Hand-built", size: { w: 3, d: 3, h: 2.4 }, objects: [] }));
threw = null;
try { await rooms.open(EP, { roomId: "hand" }); } catch (e) { threw = e; }
check("a hand-built room (no draft) says it can't be edited on the plan yet", threw && /built by hand/.test(threw.message));
const n2 = await rooms.open(EP, {});
await rooms.edit(EP, n2.key, { name: "Test flat" });
check("a second location with the same name gets its own id", (await rooms.save(EP, n2.key)).id === "test_flat_2");

async function update_old() {
  const old = await rooms.open(EP, { roomId: "test_flat" });
  await rooms.update(EP, old.key, (_ep, rs) => { delete rs[old.key].draft.outside; delete rs[old.key].draft.ground; rs[old.key].savedSig = JSON.stringify(rs[old.key].draft); });
  const again = await rooms.open(EP, { roomId: "test_flat" });
  check("reopening a session from before `outside` adds it, named, and shows it as an unsaved change", again.draft.outside.S === 3 && again.fixes.some((f) => /Added 3 m/.test(f)) && JSON.stringify(again.draft) !== again.savedSig, JSON.stringify(again.fixes));
}
console.log("rooms: legacy rooms get outside ground on load");
{
  const legacyDraft = JSON.parse(JSON.stringify(DRAFT)); delete legacyDraft.reply; delete legacyDraft.notes;
  const clean = sanitizeDraft(legacyDraft).draft; delete clean.outside; delete clean.ground; // as saved before locations had an outside
  const legacy = compileRoom(sanitizeDraft({ ...clean, outside: { S: 0, N: 0, W: 0, E: 0 } }).draft, { id: "legacy_flat" }); legacy.draft = clean; delete legacy.bounds;
  const file = path.join(ROOT, SERIES, "_RedClover", "rooms", "legacy_flat.room.json");
  await fs.writeFile(file, JSON.stringify(legacy));
  const r = (await coverage.listRooms(EP)).find((x) => x.id === "legacy_flat");
  check("a room saved without `outside` is listed with 3 m of ground beyond its door wall, marked upgraded", r && r.upgraded && r.bounds && r.bounds.y0 < 0 && r.objects.some((o) => o.name === "Ground"), JSON.stringify(r && r.bounds));
  check("…and the file on disk is untouched until the location is saved", !("bounds" in JSON.parse(await fs.readFile(file, "utf8"))));
  check("a room saved with its outside is not touched", !(await coverage.listRooms(EP)).find((x) => x.id === "test_flat").upgraded);
}

{
  // a session kept from before locations had an outside is brought up to date on opening
  await update_old();
}
console.log("rooms: exteriors (L3)");
{
  const raw = { kind: "exterior", name: "Harbour", size: { w: 900, d: 2, h: 400 }, elevation: 500, sun: { az: 370, el: 120 }, lighting: "dusk",
    openings: [{ kind: "door", wall: "S", from: 1, to: 2 }], outside: { S: 5, N: 5, W: 5, E: 5 }, ceiling: true,
    pieces: [{ label: "the warehouse", x: -50, y: 20, w: 30, d: 20, h: 12 }, { label: "tower", x: 10, y: 10, w: 5, d: 5, h: 120 }],
    far: [{ id: "light", label: "lighthouse", bearing: -90, dist: 90000, w: 12, h: 40 }, { label: "", bearing: 0 }] };
  const { draft, fixes } = sanitizeDraft(raw);
  check("an exterior's lot is limited to 5–400 m and the fix is named", draft.size.w === 400 && draft.size.d === 5 && draft.size.h === 150 && fixes.some((f) => /Lot size limited/.test(f)), JSON.stringify(draft.size));
  check("doors and windows are dropped from an exterior, and named", draft.openings.length === 0 && fixes.some((f) => /Doors and windows belong to interiors/.test(f)));
  check("no ceiling, no outside strip", draft.ceiling === false && !DIRS_SUM(draft.outside));
  check("sun az wraps to 0–359 and el limits to 90; elevation limits to 200", draft.sun.az === 10 && draft.sun.el === 90 && draft.elevation === 200, JSON.stringify(draft.sun));
  check("a piece may stand outside the lot, and a tall one is kept", draft.pieces[0].x === -50 && draft.pieces[1].h === 120 && !fixes.some((f) => /outside the room/.test(f)));
  check("far landmark: bearing wraps, distance limits, label-less one dropped and named", draft.far.length === 1 && draft.far[0].bearing === 270 && draft.far[0].dist === 20000 && fixes.some((f) => /Far landmark 2 had no label/.test(f)), JSON.stringify(draft.far));
  check("interior drafts carry no kind, so existing rooms are unchanged", !("kind" in sanitizeDraft({}).draft) && !("far" in sanitizeDraft({}).draft));
  check("dusk is a light", sanitizeDraft({ lighting: "dusk" }).draft.lighting === "dusk");
  check("scale flags skip the ceiling check for a lot", !scaleFlags(draft).some((f) => /ceiling/.test(f.text)));

  const lot = sanitizeDraft({ kind: "exterior", name: "Quay", size: { w: 40, d: 60, h: 30 }, elevation: 3, beyond: { S: "asphalt", N: "water", W: "water", E: "water" }, sun: { az: 200, el: 40 },
    walls: { S: "the town", N: "the open sea", W: "", E: "" }, far: [{ id: "light", label: "the lighthouse", bearing: 90, dist: 1000, w: 10, h: 40, material: "paint_white" }] }).draft;
  const room = compileRoom(lot, { id: "quay" });
  check("an exterior compiles to an rcs-room/1 file with kind, bounds = the lot, sun, horizon and far landmarks", room.format === "rcs-room/1" && room.kind === "exterior" && room.bounds.x1 === 40 && room.bounds.y1 === 60 && room.sun.az === 200 && room.horizon.N === "water" && room.far[0].dist === 1000);
  check("no walls or ceiling objects", !room.objects.some((o) => o.wall || o.ceiling));
  check("ground: the lot is raised by its elevation, with ground beyond every side", room.objects.find((o) => o.name === "Floor").b[4] === -3.05 && ["S", "N", "W", "E"].every((k) => room.objects.some((o) => o.name === `Beyond${k}`)));
  const far = room.objects.find((o) => o.name === "Far_light");
  check("a far landmark stands out at its bearing: due east 1000 m from the lot centre", far && near((far.b[0] + far.b[1]) / 2, 1020, 1.5) && near((far.b[2] + far.b[3]) / 2, 30, 1.5), JSON.stringify(far && far.b));
  check("…and counts as a landmark for the frame measurement", room.landmarks.some((l) => l.object === "Far_light" && l.name === "the lighthouse"));
  check("a sun lamp aims at the lot from the sun's bearing (200° = south-south-west)", (() => { const l = room.lights.find((x) => x.type === "SUN"); return l && l.loc[0] < 20 && l.loc[1] < 30 && l.loc[2] > 0; })(), JSON.stringify(room.lights));
  check("camera far plane reaches past the farthest landmark", room.clipEnd > 1500);

  check("facing a heading gives a compass word and the far landmark in that direction", facingName(room, { x: 1, y: 0 }).text === "east, toward the lighthouse" && facingName(room, { x: 0, y: 1 }).text === "north, toward the open sea" && facingName(room, { x: 0, y: -1 }).text === "south, toward the town", JSON.stringify([facingName(room, { x: 1, y: 0 }), facingName(room, { x: 0, y: 1 })]));
  check("a default edge name is not repeated ('north', not 'north, toward the north side')", facingName(room, { x: -1, y: 0 }).text === "west", facingName(room, { x: -1, y: 0 }).text);
  check("diagonal headings are north-east, south-west…", facingName(room, { x: 1, y: 1 }).compass === "NE" && facingName(room, { x: -1, y: -1 }).compass === "SW");
  const line = cameraLine(room, { pos: [20, 30, 1.6], target: [20, 60, 1.6], lens: 35 }, [], [16, 9]);
  check("a camera line says 'Facing north, toward the open sea'", /^Facing north, toward the open sea;/.test(line.text) && line.facing === "N", line.text);
  check("an interior still says 'the back wall'", facingName({ walls: { N: "the back wall" } }, { x: 0, y: 1 }).text === "toward the back wall");
  const brief = exteriorBrief(room);
  check("the open-space brief gives the size, what lies beyond, the sun and the far landmarks", /Open exterior/.test(brief) && /water to the north and east and west/.test(brief) && /sun is mid-height in the south\./.test(brief) && /the lighthouse to the east, about 1 km/.test(brief), brief);

  const checks = roomCheckSetups(lot);
  check("the room check of a lot: four looks N/E/S/W, a drone view, a top-down", checks.length === 6 && checks.slice(0, 4).every((v) => v.pos[2] === 1.6) && checks.some((v) => v.id === "drone") && checks[5].ortho > 40, JSON.stringify(checks.map((v) => v.id)));
  check("a look north points up the plan (+y)", checks[0].target[1] > checks[0].pos[1] && near(checks[0].target[0], checks[0].pos[0]));

  for (const [k, t] of Object.entries(EXTERIOR_TEMPLATES)) {
    const r = sanitizeDraft(t.draft), c = compileRoom(r.draft, { id: k });
    check(`template ${k}: cleans (${r.fixes.length} fixes) and compiles, all four edges named`, r.draft.kind === "exterior" && c.objects.length > 5 && ["S", "N", "W", "E"].every((d) => r.draft.walls[d]), JSON.stringify(r.fixes));
  }
  check("the street's terraces stand beside the lot, not moved inside", sanitizeDraft(EXTERIOR_TEMPLATES.street.draft).draft.pieces.find((p) => p.id === "bld_w").x < 0);
  const car = pieceFromCatalog(lot, "car", 10, 10);
  check("exterior starter pieces drop in at real size", car && car.w === 1.8 && car.d === 4.5 && EXTERIOR_FURNITURE.length >= 15);

  const marks = [{ key: "a", name: "Mira", x: 20, y: 30, pose: "STAND", face: 0, look: "b" }, { key: "b", name: "Jan", x: 22, y: 30, pose: "STAND", face: 180, look: "a" }];
  const cams = proposeSetups(room, marks, poses0);
  check("coverage proposes cameras on a lot, inside its bounds", cams.length >= 5 && cams.every((c) => c.pos[0] >= 0 && c.pos[0] <= 40 && c.pos[1] >= 0 && c.pos[1] <= 60));
  const rs = sanitizeDraft(rescaleDraft(lot, { w: 80, d: 120 })).draft;
  check("rescaling a lot keeps the far landmarks and the sun", rs.far.length === 1 && rs.sun.az === 200 && rs.kind === "exterior");
  check("compass helpers", compassWord(45) === "north-east" && compassWord(350) === "north" && bearingVec(90)[0] === 1);
}
function DIRS_SUM(o) { return ["S", "N", "W", "E"].reduce((a, k) => a + (o[k] || 0), 0); }

console.log("rooms: free route (paste back)");
check("a pasted answer with prose around the JSON is read", rooms.parsePasted("Here you go:\n```json\n{\"name\":\"X\"}\n```\nCheers").name === "X");
threw = null;
try { rooms.parsePasted("no json here"); } catch (e) { threw = e; }
check("a paste with no JSON is refused", threw && threw.status === 400);
const pp = await rooms.propose(EP, n2.key, rooms.parsePasted(JSON.stringify(DRAFT)), { pasted: true });
check("a pasted answer becomes a proposal like Claude's (nothing charged)", pp.pasted && pp.draft.openings.length === 2 && (await store.loadEpisode(EP)).ledger.entries.length === 2);

server.close();
await fs.rm(ROOT, { recursive: true, force: true });
console.log(`rooms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
