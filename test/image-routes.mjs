// Keyframe image models through any ONE connected service (Shawn, 2026-10-24:
// "multiple aggregators has to be a choice, not a requirement"). Routing by
// family, the Atlas and Sume image calls against fake servers, and a coverage
// keyframe through the job code with only Sume connected. No real calls, no spend.
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `\n      ${detail}`}`); };

const PNG = await fs.readFile(await (async () => {
  const p = path.join(os.tmpdir(), `rcs-img-${process.pid}.png`);
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=360x640", "-frames:v", "1", p]);
  return p;
})());
const seen = { atlas: [], sume: [], uploads: 0 };
let sumePlan = ["queued", "processing", "completed"], sumePolls = 0;
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const json = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const B = `http://127.0.0.1:${srv.address().port}`;
  if (req.url === "/out.png") { res.writeHead(200, { "content-type": "image/png", "content-length": PNG.length }); return res.end(PNG); }
  // Atlas
  if (req.url === "/api/v1/model/uploadMedia") { seen.uploads++; return json(200, { url: `https://files.atlas.test/u${seen.uploads}.png` }); }
  if (req.url === "/api/v1/model/generateImage") { seen.atlas.push(JSON.parse(raw.toString())); return json(200, { data: { id: `img_${seen.atlas.length}` } }); }
  if (req.url.startsWith("/api/v1/model/prediction/")) return json(200, { data: { status: "completed", outputs: [`${B}/out.png`] } });
  // Sume
  if (req.url === "/v1/files/generate-upload-url") { seen.uploads++; return json(201, { data: { upload_url: `${B}/put/${seen.uploads}`, public_url: `https://media.sume.test/${seen.uploads}.png` } }); }
  if (req.url.startsWith("/put/")) return json(200, {});
  if (req.url === "/v1/image-router/generate") { seen.sume.push({ body: JSON.parse(raw.toString()), idem: req.headers["idempotency-key"] }); sumePolls = 0; return json(202, { data: { job: { id: "job1" }, status_url: `${B}/v1/jobs/job1/status`, result_url: `${B}/v1/jobs/job1/result` } }); }
  if (req.url === "/v1/jobs/job1/status") return json(200, { data: { sume_status: sumePlan[Math.min(sumePolls++, sumePlan.length - 1)] } });
  if (req.url === "/v1/jobs/job1/result") return json(200, { data: { result: { artifacts: [{ url: `${B}/out.png`, type: "image" }] } } });
  json(404, { error: "no route" });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${srv.address().port}`;

const ROOT = await fs.mkdtemp(path.join(os.tmpdir(), "rcs-imgroute-"));
process.env.RCS_PROJECT_ROOT = ROOT;
process.env.RCS_SETTINGS_FILE = path.join(ROOT, "settings.json");
process.env.RCS_PRICES_FILE = path.join(ROOT, "prices.json");
process.env.RCS_ATLAS_BASE_URL = `${BASE}/api/v1`;
process.env.RCS_SUME_BASE_URL = BASE;
const store = await import("../server/store.js");
const jobs = await import("../server/jobs.js");
const rates = await import("../server/rates.js");
const coverage = await import("../server/coverage.js");
const { AtlasDriver } = await import("../server/drivers/atlas.js");
const { SumeDriver } = await import("../server/drivers/sume.js");
const { newEpisode, newShot } = await import("../shared/schema.js");
// env.js loads the app's .env on import: no real key may reach a test.
for (const k of ["FAL_KEY", "ATLAS_API_KEY", "SUME_API_KEY", "GEMINI_API_KEY", "COMFY_UI_API_KEY"]) delete process.env[k];
for (const d of Object.values(jobs.drivers)) if ("key" in d) d.key = "";

// ---- routing: any one service is enough ----
const only = (via) => (driver) => driver === via;
const fams = (via) => Object.fromEntries(rates.imageFamilies(only(via)).map((f) => [f.key, f]));
let f = fams("sume");
check("only Sume: GPT Image 2 usable via Sume; Seedream 5 Pro and Flux 3 greyed out with what they need", f["gpt-image-2|medium"].usable && f["gpt-image-2|medium"].pick === "sume:gpt-image-2@medium" && !f["seedream-5-pro|"].usable && f["seedream-5-pro|"].needs.includes("atlas") && !f["flux-3|"].usable && f["flux-3|"].needs.join() === "atlas", JSON.stringify(f));
f = fams("atlas");
check("only Atlas: all three usable, each via Atlas", ["gpt-image-2|medium", "seedream-5-pro|", "flux-3|"].every((k) => f[k].usable && f[k].pick.startsWith("atlas:")));
f = fams("fal");
check("only fal: GPT Image 2 and Seedream usable via fal; Flux 3 needs Atlas", f["gpt-image-2|medium"].pick === "fal:openai/gpt-image-2@medium" && f["seedream-5-pro|"].pick === "bytedance/seedream/v5/pro" && !f["flux-3|"].usable);
f = Object.fromEntries(rates.imageFamilies(() => false).map((x) => [x.key, x]));
check("nothing connected: nothing usable (the panel says what to connect)", Object.values(f).every((x) => !x.usable));
let r = rates.cheapestImageRoute("fal:openai/gpt-image-2@medium", only("sume"));
check("a pick on fal with only Sume connected goes through Sume", r.routed && r.modelId === "sume:gpt-image-2@medium");
r = rates.cheapestImageRoute("sume:gpt-image-2@medium", (d) => d === "sume" || d === "fal");
check("a connected pick stays when nothing connected is cheaper", !r.routed);
r = rates.cheapestImageRoute("fal:openai/gpt-image-2@medium", (d) => d === "sume" || d === "fal");
check("with two connected, the cheaper one wins", r.modelId === "sume:gpt-image-2@medium");
r = rates.cheapestImageRoute("atlas:black-forest-labs/flux-3", only("sume"));
check("a model no connected service sells keeps its pick (the submit then names the service)", !r.routed && r.modelId === "atlas:black-forest-labs/flux-3");
check("old image rows without a family are untouched", rates.cheapestImageRoute("gemini-3.1-flash-image-preview", () => true).modelId === "gemini-3.1-flash-image-preview");

// ---- Atlas image request ----
const refs = [];
for (let i = 0; i < 3; i++) { const p = path.join(ROOT, `ref${i}.png`); await fs.writeFile(p, PNG); refs.push(p); }
const atlas = new AtlasDriver({ key: "test", base: `${BASE}/api/v1`, pollMs: 1 });
await atlas.editImage({ prompt: "p", referenceImages: refs, outPath: path.join(ROOT, "a1.png"), modelId: "atlas:openai/gpt-image-2@medium", fmt: "9:16" });
let b = seen.atlas.at(-1);
check("Atlas GPT Image 2: edit model, quality medium, 1024x1536, references as `images`", b.model === "openai/gpt-image-2/edit" && b.quality === "medium" && b.size === "1024x1536" && b.images.length === 3, JSON.stringify(b));
await atlas.editImage({ prompt: "p", referenceImages: refs, outPath: path.join(ROOT, "a2.png"), modelId: "atlas:black-forest-labs/flux-3", fmt: "9:16" });
b = seen.atlas.at(-1);
check("Atlas Flux 3: references as `reference_images`, 9:16, 2k", b.model === "black-forest-labs/flux-3/edit" && b.reference_images.length === 3 && b.aspect_ratio === "9:16" && b.resolution === "2k", JSON.stringify(b));
await atlas.editImage({ prompt: "p", referenceImages: refs, outPath: path.join(ROOT, "a3.png"), modelId: "atlas:bytedance/seedream-v5.0-pro", fmt: "16:9" });
b = seen.atlas.at(-1);
check("Atlas Seedream 5 Pro: 2048*1152 for 16:9 (inside the $0.036 tier)", b.model === "bytedance/seedream-v5.0-pro/edit" && b.size === "2048*1152");
check("Atlas: the image is downloaded", (await fs.stat(path.join(ROOT, "a1.png"))).size === PNG.length);

// ---- Sume image request ----
const sume = new SumeDriver({ key: "test", base: BASE, pollMs: 1 });
await sume.editImage({ prompt: "p", referenceImages: refs, outPath: path.join(ROOT, "s1.png"), modelId: "sume:gpt-image-2@medium", fmt: "9:16" });
const sb = seen.sume.at(-1);
check("Sume GPT Image 2: model id, quality, 2K, aspect, image_urls, idempotency key", sb.body.model === "gpt-image-2" && sb.body.quality === "medium" && sb.body.resolution === "2K" && sb.body.aspect_ratio === "9:16" && sb.body.image_urls.length === 3 && !!sb.idem, JSON.stringify(sb));
check("Sume: polled to completed, result downloaded", (await fs.stat(path.join(ROOT, "s1.png"))).size === PNG.length);
sumePlan = ["queued", "failed"];
let thrown = null; try { await sume.editImage({ prompt: "p", referenceImages: refs, outPath: path.join(ROOT, "s2.png"), modelId: "sume:gpt-image-2@medium", fmt: "9:16" }); } catch (e) { thrown = e; }
check("Sume: a failed job says it was refunded and is not charged", thrown && thrown.noCharge === true && /refunded/.test(thrown.message));
sumePlan = ["queued", "processing", "completed"];

// ---- a coverage keyframe through the job code, only Sume connected ----
jobs.drivers.sume.key = "test"; jobs.drivers.sume.base = BASE; jobs.drivers.sume.config.pollMs = 1;
const EP = "S/E";
await fs.mkdir(path.join(ROOT, EP, "03_storyboard"), { recursive: true });
const ep = newEpisode({ name: "kf", dir: EP }); ep.fmt = "9:16";
ep.ledger = { budgetCapUSD: 10, confirmAboveUSD: 2, spentUSD: 0, entries: [] };
const s1 = Object.assign(newShot({ sceneNum: "1", shotCode: "f" }), { id: "NEW" });
s1.coverageFrom = { shotId: "SRC", setupId: "B", version: "v001", files: {} };
ep.shots = [s1];
await store.saveEpisode(EP, ep);
const imgs = [];
for (let i = 0; i < 4; i++) { const p = `${EP}/03_storyboard/in${i}.png`; await fs.writeFile(path.join(ROOT, p), PNG); imgs.push(p); }
const q = jobs.quoteCoverageKeyframe(EP, "fal:openai/gpt-image-2@medium");
check("quote: a fal pick is quoted via Sume at Sume's price", q.usable && q.route.modelId === "sume:gpt-image-2@medium" && Math.abs(q.estimate.usd - 0.053) < 1e-9, JSON.stringify(q));
const out = await jobs.generateCoverageKeyframe({ dir: EP, shotId: "NEW", modelId: "fal:openai/gpt-image-2@medium", images: imgs, prompt: "make it", setupId: "B" });
const after = await store.loadEpisode(EP);
const led = after.ledger.entries.at(-1);
check("generated via Sume (rerouted from fal), all 4 images sent", out.via === "sume" && out.routedFrom === "fal:openai/gpt-image-2@medium" && seen.sume.at(-1).body.image_urls.length === 4);
check("charged to the shot at the routed price, listed on the shot, storyboard untouched", led.shotId === "NEW" && led.model === "sume:gpt-image-2@medium" && led.chargedUSD === 0.05 && after.shots[0].coverageFrom.keyframes.length === 1 && /03_storyboard\/keyframe_NEW_B\.png$/.test(out.path) && !(after.shots[0].beats || []).some((x) => x.frame && x.frame.path === out.path), JSON.stringify(led));
jobs.drivers.sume.key = "";
thrown = null; try { await jobs.generateCoverageKeyframe({ dir: EP, shotId: "NEW", modelId: "sume:gpt-image-2@medium", images: imgs, prompt: "x", setupId: "B" }); } catch (e) { thrown = e; }
check("nothing connected: refused with what to connect, nothing charged", thrown && /not ready|connect/i.test(thrown.message) && (await store.loadEpisode(EP)).ledger.entries.length === 1, thrown && thrown.message);

srv.close();
await fs.rm(ROOT, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✓" : "✗"} image-routes: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
