// Coverage Generator step 3b: rearrange the coverage by conversation, against
// a FAKE Anthropic server (no network, no key, no cost). Checks what Claude is
// sent, that the call is charged to the shot, and how the answer becomes a
// proposal (validated, diffed, bad cameras ignored, untouched cameras follow).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const ROOT = await fs.mkdtemp(path.join(os.tmpdir(), "rcs-covchat-"));
process.env.RCS_PROJECT_ROOT = ROOT;
process.env.RCS_SETTINGS_FILE = path.join(ROOT, "settings.json");
process.env.ANTHROPIC_API_KEY = "test-key-not-real";
delete process.env.OPENROUTER_API_KEY;

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `  ${detail}`}`); };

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
      usage: { input_tokens: 6000, output_tokens: 1500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.RCS_ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;

const store = await import("../server/store.js");
const llm = await import("../server/llm.js");
const coverage = await import("../server/coverage.js");
const { applyClaudeCoverage, checkExpectations, renderSig, staleSetups } = await import("../shared/coverage.js");
const { newEpisode, newShot } = await import("../shared/schema.js");
const poses = coverage.POSES;

const room = {
  format: "rcs-room/1", id: "box", name: "Test room", size: { w: 5, d: 8, h: 2.45 },
  walls: { S: "the front wall (door)" }, landmarks: [{ name: "the door", object: "Door" }],
  objects: [{ name: "Table", b: [0.25, 1.15, 2, 3.9, 0, 0.78], label: "work table" }, { name: "Ceiling", b: [0, 5, 0, 8, 2.7, 2.75], ceiling: true }],
  presets: [{ id: "p", name: "Two", side: -1, marks: [
    { key: "serge", name: "Serge", x: 2.65, y: 2.75, pose: "UPDOG", face: 90, look: "jack" },
    { key: "jack", name: "Jack", x: 1.9, y: 3.3, pose: "CROUCH", face: { toward: "serge" }, look: "serge" },
  ] }],
};
const EP = "S/E1";
await fs.mkdir(path.join(ROOT, EP), { recursive: true });
const ep = newEpisode({ name: "chat", dir: EP });
const shot = Object.assign(newShot({ sceneNum: "1", shotCode: "e", label: "Jack crouches" }), { id: "SH" });
shot.coverage = { ...coverage.startFromRoom(room, "p"), renders: [] };
ep.shots = [shot];
ep.ledger = { budgetCapUSD: 50, spentUSD: 0, entries: [] };
await store.saveEpisode(EP, ep);
const cov = shot.coverage;
const asSent = (s) => ({ id: s.id, name: s.name, x: s.pos[0], y: s.pos[1], z: s.pos[2], aim_x: s.target[0], aim_y: s.target[1], aim_z: s.target[2], lens: s.lens });
const B = cov.setups.find((s) => s.id.startsWith("B_"));

// Claude moves Jack to the door and stands him up, makes B a 50 mm, adds a
// camera, and sends one bad camera (aimed at itself).
nextReply = () => ({
  reply: "Jack now stands by the door; B is tighter on a 50.",
  notes: ["The two-shot follows Jack."],
  side: -1,
  expect: [{ id: B.id, in_frame: ["jack", "serge"], foreground: ["serge"] }],
  marks: [
    { key: "serge", name: "Serge", x: 2.65, y: 2.75, pose: "UPDOG", face_toward: null, face_deg: 90, look: "jack" },
    { key: "jack", name: "Jack", x: 3.0, y: 0.6, pose: "STAND", face_toward: "serge", face_deg: null, look: "serge" },
  ],
  setups: [
    ...cov.setups.filter((s) => !s.id.startsWith("B_") && !s.id.startsWith("C_")).map(asSent),
    { ...asSent(B), lens: 50 },
    { ...asSent(cov.setups.find((s) => s.id.startsWith("C_"))), aim_x: cov.setups.find((s) => s.id.startsWith("C_")).pos[0], aim_y: cov.setups.find((s) => s.id.startsWith("C_")).pos[1] },
    { id: "F_door_wide", name: "Wide from the door", x: 3.0, y: 0.4, z: 1.6, aim_x: 2.5, aim_y: 4, aim_z: 1.0, lens: 24 },
  ],
});
const r = await llm.rearrangeCoverage(EP, { shotId: "SH", message: "Jack stands by the door. Push B in tighter.", room, poses, withRenders: false });
const sent = seen[seen.length - 1];
const brief = JSON.parse(sent.messages[0].content.at(-1).text);
check("system prompt is the coverage DP brief, cached", /director of photography/.test(sent.system[0].text) && sent.system[0].cache_control);
check("structured output with the pose keys as an enum", sent.output_config.format.schema.properties.marks.items.properties.pose.enum.includes("UPDOG"));
check("brief: room pieces (no ceiling), people, cameras, side, the message", brief.room.pieces.some((p) => p.name === "work table") && !brief.room.pieces.some((p) => p.name === "Ceiling") && brief.marks.length === 2 && brief.setups.length === 5 && brief.side === -1 && /door/.test(brief.creator_says));
check("brief: facing sent as face_toward / face_deg", brief.marks[1].face_toward === "serge" && brief.marks[0].face_deg === 90);
check("no images unless asked", sent.messages[0].content.length === 1);
check("schema asks for checkable expectations", sent.output_config.format.schema.required.includes("expect") && sent.output_config.format.schema.properties.expect.items.required.join() === "id,in_frame,foreground");
check("brief: each camera says whether its render is current, and what it measured", brief.setups.every((x) => "render_current" in x && "measured" in x) && Array.isArray(brief.check_of_your_last_answer));
const led = (await store.loadEpisode(EP)).ledger;
const entry = (led.entries || led.items || []).slice(-1)[0] || {};
check("charged to the ledger against the shot", entry.shotId === "SH" && /coverage chat 1e/.test(entry.task || entry.note || JSON.stringify(entry)), JSON.stringify(entry));

const p = applyClaudeCoverage(room, cov, r.data, poses);
check("Jack moved and standing", p.marks.find((m) => m.key === "jack").pose === "STAND" && p.marks.find((m) => m.key === "jack").y === 0.6);
check("colours kept for existing people", JSON.stringify(p.marks[0].color) === JSON.stringify(cov.marks[0].color));
const pB = p.setups.find((s) => s.id === B.id);
check("B: 50 mm, now placed by hand", pB.lens === 50 && pB.auto === false);
check("the new camera is added as the creator's own", p.setups.some((s) => s.kind === "custom" && s.name === "Wide from the door" && s.lens === 24));
const pC = p.setups.find((s) => s.id.startsWith("C_"));
check("a camera aimed at itself is ignored (kept, still following the proposal)", p.changes.some((c) => /ignored/.test(c)) && pC.auto !== false && Math.hypot(pC.target[0] - pC.pos[0], pC.target[1] - pC.pos[1]) > 0.2, JSON.stringify(pC));
const A0 = cov.setups.find((s) => s.id === "A_two_shot"), A1 = p.setups.find((s) => s.id === "A_two_shot");
check("a camera Claude left alone follows the moved people", A1.auto !== false && JSON.stringify(A1.pos) !== JSON.stringify(A0.pos));
check("the change list says what moved", p.changes.some((c) => /^Jack moved/.test(c)) && p.changes.some((c) => /crouch → stand/i.test(c)) && p.changes.some((c) => /35 → 50 mm/.test(c)) && p.changes.some((c) => /new camera/.test(c)), JSON.stringify(p.changes));

// The check against the renders (the real case of 2026-10-23: B pushed past Serge's shoulder).
const covR = { marks: cov.marks, objects: cov.objects, setups: cov.setups, renders: [{ version: "v016", setups: {
  [B.id]: { sig: renderSig(B, cov.marks, cov.objects), frame: [{ kind: "person", key: "jack", name: "Jack", x: 0.5, y: 0.55, face: true }] },
  A_two_shot: { sig: renderSig(cov.setups[0], cov.marks, cov.objects), frame: [{ kind: "person", key: "serge", name: "Serge", x: 0.3, y: 0.3, face: true }, { kind: "person", key: "jack", name: "Jack (shoulder, foreground)", x: 0.8, y: 0.2, face: false }] },
} }] };
const ck = checkExpectations(covR, [{ id: B.id, in_frame: ["jack", "serge"], foreground: ["serge"] }, { id: "A_two_shot", in_frame: ["serge"], foreground: ["jack"] }, { id: cov.setups.find((x) => x.id.startsWith("D_")).id, in_frame: ["serge"], foreground: [] }]);
check("check: Jack in B's frame holds", ck.some((c) => c.setupId === B.id && c.state === "ok" && /Jack in frame/.test(c.text)));
check("check: 'Serge in frame' on B is caught", ck.some((c) => c.setupId === B.id && c.state === "wrong" && /Serge would be in frame/.test(c.text)), JSON.stringify(ck));
check("check: 'Serge in the foreground' on B is caught", ck.some((c) => c.setupId === B.id && c.state === "wrong" && /foreground.*out of frame/.test(c.text)));
check("check: a shoulder without the face counts as foreground", ck.some((c) => c.setupId === "A_two_shot" && c.state === "ok" && /Jack in the foreground/.test(c.text)));
check("check: a camera without a current render is pending", ck.some((c) => c.setupId.startsWith("D_") && c.state === "pending"));
check("stale setups: everything without a current render", staleSetups(covR).length === 3 && !staleSetups(covR).includes(B.id), JSON.stringify(staleSetups(covR)));

// The next message carries the check.
await llm.keepResult(EP, "coverage", "SH", { turns: [], lastExpect: { expect: [{ id: B.id, in_frame: ["serge"], foreground: [] }] }, proposal: null });
await llm.rearrangeCoverage(EP, { shotId: "SH", message: "Fix B.", room, poses });
const brief2 = JSON.parse(seen[seen.length - 1].messages[0].content.at(-1).text);
check("next message: the check of the last answer goes to Claude", brief2.check_of_your_last_answer.length === 1 && /^PENDING: B/.test(brief2.check_of_your_last_answer[0]), JSON.stringify(brief2.check_of_your_last_answer));

// Undo keeps the paid conversation.
await llm.keepResult(EP, "coverage", "SH", { turns: [{ role: "creator", text: "hi" }], proposal: null });
await store.withEpisode(EP, (e) => { e.shots[0].coverage.side = 1; }, { history: true });
await llm.keepResult(EP, "coverage", "SH", { turns: [{ role: "creator", text: "hi" }, { role: "claude", text: "later" }], proposal: null });
await store.undoEpisode(EP);
const after = await store.loadEpisode(EP);
check("undo restores the side but keeps the later conversation", after.shots[0].coverage.side === -1 && after.claude.coverage.SH.turns.length === 2);

let threw = null; try { await llm.rearrangeCoverage(EP, { shotId: "SH", message: "  ", room, poses }); } catch (e) { threw = e; }
check("an empty message is refused before any call", threw && threw.status === 400 && seen.length === 2);

server.close();
await fs.rm(ROOT, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✓" : "✗"} coverage-chat: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
