// Coverage Generator — the geometry, shared by the server (proposal) and the
// browser (plan view). Blender only renders and measures; WHERE the cameras go
// is decided here, from the characters' marks and the 180-degree line.
//
// Units are metres in the room's own frame: x = west → east, y = the room's
// front wall (y = 0) → back wall, z up. A mark is { key, name, x, y, pose,
// face, look, color }: `face` is the body's facing in degrees (0 = +x / east,
// 90 = +y / north, counter-clockwise) or { toward: <key> }; `look` is the key
// of the person the eyes go to (the nose cone in the render).
//
// The axis (line of action) runs between the two characters' HEADS, not their
// hips: a prone figure's head is half a metre from its mark, and the line has
// to be where the eyelines are. `side` = +1 puts every camera on the left of
// A → B, -1 on the right. All setups of a proposal share one side, so the
// coverage cuts together.

export const LENS = { master: 28, ots: 35, single: 50, wide: 20 };
const MARGIN = 0.25; // keep cameras this far inside the walls
// Where people and cameras may stand: the room, plus any OUTSIDE ground the
// location has beyond its walls (a room file's `bounds`, written by the builder).
export const boundsOf = (room) => room.bounds || { x0: 0, x1: room.size.w, y0: 0, y1: room.size.d };

const v = (x, y) => ({ x, y });
const sub = (a, b) => v(a.x - b.x, a.y - b.y);
const add = (a, b) => v(a.x + b.x, a.y + b.y);
const mul = (a, k) => v(a.x * k, a.y * k);
const len = (a) => Math.hypot(a.x, a.y);
const norm = (a) => { const l = len(a) || 1; return v(a.x / l, a.y / l); };
const r3 = (n) => Math.round(n * 1000) / 1000;

export function faceDeg(mark, marks) {
  const f = mark.face;
  if (f && typeof f === "object" && f.toward) {
    const t = marks.find((m) => m.key === f.toward);
    if (t && (t.x !== mark.x || t.y !== mark.y)) return (Math.atan2(t.y - mark.y, t.x - mark.x) * 180) / Math.PI;
    return 90;
  }
  return Number.isFinite(Number(f)) ? Number(f) : 90;
}

// Where the head is, in room coordinates, for a mark in its pose.
export function headOf(mark, marks, poses) {
  const pose = (poses[mark.pose] || poses.STAND || {}).joints || {};
  const h = pose.head || [0, 0, 1.65];
  const a = (faceDeg(mark, marks) * Math.PI) / 180;
  const fwd = v(Math.cos(a), Math.sin(a));
  const right = v(fwd.y, -fwd.x);
  const p = add(add(v(mark.x, mark.y), mul(right, h[0])), mul(fwd, h[1]));
  return { x: p.x, y: p.y, z: h[2] };
}

const isLying = (mark) => /^LIE_/.test((mark && mark.pose) || "");

// The side a coverage started from the shot's own blocking uses until someone
// flips it: the one where the proposed cameras land closest to where they were
// meant to be (walls and furniture push them around less). It only switches away
// from the current side when the cameras there are pushed a lot (over 1 m in
// total) and at least a fifth less on the other side, so dragging a person a little never
// swings every camera across the line.
export function openSide(room, marks, poses, objects, current = 1) {
  if (!marks || marks.length < 2) return current;
  const pushed = (s) => { const st = { moved: 0 }; proposeSetups(room, marks, poses, { side: s, objects, stats: st }); return st.moved; };
  const here = pushed(current), there = pushed(-current);
  return here > 1 && there < here * 0.8 ? -current : current;
}

// Is a camera at (x, y, z) inside a piece of the room (a box or cylinder that
// spans its height)? Room-state overrides move (`at`) or remove (`hidden`) pieces.
function insideSomething(room, objects, x, y, z) {
  const m = 0.12;
  for (const o of room.objects || []) {
    const ov = (objects || {})[o.name] || {};
    if (ov.hidden || o.ceiling) continue;
    if (o.b) {
      let [x0, x1, y0, y1, z0, z1] = o.b;
      if (z < z0 - m || z > z1 + m) continue;
      if (ov.at) { const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; x0 += ov.at[0] - cx; x1 += ov.at[0] - cx; y0 += ov.at[1] - cy; y1 += ov.at[1] - cy; }
      if (x > x0 - m && x < x1 + m && y > y0 - m && y < y1 + m) return true;
    } else if (o.c) {
      let [cx, cy, z0, z1, r] = o.c;
      if (z < z0 - m || z > z1 + m) continue;
      if (ov.at) [cx, cy] = ov.at;
      if (Math.hypot(x - cx, y - cy) < r + m) return true;
    }
  }
  return false;
}

function clampIn(room, p) {
  const b = boundsOf(room);
  return v(Math.min(b.x1 - MARGIN, Math.max(b.x0 + MARGIN, p.x)), Math.min(b.y1 - MARGIN, Math.max(b.y0 + MARGIN, p.y)));
}

// Which of the room's named walls a horizontal direction looks at ("the front
// wall"), with the in-between direction when it isn't square to one.
const COMPASS8 = [["N", "north"], ["NE", "north-east"], ["E", "east"], ["SE", "south-east"], ["S", "south"], ["SW", "south-west"], ["W", "west"], ["NW", "north-west"]];
const angDiff = (a, b) => Math.min(Math.abs(a - b) % 360, 360 - (Math.abs(a - b) % 360));
// Open exteriors (L3): a heading is a compass bearing (0 = north, clockwise), named by the nearest far landmark or lot edge.
function exteriorFacing(room, dir) {
  const bearing = (((90 - (Math.atan2(dir.y, dir.x) * 180) / Math.PI) % 360) + 360) % 360;
  const [code, word] = COMPASS8[Math.round(bearing / 45) % 8];
  const lm = (room.far || []).map((f) => [f, angDiff(f.bearing, bearing)]).filter(([, dd]) => dd <= 20).sort((a, b) => a[1] - b[1])[0];
  let to = lm ? lm[0].label : "";
  if (!to) {
    const cardinal = [[0, "N"], [90, "E"], [180, "S"], [270, "W"]].find(([deg]) => angDiff(deg, bearing) <= 22.5);
    const edge = cardinal && (room.walls || {})[cardinal[1]];
    if (edge && !/^the (north|south|east|west) side$/i.test(edge)) to = edge;
  }
  return { compass: code, text: `${word}${to ? `, toward ${to}` : ""}`, bearing: Math.round(bearing) };
}

export function facingName(room, dir) {
  if (room.kind === "exterior") return exteriorFacing(room, dir);
  const ang = ((Math.atan2(dir.y, dir.x) * 180) / Math.PI + 360) % 360;
  const compass = [[0, "E"], [90, "N"], [180, "W"], [270, "S"]];
  let best = compass[0], bd = 999;
  for (const c of compass) { const dd = Math.min(Math.abs(ang - c[0]), 360 - Math.abs(ang - c[0])); if (dd < bd) { bd = dd; best = c; } }
  const walls = room.walls || {};
  const wall = walls[best[1]] || `the ${({ E: "east", N: "north", W: "west", S: "south" })[best[1]]} wall`;
  if (bd <= 15) return { compass: best[1], text: `toward ${wall}` };
  // Off-square: name the second-nearest too ("toward the front wall, angled east").
  const second = compass.filter((c) => c !== best).map((c) => [c, Math.min(Math.abs(ang - c[0]), 360 - Math.abs(ang - c[0]))]).sort((p, q) => p[1] - q[1])[0][0];
  const names = { E: "east", N: "north", W: "west", S: "south" };
  // Compass style: north/south first ("SE", not "ES").
  const pair = "NS".includes(second[1]) ? second[1] + best[1] : best[1] + second[1];
  return { compass: pair, text: `toward ${wall}, angled ${names[second[1]]}` };
}

// The standard set from two marks (or one): master/two-shot, OTS each way,
// a single each. A third character stays in the scene but doesn't move the
// line; `axis` picks the two keys that do (default: the first two marks).
export function proposeSetups(room, marks, poses, { side = 1, axis, objects, stats } = {}) {
  if (!marks || !marks.length) return [];
  const keys = axis && axis.length === 2 ? axis : marks.slice(0, 2).map((m) => m.key);
  const A = marks.find((m) => m.key === keys[0]) || marks[0];
  const B = marks.find((m) => m.key === keys[1]);
  const hA = headOf(A, marks, poses);
  const cam = (id, kind, name, pos, z, target, lens, note) => {
    let p = clampIn(room, pos);
    // A camera that lands inside furniture or a wall at its own height slides
    // toward its subject until it's clear (up to 3 m); the step-3 drag fixes the rest.
    const dx = target.x - p.x, dy = target.y - p.y, dl = Math.hypot(dx, dy) || 1;
    for (let k = 0; k < 60 && insideSomething(room, objects, p.x, p.y, z); k++) p = v(p.x + (dx / dl) * 0.05, p.y + (dy / dl) * 0.05);
    if (stats) stats.moved += len(sub(p, pos));
    return { id, kind, name, pos: [r3(p.x), r3(p.y), r3(z)], target: [r3(target.x), r3(target.y), r3(target.z)], lens, note, auto: true };
  };
  if (!B) {
    // One character: a front three-quarter wide and a single.
    const a = (faceDeg(A, marks) * Math.PI) / 180;
    const fwd = v(Math.cos(a), Math.sin(a)), left = v(-fwd.y, fwd.x);
    const wideP = add(add(v(hA.x, hA.y), mul(fwd, 2.6)), mul(left, 0.9 * side));
    const sngP = add(add(v(hA.x, hA.y), mul(fwd, 1.3)), mul(left, 0.35 * side));
    return [
      cam("A_wide", "master", `Wide on ${A.name}`, wideP, Math.max(0.9, hA.z), { ...hA, z: hA.z - 0.2 }, LENS.master, "front three-quarter wide"),
      cam(`D_single_${A.key}`, "single", `Single on ${A.name}`, sngP, hA.z, hA, LENS.single, "front three-quarter single"),
    ];
  }
  const hB = headOf(B, marks, poses);
  const u = norm(sub(v(hB.x, hB.y), v(hA.x, hA.y)));
  const n = mul(v(-u.y, u.x), side);              // the camera side of the line
  const sep = len(sub(v(hB.x, hB.y), v(hA.x, hA.y)));
  const mid = { x: (hA.x + hB.x) / 2, y: (hA.y + hB.y) / 2, z: (hA.z + hB.z) / 2 };
  // OTS: behind the near character's head along the line and out to the
  // camera side; the 1k–1p OTS cameras Shawn approved sat 0.43–0.63 m back and
  // 0.66–0.87 m out. Closer to the line, the near body hides the far face.
  // Singles: off the other character's eyeline, toward the subject, far enough
  // out to clear the other head (proven D: 0.18 m in, 0.9 m out).
  const back = 0.6, off = 0.75, sOut = 0.9, sIn = 0.18;
  // An OTS aims a quarter of the way from the far face toward the near head,
  // so the foreground shoulder is in the frame (aimed at the far face alone, a
  // low near character, e.g. prone, dropped out of the bottom of a 9:16 frame).
  const toward = (far, near, k = 0.25) => ({ x: far.x + (near.x - far.x) * k, y: far.y + (near.y - far.y) * k, z: far.z + (near.z - far.z) * k });
  // Over someone lying down there is no shoulder to look past: the camera sits
  // behind the top of their head, nearly on the line and just above it, on a
  // 24 mm, aimed three quarters of the way down to that head, so the head fills
  // the bottom of the frame and the other face the top. A pillow against a wall
  // pushes the camera in; this framing still holds there (checked on 1b, Serge
  // in bed in the corner, 2026-10-30).
  // dir: +1 over A (behind A is -u), -1 over B (behind B is +u).
  const otsOver = (mk, h, far, dir) => (isLying(mk)
    ? { p: add(add(v(h.x, h.y), mul(u, -back * dir)), mul(n, 0.1)), z: h.z + 0.2, aim: toward(far, h, 0.75), lens: 24, note: `${mk.name}'s head in the foreground, from behind it` }
    : { p: add(add(v(h.x, h.y), mul(u, -back * dir)), mul(n, off)), z: h.z + 0.15, aim: toward(far, h), lens: LENS.ots, note: `${mk.name}'s shoulder in the foreground` });
  const oA = otsOver(A, hA, hB, 1), oB = otsOver(B, hB, hA, -1);
  // With someone lying down, a level master only sees the edge of the bed:
  // raise it to standing eye height and look down into the scene.
  const anyLying = isLying(A) || isLying(B);
  return [
    cam("A_two_shot", "master", `Two-shot (master): ${A.name} and ${B.name}`,
      add(v(mid.x, mid.y), mul(n, Math.max(2.2, sep * 1.6 + 1.0))), anyLying ? Math.max(1.55, mid.z) : Math.max(0.7, mid.z), mid, LENS.master,
      "both characters, the line square to camera"),
    cam(`B_ots_${A.key}_${B.key}`, "ots", `OTS over ${A.name} onto ${B.name}`,
      oA.p, oA.z, oA.aim, oA.lens, oA.note),
    cam(`C_ots_${B.key}_${A.key}`, "ots", `OTS over ${B.name} onto ${A.name}`,
      oB.p, oB.z, oB.aim, oB.lens, oB.note),
    cam(`D_single_${A.key}`, "single", `Single on ${A.name}`,
      add(add(v(hB.x, hB.y), mul(u, -sIn)), mul(n, sOut)), hB.z - 0.05, hA, LENS.single,
      `from near ${B.name}'s eyeline`),
    cam(`E_single_${B.key}`, "single", `Single on ${B.name}`,
      add(add(v(hA.x, hA.y), mul(u, sIn)), mul(n, sOut)), hA.z + 0.05, hB, LENS.single,
      `from near ${A.name}'s eyeline`),
  ];
}

// Which side of the line A → B a plan point is on (+1 left, -1 right, 0 on it).
export function sideOf(room, marks, poses, p, axis) {
  const keys = axis && axis.length === 2 ? axis : marks.slice(0, 2).map((m) => m.key);
  const A = marks.find((m) => m.key === keys[0]), B = marks.find((m) => m.key === keys[1]);
  if (!A || !B) return 0;
  const hA = headOf(A, marks, poses), hB = headOf(B, marks, poses);
  const c = (hB.x - hA.x) * (p.y - hA.y) - (hB.y - hA.y) * (p.x - hA.x);
  return Math.abs(c) < 1e-6 ? 0 : Math.sign(c);
}

// Horizontal field of view in degrees for a lens on a 36 mm-wide sensor,
// fitted to the frame's long or short edge (Blender's sensor fit AUTO fits the
// larger dimension, so a 9:16 frame's 36 mm runs vertically).
export function fovDeg(lensMm, aspectW, aspectH) {
  const full = 2 * Math.atan(18 / lensMm);
  const h = aspectW >= aspectH ? full : 2 * Math.atan(Math.tan(full / 2) * (aspectW / aspectH));
  return Math.round((h * 180) / Math.PI);
}

// Next free version folder name: v001, v002…
export function nextVersion(existing) {
  const nums = (existing || []).map((s) => /^v(\d{3})$/.exec(s)).filter(Boolean).map((m) => Number(m[1]));
  return `v${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, "0")}`;
}

// ---------------------------------------------------------------- camera lines
// The workflow doc's "camera language", written from what Blender MEASURED in
// the frame (never guessed): facing by the room's named walls, lens and field
// of view, height, distance, and what sits at frame left / centre / right.
// A setup is "anchored" when a fixed landmark sits on BOTH frame edges; when it
// isn't, the restyle can mirror the room, so the wide room map goes with it.
const EDGE = 0.3;
export function frameThirds(frame, { people = true } = {}) {
  const pick = (f) => frame.filter((x) => (people || x.kind !== "person") && f(x.x)).sort((p, q) => p.x - q.x).map((x) => x.name);
  return { left: pick((x) => x < EDGE), centre: pick((x) => x >= EDGE && x <= 1 - EDGE), right: pick((x) => x > 1 - EDGE) };
}
export function anchored(frame) {
  const lm = frame.filter((x) => x.kind === "landmark");
  return { left: lm.some((x) => x.x < EDGE), right: lm.some((x) => x.x > 1 - EDGE) };
}
export function cameraLine(room, setup, measured, aspect = [9, 16]) {
  const [px, py, pz] = setup.pos, [tx, ty, tz] = setup.target;
  const facing = facingName(room, { x: tx - px, y: ty - py });
  const dist = Math.hypot(tx - px, ty - py, tz - pz);
  const tilt = Math.round((Math.atan2(tz - pz, Math.hypot(tx - px, ty - py)) * 180) / Math.PI);
  const angle = tilt <= -8 ? `looking down ${-tilt}°` : tilt >= 8 ? `looking up ${tilt}°` : "level";
  const t = frameThirds(measured || []);
  const parts = [
    `Facing ${facing.text.replace(/^toward /, "")}`,
    `${setup.lens} mm (${fovDeg(setup.lens, aspect[0], aspect[1])}° across)`,
    `camera ${pz.toFixed(2)} m high, ${angle}, ${dist.toFixed(1)} m from the subject`,
  ];
  const where = [];
  if (t.left.length) where.push(`Frame left: ${t.left.join(", ")}`);
  if (t.centre.length) where.push(`centre: ${t.centre.join(", ")}`);
  if (t.right.length) where.push(`frame right: ${t.right.join(", ")}`);
  if (where.length) where[0] = where[0][0].toUpperCase() + where[0].slice(1);
  return { facing: facing.compass, text: `${parts.join("; ")}.${where.length ? ` ${where.join("; ")}.` : ""}` };
}

// Did anything that shapes a render change since it was made? (marks, the
// setup's camera, the room state). The UI greys out stale images.
export function renderSig(setup, marks, objects, roomHash) {
  // `h` joins the signature only once the location has been edited since the coverage began (older renders keep their signature).
  return JSON.stringify({ c: [setup.pos, setup.target, setup.lens], m: (marks || []).map((m) => [m.key, m.x, m.y, m.pose, m.face, m.look]), o: objects || {}, ...(roomHash ? { h: roomHash } : {}) });
}

// ---------------------------------------------------------------- marks (step 2)
export const MARK_COLORS = [[0.15, 0.35, 0.90], [0.90, 0.75, 0.10], [0.85, 0.15, 0.65], [0.15, 0.70, 0.45], [0.95, 0.45, 0.10], [0.55, 0.30, 0.85], [0.20, 0.75, 0.85], [0.85, 0.20, 0.20]];
export const MAX_MARKS = 8;

// Clean marks coming from the browser: inside the room, a known pose, a
// facing that's a number or "toward" another mark, an eyeline that names
// another mark. Anything else falls back to a safe value rather than failing.
export function sanitizeMarks(room, marks, poses) {
  const { w, d } = room.size, m = 0.15, bd = boundsOf(room);
  const list = (Array.isArray(marks) ? marks : []).slice(0, MAX_MARKS);
  const keys = new Set();
  const out = [];
  list.forEach((mk, i) => {
    const key = String(mk.key || `m${i}`).slice(0, 40);
    if (keys.has(key)) return;
    keys.add(key);
    const x = Number(mk.x), y = Number(mk.y);
    out.push({
      key, name: String(mk.name || key).slice(0, 40),
      x: r3(Math.min(bd.x1 - m, Math.max(bd.x0 + m, Number.isFinite(x) ? x : w / 2))),
      y: r3(Math.min(bd.y1 - m, Math.max(bd.y0 + m, Number.isFinite(y) ? y : d / 2))),
      pose: poses[mk.pose] ? mk.pose : "STAND",
      face: mk.face, look: mk.look || null,
      color: Array.isArray(mk.color) && mk.color.length === 3 && mk.color.every((c) => c >= 0 && c <= 1) ? mk.color : MARK_COLORS[i % MARK_COLORS.length],
    });
  });
  for (const mk of out) {
    const f = mk.face;
    if (f && typeof f === "object") mk.face = f.toward && keys.has(f.toward) && f.toward !== mk.key ? { toward: f.toward } : 90;
    else mk.face = Number.isFinite(Number(f)) ? Math.round(((Number(f) % 360) + 360) % 360) : 90;
    if (!keys.has(mk.look) || mk.look === mk.key) mk.look = null;
  }
  return out;
}

// Marks to start from when a room has no preset for this shot: the shot's 2D
// blocking (a relative diagram, top = the far side, so it lands on the back of
// the room; approximate, the user drags them into place), else the shot's
// character cards side by side in the middle of the room, facing each other.
export function seedMarks(room, chars, blocking) {
  const { w, d } = room.size;
  const byKey = new Map(chars.map((c) => [c.key, c]));
  let marks;
  if (blocking && (blocking.chars || []).length) {
    marks = blocking.chars.filter((c) => byKey.has(c.key) || !chars.length).map((c) => ({ key: c.key, name: c.name, x: c.x * w, y: (1 - c.y) * d }));
  } else {
    const n = chars.length;
    marks = chars.map((c, i) => ({ key: c.key, name: c.name, x: n === 1 ? w / 2 : w / 2 + (i - (n - 1) / 2) * Math.min(1.2, (w - 1) / Math.max(1, n - 1)), y: d / 2 }));
  }
  marks.forEach((mk, i) => {
    const other = marks[i === 0 ? 1 : 0];
    mk.pose = "STAND";
    mk.face = other ? { toward: other.key } : 270;
    mk.look = other ? other.key : null;
  });
  return marks.slice(0, MAX_MARKS);
}

// New proposal for the auto setups; setups the user placed by hand (auto:
// false, step 3) stay where they are.
// A coverage started from the shot's own blocking follows the open side of the
// line as people move, until a flip settles it (sideAuto false). Presets keep the
// side they were designed with.
export function followOpenSide(room, cov, poses) {
  if (cov.sideAuto === false || !["__shot", "__empty"].includes(cov.presetId)) return cov.side || 1;
  cov.side = openSide(room, cov.marks || [], poses, cov.objects, cov.side || 1);
  return cov.side;
}

export function repropose(room, cov, poses) {
  const manual = (cov.setups || []).filter((s) => s.auto === false);
  const old = new Map((cov.setups || []).map((s) => [s.id, s]));
  // Keep each setup's history (approval, the shot it became); a stale approval
  // simply stops counting (approvalState).
  const fresh = proposeSetups(room, cov.marks || [], poses, { side: cov.side || 1, objects: cov.objects })
    .filter((s) => !manual.some((m) => m.id === s.id))
    .map((s) => (old.has(s.id) ? { ...s, approved: old.get(s.id).approved || null, madeShotId: old.get(s.id).madeShotId || null } : s));
  // Same order as before (a hand-placed camera keeps its place on the grid); new ones last.
  const order = new Map((cov.setups || []).map((s, i) => [s.id, i]));
  return [...fresh, ...manual].sort((p, q) => (order.get(p.id) ?? 1e9) - (order.get(q.id) ?? 1e9));
}

// ---------------------------------------------------------------- step 3: edit, approve, new shots
export const LENS_CHOICES = [18, 24, 28, 35, 50, 85, 100];

// A hand edit of one setup (drag on the plan, lens, heights). Anything edited
// by hand stops following the proposal (auto: false).
export function applySetupPatch(room, setup, patch) {
  const { h } = room.size, bd = boundsOf(room);
  const cl = (n, lo, hi, dflt) => (Number.isFinite(Number(n)) ? Math.min(hi, Math.max(lo, Number(n))) : dflt);
  const out = { ...setup, pos: [...setup.pos], target: [...setup.target], auto: false };
  if (Array.isArray(patch.pos)) { out.pos[0] = r3(cl(patch.pos[0], bd.x0 + 0.1, bd.x1 - 0.1, out.pos[0])); out.pos[1] = r3(cl(patch.pos[1], bd.y0 + 0.1, bd.y1 - 0.1, out.pos[1])); if (patch.pos.length > 2) out.pos[2] = r3(cl(patch.pos[2], 0.1, h - 0.1, out.pos[2])); }
  if (Array.isArray(patch.target)) { out.target[0] = r3(cl(patch.target[0], bd.x0 - 2, bd.x1 + 2, out.target[0])); out.target[1] = r3(cl(patch.target[1], bd.y0 - 2, bd.y1 + 2, out.target[1])); if (patch.target.length > 2) out.target[2] = r3(cl(patch.target[2], 0, h + 1, out.target[2])); }
  if (patch.z !== undefined) out.pos[2] = r3(cl(patch.z, 0.1, h - 0.1, out.pos[2]));
  if (patch.aimZ !== undefined) out.target[2] = r3(cl(patch.aimZ, 0, h + 1, out.target[2]));
  if (patch.lens !== undefined) out.lens = Math.round(cl(patch.lens, 10, 200, out.lens));
  if (typeof patch.name === "string" && patch.name.trim()) out.name = patch.name.trim().slice(0, 80);
  if (Math.hypot(out.target[0] - out.pos[0], out.target[1] - out.pos[1]) < 0.2) throw Object.assign(new Error("the camera and the point it looks at are too close"), { status: 400 });
  return out;
}

// A new camera of the user's own, cloned from another setup and nudged so it's visible.
export function customSetup(setups, from) {
  const used = new Set((setups || []).map((s) => s.id[0]));
  const letter = "FGHIJKLMNOPQRSTUVWYZ".split("").find((l) => !used.has(l)) || "Z";
  const n = (setups || []).filter((s) => s.kind === "custom").length + 1;
  const base = from || { pos: [1, 1, 1.5], target: [2, 2, 1.2], lens: 35 };
  return { id: `${letter}_custom_${n}`, kind: "custom", name: `Custom ${n}`, pos: [r3(base.pos[0] + 0.3), r3(base.pos[1] + 0.3), base.pos[2]], target: [...base.target], lens: base.lens, note: "your own camera", auto: false };
}

// Is a setup approvable / approved, against its latest render? An approval
// holds only while the render it approved is still current.
export function approvalState(cov, setup) {
  const rs = (cov.renders || []).filter((r) => r.setups && r.setups[setup.id]);
  const latest = rs.length ? rs[rs.length - 1] : null;
  const current = !!latest && latest.setups[setup.id].sig === renderSig(setup, cov.marks, cov.objects, cov.roomHash);
  const approved = !!(setup.approved && latest && setup.approved.version === latest.version && current);
  return { latest, current, approved };
}

// The new shot's camera fields, from the setup (the app's own vocabulary).
export function shotFieldsForSetup(setup) {
  const size = { master: "MWS", ots: "MS", single: "MCU", custom: "MS" }[setup.kind] || "MS";
  const lens = ["24mm", "35mm", "50mm", "85mm"].reduce((best, l) => (Math.abs(parseInt(l, 10) - setup.lens) < Math.abs(parseInt(best, 10) - setup.lens) ? l : best), "24mm");
  const [px, py, pz] = setup.pos, [tx, ty, tz] = setup.target;
  const tilt = (Math.atan2(tz - pz, Math.hypot(tx - px, ty - py)) * 180) / Math.PI;
  const angle = setup.kind === "ots" ? "ots" : tilt <= -15 ? "high" : tilt >= 15 ? "low" : "eye";
  return { size, lens, angle };
}

// ---------------------------------------------------------------- step 3b: rearrange by conversation
// Claude answers with the WHOLE desired state (people + cameras + side). This
// turns that into the shot's new coverage, validated like a hand edit, and
// lists what changed so the creator sees it before accepting. A camera Claude
// left exactly as it was keeps following the proposal; one it moved becomes
// "placed by hand". Proposed cameras can't be removed (they come back on the
// next proposal); only the creator's own (custom) ones can.
const same = (a, b) => Math.abs(a - b) < 0.011;
export function applyClaudeCoverage(room, cov, data, poses) {
  const old = cov.marks || [];
  const colorOf = new Map(old.map((m) => [m.key, m.color]));
  let marks = sanitizeMarks(room, (data.marks || []).map((m, i) => ({
    key: m.key, name: m.name, x: m.x, y: m.y, pose: m.pose,
    face: m.face_toward ? { toward: m.face_toward } : (m.face_deg ?? 90), look: m.look || null,
    color: colorOf.get(m.key) || MARK_COLORS[(old.length + i) % MARK_COLORS.length],
  })), poses);
  const side = data.side === -1 || data.side === 1 ? data.side : (cov.side || 1);
  let setups = [];
  const seen = new Set();
  const ignored = [];
  for (const c of data.setups || []) {
    try {
    const ex = (cov.setups || []).find((s) => s.id === c.id);
    const pos = [c.x, c.y, c.z], target = [c.aim_x, c.aim_y, c.aim_z];
    if (ex) {
      seen.add(ex.id);
      const unchanged = ex.pos.every((v, i) => same(v, pos[i])) && ex.target.every((v, i) => same(v, target[i])) && ex.lens === Math.round(c.lens);
      setups.push(unchanged ? ex : { ...applySetupPatch(room, ex, { pos, target, lens: c.lens, name: c.name }), approved: null });
    } else {
      const base = customSetup([...(cov.setups || []), ...setups], null);
      setups.push(applySetupPatch(room, { ...base, name: c.name || base.name }, { pos, target, lens: c.lens }));
    }
    } catch (e) {
      // One bad camera doesn't sink a paid answer: keep the old one, say so.
      ignored.push(`camera ${c.id}: ignored (${e.message})`);
      const ex = (cov.setups || []).find((s) => s.id === c.id);
      if (ex && !seen.has(ex.id)) { seen.add(ex.id); setups.push(ex); }
    }
  }
  for (const s of cov.setups || []) if (!seen.has(s.id) && s.kind !== "custom") setups.push(s);
  // Moved people or a new side: the cameras Claude left alone follow the proposal.
  setups = repropose(room, { ...cov, marks, side, setups }, poses).map((s) => {
    const ex = (cov.setups || []).find((x) => x.id === s.id);
    return ex && ex.approved && renderSig(ex, cov.marks, cov.objects, cov.roomHash) !== renderSig(s, marks, cov.objects, cov.roomHash) ? { ...s, approved: null } : s;
  });
  return { marks, setups, side, changes: [...diffCoverage(cov, { marks, setups, side }), ...ignored] };
}

export function diffCoverage(a, b) {
  const out = [];
  const am = new Map((a.marks || []).map((m) => [m.key, m])), bm = new Map((b.marks || []).map((m) => [m.key, m]));
  for (const [k, m] of bm) {
    const o = am.get(k);
    if (!o) { out.push(`${m.name} added at ${m.x.toFixed(2)}, ${m.y.toFixed(2)} (${m.pose.toLowerCase()})`); continue; }
    const dist = Math.hypot(m.x - o.x, m.y - o.y);
    if (dist >= 0.05) out.push(`${m.name} moved ${dist.toFixed(2)} m`);
    if (m.pose !== o.pose) out.push(`${m.name}: ${o.pose.toLowerCase()} → ${m.pose.toLowerCase()}`);
    if (JSON.stringify(m.face) !== JSON.stringify(o.face)) out.push(`${m.name} turns (${typeof m.face === "object" ? `faces ${(bm.get(m.face.toward) || {}).name || m.face.toward}` : `${m.face}°`})`);
    if ((m.look || null) !== (o.look || null)) out.push(`${m.name} looks ${m.look ? `at ${(bm.get(m.look) || {}).name || m.look}` : "ahead"}`);
  }
  for (const [k, o] of am) if (!bm.has(k)) out.push(`${o.name} taken off the plan`);
  if ((a.side || 1) !== (b.side || 1)) out.push("cameras flip to the other side of the line");
  const as = new Map((a.setups || []).map((s) => [s.id, s]));
  for (const s of b.setups || []) {
    const o = as.get(s.id);
    if (!o) { out.push(`new camera ${s.id[0]} "${s.name}" (${s.lens} mm)`); continue; }
    const mv = Math.hypot(s.pos[0] - o.pos[0], s.pos[1] - o.pos[1]);
    const parts = [];
    if (mv >= 0.05) parts.push(`moves ${mv.toFixed(2)} m`);
    if (Math.abs(s.pos[2] - o.pos[2]) >= 0.05) parts.push(`height ${o.pos[2].toFixed(2)} → ${s.pos[2].toFixed(2)} m`);
    if (Math.hypot(s.target[0] - o.target[0], s.target[1] - o.target[1], s.target[2] - o.target[2]) >= 0.05) parts.push("re-aimed");
    if (s.lens !== o.lens) parts.push(`${o.lens} → ${s.lens} mm`);
    if (parts.length) out.push(`camera ${s.id[0]}: ${parts.join(", ")}${s.auto === false && o.auto !== false ? " (now placed by hand)" : ""}`);
  }
  for (const [k, o] of as) if (!(b.setups || []).some((s) => s.id === k)) out.push(`camera ${o.id[0]} "${o.name}" removed`);
  return out;
}

// ---------------------------------------------------------------- 3b follow-up: check Claude against the renders
// With each answer Claude states what each camera it touched should show, in a
// form the app can check: expect = [{ id, in_frame: [person keys], foreground:
// [person keys] }]. After the renders, each claim is checked against what
// Blender measured. A claim on a camera whose render isn't current is pending.
export function checkExpectations(cov, expect) {
  const out = [];
  const names = new Map((cov.marks || []).map((m) => [m.key, m.name]));
  const nm = (k) => names.get(k) || k;
  for (const e of expect || []) {
    const s = (cov.setups || []).find((x) => x.id === e.id);
    if (!s) continue;
    const st = approvalState(cov, s);
    const label = `${s.id[0]} (${s.name})`;
    if (!st.current) { out.push({ setupId: s.id, state: "pending", text: `${label}: not rendered since the change — render it to check` }); continue; }
    const frame = st.latest.setups[s.id].frame || [];
    const seen = new Map();
    for (const f of frame) if (f.kind === "person" && f.key) seen.set(f.key, f);
    for (const k of e.in_frame || []) {
      const f = seen.get(k);
      out.push(f
        ? { setupId: s.id, state: "ok", text: `${label}: ${nm(k)} in frame${f.face === false ? " (body only, no face)" : ""}` }
        : { setupId: s.id, state: "wrong", text: `${label}: Claude said ${nm(k)} would be in frame; the render shows ${nm(k)} isn't` });
    }
    for (const k of e.foreground || []) {
      const f = seen.get(k);
      // Foreground = a shoulder/body without the face, or a face low and to one side of the frame.
      const fg = f && (f.face === false || f.y < 0.4 || f.x < 0.25 || f.x > 0.75);
      out.push(fg
        ? { setupId: s.id, state: "ok", text: `${label}: ${nm(k)} in the foreground` }
        : { setupId: s.id, state: "wrong", text: `${label}: Claude said ${nm(k)} would be in the foreground; the render shows ${f ? `${nm(k)} near the middle of the frame` : `${nm(k)} out of frame`}` });
    }
  }
  return out;
}

// Setups whose latest render no longer matches them (to render after an accept).
export function staleSetups(cov) {
  return (cov.setups || []).filter((s) => !approvalState(cov, s).current).map((s) => s.id);
}

// ---------------------------------------------------------------- step 4: keyframe hand-off (ChatGPT)
// The recipe that worked on FH S1E1 1k–1p (2026-10-21): attach the wide EMPTY
// room map, the figure layout for the setup, the canon frame (how the people
// and room really look), a real location still, and say what sits at frame
// LEFT and frame RIGHT so the room isn't mirrored. Character cards ride along
// for wardrobe. The same function feeds the panel and the exported prompt.txt.
const COLOR_NAMES = ["blue", "yellow", "pink", "green", "orange", "purple", "cyan", "red"];
export function markColorName(color) {
  if (!Array.isArray(color)) return "grey";
  let best = 0, bd = Infinity;
  MARK_COLORS.forEach((c, i) => { const d = (c[0] - color[0]) ** 2 + (c[1] - color[1]) ** 2 + (c[2] - color[2]) ** 2; if (d < bd) { bd = d; best = i; } });
  return COLOR_NAMES[best];
}

// Hinged doors in this frame, said in camera terms (Shawn, 2026-10-24: the
// door opened the wrong way — the prompt never said which side it hangs on).
// A hinged door leaf as the plan draws it: the hinge, the free end when shut and
// when open (rotZ degrees, counter-clockwise, from the room file or a preset),
// and the leaf length. The shut leaf runs from the hinge along x or y toward
// the leaf's own centre, so a door hinged on the east jamb, or on a side wall,
// swings the way the room file says (the plan used to assume "+x from the hinge").
export function doorLeaf(hinge, leaf, rotZ = 0) {
  const [x0, x1, y0, y1] = leaf.b, [hx, hy] = hinge.hinge;
  const alongX = x1 - x0 >= y1 - y0;
  const L = alongX ? x1 - x0 : y1 - y0;
  const base = alongX ? ((x0 + x1) / 2 >= hx ? 0 : Math.PI) : ((y0 + y1) / 2 >= hy ? Math.PI / 2 : -Math.PI / 2);
  const at = (a) => [hx + L * Math.cos(a), hy + L * Math.sin(a)];
  return { hinge: [hx, hy], L, shut: at(base), open: at(base + (rotZ * Math.PI) / 180), ccw: rotZ > 0 };
}

// From the room data: hinge point, closed leaf, open angle (preset override),
// and the camera that made the render.
export function doorNotes(room, objects, setup, frame) {
  if (!setup) return [];
  const [px, py] = setup.pos, [tx, ty] = setup.target;
  const fl = Math.hypot(tx - px, ty - py) || 1, f = { x: (tx - px) / fl, y: (ty - py) / fl }, r = { x: f.y, y: -f.x };
  const sx = (q) => { const dx = q.x - px, dy = q.y - py; const depth = dx * f.x + dy * f.y; return depth > 0.01 ? (dx * r.x + dy * r.y) / depth : null; };
  const seen = new Set((frame || []).filter((x) => x.kind === "landmark").map((x) => x.name));
  const out = [];
  for (const o of room.objects || []) {
    if (!o.parent || !o.b) continue;
    const h = (room.objects || []).find((x) => x.name === o.parent && x.hinge);
    if (!h) continue;
    const lm = (room.landmarks || []).find((l) => l.object === o.name);
    if (lm && !seen.has(lm.name)) continue;
    const [x0, x1, y0, y1] = o.b, [hx, hy] = h.hinge;
    const alongX = x1 - x0 >= y1 - y0;
    const L = alongX ? x1 - x0 : y1 - y0;
    const base = alongX ? ((x0 + x1) / 2 >= hx ? 0 : Math.PI) : ((y0 + y1) / 2 >= hy ? Math.PI / 2 : -Math.PI / 2);
    const deg = ((objects || {})[h.name] && (objects || {})[h.name].rotZ) ?? h.rotZ ?? 0;
    const H = { x: hx, y: hy }, C = { x: hx + L * Math.cos(base), y: hy + L * Math.sin(base) };
    const a = base + (deg * Math.PI) / 180, E = { x: hx + L * Math.cos(a), y: hy + L * Math.sin(a) };
    const sH = sx(H), sC = sx(C);
    const name = lm ? lm.name : "the door";
    const cap = name[0].toUpperCase() + name.slice(1);
    if (!deg) { out.push(`${cap} is shut.`); continue; }
    const side = sH != null && sC != null ? (sH < sC ? "LEFT" : "RIGHT") : null;
    const inside = E.x > 0 && E.x < room.size.w && E.y > 0 && E.y < room.size.d;
    const toward = Math.hypot(E.x - px, E.y - py) < Math.hypot(C.x - px, C.y - py);
    out.push(`${cap} is open about ${Math.abs(Math.round(deg))}°: ${side ? `hinged on its frame-${side} edge, ` : ""}the door leaf swung ${inside ? "INTO the room" : "outward"}, ${toward ? "toward" : "away from"} the camera; the doorway itself stays clear.`);
  }
  return out;
}

// What the room holds, for the detail paragraph (labels of its pieces, minus hidden ones).
export function roomDressing(room, objects) {
  const seen = new Set();
  for (const o of room.objects || []) {
    if (!o.label || o.wall || ((objects || {})[o.name] && (objects || {})[o.name].hidden)) continue;
    if (/door|window/i.test(o.label)) continue;
    seen.add(o.label);
  }
  return [...seen];
}

// The open-space description for prompts: size, what lies beyond each edge, the sun, the far landmarks.
export function exteriorBrief(room) {
  const side = { N: "north", E: "east", S: "south", W: "west" };
  const kinds = {}; for (const k of ["N", "E", "S", "W"]) (kinds[(room.horizon || {})[k] || "ground"] = kinds[(room.horizon || {})[k] || "ground"] || []).push(side[k]);
  const beyond = Object.entries(kinds).map(([m, ds]) => `${m.replace(/_/g, " ")} to the ${ds.join(" and ")}`).join(", ");
  const sn = room.sun || null, el = sn ? (sn.el < 10 ? "low" : sn.el < 50 ? "mid-height" : "high") : "";
  const far = (room.far || []).map((f) => `${f.label} to the ${COMPASS8[Math.round(f.bearing / 45) % 8][1]}, about ${f.dist >= 1000 ? `${(f.dist / 1000).toFixed(1).replace(/\.0$/, "")} km` : `${f.dist} m`} away`);
  return `Open exterior: the walkable area is about ${room.size.w} × ${room.size.d} m${room.elevation ? `, ${room.elevation} m above what lies beyond` : ""}. Beyond it: ${beyond || "open ground"}.${sn ? ` The sun is ${el} in the ${COMPASS8[Math.round(sn.az / 45) % 8][1]}.` : ""}${far.length ? ` Far landmarks: ${far.join("; ")}.` : ""} Keep the horizon, the sun and these bearings exactly as given.`;
}

// images: [{ role: "room_map" | "layout" | "canon" | "location" | "character", path, name }]
export function keyframeHandoff({ shot, rec, marks, poses, fmt, style, holds = [], images, room = null, objects = null, setup = null, locationHold = "" }) {
  const n = (role) => images.findIndex((i) => i.role === role) + 1;
  const lines = [];
  const list = images.map((im, i) => {
    const k = i + 1;
    if (im.role === "room_map") return `Image ${k} is a ROOM MAP: the empty room seen wide from behind this camera, with the same heading. Use it for where the walls, door, window and furniture are. Do not copy its framing.`;
    if (im.role === "layout") return `Image ${k} is the LAYOUT: plain coloured mannequins standing in for the people, seen from EXACTLY this camera. Copy its camera position, lens, height, framing and each person's place and pose. Replace every mannequin with the real character; nothing grey or mannequin-like may remain.`;
    if (im.role === "canon") return `Image ${k} is the CANON FRAME from this scene: how the characters, wardrobe, light and room really look. Match its look, not its framing.`;
    if (im.role === "location") return `Image ${k} is a still of the real location${im.name ? ` (${im.name})` : ""}: materials, colours and light.`;
    return `Image ${k} is a character card for ${im.name}: face, hair and wardrobe to match.`;
  });
  lines.push(...list, "");
  const fr = (rec.frame || []);
  const t = frameThirds(fr);
  const tl = frameThirds(fr, { people: false });
  lines.push(`Make ONE photoreal still frame, ${fmt || "9:16"} ${/^(\d+):(\d+)$/.test(fmt || "9:16") && Number((fmt || "9:16").split(":")[0]) < Number((fmt || "9:16").split(":")[1]) ? "vertical" : "horizontal"}, for this shot: ${`${shot.label || shot.action || "(untitled)"}${shot.action && shot.label && shot.action !== shot.label ? ` — ${shot.action}` : ""}`.trim().replace(/[.!?]+$/, "")}.`);
  lines.push(`Camera: ${rec.line.split(". ")[0]}.`);
  const people = (marks || []).map((m) => {
    const p = fr.find((f) => f.kind === "person" && f.key === m.key);
    if (!p) return null;
    const where = p.x < 0.3 ? "frame left" : p.x > 0.7 ? "frame right" : "centre";
    const pose = ((poses[m.pose] || {}).label || m.pose || "").toLowerCase();
    return `${m.name} (the ${markColorName(m.color)} mannequin in image ${n("layout")}) is at ${where}, ${pose}${p.face === false ? ", seen from behind / shoulder only (foreground)" : ""}${m.look ? `, looking at ${((marks || []).find((o) => o.key === m.look) || {}).name || m.look}` : ""}.`;
  }).filter(Boolean);
  if (people.length) lines.push(...people);
  const where = [];
  if (t.left.length) where.push(`FRAME LEFT: ${t.left.join(", ")}`);
  if (t.centre.length) where.push(`CENTRE: ${t.centre.join(", ")}`);
  if (t.right.length) where.push(`FRAME RIGHT: ${t.right.join(", ")}`);
  if (where.length) lines.push(`What sits where in this frame — ${where.join("; ")}.`);
  if (tl.left.length || tl.right.length) lines.push(`Do not mirror the room: ${[tl.left.length && `${tl.left[0]} stays at frame LEFT`, tl.right.length && `${tl.right[tl.right.length - 1]} stays at frame RIGHT`].filter(Boolean).join(" and ")}, as in image ${n("layout")}.`);
  else lines.push(`Do not mirror the room: keep it exactly as the room map (image ${n("room_map")}) and the layout (image ${n("layout")}) show it from this camera.`);
  // The room: true size, every door's swing, and the set dressing (the Blender
  // images are grey stand-ins for layout; the detail comes from the photos).
  if (room) {
    for (const d of doorNotes(room, objects, setup, fr)) lines.push(d);
    lines.push(room.kind === "exterior" ? exteriorBrief(room) : `The room is small and low: about ${room.size.w} m wide, ${room.size.d} m deep, ceiling ${room.size.h} m. Keep these proportions — it is not a large hall.`);
    const dress = roomDressing(room, objects);
    const photos = [n("canon") && `image ${n("canon")}`, n("location") && `image ${n("location")}`].filter(Boolean).join(" and ");
    lines.push(`Set dressing: the room holds ${dress.length ? dress.join(", ") : "its furniture"}. The grey Blender images (${[n("room_map"), n("layout")].filter(Boolean).map((k) => `image ${k}`).join(", ")}) are stand-ins for LAYOUT ONLY: where they look bare, dress the room as densely as ${photos || "the references"} show it — keep every prop, piece of furniture, hanging cloth and garment, texture and clutter from ${photos || "them"}.`);
    if (locationHold) lines.push(locationHold);
  }
  for (const h of holds) lines.push(h);
  if (style) lines.push(`Style: ${style}.`);
  lines.push("No text, no captions, no mannequins, no grey figures.");
  return lines.join("\n");
}

// ---------------------------------------------------------------- step 4 part 2: storyboard pages → Seedance (Nexus path)
// Landscape pages at 3300 × 2550 (the Nexus workflow doc). Page 1: the layout
// note, the plan and the key. Then numbered panels, one per setup in order
// (static setups have one frame, "1A"; moves will add B, C…), each with its
// title, camera line and what sits where in frame. Each new shot number is a cut.
export const PAGE = { w: 3300, h: 2550, margin: 120, header: 190, footer: 150, gap: 60 };
export function pagePanels(count, fmt = "9:16") {
  const [aw, ah] = String(fmt).split(":").map(Number);
  const portrait = (aw || 9) < (ah || 16);
  const cols = portrait ? 4 : 2, rows = portrait ? 1 : 2;
  const per = cols * rows;
  const innerW = PAGE.w - 2 * PAGE.margin;
  const pw = Math.floor((innerW - (cols - 1) * PAGE.gap) / cols);
  const ph = Math.round((pw * (ah || 16)) / (aw || 9));
  const pages = [];
  for (let i = 0; i < count; i += per) pages.push(Array.from({ length: Math.min(per, count - i) }, (_, k) => i + k));
  return { cols, rows, per, pw, ph, textH: portrait ? 560 : 230, pages };
}

function sizeWord(kind) { return { master: "Two-shot (master)", ots: "Over-the-shoulder", single: "Single", custom: "Custom" }[kind] || "Shot"; }

// The panel text, shared by the page and the prompt.
export function panelText(room, setup, rec, marks, poses, aspect = [9, 16]) {
  const [px, py, pz] = setup.pos, [tx, ty, tz] = setup.target;
  const facing = facingName(room, { x: tx - px, y: ty - py });
  const tilt = Math.round((Math.atan2(tz - pz, Math.hypot(tx - px, ty - py)) * 180) / Math.PI);
  const cam = `CAM FACING: ${facing.compass} · ${setup.lens} mm (${fovDeg(setup.lens, aspect[0], aspect[1])}°) · ${pz.toFixed(2)} m high · ${tilt <= -8 ? `down ${-tilt}°` : tilt >= 8 ? `up ${tilt}°` : "level"} · static`;
  const t = frameThirds((rec && rec.frame) || []);
  const where = [t.left.length && `Left: ${t.left.join(", ")}`, t.centre.length && `Centre: ${t.centre.join(", ")}`, t.right.length && `Right: ${t.right.join(", ")}`].filter(Boolean).join(" · ");
  const people = (marks || []).filter((m) => ((rec && rec.frame) || []).some((f) => f.kind === "person" && f.key === m.key))
    .map((m) => `${m.name}: ${((poses[m.pose] || {}).label || m.pose || "").toLowerCase()}${m.look ? `, looking at ${((marks || []).find((o) => o.key === m.look) || {}).name || m.look}` : ""}`);
  return { title: setup.name, size: sizeWord(setup.kind), cam, facing, where, people };
}

export function seedancePagesPrompt({ room, marks, poses, shot, style, fmt, items, pageCount }) {
  const [aw, ah] = String(fmt || "9:16").split(":").map(Number);
  const walls = room.walls || {};
  const L = [];
  L.push("SCENE CONTEXT");
  L.push(`${style ? `${style}. ` : ""}${shot.label || ""}${shot.action ? ` — ${shot.action}` : ""}`.trim().replace(/[.!?]*$/, "."));
  L.push(`Location: ${room.name}, ${room.kind === "exterior" ? `an open exterior, walkable area about ${room.size.w} × ${room.size.d} m` : `about ${room.size.w} × ${room.size.d} m, ceiling ${room.size.h} m`}. ${items.length} shot${items.length === 1 ? "" : "s"} joined by ${Math.max(0, items.length - 1)} HARD CUT${items.length === 2 ? "" : "S"}.`);
  L.push("", "REFERENCES");
  L.push(`Storyboard pages 1 to ${pageCount}: page 1 is the layout note and plan; then ${items.length} numbered panel${items.length === 1 ? "" : "s"}, in order.`);
  L.push("", "COMPASS (fixed room)");
  for (const k of ["N", "E", "S", "W"]) if (walls[k]) L.push(`${k}: ${walls[k]}.`);
  if (room.kind === "exterior") L.push(exteriorBrief(room));
  L.push("", "GEOGRAPHY");
  for (const m of marks || []) L.push(`${m.name}: at ${m.x.toFixed(1)} m east, ${m.y.toFixed(1)} m from the front wall, ${((poses[m.pose] || {}).label || m.pose || "").toLowerCase()}${m.look ? `, looking at ${((marks || []).find((o) => o.key === m.look) || {}).name || m.look}` : ""}.`);
  items.forEach((it, i) => {
    const p = panelText(room, it.setup, it.rec, marks, poses, [aw || 9, ah || 16]);
    L.push("", `SHOT ${i + 1}: ${p.title.toUpperCase()} (CAM FACING: ${p.facing.compass}) (PANEL ${i + 1})`);
    L.push(`Size: ${p.size.toLowerCase()}. Camera: ${it.rec.line.split(". ")[0]}. Static.`);
    if (p.where) L.push(`In shot — ${p.where}.`);
    for (const x of p.people) L.push(`${x}.`);
  });
  L.push("", "STORYBOARD");
  L.push(`Follow panels 1 to ${items.length} in order, each a key frame: match camera position, framing, screen direction and placement; cut only where the shot number changes. The panels are grey previz stand-ins: coloured mannequins and grey shapes are placeholders for blocking only; every look comes from the references and this text.`);
  return L.join("\n");
}
