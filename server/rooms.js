// Location builder (step L1, 2026-10-30) — server half. A builder SESSION is
// kept on the episode (`ep.claude.rooms[key]`, no undo snapshot, like other
// paid Claude output) while a location is being drafted or edited:
//
//   { key, roomId (once saved / when editing a saved room), assetId (the
//     location card it belongs to), sources: { plan, images[], note },
//     draft (the working draft), fixes, history[] (earlier drafts, for UNDO),
//     proposal (Claude's or a pasted answer, not applied yet), turns[] (the
//     conversation), checks[] (room-check renders) }
//
// Nothing reaches a room file until SAVE; a save keeps the previous file in
// `rooms/.history/`. Room checks are local Blender renders (free) through the
// coverage renderer: one view from each wall plus a top-down plan.

import fs from "node:fs/promises";
import path from "node:path";
import * as store from "./store.js";
import { listRooms, blenderInfo, spawnJob, POSES } from "./coverage.js";
import { sanitizeDraft, compileRoom, scaleFlags, roomCheckSetups, slug, rescaleDraft } from "../shared/rooms.js";
import { nextVersion } from "../shared/coverage.js";

const HISTORY_KEEP = 30;
const hashOf = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0; return h.toString(36); };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// Where this episode's rooms are saved: the series' rooms folder, else the episode's.
export async function saveDir(epDir) {
  const sd = await store.seriesDirOf(epDir);
  return sd ? path.join(sd, "_RedClover", "rooms") : path.join(epDir, "02_assets", "rooms");
}

const sessionOf = (ep, key) => {
  const s = ((ep.claude || {}).rooms || {})[key];
  if (!s) throw bad("this location builder session is gone (closed in another window?)", 404);
  return s;
};
export async function update(epDir, key, fn) {
  return store.withEpisode(epDir, (ep) => {
    ep.claude = ep.claude || { drafts: {}, proposals: {} };
    ep.claude.rooms = ep.claude.rooms || {};
    return fn(ep, ep.claude.rooms);
  });
}
export async function getSession(epDir, key) { return sessionOf(await store.loadEpisode(epDir), key); }

// Open a builder: a new location (optionally for a location card), or an
// existing saved room that carries its draft.
export async function open(epDir, { roomId = null, assetId = null } = {}) {
  let draft = null, openFixes = [], savedRaw = null;
  if (roomId) {
    const room = (await listRooms(epDir)).find((r) => r.id === roomId);
    if (!room) throw bad(`room "${roomId}" not found`, 404);
    if (!room.draft) throw bad(`"${room.name}" was built by hand, so it can't be edited on the plan yet. Draft a new location from its floor plan instead.`);
    savedRaw = room.draft; const r = sanitizeDraft(room.draft); draft = r.draft; openFixes = r.fixes; // e.g. "Added 3 m of ground outside the door wall"
  }
  // What the file holds, so a clean-up on opening (e.g. the outside ground added) reads as an unsaved change.
  const savedSig = savedRaw ? JSON.stringify(savedRaw) : null;
  const ep = await store.loadEpisode(epDir);
  const card = assetId ? (ep.assets || []).find((a) => a.id === assetId) : null;
  if (assetId && !card) throw bad("location card not found", 404);
  const existing = Object.values((ep.claude || {}).rooms || {}).find((s) => (roomId && s.roomId === roomId) || (!roomId && assetId && s.assetId === assetId && !s.roomId));
  if (existing) {
    // A session from before locations had an outside: bring its draft up to date (shown as an unsaved change).
    if (existing.draft && existing.draft.outside === undefined) {
      const r = sanitizeDraft(existing.draft);
      return update(epDir, existing.key, (_ep, rooms) => { const x = rooms[existing.key]; x.draft = r.draft; x.fixes = r.fixes; return x; });
    }
    return existing;
  }
  const key = roomId ? `room_${roomId}` : `new_${Date.now().toString(36)}`;
  const images = card ? (ep.assets || []).filter((a) => a.type === "location" && a.name === card.name && a.path).map((a) => a.id) : [];
  const s = {
    key, roomId, assetId: card ? card.id : null, at: new Date().toISOString(),
    sources: { plan: null, images, note: "" },
    draft, fixes: openFixes, history: [], proposal: null, turns: [], checks: [], savedSig,
  };
  await update(epDir, key, (_ep, rooms) => { rooms[key] = s; });
  return s;
}

export async function close(epDir, key) {
  await update(epDir, key, (_ep, rooms) => { delete rooms[key]; });
  return { ok: true };
}

export async function setSources(epDir, key, { images, note, plan, size }) {
  return update(epDir, key, (ep, rooms) => {
    const s = sessionOf(ep, key);
    if (Array.isArray(images)) {
      const ok = new Set((ep.assets || []).filter((a) => a.path).map((a) => a.id));
      s.sources.images = images.filter((id) => ok.has(id)).slice(0, 8);
    }
    if (typeof note === "string") s.sources.note = note.slice(0, 4000);
    if (plan === null) s.sources.plan = null;
    if (size !== undefined) {
      // The room size you know (metres); w and d both, or none. Applied to every draft after Claude answers.
      const w = Number(size && size.w), d = Number(size && size.d), h = Number(size && size.h);
      s.sources.size = size && w >= 1.5 && w <= 400 && d >= 1.5 && d <= 400 ? { w: Math.round(w * 100) / 100, d: Math.round(d * 100) / 100, ...(h >= 2 && h <= 150 ? { h: Math.round(h * 100) / 100 } : {}) } : null;
    }
    return s;
  });
}

// The floor plan: a sketch or photo, saved next to the rooms (never overwritten).
export async function uploadPlan(epDir, key, filename, buffer) {
  if (!buffer || !buffer.length) throw bad("no file data in upload");
  const name = path.basename(filename || "floor_plan.png");
  if (!/\.(png|jpe?g|webp|heic)$/i.test(name)) throw bad("a floor plan must be a PNG, JPEG, WebP or HEIC image");
  await getSession(epDir, key); // a closed session saves nothing
  const dir = await saveDir(epDir);
  const saved = await store.saveUpload({ relDir: dir, destSub: "sources", filename: name, buffer });
  return update(epDir, key, (ep) => { const s = sessionOf(ep, key); s.sources.plan = saved; return s; });
}

// A hand edit on the plan (or the room fields): cleaned, the old draft kept for UNDO.
export async function edit(epDir, key, draft) {
  const { draft: clean, fixes } = sanitizeDraft(draft);
  return update(epDir, key, (ep) => {
    const s = sessionOf(ep, key);
    if (s.draft) s.history = [...(s.history || []), s.draft].slice(-HISTORY_KEEP);
    s.draft = clean; s.fixes = fixes;
    return { draft: clean, fixes, flags: scaleFlags(clean), canUndo: s.history.length > 0 };
  });
}
export async function undo(epDir, key) {
  return update(epDir, key, (ep) => {
    const s = sessionOf(ep, key);
    if (!(s.history || []).length) throw bad("nothing to undo");
    s.draft = s.history.pop(); s.fixes = [];
    return { draft: s.draft, canUndo: s.history.length > 0 };
  });
}

// Claude's answer (or a pasted one from the free route) becomes a PROPOSAL.
export async function propose(epDir, key, data, meta = {}) {
  let { draft, fixes } = sanitizeDraft(data);
  return update(epDir, key, (ep) => {
    const s = sessionOf(ep, key);
    const k = s.sources.size;
    if (k && (Math.abs(draft.size.w - k.w) > 0.01 || Math.abs(draft.size.d - k.d) > 0.01 || (k.h && Math.abs(draft.size.h - k.h) > 0.01))) {
      const was = `${draft.size.w} × ${draft.size.d} m`;
      const r = sanitizeDraft(rescaleDraft(draft, k));
      draft = r.draft; fixes = [...fixes, `Rescaled from ${was} to your known size ${k.w} × ${k.d} m: positions stretched, furniture kept at real size.`, ...r.fixes];
    }
    s.proposal = { draft, fixes, flags: scaleFlags(draft), reply: String(data.reply || "").slice(0, 2000), notes: (data.notes || []).map(String).slice(0, 12), ...meta, at: new Date().toISOString(), basedOn: JSON.stringify(s.draft) };
    if (meta.message) s.turns = [...(s.turns || []), { role: "creator", text: meta.message }, { role: "claude", text: s.proposal.reply }].slice(-20);
    return s.proposal;
  });
}
export async function decide(epDir, key, action) {
  return update(epDir, key, (ep) => {
    const s = sessionOf(ep, key);
    const p = s.proposal;
    if (!p) throw bad("no proposal to accept", 404);
    if (action === "accept") {
      if (JSON.stringify(s.draft) !== p.basedOn) throw bad("the draft changed after this proposal was made: discard it and ask again", 409);
      if (s.draft) s.history = [...(s.history || []), s.draft].slice(-HISTORY_KEEP);
      s.draft = p.draft; s.fixes = p.fixes;
    }
    s.proposal = null;
    return s;
  });
}

// Paste back an answer from your own Claude / ChatGPT chat (the free route).
export function parsePasted(text) {
  const t = String(text || "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) throw bad("no JSON object found in the pasted answer");
  try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { throw bad(`the pasted answer isn't valid JSON: ${e.message}`); }
}

// Save the working draft as a room file (series rooms folder), keeping the
// previous file, and link it to the location card.
export async function save(epDir, key) {
  const s = await getSession(epDir, key);
  if (!s.draft) throw bad("nothing to save yet: draft the location first");
  const dir = await saveDir(epDir);
  const rooms = await listRooms(epDir);
  let id = s.roomId, prev = id ? rooms.find((r) => r.id === id) : null;
  if (!id) {
    const base = slug(s.draft.name); id = base;
    for (let n = 2; rooms.some((r) => r.id === id); n++) id = `${base}_${n}`;
  }
  const room = compileRoom(s.draft, { id, prev });
  const abs = store.safeResolve(dir);
  await fs.mkdir(abs, { recursive: true });
  const file = path.join(abs, `${id}.room.json`);
  const prevFile = prev && prev.file ? store.safeResolve(prev.file) : file;
  try {
    const old = await fs.readFile(prevFile);
    await fs.mkdir(path.join(abs, ".history"), { recursive: true });
    await fs.writeFile(path.join(abs, ".history", `${id}.${new Date().toISOString().replace(/[:.]/g, "-")}.room.json`), old);
  } catch { /* first save */ }
  await fs.writeFile(file, JSON.stringify(room, null, 1));
  const roomHash = hashOf(JSON.stringify({ o: room.objects, l: room.lights, w: room.world, s: room.size }));
  await update(epDir, key, (ep) => {
    // Shots whose coverage uses this room: their renders were made in the old room, so they now read OUT OF DATE.
    if (prev) for (const sh of ep.shots || []) if (sh.coverage && sh.coverage.roomId === id) sh.coverage.roomHash = roomHash;
    const x = sessionOf(ep, key);
    x.roomId = id; x.savedAt = new Date().toISOString(); x.savedSig = JSON.stringify(x.draft);
    const card = x.assetId ? (ep.assets || []).find((a) => a.id === x.assetId) : null;
    if (card) for (const a of (ep.assets || []).filter((y) => y.type === "location" && y.name === card.name)) a.roomId = id;
  });
  return { id, file: path.join(dir, `${id}.room.json`), room };
}

// Room check: the working draft (or the proposal) through the coverage
// renderer, doors as drafted (open or shut). 16:9, 540 px.
export async function startCheck(epDir, key, { which = "draft" } = {}) {
  const bl = await blenderInfo();
  if (!bl.ok) throw bad(bl.error || bl.warnings.join(" ") || "Blender isn't usable", 409);
  const s = await getSession(epDir, key);
  const draft = which === "proposal" ? s.proposal && s.proposal.draft : s.draft;
  if (!draft) throw bad(which === "proposal" ? "no proposal to check" : "nothing to check yet: draft the location first");
  const room = compileRoom(draft, { id: s.roomId || "check" });
  const setups = roomCheckSetups(draft);
  const objects = {}; // doors as drafted: what the check shows is what coverage will render
  const baseRel = path.join(await saveDir(epDir), "checks", key);
  await fs.mkdir(store.safeResolve(baseRel), { recursive: true });
  const version = nextVersion(await fs.readdir(store.safeResolve(baseRel)));
  const outRel = path.join(baseRel, version);
  const outAbs = store.safeResolve(outRel);
  await fs.mkdir(outAbs, { recursive: true });
  const job = { out: outAbs, room, poses: POSES, marks: [], objects, setups, res: 540, aspect: [16, 9], kinds: ["empty"] };
  await fs.writeFile(path.join(outAbs, "job.json"), JSON.stringify(job, null, 1));
  const sig = JSON.stringify(draft);
  return spawnJob(bl, outAbs, { version, total: setups.length, outRel, kind: "roomcheck" }, async (result) => {
    const views = result.setups.map((r) => ({
      id: r.id, name: (setups.find((x) => x.id === r.id) || {}).name || r.id,
      file: path.join(outRel, r.files.empty),
      sees: (r.frame || []).filter((f) => f.kind === "landmark").sort((a, b) => a.x - b.x).map((f) => f.name),
    }));
    await update(epDir, key, (ep, rooms) => {
      const x = rooms[key];
      if (x) x.checks = [...(x.checks || []), { version, dir: outRel, which, sig, at: new Date().toISOString(), views }].slice(-12);
    });
  });
}
