// Claude in the studio (Shawn, 2026-10-09): two helpers that READ the
// episode and return suggestions — nothing here writes a shot, a prompt or a
// take. The browser shows the result and Shawn chooses what to keep.
//
//   draftPrompt  — a video prompt for one shot, written for the chosen video
//                  model from that model's guide (guides/<style>.md), the
//                  shot's fields and its approved start/end storyboards.
//   proposeShots — a provisional shot list for one scene from the script.
//
// Every call is paid (Anthropic API, billed per token). The cost comes back
// from the response's usage and goes into the episode ledger as its own
// "llm" entry, so it counts against the cap like any other spend.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import * as store from "./store.js";
import { thumbnail } from "./thumbs.js";
import { videoModel } from "./rates.js";
import { recordLlmCharge, ledgerState } from "./jobs.js";
import { resolveStartEndBeats, resolveVideoPrompt, usableHold } from "../shared/prompts.js";
import { parseScreenplay } from "../shared/screenplay.js";
import { SIZES, ANGLES, MOVES, LENSES } from "../shared/grammar.js";
import { newShot, newBeat, renumberScene } from "../shared/schema.js";
import { frameThirds, approvalState, checkExpectations } from "../shared/coverage.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Anthropic first-party prices, USD per million tokens (claude-api skill
// model table, cached 2026-10-06). Cache writes bill at 1.25x input, cache
// reads at the listed rate. Thinking is billed inside output_tokens.
export const LLM_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", inPerM: 4, outPerM: 20, cacheReadPerM: 0.2, fallbacks: true },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", inPerM: 2, outPerM: 10, cacheReadPerM: 0.2, fallbacks: true },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", inPerM: 0.1, outPerM: 0.5, cacheReadPerM: 0.01, fallbacks: false },
];
export const DEFAULT_LLM = "claude-opus-5-5";
const llmModel = (id) => LLM_MODELS.find((m) => m.id === id) || null;

export function usageUSD(modelId, usage = {}) {
  const m = llmModel(modelId) || LLM_MODELS[0];
  const inTok = usage.input_tokens || 0;
  const write = usage.cache_creation_input_tokens || 0;
  const read = usage.cache_read_input_tokens || 0;
  const out = usage.output_tokens || 0;
  return (inTok * m.inPerM + write * m.inPerM * 1.25 + read * m.cacheReadPerM + out * m.outPerM) / 1e6;
}

// Claude directly (Anthropic key) or through OpenRouter (OpenRouter key), same
// models and prompts. A direct key wins when both are set.
export function provider() {
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.OPENROUTER_API_KEY) return "openrouter";
  return null;
}
export function status() {
  const p = provider();
  return p
    ? { ready: true, provider: p }
    : { ready: false, reason: "Connect Claude in Setup → Connect services: an Anthropic key (ANTHROPIC_API_KEY) or an OpenRouter key (OPENROUTER_API_KEY)." };
}
// "claude-opus-5-5" -> "anthropic/claude-opus-5.5" (OpenRouter's naming).
export function openRouterId(id) { return `anthropic/${String(id).replace(/-(\d+)-(\d+)$/, "-$1.$2")}`; }

let client = null;
function getClient() {
  if (!status().ready) throw Object.assign(new Error(status().reason), { status: 400 });
  // RCS_ANTHROPIC_BASE_URL points tests at a local fake server.
  if (!client) client = new Anthropic({ baseURL: process.env.RCS_ANTHROPIC_BASE_URL || undefined });
  return client;
}
export function resetClientForTests() { client = null; }

// One structured call. The system prompt is cached (it is the same for every
// shot of a task), the volatile shot data goes in the user turn.
async function callClaude(modelId, { system, content, schema, effort }) {
  const m = llmModel(modelId);
  if (!m) throw Object.assign(new Error(`unknown Claude model ${modelId}`), { status: 400 });
  if (provider() === "openrouter") return callOpenRouter(m, { system, content, schema, effort });
  const params = {
    model: m.id,
    max_tokens: 16000,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content }],
    output_config: { effort, format: { type: "json_schema", schema } },
  };
  let res;
  try {
    // Opus/Sonnet 5.5: if a safety classifier declines, the API re-runs the
    // request on a fallback model inside the same call.
    res = m.fallbacks
      ? await getClient().beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await getClient().messages.create(params);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw Object.assign(new Error("Anthropic rejected the API key — check ANTHROPIC_API_KEY in .env."), { status: 400 });
    if (e instanceof Anthropic.RateLimitError) throw Object.assign(new Error("Anthropic rate limit — wait a minute and try again."), { status: 429 });
    if (e instanceof Anthropic.BadRequestError) throw Object.assign(new Error(`Anthropic refused the request: ${e.message}`), { status: 400 });
    if (e instanceof Anthropic.APIError) throw Object.assign(new Error(`Anthropic error ${e.status}: ${e.message}`), { status: 502 });
    throw e;
  }
  const usd = usageUSD(res.model || m.id, res.usage);
  if (res.stop_reason === "refusal") {
    const why = res.stop_details ? `${res.stop_details.category || "policy"}: ${res.stop_details.explanation || ""}` : "policy";
    throw Object.assign(new Error(`Claude declined this request (${why}).`), { status: 422, usd, usage: res.usage, model: res.model });
  }
  if (res.stop_reason === "max_tokens") throw Object.assign(new Error("Claude ran out of room before finishing — try again."), { status: 502, usd, usage: res.usage, model: res.model });
  const text = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  let data;
  try { data = JSON.parse(text); } catch { throw Object.assign(new Error("Claude's answer was not valid JSON."), { status: 502, usd, usage: res.usage, model: res.model }); }
  return { data, usd, usage: res.usage, model: res.model || m.id };
}

// The same structured call through OpenRouter's OpenAI-style chat API.
// Images go as data URLs; the JSON schema goes as response_format; the cost
// comes back in usage.cost (OpenRouter's own figure) when it's reported.
async function callOpenRouter(m, { system, content, schema, effort }) {
  const base = process.env.RCS_OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
  const parts = content.map((b) => (b.type === "image"
    ? { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } }
    : { type: "text", text: b.text }));
  const body = {
    model: openRouterId(m.id),
    max_tokens: 16000,
    messages: [{ role: "system", content: system }, { role: "user", content: parts }],
    response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema } },
    reasoning: { effort },
    usage: { include: true },
  };
  let res;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json", "x-title": "Red Clover Studio" },
      body: JSON.stringify(body),
    });
  } catch (e) { throw Object.assign(new Error(`OpenRouter unreachable: ${e.message}`), { status: 502 }); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (out.error && out.error.message) || `HTTP ${res.status}`;
    const status = res.status === 401 ? 400 : res.status === 402 ? 402 : res.status === 429 ? 429 : 502;
    const why = res.status === 401 ? "OpenRouter rejected the key — check it in Connect services." : res.status === 402 ? "OpenRouter says the account is out of credit." : `OpenRouter error: ${msg}`;
    throw Object.assign(new Error(why), { status });
  }
  const u = out.usage || {};
  const usage = { input_tokens: u.prompt_tokens || 0, output_tokens: u.completion_tokens || 0, cache_read_input_tokens: (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0 };
  const usd = Number.isFinite(u.cost) ? u.cost : usageUSD(m.id, usage);
  const choice = (out.choices || [])[0] || {};
  const msg = choice.message || {};
  if (msg.refusal) throw Object.assign(new Error(`Claude declined this request: ${msg.refusal}`), { status: 422, usd, usage, model: m.id });
  if (choice.finish_reason === "length") throw Object.assign(new Error("Claude ran out of room before finishing — try again."), { status: 502, usd, usage, model: m.id });
  let data;
  try { data = JSON.parse(msg.content || ""); } catch { throw Object.assign(new Error("Claude's answer was not valid JSON."), { status: 502, usd, usage, model: m.id }); }
  return { data, usd, usage, model: m.id, via: "openrouter" };
}

// Charge the ledger whether the call succeeded or failed after being billed.
// `shotId` (optional) ties the charge to a shot for the per-shot cost breakdown.
async function charged(dir, task, llm, fn, shotId = null) {
  const led = (await store.loadEpisode(dir)).ledger || {};
  const remaining = (led.budgetCapUSD ?? Infinity) - (led.spentUSD || 0);
  if (remaining < 0.5) throw Object.assign(new Error(`The episode cap leaves $${Math.max(0, remaining).toFixed(2)} — raise the cap to use Claude.`), { status: 400 });
  try {
    const r = await fn();
    await recordLlmCharge(dir, { task, model: r.model, usd: r.usd, usage: r.usage, shotId, driver: r.via || "anthropic" });
    return r;
  } catch (e) {
    if (e.usd) await recordLlmCharge(dir, { task: `${task} (failed)`, model: e.model || llm, usd: e.usd, usage: e.usage, shotId, driver: provider() || "anthropic" });
    throw e;
  }
}

async function imageBlock(rel) {
  const abs = store.safeResolve(rel);
  const jpg = await thumbnail(abs, 1024);
  if (!jpg) return null;
  return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await fs.readFile(jpg)).toString("base64") } };
}

async function guideFor(style) {
  const name = style || "generic";
  try { return await fs.readFile(path.join(REPO, "guides", `${name}.md`), "utf8"); }
  catch { return await fs.readFile(path.join(REPO, "guides", "generic.md"), "utf8"); }
}

const characterNotes = (ep, names) => (ep.assets || [])
  .filter((a) => a.type === "character" && !a.angle && (!names || names.some((n) => a.name.toLowerCase().includes(String(n).toLowerCase()) || String(n).toLowerCase().includes(a.name.split(" ")[0].toLowerCase()))))
  .map((a) => ({ name: a.name, looks: usableHold(a.identityHold) }));

// Paid output is kept on the episode (no undo snapshot, like the ledger) until
// it is used or discarded, so it shows in the app however the call was made.
export async function keepResult(dir, kind, key, result) {
  return store.withEpisode(dir, (ep) => {
    ep.claude = ep.claude || { drafts: {}, proposals: {} };
    ep.claude[kind] = ep.claude[kind] || {};
    if (result) ep.claude[kind][key] = result; else delete ep.claude[kind][key];
    return true;
  });
}

// ---------- draft a video prompt ----------

const PROMPT_SYSTEM = `You write video-generation prompts for Red Clover Studios, an AI microdrama studio. The creator (a screenwriter) gives you one shot: its fields, the approved storyboard frames the video model will receive, and the prompting guide for the video model that will render it.

Write the prompt that model should receive for this shot, following its guide exactly.

Rules:
- Serve the creator's intent. Every action, line and sound must come from the shot's fields, the storyboard frames or the creator's note. Never add story events, props, characters or dialogue that are not there.
- The video model sees only the frames, not names. Refer to people by what is visible and where they are in frame (e.g. "the red-haired woman in the foreground, seen from behind"), never by character name, except that you may keep a name inside the creator's own wording when nothing else identifies the person.
- Describe motion between the frames, not a static picture. Match direction, handedness and which way things move to what the frames show (doors, turns, entrances).
- Keep spoken lines exactly as written. Do not add lines.
- If the shot asks for something the model is likely to get wrong, or the frames contradict the fields, say so in notes instead of silently changing the shot.
- notes: short, plain sentences for the creator — what you changed from their current prompt and why, and any risks. Empty if nothing to say.`;

const PROMPT_SCHEMA = {
  type: "object",
  properties: {
    prompt: { type: "string" },
    notes: { type: "array", items: { type: "string" } },
  },
  required: ["prompt", "notes"],
  additionalProperties: false,
};

export async function draftPrompt(dir, { shotId, videoModelId, llm = DEFAULT_LLM, intent = "", seconds = null }) {
  const ep = await store.loadEpisode(dir);
  const shot = ep.shots.find((s) => s.id === shotId);
  if (!shot) throw Object.assign(new Error("shot not found"), { status: 404 });
  const vm = videoModel(videoModelId);
  if (!vm) throw Object.assign(new Error(`unknown video model ${videoModelId}`), { status: 400 });
  if (vm.inputMode === "reference") throw Object.assign(new Error("Reference mode builds its own prompt from the images — drafting is for start/end-frame models."), { status: 400 });

  const guide = await guideFor(vm.promptStyle);
  const { start, end } = resolveStartEndBeats(shot);
  const content = [];
  if (start && start.frame && start.frame.path) {
    const b = await imageBlock(start.frame.path);
    if (b) content.push({ type: "text", text: "START FRAME (the video's first frame):" }, b);
  }
  if (end && end.frame && end.frame.path && (vm.imageParams || []).length > 1) {
    const b = await imageBlock(end.frame.path);
    if (b) content.push({ type: "text", text: "END FRAME (the video's last frame):" }, b);
  }
  const scene = (ep.scenes || []).find((s) => String(s.number) === String(shot.sceneNum));
  const speaking = [];
  for (const b of shot.beats || []) {
    const d = b.dialogue;
    if (!d || !d.line || !d.line.trim()) continue;
    const a = (ep.assets || []).find((x) => x.id === d.charId);
    speaking.push({ speaker: a ? a.name : "unknown", delivery: d.delivery || "", line: d.line.trim() });
  }
  const brief = {
    video_model: vm.label,
    clip_seconds: seconds || (shot.remaster && shot.remaster.targetSeconds) || null,
    aspect: ep.fmt,
    episode_style: ep.style || "",
    scene_heading: scene ? scene.heading : `${shot.intext} ${shot.loc} - ${shot.time}`,
    shot_label: shot.label,
    subjects: shot.subjects,
    action: shot.action,
    storyboard_descriptions: (shot.beats || []).filter((b) => b.keyframe && b.desc).map((b) => b.desc),
    camera: { size: SIZES[shot.size] || shot.size, angle: ANGLES[shot.angle] || shot.angle, lens: LENSES[shot.lens] || shot.lens, move: MOVES[shot.move] || shot.move || "static" },
    dialogue: speaking,
    sound: shot.audio || (shot.beats || []).map((b) => b.audio).filter(Boolean).join("; "),
    music: shot.music || null,
    characters_in_frame_reference: characterNotes(ep, (shot.subjects || "").split(/,|&| and /).map((s) => s.trim()).filter(Boolean)),
    creators_current_prompt: resolveVideoPrompt(shot, ep, { style: vm.promptStyle || null }).text,
    creators_note: intent || "",
  };
  content.push({ type: "text", text: `SHOT:\n${JSON.stringify(brief, null, 2)}` });
  const system = `${PROMPT_SYSTEM}\n\nPROMPTING GUIDE FOR ${vm.label}:\n${guide}`;

  const r = await charged(dir, `prompt ${shot.sceneNum}${shot.shotCode}`, llm, () =>
    callClaude(llm, { system, content, schema: PROMPT_SCHEMA, effort: "medium" }), shot.id);
  const result = { prompt: r.data.prompt, notes: r.data.notes || [], usd: r.usd, model: r.model, videoModelId, at: new Date().toISOString() };
  await keepResult(dir, "drafts", shot.id, result);
  return { ...result, usage: r.usage, ledger: ledgerState(await store.loadEpisode(dir)) };
}

// ---------- propose a shot list for a scene ----------

const SHOTS_SYSTEM = `You are a first assistant director breaking a screenplay scene into shots for a vertical (9:16) AI-generated microdrama. Each shot will be generated as a separate 2-10 second clip by an image-to-video model from a storyboard frame, then cut together.

Rules:
- Cover only what the scene's text contains. Do not invent events, characters, props or dialogue. Every spoken line in the scene belongs to exactly one shot, word for word.
- One clear action per shot; a shot that needs a big change of angle or place is two shots. Keep the 180-degree line between characters in a dialogue exchange.
- Favour what AI video does well: one subject moving simply, a locked or gently moving camera. Flag in "risk" anything it tends to get wrong (hands on small objects, doors, fast crowds, text on screen).
- seconds: what the shot needs on screen, 2-10.
- size, angle and move must use the given codes.
- If the creator already has shots in this scene, propose the full list anyway and use "matches_existing" to name the existing shot label it replaces, or "" for a new one.
- notes: short plain sentences for the creator about choices you made or questions the script leaves open.
- PREVIOUS SCENE (when given) is context only, for continuity: weather, light, wardrobe, where people and props are, what just happened. Never shoot it, never move its dialogue into this scene, and don't ask about anything it already answers. If this scene's heading says CONTINUOUS, it picks up the instant the previous one ends. NEXT SCENE HEADING is only there so the last shot can hand off cleanly.`;

const SHOTS_SCHEMA = {
  type: "object",
  properties: {
    shots: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          size: { type: "string", enum: Object.keys(SIZES) },
          angle: { type: "string", enum: Object.keys(ANGLES) },
          move: { type: "string", enum: Object.keys(MOVES) },
          subjects: { type: "string" },
          action: { type: "string" },
          dialogue: {
            type: "array",
            items: {
              type: "object",
              properties: { character: { type: "string" }, line: { type: "string" }, delivery: { type: "string" } },
              required: ["character", "line", "delivery"],
              additionalProperties: false,
            },
          },
          sound: { type: "string" },
          seconds: { type: "number" },
          risk: { type: "string" },
          matches_existing: { type: "string" },
        },
        required: ["label", "size", "angle", "move", "subjects", "action", "dialogue", "sound", "seconds", "risk", "matches_existing"],
        additionalProperties: false,
      },
    },
    notes: { type: "array", items: { type: "string" } },
  },
  required: ["shots", "notes"],
  additionalProperties: false,
};

const norm = (h) => String(h || "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// The scene's own script text, matched by heading (the episode's scene numbers
// follow the cut after Organize; the script's include an untitled opening).
export async function sceneScript(ep, scene) {
  if (!ep.scriptPath) throw Object.assign(new Error("This episode has no script file linked (Development → Find scripts)."), { status: 400 });
  const text = await store.readScriptFile(ep.scriptPath);
  const parsed = parseScreenplay(text, ep.scriptPath);
  const same = parsed.scenes.filter((s) => norm(s.heading) === norm(scene.heading));
  if (same.length === 1) return same[0].text;
  const byNum = parsed.scenes.find((s) => String(s.number) === String(scene.scriptNumber || ""));
  if (byNum && (!same.length || same.includes(byNum))) return byNum.text;
  if (same.length) return same[0].text;
  throw Object.assign(new Error(`Couldn't find "${scene.heading}" in ${path.basename(ep.scriptPath)}.`), { status: 404 });
}

// The scene before this one, for continuity (2026-10-12 test: broken down on
// its own, scene 2 asked whether it was still raining when scene 1 said so).
// Its script text (trimmed), and its shots — or, when it has none yet, the
// shots Claude proposed for it (the batch breakdown runs scenes in order).
const PREV_SCRIPT_CHARS = 2500;
export async function previousSceneContext(ep, scene) {
  const order = [...(ep.scenes || [])].filter((s) => s.number !== "X").sort((a, b) => Number(a.number) - Number(b.number));
  const i = order.findIndex((s) => s.id === scene.id);
  const prev = i > 0 ? order[i - 1] : null;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1] : null;
  if (!prev) return { previous: null, nextHeading: next ? next.heading : "" };
  let script = "";
  try { script = await sceneScript(ep, prev); } catch { script = ""; }
  if (script.length > PREV_SCRIPT_CHARS) script = `…${script.slice(-PREV_SCRIPT_CHARS)}`; // its ending matters most
  const own = (ep.shots || []).filter((s) => String(s.sceneNum) === String(prev.number)).map((s) => s.label || s.action).filter(Boolean);
  const proposed = (((ep.claude || {}).proposals || {})[prev.id] || {}).shots || [];
  const shots = own.length ? own : proposed.map((x) => x.label || x.action).filter(Boolean);
  return { previous: { heading: prev.heading, script, shots, shotsSource: own.length ? "creator" : proposed.length ? "claude-proposal" : "none" }, nextHeading: next ? next.heading : "" };
}

export async function proposeShots(dir, { sceneNum, llm = DEFAULT_LLM, intent = "" }) {
  const ep = await store.loadEpisode(dir);
  const scene = (ep.scenes || []).find((s) => String(s.number) === String(sceneNum));
  if (!scene) throw Object.assign(new Error(`scene ${sceneNum} not found`), { status: 404 });
  const script = await sceneScript(ep, scene);
  const ctx = await previousSceneContext(ep, scene);
  const existing = ep.shots.filter((s) => String(s.sceneNum) === String(sceneNum)).map((s) => ({ code: `${s.sceneNum}${s.shotCode}`, label: s.label, action: s.action }));
  const brief = {
    scene_heading: scene.heading,
    episode_style: ep.style || "",
    characters: characterNotes(ep, null),
    existing_shots: existing,
    creators_note: intent || "",
  };
  const prevText = ctx.previous
    ? `PREVIOUS SCENE (context only — do not shoot it): ${ctx.previous.heading}\n${ctx.previous.script || "(script text not found)"}${ctx.previous.shots.length ? `\nIts shots${ctx.previous.shotsSource === "claude-proposal" ? " (proposed, not yet approved)" : ""}: ${ctx.previous.shots.join(" / ")}` : ""}\n\n`
    : "";
  const nextText = ctx.nextHeading ? `\n\nNEXT SCENE HEADING: ${ctx.nextHeading}` : "";
  const content = [{ type: "text", text: `${prevText}SCENE SCRIPT (break this one down):\n${script}\n\nCONTEXT:\n${JSON.stringify(brief, null, 2)}${nextText}` }];
  const r = await charged(dir, `shot list scene ${sceneNum}`, llm, () =>
    callClaude(llm, { system: SHOTS_SYSTEM, content, schema: SHOTS_SCHEMA, effort: "high" }));
  const result = { shots: r.data.shots || [], notes: r.data.notes || [], usd: r.usd, model: r.model, sceneNum: String(sceneNum), at: new Date().toISOString() };
  await keepResult(dir, "proposals", scene.id, result);
  return { ...result, usage: r.usage, ledger: ledgerState(await store.loadEpisode(dir)) };
}

// Add the proposals Shawn ticked, at the end of their scene (letters follow
// position). Each line attaches to a beat of the new shot, with its speaker
// matched to a character in the Identity Vault where one fits. Pure: the
// route runs it inside edit(), so Undo removes the added shots.
export function addProposedShots(ep, sceneNumIn, proposals) {
  const sceneNum = String(sceneNumIn);
  const scene = (ep.scenes || []).find((s) => String(s.number) === sceneNum) || {};
  const chars = (ep.assets || []).filter((a) => a.type === "character" && !a.angle);
  const who = (name) => {
    const n = String(name || "").toLowerCase().trim();
    return chars.find((a) => a.name.toLowerCase() === n)
      || chars.find((a) => a.name.toLowerCase().split(/\s+/).some((w) => w.length > 2 && n.split(/\s+/).includes(w))) || null;
  };
  const added = [];
  for (const p of proposals) {
    const shot = newShot({
      sceneId: scene.id || null, sceneNum, shotCode: "z",
      intext: scene.intext || "INT.", loc: scene.loc || "", time: scene.time || "DAY", location: scene.loc || "",
      label: p.label || "", size: SIZES[p.size] ? p.size : "MS", angle: ANGLES[p.angle] ? p.angle : "eye", move: MOVES[p.move] ? p.move : "static",
      subjects: p.subjects || "", action: p.action || "", audio: p.sound || "",
      notes: [p.risk ? `Risk (Claude): ${p.risk}` : "", p.seconds ? `Suggested length: ${p.seconds} s` : ""].filter(Boolean).join("\n"),
    });
    (p.dialogue || []).filter((d) => d && d.line).forEach((d, i) => {
      const a = who(d.character);
      const beat = i === 0 ? shot.beats[0] : newBeat({ role: "beat", keyframe: false, desc: `line: ${d.line.slice(0, 40)}` });
      beat.dialogue = { charId: a ? a.id : null, line: d.line, delivery: d.delivery || "neutral" };
      if (!a) shot.notes = `${shot.notes ? `${shot.notes}\n` : ""}Speaker "${d.character}" isn't in the Identity Vault yet.`;
      if (i > 0) shot.beats.push(beat);
    });
    let at = ep.shots.length;
    for (let i = ep.shots.length - 1; i >= 0; i--) if (String(ep.shots[i].sceneNum) === sceneNum) { at = i + 1; break; }
    ep.shots.splice(at, 0, shot);
    renumberScene(ep.shots, sceneNum);
    added.push(shot.id);
  }
  return added;
}

// ---------- vault: identity holds and asset prompts ----------
//
// Two drafts for a vault card, both returned for the creator to edit and save
// (nothing is written here):
//   kind "hold"   — the identity/continuity hold appended to every prompt the
//                   asset feeds, read from the card's image when it has one.
//   kind "prompt" — an image-generation prompt for a new reference image.
// Sources are the card itself, the series bible and the script passages that
// mention it. Never story facts from anywhere else.
const ASSET_SYSTEM = `You help a filmmaker keep characters, locations and props visually consistent across AI-generated shots.

Rules:
- Use only what the sources show or say: the attached image, the series bible excerpt, the script passages and the card's fields. Never invent backstory, names, wardrobe or features that aren't there. If the sources are thin, write less and say so in notes.
- Describe what a camera sees: face, build, hair, skin, age range, wardrobe silhouette and colours, distinctive marks; for places, architecture, materials, palette, light sources, period; for props, shape, material, colour, wear, scale.
- Plain, concrete words. No camera directions in a hold. No character names inside a hold except the subject's own.
- notes: short sentences for the creator — anything ambiguous, any conflict between the image and the text, anything you left out on purpose.`;

const HOLD_GUIDE = {
  character: `Write an IDENTITY HOLD: 1–3 sentences that start "Keep this exact character:" and list the fixed visual traits that must never drift (face and bone structure, eyes, hair, build, signature wardrobe items with colours). Present tense, no story.`,
  location: `Write a CONTINUITY HOLD: 1–3 sentences that start "Keep this exact location:" and list what must stay the same between shots (architecture, materials, layout landmarks, palette, practical light sources, period details). No people.`,
  prop: `Write a CONTINUITY HOLD: 1–2 sentences that start "Keep this exact prop:" and list shape, material, colour, wear and scale.`,
};
const PROMPT_GUIDE = {
  character: `Write an IMAGE PROMPT for a clean character reference image: the full figure or a head-and-shoulders portrait as the creator's note asks (default: full figure, front view), neutral seamless backdrop, even soft light, no props unless they are part of the costume, no text. Describe the character concretely from the sources.`,
  location: `Write an IMAGE PROMPT for a clean location plate: a wide establishing view of the empty location, no people, natural light for the time of day the sources give, no text. Describe the place concretely from the sources.`,
  prop: `Write an IMAGE PROMPT for a clean prop reference: the object alone, centred on a neutral backdrop, soft even light, no hands, no text.`,
};
const ASSET_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" }, notes: { type: "array", items: { type: "string" } } },
  required: ["text", "notes"],
  additionalProperties: false,
};

// Script paragraphs that mention the asset by name, first name or alias.
async function scriptMentions(ep, asset, cap = 5000) {
  if (!ep.scriptPath) return "";
  let text = "";
  try { text = await store.readScriptFile(ep.scriptPath); } catch { return ""; }
  const names = [asset.name, asset.name.split(/\s+/)[0], ...(asset.aliases || [])]
    .map((n) => String(n || "").trim()).filter((n) => n.length > 2);
  if (!names.length) return "";
  const rx = new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
  const out = [];
  let len = 0;
  for (const para of text.split(/\n\s*\n/)) {
    if (!rx.test(para)) continue;
    const t = para.trim();
    if (len + t.length > cap) break;
    out.push(t); len += t.length;
  }
  return out.join("\n\n");
}

export async function draftAsset(dir, { assetId, kind = "hold", intent = "", llm = DEFAULT_LLM }) {
  if (!["hold", "prompt"].includes(kind)) throw Object.assign(new Error("kind must be hold or prompt"), { status: 400 });
  const ep = await store.loadEpisode(dir);
  const asset = (ep.assets || []).find((a) => a.id === assetId);
  if (!asset) throw Object.assign(new Error("asset not found"), { status: 404 });
  const group = (ep.assets || []).filter((a) => a.type === asset.type && a.name.trim().toLowerCase() === asset.name.trim().toLowerCase());
  const type = HOLD_GUIDE[asset.type] ? asset.type : "prop";

  const content = [];
  const withImage = group.find((a) => a.path);
  if (withImage) {
    const b = await imageBlock(withImage.path);
    if (b) content.push({ type: "text", text: `REFERENCE IMAGE of ${asset.name}${withImage.angle ? ` (${withImage.angle})` : ""}:` }, b);
  }
  let bible = null;
  try { bible = await store.readBible(path.dirname(ep.dir)); } catch { bible = null; }
  const brief = {
    task: kind === "hold" ? HOLD_GUIDE[type] : PROMPT_GUIDE[type],
    asset: { type: asset.type, name: asset.name, aliases: asset.aliases || [], angles: group.map((a) => a.angle).filter(Boolean), current_hold: usableHold(asset.identityHold) || "" },
    episode_style: ep.style || "",
    creator_note: intent || "",
    series_bible_excerpt: bible ? bible.slice(0, 8000) : "",
    script_mentions: await scriptMentions(ep, asset),
  };
  content.push({ type: "text", text: JSON.stringify(brief, null, 2) });

  const r = await charged(dir, `asset ${kind} ${asset.name}`, llm, () =>
    callClaude(llm, { system: ASSET_SYSTEM, content, schema: ASSET_SCHEMA, effort: "low" }));
  // Kept on the episode like shot drafts, so a paid draft shows in every
  // browser until it is saved, used or discarded.
  await keepResult(dir, "assets", `${kind}:${assetId}`, { kind, assetId, text: r.data.text, notes: r.data.notes || [], usd: r.usd, model: r.model, at: new Date().toISOString() });
  return { kind, assetId, text: r.data.text, notes: r.data.notes || [], usd: r.usd, model: r.model, usedImage: !!withImage, usedBible: !!bible, ledger: ledgerState(await store.loadEpisode(dir)) };
}

// ---------- Coverage Generator step 3b: rearrange the coverage by conversation ----------
// The creator types what they want ("push B in tighter, Jack stands by the
// door"); Claude answers with the whole desired state, which the app validates
// and shows as a PROPOSAL on the plan. Nothing changes until it's accepted.
const COVERAGE_SYSTEM = `You are a director of photography and first AD blocking coverage for one shot in a real room, for an AI-film storyboard. The creator talks to you; you rearrange the people and the cameras.

Coordinates: metres. x runs west → east, y runs from the room's front wall (y = 0) to its back wall, z is height above the floor. The room's named walls, furniture footprints and landmarks are given; never invent furniture or move it.

People ("marks"): key, name, x, y (the hips' mark on the floor), pose (one of the given pose keys), facing (face_toward = another person's key, or face_deg: 0 = east/+x, 90 = north/+y, counter-clockwise; set the other one to null), look (the key of the person their eyes go to, or null for straight ahead). Keep every existing key; add a person only when asked (a new short key and their name).

Cameras ("setups"): id, name, x, y, z (camera position), aim_x, aim_y, aim_z (the point it looks at, usually a face: heads are about 1.65 m up standing, 1.2 m sitting or crouched, 0.7 m prone with chest up), lens in mm (18–100). Return EVERY camera. A camera you were not asked to change must come back with exactly the same numbers. Keep existing ids; a new camera gets a new id like "F_wide_door".

Rules:
- Change only what the creator asks for, plus what it forces (if a person moves, cameras that frame them may need to follow; say so).
- Keep all cameras on one side of the 180° line through the first two people's heads unless the creator asks to cross it (side: 1 or -1 as given; flip it only when asked).
- Keep cameras inside the room (or, when the room has an outside area, inside the room or that outside ground), at least 0.25 m from walls, never inside furniture at their height, and at least 0.3 m from any head.
- A tighter shot: move closer or use a longer lens; say which you chose. Over-the-shoulder: behind and beside the near person's head, aimed at the far face.
- reply: 1–4 plain sentences on what you changed and why. notes: anything you couldn't do, doubts, or a question back.
- expect: for every camera you added or changed, who must be visible in its frame (in_frame, person keys) and who is in the near foreground (foreground, person keys; e.g. the shoulder in an over-the-shoulder). The app renders your cameras in Blender and checks these against what the frame really shows, so only claim what your numbers produce.
- Each camera comes with what its latest render MEASURED (render_current says whether that render still matches the camera). check_of_your_last_answer lists where your previous expectations held or failed; when one failed, fix it first and say so.`;

const COVERAGE_SCHEMA = (poseKeys) => ({
  type: "object",
  properties: {
    reply: { type: "string" },
    notes: { type: "array", items: { type: "string" } },
    side: { type: "integer", enum: [-1, 1] },
    expect: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, in_frame: { type: "array", items: { type: "string" } }, foreground: { type: "array", items: { type: "string" } },
    }, required: ["id", "in_frame", "foreground"], additionalProperties: false } },
    marks: { type: "array", items: { type: "object", properties: {
      key: { type: "string" }, name: { type: "string" }, x: { type: "number" }, y: { type: "number" },
      pose: { type: "string", enum: poseKeys }, face_toward: { type: ["string", "null"] }, face_deg: { type: ["number", "null"] }, look: { type: ["string", "null"] },
    }, required: ["key", "name", "x", "y", "pose", "face_toward", "face_deg", "look"], additionalProperties: false } },
    setups: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, name: { type: "string" }, x: { type: "number" }, y: { type: "number" }, z: { type: "number" },
      aim_x: { type: "number" }, aim_y: { type: "number" }, aim_z: { type: "number" }, lens: { type: "number" },
    }, required: ["id", "name", "x", "y", "z", "aim_x", "aim_y", "aim_z", "lens"], additionalProperties: false } },
  },
  required: ["reply", "notes", "side", "expect", "marks", "setups"],
  additionalProperties: false,
});

export async function rearrangeCoverage(dir, { shotId, message, room, poses, withRenders = false, llm = DEFAULT_LLM }) {
  const text = String(message || "").trim();
  if (!text) throw Object.assign(new Error("type what you want changed"), { status: 400 });
  const ep = await store.loadEpisode(dir);
  const shot = (ep.shots || []).find((s) => s.id === shotId);
  const cov = shot && shot.coverage;
  if (!cov || !cov.roomId) throw Object.assign(new Error("this shot has no coverage set up"), { status: 404 });
  const ovr = cov.objects || {};
  const pieces = (room.objects || []).filter((o) => (o.b || o.c) && !o.ceiling && o.plan !== false && !(ovr[o.name] && ovr[o.name].hidden)).map((o) => {
    if (o.b) { const [x0, x1, y0, y1, z0, z1] = o.b; return { name: o.label || o.name, kind: o.wall ? "wall" : "furniture", x: [x0, x1], y: [y0, y1], height: [z0, z1] }; }
    const [x, y, z0, z1, r] = o.c; return { name: o.label || o.name, kind: "furniture", centre: [x, y], radius: r, height: [z0, z1] };
  });
  const latest = {};
  for (const r of cov.renders || []) for (const [id, s] of Object.entries(r.setups || {})) latest[id] = { version: r.version, line: s.line, layout: s.files && s.files.layout, frame: s.frame || [] };
  const chat = ((ep.claude || {}).coverage || {})[shotId] || { turns: [] };
  const brief = {
    shot: { code: `${shot.sceneNum}${shot.shotCode}`, label: shot.label || "", action: shot.action || "", format: ep.fmt || "9:16" },
    room: { name: room.name, kind: room.kind || "interior", size: room.size, ...(room.kind === "exterior" ? { sun: room.sun, far_landmarks: room.far, beyond_the_lot: room.horizon, compass: "+y is north, +x east; headings are compass bearings" } : {}), outside_area: room.bounds || null, walls: room.walls || {}, pieces, landmarks: (room.landmarks || []).map((l) => l.name), state_overrides: ovr },
    poses: Object.fromEntries(Object.entries(poses).filter(([k]) => !k.startsWith("_")).map(([k, p]) => [k, { label: p.label, head_height: p.joints.head[2] }])),
    side: cov.side || 1,
    marks: (cov.marks || []).map((m) => ({ key: m.key, name: m.name, x: m.x, y: m.y, pose: m.pose, face_toward: m.face && typeof m.face === "object" ? m.face.toward : null, face_deg: m.face && typeof m.face === "object" ? null : m.face, look: m.look || null })),
    setups: (cov.setups || []).map((s) => {
      const L = latest[s.id];
      const t = L ? frameThirds(L.frame) : null;
      return {
        id: s.id, name: s.name, kind: s.kind, x: s.pos[0], y: s.pos[1], z: s.pos[2], aim_x: s.target[0], aim_y: s.target[1], aim_z: s.target[2], lens: s.lens, placed_by_hand: s.auto === false,
        last_render: L ? L.line : null,
        render_current: approvalState(cov, s).current,
        measured: L ? { frame_left: t.left, centre: t.centre, frame_right: t.right, people: L.frame.filter((f) => f.kind === "person").map((f) => ({ key: f.key, name: f.name, face_visible: f.face !== false, x: f.x, y: f.y })) } : null,
      };
    }),
    check_of_your_last_answer: chat.lastExpect ? checkExpectations(cov, chat.lastExpect.expect).map((c) => `${c.state.toUpperCase()}: ${c.text}`) : [],
    conversation_so_far: chat.turns.slice(-8),
    creator_says: text,
  };
  const content = [];
  if (withRenders) {
    for (const s of cov.setups || []) {
      const l = latest[s.id] && latest[s.id].layout;
      const b = l ? await imageBlock(l) : null;
      if (b) content.push({ type: "text", text: `Latest render of camera ${s.id} (${s.name}):` }, b);
    }
  }
  content.push({ type: "text", text: JSON.stringify(brief, null, 2) });
  const poseKeys = Object.keys(poses).filter((k) => !k.startsWith("_"));
  const r = await charged(dir, `coverage chat ${shot.sceneNum}${shot.shotCode}`, llm, () =>
    callClaude(llm, { system: COVERAGE_SYSTEM, content, schema: COVERAGE_SCHEMA(poseKeys), effort: "medium" }), shotId);
  return { data: r.data, usd: r.usd, model: r.model, turns: chat.turns, lastExpect: chat.lastExpect || null };
}

// ---------- Location builder (step L1): draft a room from a floor plan + photos ----------
// Claude reads the floor plan (sketch or photo, overhead) and the location's
// reference images and writes a room DRAFT (shared/rooms.js): size, the four
// walls, doors and windows in a wall, furniture as boxes and cylinders, a
// layout note and what it had to guess. The app cleans it and shows it as a
// PROPOSAL on the plan; the creator corrects it there. The same brief is the
// free route's prompt (copied into the creator's own chat).
export const ROOM_SYSTEM = `You are a production designer and previz artist. From a floor plan and reference photos of one location, you write a simple 3D blockout of it as JSON, at true real-world scale, for camera planning (Blender renders it as grey boxes). The look comes later from the photos; what matters is size, position and orientation.

Coordinates: metres. The room is a rectangle w (west → east, x) by d (front/south wall → back/north wall, y), ceiling h. x = 0 is the inside face of the west wall, y = 0 the inside face of the front (south) wall, z = 0 the floor. Choose which side of the plan is "front" (south, the bottom of the plan) and say so in scaleBasis; by default the bottom of the floor plan is the front wall.

walls: a short recognisable name for each wall, with what's on it: S (front), N (back), W, E — e.g. "the window wall (two sash windows)".
openings: doors, windows and plain openings IN a wall. wall = S, N, W or E. from/to = where it starts and ends along that wall, in metres: along x for S and N walls, along y for W and E walls. height (doors usually 2.0 m), sill (windows only; usually 0.8–1.0 m; 0 for doors). Doors (windows and openings fill these too; they're ignored): hinge = the end of the doorway the hinges are on (W or E for an S/N wall; S or N for a W/E wall): on a plan it is the jamb the drawn leaf stays attached to and the centre of its swing arc, not where the leaf's free edge points, swing = in (into this room) or out, open = 0 shut … 90 wide open as in the photos. label = how a crew would name it ("the front door", "the kitchen window").
pieces: furniture and fixtures as axis-aligned boxes (x, y = the centre of the footprint; w along x, d along y; rot = degrees the piece is turned counter-clockwise about its centre, 0 when square to the walls, e.g. 45 for a bed set diagonally; z0 = bottom above the floor, usually 0; h = height) or cylinders (shape cylinder, w = diameter). Real sizes: a door ~0.9 × 2.0 m, a double bed 1.4–1.6 × 2.0 m and ~0.5 m high, a dining table 0.75 m high, a chair seat 0.45 m (box height ~0.9 with the back), a sofa ~0.9 m deep and 0.8 m high, a kitchen counter 0.9 m high and 0.6 m deep, a wardrobe ~2 m high. Things on a wall (shelves, a TV, a mirror) get z0 and a thin d or w. Leave out small clutter; keep what a camera would use to tell where it is. label each piece the way you'd name it on set ("the dining table", "Serge's bed"). landmark = true for the 4–10 big, recognisable things that tell you which way a camera faces (beds, a fireplace, a counter, a big window wall piece).
materials (floor, wall, each piece): pick the nearest from the list.
lighting: interior (lamps), day (sun through the windows), night, overcast, dawn or dusk.
ceiling: false only for a space with no ceiling in shot.
outside: metres of walkable ground beyond each wall's OUTER face (S, N, W, E), so a character can start OUTSIDE a door and a camera can stand there. Give 3–6 m for every wall that has a door or window to the outdoors (an alley, a yard, a street, a deck) and 0 for walls that join other rooms or nothing. Never leave a door opening onto nothing. ground = the material of that outside ground (stone, asphalt, grass, sand…). Say what is outside in the wall names ("the alley door wall").

Scale: if known_size is given in the brief, use exactly that room size and put everything where the plan shows it RELATIVE to the walls (fractions of the room), keeping furniture at its real size. Floor plans made by image generators place things well but are often NOT drawn to scale (a room can come out too square or too wide, beds too long): the photos show true proportions, so when plan and photos disagree on proportions, trust known_size, then the photos, and keep the plan's layout. Otherwise get scale from a dimension written on the plan, else from a door (0.8–0.9 m wide) or a bed, and say which in scaleBasis. Never invent a room that contradicts the plan; where the plan and photos disagree, follow the plan and say so in notes. Put every guess in assumptions (e.g. "ceiling height not shown; assumed 2.5 m"). layoutNote: 2–4 plain sentences on where everything is and which way it faces.

EXTERIORS (streets, harbours, ship decks, rooftops, squares, fields): set kind = "exterior"; for an indoor room set kind = "interior" and give elevation 0, beyond = the ground material on every side, far = [], sun = {az: 0, el: 45}. Plans and maps are NORTH-UP unless a north arrow or the photos say otherwise (say which in scaleBasis); +y is north, +x east, so S is the bottom of the plan. An exterior is a walkable LOT: size.w (west → east) × size.d (south → north) in real metres (5–400 each; get scale from a labelled dimension, a car at ~4.5 m, a person at 1.7 m, a standard street ~12 m kerb to kerb, a ship's length), size.h = the highest camera that makes sense (usually 30). No walls, ceiling, openings or outside strip: openings = [], ceiling = false, outside all 0. walls = what lies beyond each edge ("the harbour mouth", "the old town"). floor = the lot's ground (concrete, asphalt, wood for a deck, stone). elevation = metres the lot sits above the ground/water around it (a ship deck 6–15, a rooftop = its height). beyond = the ground material out to the horizon past each edge (water, asphalt, grass, sand, concrete…). pieces = buildings, hulls, cranes, cars, containers, bollards, rails as boxes/cylinders, at real size and height (a 5-storey building ~16 m); they may stand outside the lot (terraces along a street). Put the 4–10 pieces a camera will use to tell direction in landmark = true. far = the 0–8 distant landmarks (a lighthouse, a skyline, a mountain, a bridge): bearing = compass degrees from the lot's centre (0 = north, 90 = east), dist = metres to it (30–20000), w = its width as seen, h = its height, material. lighting: day, dawn, dusk, night or overcast; sun = { az: compass degrees the sun is in (0 north, 90 east), el: degrees above the horizon } — read it from shadows and light in the photos (a low el for dawn/dusk).

When the creator asks for a change to an existing draft, return the WHOLE draft with only that change (plus what it forces), keep every id, and say what you changed in reply. reply: 1–3 plain sentences. notes: doubts, conflicts, questions back.`;

export const ROOM_SCHEMA = (materials) => ({
  type: "object",
  properties: {
    reply: { type: "string" }, notes: { type: "array", items: { type: "string" } },
    name: { type: "string" },
    size: { type: "object", properties: { w: { type: "number" }, d: { type: "number" }, h: { type: "number" } }, required: ["w", "d", "h"], additionalProperties: false },
    walls: { type: "object", properties: { S: { type: "string" }, N: { type: "string" }, W: { type: "string" }, E: { type: "string" } }, required: ["S", "N", "W", "E"], additionalProperties: false },
    floor: { type: "string", enum: materials }, wall: { type: "string", enum: materials },
    outside: { type: "object", properties: { S: { type: "number" }, N: { type: "number" }, W: { type: "number" }, E: { type: "number" } }, required: ["S", "N", "W", "E"], additionalProperties: false },
    ground: { type: "string", enum: materials },
    ceiling: { type: "boolean" }, lighting: { type: "string", enum: ["interior", "day", "night", "overcast", "dawn", "dusk"] },
    kind: { type: "string", enum: ["interior", "exterior"] }, elevation: { type: "number" },
    beyond: { type: "object", properties: { S: { type: "string", enum: materials }, N: { type: "string", enum: materials }, W: { type: "string", enum: materials }, E: { type: "string", enum: materials } }, required: ["S", "N", "W", "E"], additionalProperties: false },
    sun: { type: "object", properties: { az: { type: "number" }, el: { type: "number" } }, required: ["az", "el"], additionalProperties: false },
    far: { type: "array", items: { type: "object", properties: { id: { type: "string" }, label: { type: "string" }, bearing: { type: "number" }, dist: { type: "number" }, w: { type: "number" }, h: { type: "number" }, material: { type: "string", enum: materials } }, required: ["id", "label", "bearing", "dist", "w", "h", "material"], additionalProperties: false } },
    openings: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, kind: { type: "string", enum: ["door", "window", "opening"] }, wall: { type: "string", enum: ["S", "N", "W", "E"] },
      from: { type: "number" }, to: { type: "number" }, height: { type: "number" }, sill: { type: "number" },
      hinge: { type: "string", enum: ["W", "E", "S", "N"] }, swing: { type: "string", enum: ["in", "out"] }, open: { type: "number" }, label: { type: "string" },
    }, required: ["id", "kind", "wall", "from", "to", "height", "sill", "hinge", "swing", "open", "label"], additionalProperties: false } },
    pieces: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, label: { type: "string" }, shape: { type: "string", enum: ["box", "cylinder"] },
      x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, d: { type: "number" }, rot: { type: "number" }, z0: { type: "number" }, h: { type: "number" },
      material: { type: "string", enum: materials }, landmark: { type: "boolean" },
    }, required: ["id", "label", "shape", "x", "y", "w", "d", "rot", "z0", "h", "material", "landmark"], additionalProperties: false } },
    layoutNote: { type: "string" }, scaleBasis: { type: "string" }, assumptions: { type: "array", items: { type: "string" } },
  },
  required: ["reply", "notes", "name", "kind", "size", "walls", "outside", "ground", "floor", "wall", "ceiling", "lighting", "elevation", "beyond", "sun", "far", "openings", "pieces", "layoutNote", "scaleBasis", "assumptions"],
  additionalProperties: false,
});

// What Claude is given: the images (floor plan first), the location card's
// continuity hold, the creator's note, the current draft and the conversation.
export async function roomBrief(dir, session, message = "") {
  const ep = await store.loadEpisode(dir);
  const byId = new Map((ep.assets || []).map((a) => [a.id, a]));
  const images = [];
  if (session.sources.plan) images.push({ role: "floor plan", path: session.sources.plan, name: "the floor plan" });
  for (const id of session.sources.images || []) {
    const a = byId.get(id);
    if (a && a.path) images.push({ role: "reference photo", path: a.path, name: `${a.name}${a.angle ? ` (${a.angle})` : ""}` });
  }
  const card = session.assetId ? byId.get(session.assetId) : null;
  const brief = {
    location: card ? { name: card.name, continuity_hold: usableHold(card.identityHold) || "" } : null,
    images: images.map((im, i) => `Image ${i + 1}: ${im.role} — ${im.name}`),
    known_size: session.sources.size || null,
    creator_note: session.sources.note || "",
    current_draft: session.draft || null,
    conversation_so_far: (session.turns || []).slice(-8),
    creator_says: message || (session.draft ? "" : "Draft the location from the floor plan and the photos."),
  };
  return { images, brief };
}

export async function draftRoom(dir, { session, message = "", materials, llm = DEFAULT_LLM }) {
  const { images, brief } = await roomBrief(dir, session, message);
  if (!images.length && !session.draft && !String(session.sources.note || "").trim())
    throw Object.assign(new Error("add a floor plan, a reference image or a note first"), { status: 400 });
  if (session.draft && !String(message || "").trim()) throw Object.assign(new Error("type what you want changed"), { status: 400 });
  const content = [];
  for (const [i, im] of images.entries()) {
    const b = await imageBlock(im.path);
    if (b) content.push({ type: "text", text: `Image ${i + 1} (${im.role}): ${im.name}` }, b);
  }
  content.push({ type: "text", text: JSON.stringify(brief, null, 2) });
  const card = session.assetId ? ((await store.loadEpisode(dir)).assets || []).find((a) => a.id === session.assetId) : null;
  const r = await charged(dir, `location draft ${card ? card.name : (session.draft && session.draft.name) || "new"}`, llm, () =>
    callClaude(llm, { system: ROOM_SYSTEM, content, schema: ROOM_SCHEMA(materials), effort: "medium" }));
  return { data: r.data, usd: r.usd, model: r.model, images: images.length };
}
