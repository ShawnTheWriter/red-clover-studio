// Location builder (Coverage Generator step L1, 2026-10-30): a room DRAFT is
// the editable, plain description of a location — size, the four walls'
// names, doors and windows in a wall, furniture as boxes and cylinders — that
// Claude writes from a floor plan + reference photos and the creator corrects
// on the plan. `compileRoom` turns it into the rcs-room/1 file the renderer,
// the plan and the camera lines already read (walls split around openings,
// hinged doors, landmarks, lights). The draft rides along inside the room file
// (`draft`), so a saved location can be opened and edited again.
//
// Coordinates as everywhere in coverage: metres, x west → east, y from the
// front (south) wall (y = 0) to the back (north) wall, z up. Pieces are axis-
// aligned: footprint w along x, d along y.

export const WALL_T = 0.2;
export const DIRS = ["S", "N", "W", "E"];
export const LIGHTING = ["interior", "day", "night", "overcast", "dawn", "dusk"];

// Named materials: [r, g, b, roughness?, emission?] (the room file's format).
export const MATERIALS = {
  wood_dark: [0.12, 0.08, 0.05], wood_mid: [0.3, 0.19, 0.1], wood_light: [0.55, 0.42, 0.28],
  plaster: [0.62, 0.58, 0.52], plaster_dark: [0.42, 0.36, 0.28], stone: [0.3, 0.29, 0.28], brick: [0.4, 0.2, 0.14],
  concrete: [0.45, 0.45, 0.44], tile_light: [0.75, 0.74, 0.7, 0.3], tile_dark: [0.15, 0.15, 0.16, 0.3],
  metal: [0.5, 0.52, 0.55, 0.35], metal_dark: [0.12, 0.12, 0.13, 0.4],
  fabric_light: [0.62, 0.56, 0.46], fabric_dark: [0.18, 0.18, 0.2], fabric_red: [0.45, 0.1, 0.08],
  fabric_blue: [0.12, 0.2, 0.4], fabric_green: [0.18, 0.26, 0.14], leather: [0.28, 0.14, 0.07, 0.5],
  paper: [0.8, 0.78, 0.72], plant: [0.12, 0.3, 0.1], glass: [0.1, 0.14, 0.2, 0.1, 0.3],
  wood_pale: [0.75, 0.62, 0.45], wood_black: [0.04, 0.03, 0.03], marble: [0.8, 0.8, 0.78, 0.2], gold: [0.7, 0.55, 0.2, 0.3],
  fabric_grey: [0.35, 0.35, 0.37], fabric_cream: [0.8, 0.74, 0.6], fabric_black: [0.04, 0.04, 0.05], fabric_purple: [0.25, 0.12, 0.3],
  paint_white: [0.85, 0.85, 0.83], paint_blue: [0.2, 0.32, 0.5], paint_green: [0.2, 0.4, 0.28], paint_yellow: [0.75, 0.62, 0.2], paint_grey: [0.45, 0.46, 0.48],
  asphalt: [0.08, 0.08, 0.09, 0.9], grass: [0.15, 0.3, 0.1], water: [0.05, 0.15, 0.25, 0.1], sand: [0.7, 0.6, 0.4],
  screen: [0.05, 0.08, 0.12, 0.2, 0.6], lamp: [1, 0.8, 0.55, 0.5, 4], fire: [1, 0.45, 0.12, 0.5, 8],
};
export const MATERIAL_KEYS = Object.keys(MATERIALS);

const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r2 = (v) => Math.round(v * 100) / 100;
const str = (v, n, d = "") => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : d);
export const wallLength = (draft, wall) => (wall === "S" || wall === "N" ? draft.size.w : draft.size.d);
const ENDS = { S: ["W", "E"], N: ["W", "E"], W: ["S", "N"], E: ["S", "N"] };
const DEFAULT_EDGES = { S: "the south side", N: "the north side", W: "the west side", E: "the east side" };
const DEFAULT_WALLS = { S: "the front wall", N: "the back wall", W: "the west wall", E: "the east wall" };

export function slug(t) {
  return String(t || "location").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "location";
}

// Clean any draft (Claude's or a hand edit) into one the compiler can trust.
// Returns { draft, fixes }: every change that wasn't just rounding is named in
// `fixes`, so nothing is corrected silently.
export function sanitizeDraft(raw) {
  const fixes = [];
  const src = raw && typeof raw === "object" ? raw : {};
  const s = src.size || {};
  const ext = src.kind === "exterior";
  const lim = ext ? { w: [5, 400], d: [5, 400], h: [3, 150], dh: 30 } : { w: [1.5, 40], d: [1.5, 40], h: [2, 12], dh: 2.6 };
  const size = { w: r2(clamp(num(s.w, ext ? 40 : 4), ...lim.w)), d: r2(clamp(num(s.d, ext ? 40 : 5), ...lim.d)), h: r2(clamp(num(s.h, lim.dh), ...lim.h)) };
  if (Math.abs(num(s.w, size.w) - size.w) > 0.01 || Math.abs(num(s.d, size.d) - size.d) > 0.01 || Math.abs(num(s.h, size.h) - size.h) > 0.01)
    fixes.push(ext ? `Lot size limited to ${size.w} × ${size.d} m, highest camera ${size.h} m (5–400 m across, 3–150 m high).` : `Room size limited to ${size.w} × ${size.d} m, ceiling ${size.h} m (1.5–40 m across, 2–12 m high).`);
  const walls = {};
  for (const k of DIRS) walls[k] = str((src.walls || {})[k], 80, (ext ? DEFAULT_EDGES : DEFAULT_WALLS)[k]);
  const matOf = (m, d) => (MATERIAL_KEYS.includes(m) ? m : d);
  const draft = {
    format: "rcs-room-draft/1",
    name: str(src.name, 80, "New location"),
    size, walls,
    floor: matOf(src.floor, ext ? "concrete" : "wood_mid"), wall: matOf(src.wall, "plaster"),
    ceiling: ext ? false : src.ceiling !== false,
    lighting: LIGHTING.includes(src.lighting) ? src.lighting : ext ? "day" : "interior",
    ground: matOf(src.ground, "stone"),
    outside: { S: 0, N: 0, W: 0, E: 0 },
    openings: [], pieces: [],
    layoutNote: str(src.layoutNote, 1200),
    scaleBasis: str(src.scaleBasis, 300),
    assumptions: (Array.isArray(src.assumptions) ? src.assumptions : []).map((a) => str(a, 300)).filter(Boolean).slice(0, 12),
  };
  if (ext) {
    // An exterior (L3): the "room" is a walkable lot with compass edges, ground to the horizon, far landmarks and a sun.
    draft.kind = "exterior";
    draft.elevation = r2(clamp(num(src.elevation, 0), 0, 200));
    draft.beyond = {};
    for (const k of DIRS) draft.beyond[k] = matOf((src.beyond || {})[k], matOf(src.ground, "asphalt"));
    const sn = src.sun || {};
    draft.sun = { az: ((Math.round(num(sn.az, 225)) % 360) + 360) % 360, el: Math.round(clamp(num(sn.el, 45), -10, 90)) };
    draft.far = [];
  }

  const used = new Set();
  const uid = (want, prefix, i) => {
    let id = /^[A-Za-z0-9_-]{1,24}$/.test(String(want || "")) ? String(want) : `${prefix}${i + 1}`;
    while (used.has(id)) id = `${id}_`;
    used.add(id); return id;
  };
  if (ext && Array.isArray(src.openings) && src.openings.length) fixes.push("Doors and windows belong to interiors; an exterior has none, so they were dropped.");
  (ext ? [] : Array.isArray(src.openings) ? src.openings : []).slice(0, 24).forEach((o, i) => {
    if (!o || !DIRS.includes(o.wall)) { fixes.push(`Opening ${i + 1} had no valid wall (S, N, W or E) and was dropped.`); return; }
    const kind = ["door", "window", "opening"].includes(o.kind) ? o.kind : "door";
    const L = wallLength(draft, o.wall);
    let from = num(o.from, 0), to = num(o.to, from + 0.9);
    if (to < from) [from, to] = [to, from];
    const f0 = from, t0 = to;
    from = clamp(from, 0.05, L - 0.35); to = clamp(to, from + 0.3, L - 0.05);
    const label = str(o.label, 60, kind === "window" ? "the window" : kind === "door" ? "the door" : "the doorway");
    if (Math.abs(f0 - from) > 0.02 || Math.abs(t0 - to) > 0.02) fixes.push(`${cap(label)} was moved to fit its wall (${r2(from)}–${r2(to)} m).`);
    const sill = kind === "window" ? r2(clamp(num(o.sill, 0.9), 0, size.h - 0.4)) : 0;
    const height = r2(clamp(num(o.height, kind === "window" ? 1.1 : 2.0), 0.3, size.h - sill - 0.05));
    const hinge = ENDS[o.wall].includes(o.hinge) ? o.hinge : ENDS[o.wall][0];
    const op = { id: uid(o.id, kind === "window" ? "win" : "door", i), kind, wall: o.wall, from: r2(from), to: r2(to), height, sill, label };
    if (kind === "door") Object.assign(op, { hinge, swing: o.swing === "out" ? "out" : "in", open: Math.round(clamp(num(o.open, 0), 0, 170)) });
    const clash = draft.openings.find((x) => x.wall === op.wall && x.from < op.to + 0.1 && op.from < x.to + 0.1);
    if (clash) { fixes.push(`${cap(label)} overlapped ${clash.label} in the same wall and was dropped.`); used.delete(op.id); return; }
    draft.openings.push(op);
  });

  (Array.isArray(src.pieces) ? src.pieces : []).slice(0, 80).forEach((p, i) => {
    if (!p || typeof p !== "object") return;
    const label = str(p.label, 60, "");
    if (!label) { fixes.push(`Piece ${i + 1} had no label and was dropped.`); return; }
    const shape = p.shape === "cylinder" ? "cylinder" : "box";
    // An exterior's pieces may stand beyond the lot (the terraces along a street, a ship's hull): up to 300 m out.
    const maxW = ext ? 3000 : size.w, maxD = ext ? 3000 : size.d;
    let w = clamp(num(p.w, 0.5), 0.05, maxW), d = shape === "cylinder" ? w : clamp(num(p.d, 0.5), 0.05, maxD);
    if (shape === "cylinder") { w = Math.min(w, maxD); d = w; }
    let rot = shape === "cylinder" ? 0 : Math.round(num(p.rot, 0)) % 360;
    if (rot > 180) rot -= 360; if (rot <= -180) rot += 360;
    const [hw, hd] = halfExtents(w, d, rot);
    let x = num(p.x, size.w / 2), y = num(p.y, size.d / 2);
    const x0 = x, y0 = y;
    if (ext) { x = clamp(x, -300, size.w + 300); y = clamp(y, -300, size.d + 300); }
    else { x = clamp(x, hw, Math.max(hw, size.w - hw)); y = clamp(y, hd, Math.max(hd, size.d - hd)); }
    if (Math.abs(x - x0) > 0.02 || Math.abs(y - y0) > 0.02) fixes.push(`${cap(label)} was outside the room and was moved inside.`);
    const zTop = ext ? 300 : size.h; // an exterior's pieces may be buildings or a hull, taller than the camera limit
    const z0 = r2(clamp(num(p.z0, 0), 0, zTop - 0.02));
    const h = r2(clamp(num(p.h, 0.8), 0.02, zTop - z0));
    draft.pieces.push({
      id: uid(p.id, "p", i), label, shape, x: r2(x), y: r2(y), w: r2(w), d: r2(d), rot, z0, h,
      material: matOf(p.material, "wood_mid"), landmark: !!p.landmark,
    });
  });
  if (ext) {
    (Array.isArray(src.far) ? src.far : []).slice(0, 16).forEach((f, i) => {
      const label = f && str(f.label, 60);
      if (!label) { fixes.push(`Far landmark ${i + 1} had no label and was dropped.`); return; }
      draft.far.push({
        id: uid(f.id, "far", i), label, bearing: ((Math.round(num(f.bearing, 0)) % 360) + 360) % 360,
        dist: Math.round(clamp(num(f.dist, 500), 30, 20000)), w: r2(clamp(num(f.w, 50), 1, 3000)), h: r2(clamp(num(f.h, 30), 0.5, 2000)),
        material: matOf(f.material, "concrete"),
      });
    });
    return { draft, fixes };
  }
  // OUTSIDE: metres of ground beyond each wall (alley, yard, street, corridor) so people and cameras can
  // stand outside a door. Not given at all (an older draft) → 3 m beyond every wall with a door in it.
  if (src.outside && typeof src.outside === "object") for (const k of DIRS) draft.outside[k] = r2(clamp(num(src.outside[k], 0), 0, 30));
  else {
    for (const k of DIRS) if (draft.openings.some((o) => o.wall === k && o.kind === "door")) draft.outside[k] = 3;
    const added = DIRS.filter((k) => draft.outside[k] > 0);
    if (added.length) fixes.push(`Added 3 m of ground outside ${added.map((k) => draft.walls[k]).join(" and ")} so people and cameras can stand outside the door (set it to 0 to seal the room).`);
  }
  return { draft, fixes };
}
// Half the extents of a w × d footprint turned by rot degrees (its bounding box).
export function halfExtents(w, d, rot = 0) {
  const a = (rot * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  return [(c * w + s * d) / 2, (s * w + c * d) / 2];
}
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

// "Is this a normal size?" Warnings only (a giant's bed may be right). Each
// flag names the piece and the usual range, so the creator can fix or ignore it.
const SIZE_RULES = [
  { rx: /\b(bunk|rug|mat|carpet|runner|pillow|blanket|lamp|candle|rail|hooks?)\b/i, skip: true }, // things BY or ON a bed aren't beds
  { rx: /\bbed\b/i, name: "bed", long: [1.8, 2.3], short: [0.7, 2.1], top: [0.25, 0.8] },
  { rx: /\b(coffee|side|bedside|night ?stand|end) table\b/i, name: "low table", top: [0.3, 0.7] },
  { rx: /\b(table|desk)\b/i, name: "table", top: [0.65, 0.8] },
  { rx: /\b(bar stool)\b/i, name: "bar stool", top: [0.6, 0.85] },
  { rx: /\b(chair|stool)\b/i, name: "chair", top: [0.4, 1.15] },
  { rx: /\b(sofa|couch|settee)\b/i, name: "sofa", short: [0.7, 1.1], top: [0.6, 1.0] },
  { rx: /\b(counter|worktop|kitchen unit)\b/i, name: "counter", top: [0.85, 0.95] },
  { rx: /\b(wardrobe|armoire|closet)\b/i, name: "wardrobe", top: [1.6, 2.4] },
];
export function scaleFlags(draft) {
  const out = [];
  const range = ([a, b]) => `${a}–${b} m`;
  const h = draft.size.h;
  if (draft.kind !== "exterior" && (h < 2.1 || h > 4.5)) out.push({ id: null, text: `The ceiling is ${h} m high (a house is usually 2.3–3.2 m; fine for a hall, a cellar or a ship).` });
  for (const o of draft.openings) {
    if (o.kind !== "door") continue;
    const wdt = r2(o.to - o.from), dbl = /double|french|barn|garage/i.test(o.label);
    if (wdt < 0.7 || wdt > (dbl ? 2.6 : 1.3)) out.push({ id: o.id, text: `${cap(o.label)} is ${wdt} m wide (doors are usually ${dbl ? "1.2–2.6" : "0.7–1.3"} m).` });
    if (o.height < 1.85 || o.height > 2.5) out.push({ id: o.id, text: `${cap(o.label)} is ${o.height} m high (doors are usually 1.9–2.4 m).` });
  }
  for (const p of draft.pieces) {
    const rule = SIZE_RULES.find((r) => r.rx.test(p.label));
    if (!rule || rule.skip) continue;
    const long = Math.max(p.w, p.d), short = Math.min(p.w, p.d), top = r2(p.z0 + p.h);
    if (rule.long && (long < rule.long[0] || long > rule.long[1])) out.push({ id: p.id, text: `${cap(p.label)} is ${r2(long)} m long (a ${rule.name} is usually ${range(rule.long)}).` });
    if (rule.short && (short < rule.short[0] || short > rule.short[1])) out.push({ id: p.id, text: `${cap(p.label)} is ${r2(short)} m ${rule.name === "sofa" ? "deep" : "wide"} (a ${rule.name} is usually ${range(rule.short)}).` });
    if (rule.top && (top < rule.top[0] || top > rule.top[1])) out.push({ id: p.id, text: `${cap(p.label)} is ${top} m high (a ${rule.name} is usually ${range(rule.top)}).` });
  }
  return out;
}

// Where an opening sits in room coordinates: its wall's inside face, the
// span along the wall, and the inward normal.
export function openingGeometry(draft, o) {
  const { w, d } = draft.size;
  if (o.wall === "S") return { axis: "x", face: 0, inward: [0, 1], a: [o.from, 0], b: [o.to, 0] };
  if (o.wall === "N") return { axis: "x", face: d, inward: [0, -1], a: [o.from, d], b: [o.to, d] };
  if (o.wall === "W") return { axis: "y", face: 0, inward: [1, 0], a: [0, o.from], b: [0, o.to] };
  return { axis: "y", face: w, inward: [-1, 0], a: [w, o.from], b: [w, o.to] };
}

// The door's hinge point, closed leaf (as the room file's `b`) and rotZ in
// degrees (counter-clockwise, the renderer's and doorNotes' convention).
export function doorParts(draft, o) {
  const g = openingGeometry(draft, o);
  const t = 0.05, gap = 0.02;
  const out = g.inward[0] + g.inward[1] > 0 ? -1 : 1; // outside is -inward
  const hingeAtLow = o.hinge === "W" || o.hinge === "S";
  let hinge, leaf, base;
  if (g.axis === "x") {
    const hy = g.face + out * gap;
    const y0 = Math.min(hy, hy + out * t), y1 = Math.max(hy, hy + out * t);
    hinge = [hingeAtLow ? o.from : o.to, hy, 0];
    leaf = [o.from, o.to, r2(y0 * 1000) / 1000, r2(y1 * 1000) / 1000, 0, o.height];
    base = hingeAtLow ? [1, 0] : [-1, 0];
  } else {
    const hx = g.face + out * gap;
    const x0 = Math.min(hx, hx + out * t), x1 = Math.max(hx, hx + out * t);
    hinge = [hx, hingeAtLow ? o.from : o.to, 0];
    leaf = [x0, x1, o.from, o.to, 0, o.height];
    base = hingeAtLow ? [0, 1] : [0, -1];
  }
  // Turning the leaf +90° (counter-clockwise) points it along (-base.y, base.x).
  const ccwIn = -base[1] * g.inward[0] + base[0] * g.inward[1] > 0;
  const sign = (o.swing === "out") === ccwIn ? -1 : 1;
  return { hinge: hinge.map((v) => Math.round(v * 1000) / 1000), leaf, rotZ: sign * (o.open || 0), sign };
}

function lightsFor(draft) {
  const { w, d, h } = draft.size, area = w * d;
  const warm = [1, 0.85, 0.7];
  const key = { name: "LayoutKey", type: "AREA", loc: [r2(w / 2), r2(d / 2), r2(h - 0.15)], size: r2(Math.max(w, d) * 0.6) };
  if (draft.lighting === "night") return { world: [0.01, 0.015, 0.03], lights: [{ ...key, energy: Math.round(3 * area), color: [1, 0.72, 0.45] }] };
  if (draft.lighting === "overcast") return { world: [0.5, 0.52, 0.56], lights: [{ ...key, energy: Math.round(6 * area), color: [0.92, 0.95, 1] }] };
  const lights = [{ ...key, energy: Math.round((draft.lighting === "day" || draft.lighting === "dawn" ? 5 : 7) * area), color: draft.lighting === "day" ? [1, 0.97, 0.92] : draft.lighting === "dawn" ? [1, 0.8, 0.6] : warm }];
  if (draft.lighting === "day" || draft.lighting === "dawn") {
    for (const o of draft.openings.filter((x) => x.kind === "window")) {
      const g = openingGeometry(draft, o);
      const mid = [(g.a[0] + g.b[0]) / 2 - g.inward[0] * 0.6, (g.a[1] + g.b[1]) / 2 - g.inward[1] * 0.6, o.sill + o.height / 2];
      const aim = [mid[0] + g.inward[0] * 3, mid[1] + g.inward[1] * 3, Math.max(0, mid[2] - 1)];
      lights.push({ name: `Sun_${o.id}`, type: "AREA", loc: mid.map(r2), aim: aim.map(r2), size: r2(Math.max(0.5, o.to - o.from)), energy: Math.round(250 * (o.to - o.from) * o.height), color: draft.lighting === "dawn" ? [1, 0.75, 0.5] : [0.9, 0.94, 1] });
    }
  }
  return { world: draft.lighting === "day" ? [0.3, 0.36, 0.45] : draft.lighting === "dawn" ? [0.18, 0.14, 0.14] : [0.03, 0.03, 0.035], lights };
}

// The rcs-room/1 file. `prev` (the saved room this draft edits) keeps its
// presets; `id` is the file's id.
export function compileRoom(draft, { id, prev = null } = {}) {
  if (draft.kind === "exterior") return compileExterior(draft, { id, prev });
  const { w, d, h } = draft.size;
  const T = WALL_T, H = r2(h + 0.05);
  const used = new Set(MATERIAL_KEYS.filter((k) => draft.floor === k || draft.wall === k || draft.pieces.some((p) => p.material === k)));
  used.add("wood_dark"); used.add("glass");
  const materials = Object.fromEntries([...used].map((k) => [k, MATERIALS[k]]));
  const objects = [
    { name: "Floor", b: [0, w, 0, d, -0.05, 0], m: draft.floor, plan: false },
  ];
  if (draft.ceiling) objects.push({ name: "Ceiling", b: [0, w, 0, d, h, H], m: draft.wall, plan: false, ceiling: true });
  const landmarks = [];
  // Walls: S and N run the full width plus the corners; W and E between them.
  const spans = { S: [-T, w + T], N: [-T, w + T], W: [0, d], E: [0, d] };
  const slab = (dir, a, b, z0, z1) => {
    if (b - a < 0.005 || z1 - z0 < 0.005) return null;
    if (dir === "S") return [a, b, -T, 0, z0, z1];
    if (dir === "N") return [a, b, d, d + T, z0, z1];
    if (dir === "W") return [-T, 0, a, b, z0, z1];
    return [w, w + T, a, b, z0, z1];
  };
  for (const dir of DIRS) {
    const ops = draft.openings.filter((o) => o.wall === dir).sort((a, b) => a.from - b.from);
    let cur = spans[dir][0], n = 0;
    const push = (b) => { if (b) objects.push({ name: `Wall${dir}_${n++}`, b: b.map(r2), m: draft.wall, wall: true }); };
    for (const o of ops) {
      push(slab(dir, cur, o.from, 0, H));
      push(slab(dir, o.from, o.to, 0, o.sill));           // under a window
      push(slab(dir, o.from, o.to, o.sill + o.height, H)); // the lintel
      cur = o.to;
      if (o.kind === "door") {
        const p = doorParts(draft, o);
        objects.push({ name: `DoorHinge_${o.id}`, hinge: p.hinge, rotZ: p.rotZ });
        objects.push({ name: `Door_${o.id}`, b: p.leaf, m: "wood_dark", parent: `DoorHinge_${o.id}`, label: "door" });
        landmarks.push({ name: o.label, object: `Door_${o.id}` });
      } else if (o.kind === "window") {
        const gb = slab(dir, o.from, o.to, o.sill, o.sill + o.height);
        const mid = dir === "S" || dir === "N" ? [gb[2] + T * 0.4, gb[3] - T * 0.4] : [gb[0] + T * 0.4, gb[1] - T * 0.4];
        const glass = dir === "S" || dir === "N" ? [gb[0], gb[1], mid[0], mid[1], gb[4], gb[5]] : [mid[0], mid[1], gb[2], gb[3], gb[4], gb[5]];
        objects.push({ name: `Window_${o.id}`, b: glass.map(r2), m: "glass", label: "window" });
        landmarks.push({ name: o.label, object: `Window_${o.id}` });
      }
    }
    push(slab(dir, cur, spans[dir][1], 0, H));
  }
  for (const p of draft.pieces) {
    const name = `P_${p.id}`;
    const o = p.shape === "cylinder"
      ? { name, c: [p.x, p.y, p.z0, r2(p.z0 + p.h), r2(p.w / 2)], m: p.material, label: p.label }
      : (() => {
        const [hw, hd] = halfExtents(p.w, p.d, p.rot || 0);
        const o = { name, b: [r2(p.x - hw), r2(p.x + hw), r2(p.y - hd), r2(p.y + hd), p.z0, r2(p.z0 + p.h)], m: p.material, label: p.label };
        if (p.rot) { o.rot = p.rot; o.fp = [p.w, p.d]; } // b = the turned footprint's bounding box (avoidance); fp + rot draw it
        return o;
      })();
    objects.push(o);
    if (p.landmark) landmarks.push({ name: p.label, object: name });
  }
  const { world, lights } = lightsFor(draft);
  const out = draft.outside || {};
  const bounds = outsideBounds(draft);
  if (bounds) {
    const G = 0.2;
    materials[draft.ground] = MATERIALS[draft.ground];
    objects.push({ name: "Ground", b: [bounds.x0 - (out.W ? 0 : G), bounds.x1 + (out.E ? 0 : G), bounds.y0 - (out.S ? 0 : G), bounds.y1 + (out.N ? 0 : G), -0.12, -0.02], m: draft.ground, plan: false });
    const area = (bounds.x1 - bounds.x0) * (bounds.y1 - bounds.y0);
    lights.push({ name: "OutsideKey", type: "AREA", loc: [r2((bounds.x0 + bounds.x1) / 2), r2((bounds.y0 + bounds.y1) / 2), h + 6], size: r2(Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0)), energy: Math.round((draft.lighting === "night" ? 2 : 4) * area), color: draft.lighting === "night" ? [0.6, 0.7, 1] : [1, 0.97, 0.92] });
  }
  return {
    bounds,
    format: "rcs-room/1", id, name: draft.name,
    source: "Drafted in the location builder (floor plan + reference images), corrected on the plan",
    size: { ...draft.size }, walls: { ...draft.walls }, materials, objects, lights, world, landmarks,
    presets: (prev && prev.presets) || [],
    draft,
  };
}

// Where people and cameras may stand: the room plus the ground outside, measured
// from each wall's OUTER face. null when the room is sealed (nothing outside).
export function outsideBounds(draft) {
  const out = draft.outside || {};
  if (!DIRS.some((k) => out[k] > 0)) return null;
  const { w, d } = draft.size, T = WALL_T;
  return { x0: r2(out.W ? -T - out.W : 0), x1: r2(out.E ? w + T + out.E : w), y0: r2(out.S ? -T - out.S : 0), y1: r2(out.N ? d + T + out.N : d) };
}

// The room check: a wide view from each wall toward the opposite one, at eye
// height, plus a straight-down plan view. They run through the coverage
// renderer as camera setups with no people.
export function roomCheckSetups(draft) {
  if (draft.kind === "exterior") return exteriorCheckSetups(draft);
  const { w, d, h } = draft.size;
  const z = r2(Math.min(1.6, h - 0.3)), off = 0.35;
  const views = [
    { id: "from_S", name: `From ${draft.walls.S}`, pos: [w / 2, off, z], target: [w / 2, d, 1.1] },
    { id: "from_N", name: `From ${draft.walls.N}`, pos: [w / 2, d - off, z], target: [w / 2, 0, 1.1] },
    { id: "from_W", name: `From ${draft.walls.W}`, pos: [off, d / 2, z], target: [w, d / 2, 1.1] },
    { id: "from_E", name: `From ${draft.walls.E}`, pos: [w - off, d / 2, z], target: [0, d / 2, 1.1] },
  ].map((v) => ({ ...v, pos: v.pos.map(r2), target: v.target.map(r2), lens: 18, kind: "check", auto: true }));
  // From the ground outside each wall that has some, looking at its door (else its middle).
  const T = WALL_T, out = draft.outside || {};
  for (const k of DIRS) {
    if (!(out[k] > 0)) continue;
    const op = draft.openings.find((o) => o.wall === k && o.kind === "door") || draft.openings.find((o) => o.wall === k);
    const mid = op ? (op.from + op.to) / 2 : wallLength(draft, k) / 2, back = Math.min(out[k] - 0.3, 4);
    const [px, py, tx, ty] = { S: [mid, -T - back, mid, 0], N: [mid, d + T + back, mid, d], W: [-T - back, mid, 0, mid], E: [w + T + back, mid, w, mid] }[k];
    views.push({ id: `out_${k}`, name: `Outside, looking at ${draft.walls[k]}`, pos: [r2(px), r2(py), 1.5], target: [r2(tx), r2(ty), 1.2], lens: 24, kind: "check", auto: true });
  }
  const bd = outsideBounds(draft) || { x0: 0, x1: w, y0: 0, y1: d };
  const cx = (bd.x0 + bd.x1) / 2, cy = (bd.y0 + bd.y1) / 2;
  views.push({ id: "top", name: "Top-down plan", pos: [r2(cx), r2(cy), r2(h + 20)], target: [r2(cx), r2(cy), 0], lens: 50, ortho: r2(Math.max(bd.x1 - bd.x0, (bd.y1 - bd.y0) * 16 / 9) + 1.2), kind: "check", auto: true });
  return views;
}

// Starter pieces at real sizes (metres): w along x, d along y, h tall, z0 off the floor.
// A creator drops one on the plan and moves it; Claude's drafts aren't limited to these.
export const FURNITURE = [
  { key: "bed_single", label: "single bed", w: 0.95, d: 2.0, h: 0.5, material: "fabric_light" },
  { key: "bed_double", label: "double bed", w: 1.5, d: 2.0, h: 0.5, material: "fabric_light" },
  { key: "bed_king", label: "king bed", w: 1.9, d: 2.1, h: 0.55, material: "fabric_light" },
  { key: "table_dining", label: "dining table", w: 1.6, d: 0.9, h: 0.75, material: "wood_mid" },
  { key: "table_round", label: "round table", shape: "cylinder", w: 1.1, d: 1.1, h: 0.75, material: "wood_mid" },
  { key: "table_coffee", label: "coffee table", w: 1.1, d: 0.6, h: 0.45, material: "wood_mid" },
  { key: "table_bedside", label: "bedside table", w: 0.45, d: 0.4, h: 0.55, material: "wood_mid" },
  { key: "desk", label: "desk", w: 1.4, d: 0.7, h: 0.75, material: "wood_mid" },
  { key: "chair", label: "chair", w: 0.45, d: 0.45, h: 0.9, material: "wood_mid" },
  { key: "stool", label: "stool", shape: "cylinder", w: 0.38, d: 0.38, h: 0.5, material: "wood_mid" },
  { key: "armchair", label: "armchair", w: 0.85, d: 0.85, h: 0.85, material: "fabric_dark" },
  { key: "sofa", label: "sofa", w: 2.0, d: 0.9, h: 0.8, material: "fabric_dark" },
  { key: "counter", label: "kitchen counter", w: 2.4, d: 0.6, h: 0.9, material: "wood_light" },
  { key: "island", label: "kitchen island", w: 1.8, d: 0.9, h: 0.9, material: "wood_light" },
  { key: "fridge", label: "fridge", w: 0.7, d: 0.7, h: 1.8, material: "metal" },
  { key: "wardrobe", label: "wardrobe", w: 1.2, d: 0.6, h: 2.0, material: "wood_dark" },
  { key: "bookcase", label: "bookcase", w: 1.0, d: 0.3, h: 1.9, material: "wood_dark" },
  { key: "shelf", label: "wall shelf", w: 1.0, d: 0.25, h: 0.05, z0: 1.4, material: "wood_dark" },
  { key: "tv", label: "TV", w: 1.1, d: 0.08, h: 0.65, z0: 0.9, material: "screen" },
  { key: "fireplace", label: "fireplace", w: 1.6, d: 0.5, h: 1.2, material: "stone" },
  { key: "rug", label: "rug", w: 2.0, d: 1.4, h: 0.02, material: "fabric_red" },
  { key: "lamp_floor", label: "floor lamp", shape: "cylinder", w: 0.3, d: 0.3, h: 1.6, material: "metal_dark" },
  { key: "plant", label: "potted plant", shape: "cylinder", w: 0.4, d: 0.4, h: 1.0, material: "plant" },
  { key: "crate", label: "crate", w: 0.6, d: 0.5, h: 0.5, material: "wood_light" },
  { key: "barrel", label: "barrel", shape: "cylinder", w: 0.6, d: 0.6, h: 0.9, material: "wood_mid" },
  { key: "bath", label: "bathtub", w: 1.7, d: 0.75, h: 0.55, material: "tile_light" },
  { key: "toilet", label: "toilet", w: 0.4, d: 0.7, h: 0.4, material: "tile_light" },
  { key: "basin", label: "sink", w: 0.6, d: 0.45, h: 0.85, material: "tile_light" },
  { key: "mirror", label: "wall mirror", w: 0.8, d: 0.04, h: 1.2, z0: 0.9, material: "glass" },
  { key: "pillar", label: "pillar", shape: "cylinder", w: 0.4, d: 0.4, h: 2.4, material: "stone" },
];
export const furnitureByKey = (k) => ALL_FURNITURE.find((f) => f.key === k) || null;

// A new piece from the catalog, at (x, y), with a unique id. Not cleaned: callers sanitize.
export function pieceFromCatalog(draft, key, x, y) {
  const f = furnitureByKey(key);
  if (!f) return null;
  let n = 1; while (draft.pieces.some((p) => p.id === `${key}${n}`) || draft.openings.some((o) => o.id === `${key}${n}`)) n++;
  return { id: `${key}${n}`, label: f.label, shape: f.shape || "box", x, y, w: f.w, d: f.d, rot: 0, z0: f.z0 || 0, h: f.h, material: f.material, landmark: false };
}

// Room size changed because the plan wasn't to scale: positions stretch with
// the room (pieces keep their real sizes); openings keep their width and move
// along their wall in proportion. Doors and windows stay in their walls.
export function rescaleDraft(draft, size) {
  const fx = size.w / draft.size.w, fy = size.d / draft.size.d;
  const d2 = JSON.parse(JSON.stringify(draft));
  d2.size = { w: size.w, d: size.d, h: size.h || draft.size.h };
  for (const p of d2.pieces) {
    // Stretch the centre, then keep the piece against the wall it was touching (not through it).
    const [hw, hd] = halfExtents(p.w, p.d, p.rot || 0);
    if (d2.kind === "exterior") { p.x *= fx; p.y *= fy; continue; } // pieces may stand beyond the lot
    p.x = Math.min(d2.size.w - hw, Math.max(hw, p.x * fx)); p.y = Math.min(d2.size.d - hd, Math.max(hd, p.y * fy));
  }
  for (const o of d2.openings) {
    const f = o.wall === "S" || o.wall === "N" ? fx : fy, wd = o.to - o.from, mid = ((o.from + o.to) / 2) * f;
    o.from = mid - wd / 2; o.to = mid + wd / 2;
  }
  return d2;
}

// ---------------------------------------------------------------- exteriors (L3)
// An exterior is a walkable LOT (size.w × size.d) in the open: no walls or ceiling,
// compass edges (+y = north), ground out to the horizon on each side (`beyond`), an
// elevation above that ground, far landmarks at a compass bearing and distance, and
// a sun. It compiles to the same rcs-room/1 file, with `kind: "exterior"`.
export const compassPoint = (deg) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const COMPASS_WORD = { N: "north", NE: "north-east", E: "east", SE: "south-east", S: "south", SW: "south-west", W: "west", NW: "north-west" };
export const compassWord = (deg) => COMPASS_WORD[compassPoint(deg)];

// Unit vector (x east, y north) for a compass bearing (0 = north, clockwise).
export const bearingVec = (deg) => [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];

function sunLights(draft) {
  const { w, d } = draft.size, { az, el } = draft.sun || { az: 225, el: 45 };
  const cx = w / 2, cy = d / 2, [ux, uy] = bearingVec(az), ce = Math.cos((Math.max(el, 1) * Math.PI) / 180), se = Math.sin((Math.max(el, 1) * Math.PI) / 180);
  const pos = [r2(cx + ux * ce * 200), r2(cy + uy * ce * 200), r2(se * 200)];
  const L = { day: [4, [1, 0.96, 0.9], [0.35, 0.5, 0.72]], dawn: [2.5, [1, 0.62, 0.38], [0.3, 0.22, 0.2]], dusk: [2.5, [1, 0.55, 0.3], [0.25, 0.17, 0.2]], overcast: [1.2, [0.92, 0.95, 1], [0.5, 0.52, 0.56]], night: [0.25, [0.55, 0.65, 1], [0.01, 0.015, 0.03]], interior: [4, [1, 0.96, 0.9], [0.35, 0.5, 0.72]] }[draft.lighting] || [4, [1, 0.96, 0.9], [0.35, 0.5, 0.72]];
  return { world: L[2], lights: [{ name: "Sun", type: "SUN", loc: pos, aim: [r2(cx), r2(cy), 0], energy: L[0], color: L[1], size: 0.2 }] };
}

function compileExterior(draft, { id, prev = null } = {}) {
  const { w, d, h } = draft.size, elev = draft.elevation || 0;
  const far = draft.far || [];
  const R = Math.min(30000, Math.max(1500, ...far.map((f) => f.dist + 500)));
  const mats = new Set([draft.floor, ...DIRS.map((k) => draft.beyond[k]), ...draft.pieces.map((p) => p.material), ...far.map((f) => f.material)]);
  const materials = Object.fromEntries([...mats].map((k) => [k, MATERIALS[k]]));
  const objects = [{ name: "Floor", b: [0, w, 0, d, r2(-0.05 - elev), 0], m: draft.floor, plan: false }];
  const z = r2(-elev - 0.05), z1 = r2(-elev);
  const slabs = { S: [-R, w + R, -R, 0], N: [-R, w + R, d, d + R], W: [-R, 0, 0, d], E: [w, w + R, 0, d] };
  for (const k of DIRS) objects.push({ name: `Beyond${k}`, b: [...slabs[k], z, z1], m: draft.beyond[k], plan: false });
  const landmarks = [];
  for (const p of draft.pieces) {
    const name = `P_${p.id}`;
    const o = p.shape === "cylinder"
      ? { name, c: [p.x, p.y, p.z0, r2(p.z0 + p.h), r2(p.w / 2)], m: p.material, label: p.label }
      : (() => {
        const [hw, hd] = halfExtents(p.w, p.d, p.rot || 0);
        const o = { name, b: [r2(p.x - hw), r2(p.x + hw), r2(p.y - hd), r2(p.y + hd), p.z0, r2(p.z0 + p.h)], m: p.material, label: p.label };
        if (p.rot) { o.rot = p.rot; o.fp = [p.w, p.d]; }
        return o;
      })();
    objects.push(o);
    if (p.landmark) landmarks.push({ name: p.label, object: name });
  }
  // Far landmarks: silhouette blocks out at their bearing, broadside to the lot, standing on the ground beyond.
  for (const f of far) {
    const [ux, uy] = bearingVec(f.bearing), cx = w / 2 + ux * f.dist, cy = d / 2 + uy * f.dist;
    const thick = Math.max(2, Math.min(f.w, f.dist / 20));
    const rot = Math.round(90 - f.bearing + 90) % 360;
    const [hw, hd] = halfExtents(f.w, thick, rot);
    objects.push({ name: `Far_${f.id}`, b: [r2(cx - hw), r2(cx + hw), r2(cy - hd), r2(cy + hd), z1, r2(z1 + f.h)], rot, fp: [f.w, thick], m: f.material, label: f.label, plan: false });
    landmarks.push({ name: f.label, object: `Far_${f.id}` });
  }
  const { world, lights } = sunLights(draft);
  return {
    kind: "exterior", bounds: { x0: 0, x1: w, y0: 0, y1: d },
    format: "rcs-room/1", id, name: draft.name,
    source: "Drafted in the location builder (exterior), corrected on the plan",
    size: { ...draft.size }, walls: { ...draft.walls }, elevation: elev, sun: { ...draft.sun },
    horizon: { ...draft.beyond }, far: far.map((f) => ({ label: f.label, bearing: f.bearing, dist: f.dist })),
    clipEnd: Math.round(R * 1.6), maxPullBack: 12,
    materials, objects, lights, world, landmarks,
    presets: (prev && prev.presets) || [],
    draft,
  };
}

// Room check for an exterior: from the middle of the lot to N, E, S and W, a drone view from a high corner, a top-down of the lot.
function exteriorCheckSetups(draft) {
  const { w, d, h } = draft.size, cx = w / 2, cy = d / 2, reach = Math.max(w, d);
  const dirs = [["N", [0, 1]], ["E", [1, 0]], ["S", [0, -1]], ["W", [-1, 0]]];
  const views = dirs.map(([k, [ux, uy]]) => ({
    id: `look_${k}`, name: `Looking ${compassWord({ N: 0, E: 90, S: 180, W: 270 }[k])} (${draft.walls[k]})`,
    pos: [r2(cx), r2(cy), 1.6], target: [r2(cx + ux * reach), r2(cy + uy * reach), 2.5], lens: 24, kind: "check", auto: true,
  }));
  const dz = r2(Math.min(h, Math.max(6, reach * 0.35)));
  views.push({ id: "drone", name: "From a high corner", pos: [r2(w * 0.08), r2(d * 0.08), dz], target: [r2(cx), r2(cy), 0], lens: 24, kind: "check", auto: true });
  views.push({ id: "top", name: "Top-down plan", pos: [r2(cx), r2(cy), r2(Math.min(h + 20, 150))], target: [r2(cx), r2(cy), 0], lens: 50, ortho: r2(Math.max(w, d * 16 / 9) * 1.05), kind: "check", auto: true });
  return views;
}

// Starter pieces for open spaces (metres).
export const EXTERIOR_FURNITURE = [
  { key: "car", label: "car", w: 1.8, d: 4.5, h: 1.45, material: "metal_dark" },
  { key: "van", label: "van", w: 2.0, d: 5.4, h: 2.1, material: "paint_white" },
  { key: "bus", label: "bus", w: 2.55, d: 12, h: 3.2, material: "paint_blue" },
  { key: "lamppost", label: "lamp post", shape: "cylinder", w: 0.25, d: 0.25, h: 5, material: "metal_dark" },
  { key: "bench", label: "bench", w: 1.6, d: 0.5, h: 0.85, material: "wood_mid" },
  { key: "bollard", label: "bollard", shape: "cylinder", w: 0.3, d: 0.3, h: 0.8, material: "metal_dark" },
  { key: "container", label: "shipping container", w: 2.4, d: 12, h: 2.6, material: "paint_blue" },
  { key: "kiosk", label: "kiosk", w: 2.5, d: 2.5, h: 2.6, material: "paint_green" },
  { key: "tree", label: "tree", shape: "cylinder", w: 4, d: 4, h: 8, material: "plant" },
  { key: "boat", label: "small boat", w: 2.5, d: 7, h: 1.8, material: "paint_white" },
  { key: "railing", label: "railing", w: 6, d: 0.1, h: 1.1, material: "metal" },
  { key: "parapet", label: "parapet", w: 10, d: 0.3, h: 1.0, material: "concrete" },
  { key: "ac", label: "AC unit", w: 1.2, d: 0.9, h: 1.0, material: "metal" },
  { key: "chimney", label: "chimney stack", w: 0.9, d: 0.9, h: 2.5, material: "brick" },
  { key: "smallbuilding", label: "small building", w: 10, d: 8, h: 7, material: "plaster" },
  { key: "building", label: "building", w: 20, d: 15, h: 25, material: "concrete" },
  { key: "crane", label: "harbour crane", w: 6, d: 6, h: 40, material: "paint_yellow" },
  { key: "funnel", label: "funnel", shape: "cylinder", w: 3, d: 3, h: 6, material: "paint_grey" },
];
export const ALL_FURNITURE = [...FURNITURE, ...EXTERIOR_FURNITURE];

// Starting points for an exterior: raw drafts (cleaned by sanitizeDraft when used).
export const EXTERIOR_TEMPLATES = {
  street: { label: "STREET", draft: { kind: "exterior", name: "New street", size: { w: 14, d: 60, h: 30 }, walls: { S: "the south end of the street", N: "the north end of the street", W: "the west pavement", E: "the east pavement" }, floor: "asphalt", beyond: { S: "asphalt", N: "asphalt", W: "concrete", E: "concrete" }, lighting: "day", sun: { az: 200, el: 50 },
    pieces: [
      { id: "pave_w", label: "west pavement", x: 1.5, y: 30, w: 3, d: 60, z0: 0, h: 0.15, material: "concrete" },
      { id: "pave_e", label: "east pavement", x: 12.5, y: 30, w: 3, d: 60, z0: 0, h: 0.15, material: "concrete" },
      { id: "bld_w", label: "west terrace", x: -6, y: 30, w: 12, d: 60, z0: 0, h: 14, material: "brick", landmark: true },
      { id: "bld_e", label: "east terrace", x: 20, y: 30, w: 12, d: 60, z0: 0, h: 14, material: "plaster", landmark: true },
    ], far: [] } },
  quay: { label: "HARBOUR QUAY", draft: { kind: "exterior", name: "New harbour quay", size: { w: 40, d: 60, h: 30 }, walls: { S: "the town", N: "the open sea", W: "the west mole", E: "the east basin" }, floor: "concrete", beyond: { S: "asphalt", N: "water", W: "water", E: "water" }, lighting: "day", sun: { az: 200, el: 40 }, elevation: 3,
    pieces: [{ id: "crane1", label: "harbour crane", x: 8, y: 20, w: 6, d: 6, z0: 0, h: 40, material: "paint_yellow", landmark: true }, { id: "stack1", label: "container stack", x: 28, y: 18, w: 12, d: 6, z0: 0, h: 7.8, material: "paint_blue", landmark: true }],
    far: [{ id: "light", label: "lighthouse", bearing: 20, dist: 1500, w: 12, h: 40, material: "paint_white" }, { id: "hills", label: "far hills", bearing: 300, dist: 6000, w: 4000, h: 300, material: "fabric_green" }] } },
  deck: { label: "SHIP DECK", draft: { kind: "exterior", name: "New ship deck", size: { w: 12, d: 50, h: 30 }, walls: { S: "the stern", N: "the bow", W: "port", E: "starboard" }, floor: "wood_mid", beyond: { S: "water", N: "water", W: "water", E: "water" }, lighting: "day", sun: { az: 250, el: 35 }, elevation: 8,
    pieces: [
      { id: "rail_w", label: "port rail", x: 0.1, y: 25, w: 0.1, d: 50, z0: 0, h: 1.1, material: "metal" },
      { id: "rail_e", label: "starboard rail", x: 11.9, y: 25, w: 0.1, d: 50, z0: 0, h: 1.1, material: "metal" },
      { id: "bridge", label: "bridge house", x: 6, y: 12, w: 8, d: 8, z0: 0, h: 7, material: "paint_white", landmark: true },
      { id: "funnel1", label: "funnel", shape: "cylinder", x: 6, y: 8, w: 3, d: 3, z0: 7, h: 5, material: "paint_grey", landmark: true },
    ], far: [{ id: "coast", label: "distant coast", bearing: 90, dist: 8000, w: 5000, h: 120, material: "fabric_green" }] } },
  roof: { label: "ROOFTOP", draft: { kind: "exterior", name: "New rooftop", size: { w: 20, d: 20, h: 40 }, walls: { S: "the street edge", N: "the back edge", W: "the west edge", E: "the east edge" }, floor: "concrete", beyond: { S: "asphalt", N: "concrete", W: "concrete", E: "concrete" }, lighting: "dusk", sun: { az: 260, el: 6 }, elevation: 25,
    pieces: [
      { id: "par_s", label: "south parapet", x: 10, y: 0.15, w: 20, d: 0.3, z0: 0, h: 1, material: "concrete" },
      { id: "par_n", label: "north parapet", x: 10, y: 19.85, w: 20, d: 0.3, z0: 0, h: 1, material: "concrete" },
      { id: "par_w", label: "west parapet", x: 0.15, y: 10, w: 0.3, d: 19.4, z0: 0, h: 1, material: "concrete" },
      { id: "par_e", label: "east parapet", x: 19.85, y: 10, w: 0.3, d: 19.4, z0: 0, h: 1, material: "concrete" },
      { id: "stair", label: "stairwell hut", x: 15, y: 15, w: 4, d: 3, z0: 0, h: 2.8, material: "plaster", landmark: true },
      { id: "ac1", label: "AC unit", x: 4, y: 14, w: 1.2, d: 0.9, z0: 0, h: 1, material: "metal" },
    ], far: [{ id: "tower", label: "office tower", bearing: 330, dist: 400, w: 40, h: 150, material: "concrete" }, { id: "skyline", label: "city skyline", bearing: 90, dist: 1500, w: 1200, h: 90, material: "fabric_dark" }] } },
};
