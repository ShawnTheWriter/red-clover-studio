// Coverage Generator — server half: find Blender, list rooms, run renders.
//
// Blender runs headless (`--background --factory-startup`), one render job at
// a time, with server/blender/coverage.py and a job file. Every run writes a
// NEW version folder, never over an old one:
//   <episode>/03_storyboard/coverage/<shot id>/v001/
//     job.json  coverage.json  coverage.blend  <setup>_layout|_empty|_wide.png
// The shot id (not its code) names the folder: shot letters are derived from
// position and change when shots move.
//
// Rooms are data (format rcs-room/1): <Series>/_RedClover/rooms/*.room.json,
// or <episode>/02_assets/rooms/ for an episode without a series. A room pack
// from the marketplace will be the same file.
//
// Renders are local and free: no ledger entry. They're recorded on the shot
// without an undo snapshot (like the job queue), so ⌘Z never forgets files
// that exist on disk.

import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as store from "./store.js";
import { readSettings, writeSettings } from "./settings.js";
import { sanitizeDraft, compileRoom } from "../shared/rooms.js";
import { proposeSetups, cameraLine, anchored, renderSig, nextVersion, seedMarks, sanitizeMarks, keyframeHandoff, openSide } from "../shared/coverage.js";
import { usableHold } from "../shared/prompts.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "blender", "coverage.py");
export const POSES = JSON.parse(fsSync.readFileSync(path.join(HERE, "..", "shared", "poses.json"), "utf8"));
const TESTED = "4.5";

const run = (cmd, args, timeout = 30000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ err, out: String(stdout || ""), errOut: String(stderr || "") }));
});

// ---------------------------------------------------------------- Blender
function candidates() {
  const s = readSettings();
  const c = [process.env.RCS_BLENDER, s.blenderPath].filter(Boolean);
  if (process.platform === "darwin") {
    c.push("/Applications/Blender.app/Contents/MacOS/Blender", path.join(os.homedir(), "Applications/Blender.app/Contents/MacOS/Blender"));
  } else if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    try {
      for (const d of fsSync.readdirSync(path.join(pf, "Blender Foundation")).sort().reverse()) c.push(path.join(pf, "Blender Foundation", d, "blender.exe"));
    } catch { /* not installed there */ }
  } else {
    c.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender");
  }
  return [...new Set(c)];
}

let BLENDER = null;
export async function blenderInfo({ refresh = false } = {}) {
  if (BLENDER && !refresh) return BLENDER;
  const tried = [];
  for (const bin of candidates()) {
    if (!fsSync.existsSync(bin)) { tried.push(bin); continue; }
    const v = await run(bin, ["--background", "--factory-startup", "--version"]);
    const m = /Blender\s+(\d+)\.(\d+)(?:\.(\d+))?/.exec(v.out);
    if (!m) { tried.push(`${bin} (did not report a version)`); continue; }
    const version = `${m[1]}.${m[2]}${m[3] ? `.${m[3]}` : ""}`;
    const warnings = [];
    let binArch = null, hostArch = process.arch;
    if (process.platform === "darwin") {
      const l = await run("lipo", ["-archs", bin]); binArch = l.out.trim() || null;
      const s = await run("sysctl", ["-n", "hw.optional.arm64"]); hostArch = s.out.trim() === "1" ? "arm64" : "x86_64";
      if (hostArch === "arm64" && binArch === "x86_64") warnings.push("This is the Intel build of Blender running under Rosetta on Apple Silicon: it works, but the Apple Silicon build renders faster.");
      if (hostArch === "x86_64" && binArch === "arm64") warnings.push("This Blender is built for Apple Silicon and can't run on this Intel Mac. Install the Intel (x64) build.");
    }
    const major = Number(m[1]), minor = Number(m[2]);
    if (major < 4 || (major === 4 && minor < 2)) warnings.push(`Blender ${version} is older than 4.2. Coverage is tested on ${TESTED} LTS.`);
    if (major >= 5) warnings.push(`Blender ${version} hasn't been tested with Coverage yet (tested on ${TESTED} LTS).`);
    BLENDER = { ok: !(hostArch === "x86_64" && binArch === "arm64"), path: bin, version, binArch, hostArch, warnings };
    return BLENDER;
  }
  BLENDER = { ok: false, path: null, tried, warnings: [], error: "Blender wasn't found. Install Blender 4.5 LTS from blender.org, or set its path here." };
  return BLENDER;
}

export async function setBlenderPath(p) {
  writeSettings({ blenderPath: p || null });
  return blenderInfo({ refresh: true });
}

// ---------------------------------------------------------------- rooms
export async function roomDirs(epDir) {
  const dirs = [];
  const sd = await store.seriesDirOf(epDir);
  if (sd) dirs.push(path.join(sd, "_RedClover", "rooms"));
  dirs.push(path.join(epDir, "02_assets", "rooms"));
  return dirs;
}

export async function listRooms(epDir) {
  const out = [];
  for (const rel of await roomDirs(epDir)) {
    let names = [];
    try { names = await fs.readdir(store.safeResolve(rel)); } catch { continue; }
    for (const n of names.filter((x) => x.endsWith(".room.json")).sort()) {
      try {
        const room = JSON.parse(await fs.readFile(store.safeResolve(rel, n), "utf8"));
        if (room.format !== "rcs-room/1" || !room.id) continue;
        // A room saved before locations had OUTSIDE ground: compiled again with it (3 m beyond each door wall),
        // so coverage can place people outside at once. The file itself changes only when the location is saved.
        const upgraded = room.draft && room.draft.outside === undefined ? { ...compileRoom(sanitizeDraft(room.draft).draft, { id: room.id, prev: room }), upgraded: true } : room;
        if (!out.some((r) => r.id === room.id)) out.push({ ...upgraded, file: path.join(rel, n) });
      } catch { /* a broken file is skipped, not fatal */ }
    }
  }
  return out;
}

export async function getRoom(epDir, roomId) {
  const room = (await listRooms(epDir)).find((r) => r.id === roomId);
  if (!room) throw Object.assign(new Error(`room "${roomId}" not found (rooms live in <Series>/_RedClover/rooms/)`), { status: 404 });
  return room;
}

// ---------------------------------------------------------------- the shot's coverage state
// shot.coverage = { roomId, presetId, side, marks, objects, setups, renders: [...] }
// presetId: a room preset's id, "__shot" (seed from the shot's blocking or its
// character cards: `seed` = { chars, blocking }), or "__empty".
export function startFromRoom(room, presetId, seed = null) {
  if (presetId === "__shot" || presetId === "__empty") {
    const marks = presetId === "__shot" && seed ? sanitizeMarks(room, seedMarks(room, seed.chars || [], seed.blocking), POSES) : [];
    const side = openSide(room, marks, POSES, {}, 1);
    return { roomId: room.id, presetId, side, sideAuto: true, marks, objects: {}, setups: proposeSetups(room, marks, POSES, { side }) };
  }
  const pr = (room.presets || []).find((p) => p.id === presetId) || (room.presets || [])[0] || null;
  const marks = pr ? sanitizeMarks(room, JSON.parse(JSON.stringify(pr.marks || [])), POSES) : [];
  const side = pr && pr.side ? pr.side : 1;
  return { roomId: room.id, presetId: pr ? pr.id : null, side, marks, objects: pr ? { ...(pr.objects || {}) } : {}, setups: proposeSetups(room, marks, POSES, { side, objects: pr ? pr.objects : {} }) };
}

// ---------------------------------------------------------------- render jobs
const JOBS = new Map();
let BUSY = null;

export function jobStatus(id) {
  const j = JOBS.get(id);
  if (!j) throw Object.assign(new Error("no such coverage job (the server may have restarted)"), { status: 404 });
  return { id: j.id, state: j.state, done: j.done, total: j.total, log: j.log.slice(-6), error: j.error, version: j.version, shotId: j.shotId, kind: j.kind };
}

export async function startRender(epDir, shotId, { only = null, final = false } = {}) {
  if (BUSY) throw Object.assign(new Error("Blender is already rendering coverage. Wait for it to finish."), { status: 409 });
  const bl = await blenderInfo();
  if (!bl.ok) throw Object.assign(new Error(bl.error || bl.warnings.join(" ") || "Blender isn't usable"), { status: 409 });
  const ep = await store.loadEpisode(epDir);
  const shot = (ep.shots || []).find((s) => s.id === shotId);
  if (!shot || !shot.coverage) throw Object.assign(new Error("this shot has no coverage set up"), { status: 404 });
  const cov = shot.coverage;
  const room = await getRoom(epDir, cov.roomId);
  const setups = (cov.setups || []).filter((s) => !only || only.includes(s.id));
  if (!setups.length) throw Object.assign(new Error("no setups to render"), { status: 400 });

  const baseRel = path.join(epDir, "03_storyboard", "coverage", shotId);
  await fs.mkdir(store.safeResolve(baseRel), { recursive: true });
  const version = nextVersion(await fs.readdir(store.safeResolve(baseRel)));
  const outRel = path.join(baseRel, version);
  const outAbs = store.safeResolve(outRel);
  await fs.mkdir(outAbs, { recursive: true });
  const [aw, ah] = String(ep.fmt || "9:16").split(":").map(Number);
  const job = {
    out: outAbs, room, poses: POSES, marks: cov.marks || [], objects: cov.objects || {}, setups, roomHash: cov.roomHash || null,
    res: final ? 1080 : 540, aspect: [aw || 9, ah || 16], kinds: ["layout", "empty", "wide"],
  };
  await fs.writeFile(path.join(outAbs, "job.json"), JSON.stringify(job, null, 1));

  return spawnJob(bl, outAbs, { version, shotId, total: setups.length * 3, outRel },
    async (result) => { await recordRender(epDir, shotId, { version, outRel, room, job, result, final }); });
}

// One Blender run of coverage.py on a job file already written to outAbs.
// `onDone(result)` gets coverage.json; the job's state follows it. Also used
// by the location builder's room check (server/rooms.js).
export function spawnJob(bl, outAbs, { version, shotId = null, total, outRel, kind = "coverage" }, onDone) {
  if (BUSY) throw Object.assign(new Error("Blender is already rendering. Wait for it to finish."), { status: 409 });
  const id = `cov_${Date.now().toString(36)}`;
  const j = { id, state: "running", done: 0, total, log: [], error: null, version, shotId, outRel, kind };
  JOBS.set(id, j); BUSY = id;
  const child = spawn(bl.path, ["--background", "--factory-startup", "--python", SCRIPT, "--", "--job", path.join(outAbs, "job.json")]);
  let tail = "";
  const onOut = (buf) => {
    tail = (tail + buf.toString()).slice(-4000);
    for (const line of buf.toString().split("\n")) {
      const m = /^COV RENDERED (\S+) (\S+)/.exec(line);
      if (m) { j.done += 1; j.log.push(`${m[1]} · ${m[2]}`); }
    }
  };
  child.stdout.on("data", onOut);
  child.stderr.on("data", (b) => { tail = (tail + b.toString()).slice(-4000); });
  child.on("close", async (code) => {
    try {
      if (code !== 0) throw new Error(`Blender exited with code ${code}: ${tail.split("\n").filter((l) => /Error|Traceback|line \d+/.test(l)).slice(-4).join(" | ") || tail.slice(-400)}`);
      const result = JSON.parse(await fs.readFile(path.join(outAbs, "coverage.json"), "utf8"));
      await onDone(result);
      j.state = "done";
    } catch (e) {
      j.state = "error"; j.error = e.message;
    } finally {
      BUSY = null;
    }
  });
  return jobStatus(id);
}

async function recordRender(epDir, shotId, { version, outRel, room, job, result, final }) {
  const setups = {};
  for (const r of result.setups) {
    const s = job.setups.find((x) => x.id === r.id);
    if (!s) continue;
    setups[r.id] = {
      files: Object.fromEntries(Object.entries(r.files).map(([k, f]) => [k, path.join(outRel, f)])),
      frame: r.frame, wide: r.wide || null,
      line: cameraLine(room, s, r.frame, job.aspect).text,
      wideLine: r.wide ? cameraLine(room, { ...s, pos: r.wide.pos, target: r.wide.target, lens: r.wide.lens }, r.wide.frame, job.aspect).text : null,
      anchored: anchored(r.frame), wideAnchored: r.wide ? anchored(r.wide.frame) : null,
      sig: renderSig(s, job.marks, job.objects, job.roomHash),
    };
  }
  const rec = { version, dir: outRel, at: new Date().toISOString(), res: result.resolution, final: !!final, blender: result.blender, setups };
  await store.withEpisode(epDir, (ep) => {
    const shot = ep.shots.find((s) => s.id === shotId);
    if (!shot || !shot.coverage) return;
    shot.coverage.renders = [...(shot.coverage.renders || []), rec];
  });
  return rec;
}

// ---------------------------------------------------------------- step 4: ChatGPT hand-off package
// For a shot made from coverage: the room map, the layout, the canon frame
// (the source shot's approved storyboard), the location still(s) and the
// character cards of the people in frame, plus the prompt. `chars` picks which
// character cards ride along (default: those whose name matches a person in
// frame). The panel shows exactly what the export writes.
const words = (t) => String(t || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
export async function handoff(epDir, shotId, { chars = null } = {}) {
  const ep = await store.loadEpisode(epDir);
  const shot = (ep.shots || []).find((s) => s.id === shotId);
  if (!shot || !shot.coverageFrom) throw Object.assign(new Error("this shot wasn't made from coverage"), { status: 400 });
  const cf = shot.coverageFrom;
  const src = (ep.shots || []).find((s) => s.id === cf.shotId);
  const rend = src && src.coverage && (src.coverage.renders || []).find((r) => r.version === cf.version);
  const rec = rend && rend.setups[cf.setupId];
  if (!rec) throw Object.assign(new Error(`the render ${cf.version} of the source shot is no longer recorded`), { status: 404 });
  let marks = (src.coverage.marks || []);
  let job = null;
  try { job = JSON.parse(await fs.readFile(store.safeResolve(rend.dir, "job.json"), "utf8")); marks = job.marks || marks; } catch { /* the job file is optional */ }
  // The room, its state and the camera as RENDERED (from the job), else as now.
  let room = job && job.room;
  if (!room) { try { room = await getRoom(epDir, src.coverage.roomId); } catch { room = null; } }
  const objects = (job && job.objects) || src.coverage.objects || {};
  const setup = ((job && job.setups) || []).find((x) => x.id === cf.setupId) || (src.coverage.setups || []).find((x) => x.id === cf.setupId) || null;
  const assets = new Map((ep.assets || []).map((a) => [a.id, a]));
  const refs = (shot.refs || []).map((id) => assets.get(id)).filter((a) => a && a.path);
  const inFrame = (rec.frame || []).filter((f) => f.kind === "person").map((f) => (marks.find((m) => m.key === f.key) || {}).name).filter(Boolean);
  const matches = (a) => inFrame.some((n) => words(a.name).some((w) => words(n).includes(w)) || assets.get(marks.find((m) => m.name === n)?.key)?.id === a.id);
  const canon = (src.beats || []).filter((b) => b.keyframe && b.frame && b.frame.approved && b.frame.path);
  const images = [
    { role: "room_map", path: rec.files.wide, name: "room map" },
    { role: "layout", path: rec.files.layout, name: "layout" },
    ...(canon.length ? [{ role: "canon", path: canon[0].frame.path, name: `canon frame (${src.sceneNum}${src.shotCode})` }] : []),
    ...refs.filter((a) => a.type === "location").slice(0, 1).map((a) => ({ role: "location", path: a.path, name: a.name, assetId: a.id })),
  ];
  const charCards = refs.filter((a) => a.type === "character");
  const picked = chars ? charCards.filter((a) => chars.includes(a.id)) : charCards.filter(matches);
  images.push(...picked.map((a) => ({ role: "character", path: a.path, name: a.name, assetId: a.id })));
  // A file that isn't on disk is left out (the numbering in the prompt follows) and named.
  const missing = [];
  for (let i = images.length - 1; i >= 0; i--) {
    try { await fs.access(store.safeResolve(images[i].path)); } catch { missing.unshift(`${images[i].name} (${images[i].path})`); images.splice(i, 1); }
  }
  if (!images.some((i) => i.role === "layout")) throw Object.assign(new Error("the layout render is missing from disk; re-render the setup in the source shot's coverage"), { status: 404 });
  const holds = picked.map((a) => usableHold(a.identityHold)).filter(Boolean);
  const loc = images.find((i) => i.role === "location");
  const locationHold = loc && loc.assetId ? usableHold((assets.get(loc.assetId) || {}).identityHold) : "";
  const prompt = keyframeHandoff({ shot, rec, marks, poses: POSES, fmt: ep.fmt, style: ep.style, holds, images, room, objects, setup, locationHold });
  const folder = path.join(epDir, "04_video_prompts", "keyframe_handoff", `${shotId}_${cf.setupId}`);
  return { images, prompt, folder, characters: charCards.map((a) => ({ id: a.id, name: a.name, path: a.path, on: picked.includes(a) })), canonMissing: !canon.length, missing };
}

export async function exportHandoff(epDir, shotId, opts = {}) {
  const h = await handoff(epDir, shotId, opts);
  const abs = store.safeResolve(h.folder);
  await fs.mkdir(abs, { recursive: true });
  const files = [];
  for (const [i, im] of h.images.entries()) {
    const ext = path.extname(im.path) || ".png";
    const name = `${i + 1}_${im.role}${im.role === "character" || im.role === "location" ? `_${String(im.name).replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)}` : ""}${ext}`;
    await fs.copyFile(store.safeResolve(im.path), path.join(abs, name));
    files.push(path.join(h.folder, name));
  }
  await fs.writeFile(path.join(abs, "prompt.txt"), `${h.prompt}\n`);
  return { ...h, files, promptFile: path.join(h.folder, "prompt.txt") };
}

// ---------------------------------------------------------------- step 4 part 2: storyboard pages
// The browser composes the pages (canvas, the app's bundled fonts) and sends
// each PNG; the server only allocates a NEW version folder, writes the files
// and records the run on the shot (no undo snapshot, like renders).
const pagesBase = (epDir, shotId) => path.join(epDir, "03_storyboard", "pages", shotId);
export async function pagesStart(epDir, shotId) {
  const ep = await store.loadEpisode(epDir);
  if (!(ep.shots || []).some((s) => s.id === shotId && s.coverage)) throw Object.assign(new Error("this shot has no coverage set up"), { status: 404 });
  const base = pagesBase(epDir, shotId);
  await fs.mkdir(store.safeResolve(base), { recursive: true });
  const version = nextVersion(await fs.readdir(store.safeResolve(base)));
  await fs.mkdir(store.safeResolve(base, version), { recursive: true });
  return { version, dir: path.join(base, version) };
}
const checkVersion = (v) => { if (!/^v\d{3}$/.test(String(v))) throw Object.assign(new Error("bad pages version"), { status: 400 }); };
export async function pagesSavePage(epDir, shotId, version, n, buffer) {
  checkVersion(version);
  const k = Number(n);
  if (!Number.isInteger(k) || k < 1 || k > 99) throw Object.assign(new Error("bad page number"), { status: 400 });
  if (!buffer || buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) throw Object.assign(new Error("a page must be a PNG"), { status: 400 });
  const rel = path.join(pagesBase(epDir, shotId), version, `page_${String(k).padStart(2, "0")}.png`);
  await fs.writeFile(store.safeResolve(rel), buffer);
  return { path: rel };
}
export async function pagesFinish(epDir, shotId, { version, prompt, panels }) {
  checkVersion(version);
  const dir = path.join(pagesBase(epDir, shotId), version);
  const files = (await fs.readdir(store.safeResolve(dir))).filter((f) => /^page_\d+\.png$/.test(f)).sort();
  if (!files.length) throw Object.assign(new Error("no pages were saved"), { status: 400 });
  await fs.writeFile(store.safeResolve(dir, "prompt.txt"), `${String(prompt || "")}\n`);
  await fs.writeFile(store.safeResolve(dir, "pages.json"), JSON.stringify({ version, panels: panels || [], pages: files }, null, 1));
  const rec = { version, dir, at: new Date().toISOString(), pages: files.map((f) => path.join(dir, f)), panels: panels || [], promptFile: path.join(dir, "prompt.txt") };
  await store.withEpisode(epDir, (ep) => {
    const shot = ep.shots.find((s) => s.id === shotId);
    if (shot && shot.coverage) shot.coverage.pages = [...(shot.coverage.pages || []), rec];
  });
  return rec;
}
