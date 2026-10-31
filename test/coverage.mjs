// Coverage Generator, build step 1: the proposal geometry, camera lines,
// version folders and room loading. Blender itself isn't run here (it may
// not be installed); the render was checked by hand on Overlock's house.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rcs-cov-"));
process.env.RCS_PROJECT_ROOT = root;
process.env.RCS_SETTINGS_FILE = path.join(root, "settings.json");
const { openSide, followOpenSide, proposeSetups, sideOf, facingName, fovDeg, nextVersion, cameraLine, anchored, renderSig, headOf, frameThirds, sanitizeMarks, seedMarks, repropose, applySetupPatch, customSetup, approvalState, shotFieldsForSetup } = await import("../shared/coverage.js");
const coverage = await import("../server/coverage.js");

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `  ${detail}`}`); };
const poses = coverage.POSES;
const room = {
  format: "rcs-room/1", id: "box", name: "Test room", size: { w: 5, d: 8, h: 2.45 },
  walls: { S: "the front wall (door)", N: "the back wall", W: "the west wall", E: "the east wall" },
  objects: [], landmarks: [],
  presets: [{ id: "p", name: "Two", side: -1, objects: { Door: { rotZ: 90 } }, marks: [
    { key: "serge", name: "Serge", x: 2.65, y: 2.75, pose: "UPDOG", face: 90, look: "jack" },
    { key: "jack", name: "Jack", x: 1.9, y: 3.3, pose: "CROUCH", face: { toward: "serge" }, look: "serge" },
  ] }],
};
const marks = room.presets[0].marks;

// Heads: an up-dog head is ahead of the hips, a crouch head turns toward the other mark.
const hs = headOf(marks[0], marks, poses);
check("up-dog head sits 0.57 m ahead of the mark, 0.69 m up", Math.abs(hs.y - 3.32) < 1e-6 && Math.abs(hs.z - 0.69) < 1e-6, JSON.stringify(hs));

const set = proposeSetups(room, marks, poses, { side: -1 });
check("two marks → five setups (two-shot, OTS ×2, single ×2)", set.length === 5 && set.map((s) => s.id[0]).join("") === "ABCDE", set.map((s) => s.id).join(","));
const sides = set.map((s) => sideOf(room, marks, poses, { x: s.pos[0], y: s.pos[1] }));
check("every camera on the same side of the line", sides.every((x) => x === sides[0]) && sides[0] !== 0, sides.join(","));
check("side -1 here is the bed/back side (canon: cameras north of the pair)", set.every((s) => s.pos[1] > 3.2), set.map((s) => s.pos[1]).join(","));
const flipped = proposeSetups(room, marks, poses, { side: 1 });
check("flipping the side moves every camera across", flipped.every((s) => sideOf(room, marks, poses, { x: s.pos[0], y: s.pos[1] }) === -sides[0]));
check("cameras stay 0.25 m inside the walls", [...set, ...flipped].every((s) => s.pos[0] >= 0.25 && s.pos[0] <= 4.75 && s.pos[1] >= 0.25 && s.pos[1] <= 7.75));
const ots = set.find((s) => s.id.startsWith("B_"));
const hj = headOf(marks[1], marks, poses);
check("OTS over Serge aims a quarter of the way from Jack's head toward Serge's", Math.abs(ots.target[0] - (hj.x + (hs.x - hj.x) * 0.25)) < 0.01 && ots.lens === 35, JSON.stringify(ots.target));
check("a single mark gets a wide and a single", proposeSetups(room, [marks[0]], poses).length === 2);
check("no marks → no setups", proposeSetups(room, [], poses).length === 0);

// Facing, field of view, versions.
check("facing names the room's wall", facingName(room, { x: 0, y: -1 }).text === "toward the front wall (door)");
check("compass pairs read north/south first", facingName(room, { x: 1, y: -0.6 }).compass === "SE" && facingName(room, { x: -0.6, y: -1 }).compass === "SW", JSON.stringify([facingName(room, { x: 1, y: -0.6 }), facingName(room, { x: -0.6, y: -1 })]));
check("off-square facing says the angle", /angled west/.test(facingName(room, { x: -0.6, y: -1 }).text), facingName(room, { x: -0.6, y: -1 }).text);
check("28 mm on 9:16 is about 40° across", fovDeg(28, 9, 16) === 40, String(fovDeg(28, 9, 16)));
check("28 mm on 16:9 is about 65° across", fovDeg(28, 16, 9) === 65, String(fovDeg(28, 16, 9)));
check("next version after v001, v002 is v003", nextVersion(["v001", "v002", "job.json"]) === "v003");
check("first version is v001", nextVersion([]) === "v001");

// Camera lines and anchoring come from what Blender measured.
const frame = [
  { name: "Serge's bed", kind: "landmark", x: 0.1 }, { name: "Serge", kind: "person", x: 0.29 },
  { name: "the front door", kind: "landmark", x: 0.56 }, { name: "Jack", kind: "person", x: 0.71 },
];
const line = cameraLine(room, set[0], frame);
check("camera line: wall, lens, field of view, height", /^Facing the front wall \(door\).*28 mm \(40° across\); camera 0\.\d\d m high/.test(line.text), line.text);
check("camera line: frame left / centre / right", /Frame left: Serge's bed, Serge; centre: the front door; frame right: Jack\./.test(line.text), line.text);
check("anchored needs a LANDMARK on each edge (a person doesn't count)", JSON.stringify(anchored(frame)) === '{"left":true,"right":false}');
check("thirds without people", frameThirds(frame, { people: false }).left.join() === "Serge's bed");
const sig = renderSig(set[0], marks, room.presets[0].objects);
check("a moved mark makes a render out of date", sig !== renderSig(set[0], [{ ...marks[0], x: 2.7 }, marks[1]], room.presets[0].objects));
check("an unchanged setup keeps its signature", sig === renderSig(JSON.parse(JSON.stringify(set[0])), marks, { Door: { rotZ: 90 } }));

// Rooms load from <Series>/_RedClover/rooms/, broken files are skipped.
fs.mkdirSync(path.join(root, "S", "Ep"), { recursive: true });
fs.writeFileSync(path.join(root, "S", "series.json"), JSON.stringify({ name: "S" }));
fs.mkdirSync(path.join(root, "S", "_RedClover", "rooms"), { recursive: true });
fs.writeFileSync(path.join(root, "S", "_RedClover", "rooms", "box.room.json"), JSON.stringify(room));
fs.writeFileSync(path.join(root, "S", "_RedClover", "rooms", "broken.room.json"), "{nope");
const rooms = await coverage.listRooms("S/Ep");
check("series rooms are listed; a broken file is skipped", rooms.length === 1 && rooms[0].id === "box" && rooms[0].file === path.join("S", "_RedClover", "rooms", "box.room.json"), JSON.stringify(rooms.map((r) => r.id)));
let threw = null; try { await coverage.getRoom("S/Ep", "nope"); } catch (e) { threw = e; }
check("an unknown room is a 404", threw && threw.status === 404);
const start = coverage.startFromRoom(rooms[0], "p");
check("start from a preset copies marks, side and room state", start.marks.length === 2 && start.side === -1 && start.objects.Door.rotZ === 90 && start.setups.length === 5);
start.marks[0].x = 9;
check("the preset itself isn't changed by editing the shot's marks", rooms[0].presets[0].marks[0].x === 2.65);

// A missing Blender is reported with what to do, not thrown.
process.env.RCS_BLENDER = path.join(root, "no-blender-here");
const bl = await coverage.blenderInfo({ refresh: true });
check("Blender info always answers (found, or how to fix it)", bl.ok ? !!bl.version : /Blender/.test(bl.error), JSON.stringify(bl));

// Step 2: marks from the browser are cleaned, seeded from the shot, and auto setups follow them.
const dirty = sanitizeMarks(room, [
  { key: "a", name: "A", x: 99, y: -3, pose: "FLYING", face: { toward: "ghost" }, look: "a", color: [2, 0, 0] },
  { key: "b", name: "B", x: 2, y: 4, pose: "SIT", face: 370, look: "a" },
  { key: "a", name: "dup" },
], poses);
check("marks: duplicates dropped", dirty.length === 2);
check("marks: clamped inside the room", dirty[0].x === 4.85 && dirty[0].y === 0.15, JSON.stringify(dirty[0]));
check("marks: unknown pose → STAND, bad colour replaced", dirty[0].pose === "STAND" && dirty[0].color[0] <= 1);
check("marks: facing toward a missing person → a plain angle; 370° → 10°", dirty[0].face === 90 && dirty[1].face === 10, JSON.stringify([dirty[0].face, dirty[1].face]));
check("marks: can't look at yourself; looking at someone real is kept", dirty[0].look === null && dirty[1].look === "a");
check("marks: at most 8", sanitizeMarks(room, Array.from({ length: 12 }, (_, i) => ({ key: `k${i}` })), poses).length === 8);
const fromBlock = seedMarks(room, [{ key: "s", name: "S" }, { key: "o", name: "O" }], { chars: [{ key: "s", name: "S", x: 0.25, y: 0.5 }, { key: "o", name: "O", x: 0.75, y: 0.25 }, { key: "bird", name: "Bird", x: 0.5, y: 0.5 }] });
check("seed from 2D blocking: only the shot's characters, top of the sketch = back of the room", fromBlock.length === 2 && fromBlock[1].y === 6 && fromBlock[0].x === 1.25, JSON.stringify(fromBlock));
check("seed: the first two face each other", fromBlock[0].face.toward === "o" && fromBlock[1].look === "s");
const fromCards = seedMarks(room, [{ key: "s", name: "S" }, { key: "o", name: "O" }], null);
check("seed from cards: side by side mid-room", fromCards.length === 2 && fromCards[0].y === 4 && fromCards[0].x < fromCards[1].x);
const manualCam = { id: "B_ots_serge_jack", pos: [1, 1, 1], target: [2, 2, 1], lens: 40, auto: false };
const re = repropose(room, { marks, side: -1, setups: set.map((x) => (x.id === manualCam.id ? manualCam : x)) }, poses);
check("repropose: a hand-placed camera stays put, auto ones are re-made", re.length === 5 && re.find((s) => s.id === "B_ots_serge_jack").lens === 40, JSON.stringify(re.map((s) => s.id)));
check("repropose keeps the cameras' order", re.map((s) => s.id[0]).join("") === "ABCDE", re.map((s) => s.id).join(","));
const shotStart = coverage.startFromRoom(rooms[0], "__shot", { chars: [{ key: "s", name: "S" }, { key: "o", name: "O" }], blocking: null });
check("start from the shot: marks from its cards, five setups", shotStart.marks.length === 2 && shotStart.setups.length === 5 && shotStart.presetId === "__shot");
check("start empty: no marks, no setups", coverage.startFromRoom(rooms[0], "__empty").setups.length === 0);

// A proposed camera never sits inside furniture at its own height.
const roomF = { ...room, objects: [{ name: "Chimney", b: [0, 0.6, 5.0, 6.8, 0, 2.7] }, { name: "Stool", c: [3, 3, 0, 0.5, 0.2] }] };
// The real case from the scratch render: Jack dragged to the table and standing; the two-shot hit the chimney.
const crowd = [{ key: "serge", name: "Serge", x: 2.65, y: 2.75, pose: "UPDOG", face: 90, look: "jack" }, { key: "jack", name: "Jack", x: 1.25, y: 2.22, pose: "STAND", face: 40, look: "serge" }];
const clear = proposeSetups(roomF, crowd, poses, { side: -1 });
const inChimney = (s) => s.pos[0] < 0.72 && s.pos[1] > 4.88 && s.pos[1] < 6.92;
const raw = proposeSetups({ ...roomF, objects: [] }, crowd, poses, { side: -1 });
check("test case: without furniture a camera lands where the chimney is", raw.some(inChimney), JSON.stringify(raw.map((s) => s.pos)));
check("with the chimney there, no camera is inside it", !clear.some(inChimney), JSON.stringify(clear.map((s) => s.pos)));
check("a hidden piece doesn't block", proposeSetups(roomF, crowd, poses, { side: -1, objects: { Chimney: { hidden: true } } }).some(inChimney));

// Step 3: hand edits, own cameras, approval, shot fields.
const B = set.find((x) => x.id.startsWith("B_"));
const moved = applySetupPatch(room, B, { pos: [9, -1], lens: 300, z: 5 });
check("hand edit: inside the room, lens and height clamped, stops following the proposal", moved.pos[0] === 4.9 && moved.pos[1] === 0.1 && moved.lens === 200 && moved.pos[2] === 2.35 && moved.auto === false, JSON.stringify(moved));
let threw2 = null; try { applySetupPatch(room, B, { target: [B.pos[0], B.pos[1]] }); } catch (e) { threw2 = e; }
check("aiming a camera at itself is refused", threw2 && threw2.status === 400);
const own = customSetup(set, B);
check("own camera: next free letter, copied and nudged", own.id === "F_custom_1" && own.kind === "custom" && own.pos[0] === Math.round((B.pos[0] + 0.3) * 1000) / 1000 && own.auto === false, JSON.stringify(own));
const covA = { marks, objects: {}, setups: [B], renders: [{ version: "v001", setups: { [B.id]: { sig: renderSig(B, marks, {}) } } }] };
check("approval: a current render can be approved", approvalState(covA, B).current && !approvalState(covA, B).approved);
const Bok = { ...B, approved: { version: "v001" } };
check("approval holds while the render is current", approvalState({ ...covA, setups: [Bok] }, Bok).approved);
const Bmoved = { ...Bok, pos: [B.pos[0] + 0.5, B.pos[1], B.pos[2]] };
check("approval lapses when the camera moves", !approvalState({ ...covA, setups: [Bmoved] }, Bmoved).approved);
check("approval lapses when a newer render exists", !approvalState({ ...covA, renders: [...covA.renders, { version: "v002", setups: { [B.id]: { sig: "x" } } }] }, Bok).approved);
check("shot fields: OTS 35 mm → MS, 35mm, ots", JSON.stringify(shotFieldsForSetup(B)) === '{"size":"MS","lens":"35mm","angle":"ots"}', JSON.stringify(shotFieldsForSetup(B)));
check("shot fields: two-shot 28 mm → MWS, 24mm", shotFieldsForSetup(set[0]).size === "MWS" && shotFieldsForSetup(set[0]).lens === "24mm");
const keep = repropose(room, { marks, side: -1, setups: set.map((x) => (x.id === B.id ? { ...x, madeShotId: "S1", approved: { version: "v001" } } : x)) }, poses);
check("re-proposing keeps which shot a setup became", keep.find((x) => x.id === B.id).madeShotId === "S1");

// Undo never forgets a coverage render (the files are on disk), even past the start.
const store = await import("../server/store.js");
const { newEpisode, newShot } = await import("../shared/schema.js");
const ep = newEpisode({ name: "cov undo", dir: "S/Ep" });
const sh = Object.assign(newShot({ sceneNum: "1", shotCode: "a" }), { id: "SH" });
ep.shots = [sh];
await store.saveEpisode("S/Ep", ep);
await store.withEpisode("S/Ep", (e) => { e.shots[0].coverage = { ...start, renders: [] }; }, { history: true });
await store.withEpisode("S/Ep", (e) => { e.shots[0].coverage.renders.push({ version: "v001", setups: {} }); });
await store.withEpisode("S/Ep", (e) => { e.shots[0].coverage.side = 1; }, { history: true });
await store.undoEpisode("S/Ep");
let s1 = (await store.loadEpisode("S/Ep")).shots[0];
check("undoing a flip restores the side and keeps the render", s1.coverage.side === -1 && s1.coverage.renders.length === 1, JSON.stringify(s1.coverage.side));
await store.undoEpisode("S/Ep");
s1 = (await store.loadEpisode("S/Ep")).shots[0];
check("undoing the start keeps the render list (setups gone)", !s1.coverage.setups && s1.coverage.renders.length === 1, JSON.stringify(s1.coverage));

// Step 4: the ChatGPT hand-off for a shot made from coverage.
const { keyframeHandoff, markColorName } = await import("../shared/coverage.js");
check("mannequin colour names", markColorName([0.15, 0.35, 0.9]) === "blue" && markColorName([0.9, 0.75, 0.1]) === "yellow");
const recH = { line: "Facing the west wall; 35 mm (32° across); camera 0.84 m high, looking up 10°, 1.4 m from the subject. Frame left: Serge.", frame: [
  { kind: "landmark", name: "the dress forms", x: 0.15 }, { kind: "person", key: "serge", name: "Serge (shoulder, foreground)", x: 0.1, y: 0.2, face: false },
  { kind: "person", key: "jack", name: "Jack", x: 0.5, y: 0.55, face: true }, { kind: "landmark", name: "the shelves", x: 0.85 } ] };
const mk2 = [{ ...marks[0], color: [0.15, 0.35, 0.9] }, { ...marks[1], color: [0.9, 0.75, 0.1] }];
const imgs = [{ role: "room_map", path: "a" }, { role: "layout", path: "b" }, { role: "canon", path: "c" }, { role: "location", path: "d", name: "Overlock's house" }, { role: "character", path: "e", name: "Jack Suinard" }];
const pr = keyframeHandoff({ shot: { label: "OTS over Serge onto Jack" }, rec: recH, marks: mk2, poses, fmt: "9:16", style: "gritty fairytale realism", holds: ["Keep this exact character: Jack."], images: imgs });
check("hand-off: images numbered in order with their roles", /^Image 1 is a ROOM MAP/.test(pr) && /Image 2 is the LAYOUT/.test(pr) && /Image 3 is the CANON FRAME/.test(pr) && /Image 5 is a character card for Jack Suinard/.test(pr), pr);
check("hand-off: vertical, the shot, the camera line's first sentence", /9:16 vertical, for this shot: OTS over Serge onto Jack/.test(pr) && /Camera: Facing the west wall; 35 mm/.test(pr));
check("hand-off: each person by mannequin colour, place and pose", /Serge \(the blue mannequin in image 2\) is at frame left, prone, chest up \(up-dog\), seen from behind \/ shoulder only \(foreground\)/.test(pr) && /Jack \(the yellow mannequin in image 2\) is at centre/.test(pr), pr);
check("hand-off: frame left / right and don't mirror, by landmark", /FRAME LEFT: Serge \(shoulder, foreground\), the dress forms; CENTRE: Jack; FRAME RIGHT: the shelves/.test(pr) && /the dress forms stays at frame LEFT and the shelves stays at frame RIGHT/.test(pr), pr);
check("hand-off: holds, style, no mannequins", /Keep this exact character: Jack\./.test(pr) && /Style: gritty fairytale realism\./.test(pr) && /no mannequins/.test(pr));

// Doors in camera terms (Shawn: the door opened the wrong way) and the set dressing.
const { doorNotes, roomDressing } = await import("../shared/coverage.js");
const doorRoom = { size: { w: 5, d: 8, h: 2.45 }, objects: [
  { name: "DoorHinge", hinge: [2.5, -0.02, 0], rotZ: 0 }, { name: "Door", b: [2.5, 3.35, -0.07, -0.02, 0, 1.93], parent: "DoorHinge" },
  { name: "Bed", b: [4, 5, 0, 2, 0, 0.5], label: "Serge's bed" }, { name: "Dress", c: [1.6, 0.65, 0.5, 1.5, 0.27], label: "the dress" }, { name: "Win", b: [1, 2, -0.1, 0, 1, 2], label: "window" } ],
  landmarks: [{ name: "the front door", object: "Door" }] };
const fromBack = { pos: [2.9, 5.6, 0.4], target: [2.68, 2, 0.85] };   // camera F: facing the front wall
const fromFront = { pos: [2.9, 0.5, 1.2], target: [2.9, 6, 1.2] };    // facing the back wall
const seenDoor = [{ kind: "landmark", name: "the front door", x: 0.5 }];
const dn = doorNotes(doorRoom, { DoorHinge: { rotZ: 100 } }, fromBack, seenDoor);
check("door: hinged on the frame-RIGHT edge from camera F, swung into the room toward camera", dn.length === 1 && /frame-RIGHT edge/.test(dn[0]) && /INTO the room, toward the camera/.test(dn[0]), dn[0]);
check("door: the same door seen from the street side is hinged frame-LEFT", /frame-LEFT edge/.test(doorNotes(doorRoom, { DoorHinge: { rotZ: 100 } }, { pos: [2.9, -1.5, 1.2], target: [2.9, 4, 1.2] }, seenDoor)[0] || ""), doorNotes(doorRoom, { DoorHinge: { rotZ: 100 } }, { pos: [2.9, -1.5, 1.2], target: [2.9, 4, 1.2] }, seenDoor)[0]);
check("door: a closed door is said to be shut", /is shut/.test(doorNotes(doorRoom, {}, fromBack, seenDoor)[0] || ""));
check("door: a door that isn't in frame isn't mentioned", doorNotes(doorRoom, { DoorHinge: { rotZ: 100 } }, fromFront, []).length === 0);
check("set dressing: labels, minus hidden pieces, doors and windows", roomDressing(doorRoom, { Dress: { hidden: true } }).join() === "Serge's bed");
const pr2 = keyframeHandoff({ shot: { label: "x" }, rec: { ...recH, frame: [...recH.frame, ...seenDoor] }, marks: mk2, poses, fmt: "9:16", images: imgs, room: doorRoom, objects: { DoorHinge: { rotZ: 100 } }, setup: fromBack, locationHold: "Keep this exact location: dark timber." });
check("hand-off prompt: door line, room size, set dressing from images 3 and 4, location hold", /The front door is open about 100°/.test(pr2) && /about 5 m wide, 8 m deep, ceiling 2.45 m/.test(pr2) && /as densely as image 3 and image 4 show it/.test(pr2) && /Keep this exact location: dark timber\./.test(pr2), pr2);

// Server: build and export from a source shot's render.
const RD = "S/Ep/03_storyboard/coverage/SRC/v001";
fs.mkdirSync(path.join(root, RD), { recursive: true });
fs.mkdirSync(path.join(root, "S/Ep/02_assets"), { recursive: true });
for (const f of ["B_layout.png", "B_empty.png", "B_wide.png"]) fs.writeFileSync(path.join(root, RD, f), "png");
fs.writeFileSync(path.join(root, RD, "job.json"), JSON.stringify({ marks: mk2 }));
fs.writeFileSync(path.join(root, "S/Ep/03_storyboard/canon.png"), "png");
fs.writeFileSync(path.join(root, "S/Ep/02_assets/loc.jpg"), "jpg");
fs.writeFileSync(path.join(root, "S/Ep/02_assets/jack.png"), "png");
fs.writeFileSync(path.join(root, "S/Ep/02_assets/bird.png"), "png");
const ep4 = newEpisode({ name: "kf", dir: "S/Ep" });
ep4.fmt = "9:16"; ep4.style = "gritty";
ep4.assets = [{ id: "L", type: "location", name: "Overlock's house", path: "S/Ep/02_assets/loc.jpg" }, { id: "J", type: "character", name: "Jack Suinard", path: "S/Ep/02_assets/jack.png", identityHold: "Keep this exact character: Jack, dark coat." }, { id: "Bd", type: "character", name: "Bobbin the bird", path: "S/Ep/02_assets/bird.png" }];
const srcS = Object.assign(newShot({ sceneNum: "1", shotCode: "e" }), { id: "SRC" });
srcS.beats = [{ id: "b1", role: "start", keyframe: true, frame: { path: "S/Ep/03_storyboard/canon.png", approved: true } }];
srcS.coverage = { roomId: "box", marks: mk2, setups: [], renders: [{ version: "v001", dir: RD, setups: { B: { files: { layout: `${RD}/B_layout.png`, empty: `${RD}/B_empty.png`, wide: `${RD}/B_wide.png` }, frame: recH.frame, line: recH.line } } }] };
const newS = Object.assign(newShot({ sceneNum: "1", shotCode: "f", label: "OTS over Serge onto Jack" }), { id: "NEW", refs: ["L", "J", "Bd"] });
newS.coverageFrom = { shotId: "SRC", setupId: "B", version: "v001", files: srcS.coverage.renders[0].setups.B.files, line: recH.line };
ep4.shots = [srcS, newS];
await store.saveEpisode("S/Ep", ep4);
const h = await coverage.handoff("S/Ep", "NEW");
check("hand-off images: room map, layout, canon, location, then only the characters in frame", h.images.map((i) => i.role).join() === "room_map,layout,canon,location,character" && h.images[4].name === "Jack Suinard", JSON.stringify(h.images.map((i) => i.name)));
check("hand-off: the in-frame character's hold is in the prompt", /Keep this exact character: Jack, dark coat\./.test(h.prompt));
check("hand-off: picking characters by hand", (await coverage.handoff("S/Ep", "NEW", { chars: ["Bd"] })).images.filter((i) => i.role === "character").map((i) => i.name).join() === "Bobbin the bird");
const ex = await coverage.exportHandoff("S/Ep", "NEW");
const folder = path.join(root, ex.folder);
check("export: numbered images + prompt.txt in 04_video_prompts/keyframe_handoff/", ex.folder === path.join("S/Ep", "04_video_prompts", "keyframe_handoff", "NEW_B") && fs.readdirSync(folder).sort().join() === "1_room_map.png,2_layout.png,3_canon.png,4_location_Overlock_s_house.jpg,5_character_Jack_Suinard.png,prompt.txt", fs.readdirSync(folder).join());
check("export: prompt.txt is exactly what the panel shows", fs.readFileSync(path.join(folder, "prompt.txt"), "utf8") === `${h.prompt}\n`);
fs.rmSync(path.join(root, "S/Ep/03_storyboard/canon.png"));
const hm = await coverage.handoff("S/Ep", "NEW");
check("a missing image is left out, numbering follows, and it's named", hm.images.map((i) => i.role).join() === "room_map,layout,location,character" && /Image 3 is a still of the real location/.test(hm.prompt) && hm.missing.length === 1 && /canon frame/.test(hm.missing[0]), JSON.stringify(hm.missing));
check("no doubled full stop after the shot", !/\.\.\n/.test(hm.prompt));
// Step 4 part 2: storyboard pages → Seedance.
const { pagePanels, panelText, seedancePagesPrompt, PAGE } = await import("../shared/coverage.js");
const pp = pagePanels(5, "9:16");
check("pages: 4 vertical panels a page, fit on 3300 × 2550", pp.per === 4 && pp.pages.length === 2 && PAGE.margin * 2 + PAGE.header + pp.ph + pp.textH + PAGE.footer <= PAGE.h && pp.cols * pp.pw + 3 * PAGE.gap <= PAGE.w - 2 * PAGE.margin, JSON.stringify(pp));
check("pages: 16:9 panels 2 × 2", pagePanels(5, "16:9").per === 4 && pagePanels(5, "16:9").cols === 2);
const pt = panelText(room, B, recH, mk2, poses);
check("panel text: CAM FACING by compass, lens, field of view, height, static", /^CAM FACING: \w+ · 35 mm \(\d+°\) · [\d.]+ m high · .* · static$/.test(pt.cam), pt.cam);
check("panel text: where things sit, people with pose and eyeline", /^Left: Serge \(shoulder, foreground\), the dress forms · Centre: Jack · Right: the shelves$/.test(pt.where) && pt.people.some((x) => /^Jack: crouched on heels, looking at Serge$/.test(x)), JSON.stringify(pt));
const sp = seedancePagesPrompt({ room, marks: mk2, poses, shot: { label: "Jack crouches", action: "He talks to Serge." }, style: "gritty", fmt: "9:16", items: [{ setup: set[0], rec: { ...recH } }, { setup: B, rec: recH }], pageCount: 2 });
check("Seedance prompt: Nexus sections in order", ["SCENE CONTEXT", "REFERENCES", "COMPASS (fixed room)", "GEOGRAPHY", "SHOT 1:", "SHOT 2:", "STORYBOARD"].every((h, i, arr) => sp.indexOf(h) >= 0 && (i === 0 || sp.indexOf(h) > sp.indexOf(arr[i - 1]))), sp);
check("Seedance prompt: shots, cuts, panels, compass", /2 shots joined by 1 HARD CUT\./.test(sp) && /SHOT 2: OTS OVER SERGE ONTO JACK \(CAM FACING: \w+\) \(PANEL 2\)/.test(sp) && /^S: the front wall \(door\)\.$/m.test(sp) && /Storyboard pages 1 to 2/.test(sp), sp);
check("Seedance prompt: stand-ins are placeholders", /placeholders for blocking only/.test(sp));
// server: a new version folder, PNG-only pages, prompt.txt, recorded on the shot
srcS.coverage.pages = [];
ep4.shots = [srcS, newS]; await store.saveEpisode("S/Ep", ep4);
const st1 = await coverage.pagesStart("S/Ep", "SRC");
const png1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
await coverage.pagesSavePage("S/Ep", "SRC", st1.version, 1, png1);
await coverage.pagesSavePage("S/Ep", "SRC", st1.version, 2, png1);
let threwP = null; try { await coverage.pagesSavePage("S/Ep", "SRC", st1.version, 3, Buffer.from("not a png")); } catch (e) { threwP = e; }
check("pages: only PNGs are accepted", threwP && threwP.status === 400);
let threwV = null; try { await coverage.pagesSavePage("S/Ep", "SRC", "../x", 1, png1); } catch (e) { threwV = e; }
check("pages: a bad version name is refused", threwV && threwV.status === 400);
const fin = await coverage.pagesFinish("S/Ep", "SRC", { version: st1.version, prompt: "PROMPT", panels: [{ n: 1, setupId: "B" }] });
check("pages: v001 with 2 pages, prompt.txt, recorded on the shot", st1.version === "v001" && fin.pages.length === 2 && fs.readFileSync(path.join(root, fin.promptFile), "utf8") === "PROMPT\n" && (await store.loadEpisode("S/Ep")).shots[0].coverage.pages.length === 1);
check("pages: the next run is a new version", (await coverage.pagesStart("S/Ep", "SRC")).version === "v002");

let threw4 = null; try { await coverage.handoff("S/Ep", "SRC"); } catch (e) { threw4 = e; }
check("a shot not made from coverage has no hand-off", threw4 && threw4.status === 400);

// Lying poses (Shawn, 2026-10-30: Serge in bed in 1b): head points the facing way,
// on the pillow in bed, near the floor otherwise; every pose has the same joints.
{
  const lie = (pose) => headOf({ key: "s", x: 4.42, y: 1.2, pose, face: 270 }, [], poses);
  const bed = lie("LIE_BACK_BED"), floor = lie("LIE_BACK"), side = lie("LIE_SIDE_BED");
  check("lying in bed: head at pillow height (0.7–0.8 m), 0.7 m toward the facing", bed.z > 0.7 && bed.z < 0.8 && Math.abs(bed.y - 0.5) < 0.01 && Math.abs(bed.x - 4.42) < 0.01, JSON.stringify(bed));
  check("lying on the floor: head under 0.25 m", floor.z < 0.25 && side.z > 0.7, JSON.stringify([floor, side]));
  const names = Object.keys(poses.STAND.joints).sort().join();
  check("every pose has the same joints as Standing (the renderer draws them all)", Object.entries(poses).filter(([k]) => k !== "_about").every(([, p]) => Object.keys(p.joints).sort().join() === names));
}

// Cameras around someone in bed (2026-10-30): Serge's pillow is in the corner of
// Overlock's house, Overlock stands beside the bed. The open side is chosen, the
// OTS over Serge frames his head from behind it, the master looks down into the bed.
{
  const oh = JSON.parse(fs.readFileSync(new URL("../sample/Fashion Heist (sample)/_RedClover/rooms/overlock_house.room.json", import.meta.url)));
  const bm = sanitizeMarks(oh, [
    { key: "serge", name: "Serge", x: 4.42, y: 1.2, pose: "LIE_BACK_BED", face: 270, look: "overlock" },
    { key: "overlock", name: "Overlock", x: 3.45, y: 0.9, pose: "STAND", face: { toward: "serge" }, look: "serge" },
  ], poses);
  const pushed = (s) => { const st = { moved: 0 }; proposeSetups(oh, bm, poses, { side: s, stats: st }); return st.moved; };
  const open = openSide(oh, bm, poses, {}, 1);
  check("bed in the corner: the side whose cameras walls push least is chosen", open === -1 && pushed(-1) < pushed(1), JSON.stringify([pushed(1), pushed(-1)]));
  const set = proposeSetups(oh, bm, poses, { side: open });
  const B = set.find((x) => x.id.startsWith("B_ots_serge")), A = set.find((x) => x.id === "A_two_shot");
  const hS = headOf(bm[0], bm, poses);
  check("OTS over a lying person: 24 mm, just above and behind the head, aimed low", B.lens === 24 && B.pos[2] > hS.z && B.pos[2] < hS.z + 0.3 && B.target[2] < 1.0 && /head in the foreground/.test(B.note), JSON.stringify(B));
  check("with someone lying down the master rises to eye height", A.pos[2] >= 1.55, JSON.stringify(A.pos));
  const cv = { presetId: "__shot", side: 1, sideAuto: true, marks: bm };
  followOpenSide(oh, cv, poses);
  const flipped = { presetId: "__shot", side: 1, sideAuto: false, marks: bm };
  followOpenSide(oh, flipped, poses);
  const preset = { presetId: "after_raid", side: 1, marks: bm };
  followOpenSide(oh, preset, poses);
  check("a coverage from the shot's blocking follows the open side; a flip or a preset keeps its side", cv.side === -1 && flipped.side === 1 && preset.side === 1);
  // Upright people in open floor: the side never changes on its own.
  check("people standing in the open: the current side stays", openSide(oh, sanitizeMarks(oh, [{ key: "a", name: "A", x: 2, y: 4, face: 0 }, { key: "b", name: "B", x: 3.2, y: 4, face: 180 }], poses), poses, {}, 1) === 1);
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✓" : "✗"} coverage: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
