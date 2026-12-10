import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { run } from "../src/cli.js";
import { apiRequest, apiStream } from "../src/lib/http.js";
import { downloadAsset, followRun } from "../src/lib/studio.js";
import { parseSSE } from "../src/lib/sse.js";
import { installMockFetch, sse, streamOf } from "../test-support/mock-fetch.js";
import { captureConsole } from "../test-support/capture-console.js";

// RFC-0016 §12: `sdm studio`, against the mocked /api/v1/ai-studio routes of Appendix A.

const API_KEY = "sdm_live_test0000000000000000000000000000000000";
const AUTH_ARGS = ["--api-key", API_KEY, "--url", "http://localhost:3400"];
// Never read a real ~/.sdm.json or a real SDM_WORKSPACE_ID from the machine running the suite.
const ENV = {
  SDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".sdm.json"),
  SMDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".smdm.json"),
};
const S = "/api/v1/ai-studio";
const RUN = "sr_abc123";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const runView = (over = {}) => ({
  id: RUN, agent_id: "freeform_video", tier: "animatic", status: "running", stage: "script", progress: 0.1,
  credits: { held: 120, spent: 0, next_step: null }, error: null, awaiting: null, final: null, outputs: null,
  events: [{ seq: 3, type: "progress", step: "script", ts: 1, data: {} }], inputs: { idea: "x" }, ...over,
});
const GATE = {
  gate: "keyframes",
  decisions: [
    { action: "approve", priced: false },
    { action: "approve", tier: "premium", priced: true, credits: 300 },
    { action: "redo", priced: false },
  ],
};
const QUOTE = { credits: 80, hold_credits: 120, spend_readiness: { status: "allowed", ready: true, reason: null } };

/** A handler from `"METHOD /path"` keys; an unexpected call answers 599 so the test sees it. */
const routes = (map) => (call) => {
  const r = map[`${call.method} ${call.pathname}`];
  if (!r) return { status: 599, body: { error: `unexpected ${call.method} ${call.pathname}` } };
  return typeof r === "function" ? r(call) : r;
};

async function studio(args, handler, { env = ENV } = {}) {
  const mock = installMockFetch(handler);
  const cap = captureConsole();
  try {
    const code = await run(["studio", ...args, ...AUTH_ARGS], { env });
    return { code, calls: mock.calls, logs: cap.logs, errors: cap.errors, out: cap.logs.join("\n"), err: cap.errors.join("\n") };
  } finally {
    mock.restore();
    cap.restore();
  }
}

// Same pattern as commands.test.js: a TTY stdin that answers `answer`.
async function withTTYAnswer(answer, fn) {
  const input = new PassThrough();
  input.isTTY = true;
  setImmediate(() => input.end(answer));
  const original = process.stdin;
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "stdin", { value: original, configurable: true });
  }
}

const paths = (calls) => calls.map((c) => `${c.method} ${c.pathname}`);

/* ---------------------------------------------------------------- headers */

test("studio: every request sends X-SDM-Client: cli with the Bearer key, and no x-workspace-id unless asked", async () => {
  const r = await studio(["agents"], routes({ [`GET ${S}/agents`]: { status: 200, body: { groups: [] } } }));
  assert.equal(r.code, 0);
  const h = r.calls[0].headers;
  assert.equal(h["X-SDM-Client"], "cli");
  assert.equal(h.Authorization, `Bearer ${API_KEY}`);
  assert.equal("x-workspace-id" in h, false);
});

test("--workspace sends x-workspace-id; SDM_WORKSPACE_ID does too; the flag wins over the env", async () => {
  const handler = routes({ [`GET ${S}/spend-limits`]: { status: 200, body: { daily_cap: 500, remaining: 400, held: 20 } } });
  let r = await studio(["limits", "--workspace", "ws_flag"], handler);
  assert.equal(r.calls[0].headers["x-workspace-id"], "ws_flag");
  r = await studio(["limits"], handler, { env: { ...ENV, SDM_WORKSPACE_ID: "ws_env" } });
  assert.equal(r.calls[0].headers["x-workspace-id"], "ws_env");
  r = await studio(["limits", "--workspace", "ws_flag"], handler, { env: { ...ENV, SDM_WORKSPACE_ID: "ws_env" } });
  assert.equal(r.calls[0].headers["x-workspace-id"], "ws_flag");
  assert.match(r.out, /daily_cap: 500/);
});

test("--workspace without a value is a usage error (exit 2), no API call", async () => {
  const r = await studio(["limits", "--workspace"], () => ({ status: 200, body: {} }));
  assert.equal(r.code, 2);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /--workspace requires a value/);
});

test("apiRequest: per-request headers are sent, but never replace Authorization or X-SDM-Client", async () => {
  const mock = installMockFetch(() => ({ status: 200, body: {} }));
  try {
    await apiRequest("POST", "/api/v1/x", {
      auth: { apiKey: API_KEY, baseUrl: "http://localhost:3400", workspaceId: "ws_1" },
      body: {},
      headers: { "Idempotency-Key": "k1", Authorization: "Bearer other", "X-SDM-Client": "mcp" },
    });
    const h = mock.calls[0].headers;
    assert.equal(h["Idempotency-Key"], "k1");
    assert.equal(h.Authorization, `Bearer ${API_KEY}`);
    assert.equal(h["X-SDM-Client"], "cli");
    assert.equal(h["x-workspace-id"], "ws_1");
  } finally {
    mock.restore();
  }
});

/* ---------------------------------------------------------------- flags and reads */

test("estimate: --inputs-file and repeatable --input (JSON when it parses, else text; --input wins) and --tier; holds nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const file = join(dir, "brief.json");
    writeFileSync(file, JSON.stringify({ idea: "from file", duration_s: 15, style: "noir" }));
    const r = await studio(
      ["estimate", "freeform_video", "--inputs-file", file, "--input", "idea=a launch teaser", "--input", "duration_s=30",
        "--input", "captions=true", "--input", 'tags=["a","b"]', "--tier", "standard"],
      routes({ [`POST ${S}/agents/freeform_video/estimate`]: { status: 200, body: QUOTE } }),
    );
    assert.equal(r.code, 0);
    assert.deepEqual(paths(r.calls), [`POST ${S}/agents/freeform_video/estimate`]);
    assert.deepEqual(r.calls[0].body, {
      tier: "standard",
      inputs: { idea: "a launch teaser", duration_s: 30, style: "noir", captions: true, tags: ["a", "b"] },
    });
    assert.match(r.out, /Expected: 80 credits\s+Maximum \(hold\): 120 credits/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("estimate: the tier defaults to animatic", async () => {
  const r = await studio(["estimate", "story_video", "--input", "story=hi"], routes({ [`POST ${S}/agents/story_video/estimate`]: { status: 200, body: QUOTE } }));
  assert.deepEqual(r.calls[0].body, { tier: "animatic", inputs: { story: "hi" } });
});

test("malformed brief flags are usage errors (exit 2) with no API call", async () => {
  const cases = [
    ["run", "a", "--input", "novalue"],
    ["run", "a", "--target", "instagram"],
    ["run", "a", "--brand", "acme"],
    ["run", "a", "--inputs-file", join(tmpdir(), "sdm-no-such-file.json")],
    ["run", "a", "--max-credits", "lots"],
    ["run", "a", "--tier"],
    ["estimate", "a", "--target", "instagram:9:16"], // targets and brand belong to run
    ["agents", "--not-a-real-flag"],
  ];
  for (const args of cases) {
    const r = await studio(args, () => ({ status: 200, body: QUOTE }));
    assert.equal(r.code, 2, `${args.join(" ")} should exit 2`);
    assert.equal(r.calls.length, 0, `${args.join(" ")} must not call the API`);
  }
});

test("agents: lists agents across use-case groups with tiers and price range", async () => {
  const r = await studio(["agents"], routes({
    [`GET ${S}/agents`]: { status: 200, body: { groups: [{ useCase: "video", agents: [{ id: "freeform_video", name: "Freeform", use_case: "video", status: "ga", tiers: ["animatic", "standard"], price_range: { min: 40, max: 400, unit: "run" } }] }] } },
  }));
  assert.equal(r.code, 0);
  assert.match(r.out, /freeform_video\s+Freeform\s+video\s+ga\s+animatic,standard\s+40-400 credits\/run/);
});

test("agent <id>: shows the input fields from input_schema", async () => {
  const r = await studio(["agent", "freeform_video"], routes({
    [`GET ${S}/agents/freeform_video`]: { status: 200, body: { id: "freeform_video", name: "Freeform", version: "1.2", status: "ga", tiers: ["animatic"], gates: ["keyframes"], input_schema: { required: ["idea"], properties: { idea: { type: "string", description: "What the video is about" }, duration_s: { type: "integer" } } } } },
  }));
  assert.equal(r.code, 0);
  assert.match(r.out, /idea\s+string\s+yes\s+What the video is about/);
  assert.match(r.out, /duration_s\s+integer/);
});

/* ---------------------------------------------------------------- spend confirmation */

const runRoutes = (extra = {}) => routes({
  [`POST ${S}/agents/freeform_video/estimate`]: { status: 200, body: QUOTE },
  [`POST ${S}/runs`]: { status: 201, body: runView({ status: "queued" }) },
  ...extra,
});

test("run: without a terminal and without --yes + --max-credits it refuses after the quote (exit 2); nothing is bought", async () => {
  for (const extra of [[], ["--yes"], ["--max-credits", "500"]]) {
    const r = await studio(["run", "freeform_video", "--input", "idea=x", ...extra], runRoutes());
    assert.equal(r.code, 2, `with ${extra.join(" ") || "no flags"}`);
    assert.deepEqual(paths(r.calls), [`POST ${S}/agents/freeform_video/estimate`]);
    assert.match(r.out, /expected 80 credits, at most 120 credits/);
    assert.match(r.err, /BOTH --yes and\s+--max-credits/);
  }
});

test("run: refuses when the maximum (the hold) is above --max-credits, even with --yes", async () => {
  const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "119"], runRoutes());
  assert.equal(r.code, 2);
  assert.deepEqual(paths(r.calls), [`POST ${S}/agents/freeform_video/estimate`]);
  assert.match(r.err, /maximum \(120 credits\) is above --max-credits 119/);
});

test("run --yes --max-credits: quotes, then creates with quoted_credits = the hold, the brief, targets, brand and a fresh UUID Idempotency-Key", async () => {
  const args = ["run", "freeform_video", "--input", "idea=x", "--tier", "standard", "--target", "instagram:9:16",
    "--target", "youtube:16:9", "--brand", "profile:brand_1", "--yes", "--max-credits", "120"];
  const a = await studio(args, runRoutes());
  assert.equal(a.code, 0);
  assert.deepEqual(paths(a.calls), [`POST ${S}/agents/freeform_video/estimate`, `POST ${S}/runs`]);
  assert.deepEqual(a.calls[0].body, { tier: "standard", inputs: { idea: "x" } });
  assert.deepEqual(a.calls[1].body, {
    agent_id: "freeform_video", tier: "standard", inputs: { idea: "x" }, quoted_credits: 120,
    targets: [{ network: "instagram", aspect_ratio: "9:16" }, { network: "youtube", aspect_ratio: "16:9" }],
    brand: { kind: "profile", id: "brand_1" },
  });
  assert.match(a.calls[1].headers["Idempotency-Key"], UUID);
  assert.equal(a.calls[0].headers["Idempotency-Key"], undefined, "a quote is not a purchase");
  assert.match(a.out, /Run sr_abc123/);

  const b = await studio([...args.slice(0, 8), "--brand", "none", "--yes", "--max-credits", "120"], runRoutes());
  assert.deepEqual(b.calls[1].body.brand, { kind: "none" });
  assert.notEqual(b.calls[1].headers["Idempotency-Key"], a.calls[1].headers["Idempotency-Key"], "each purchase gets a new key");
});

test("run on a terminal: 'n' buys nothing, 'y' buys", async () => {
  const no = await withTTYAnswer("n\n", () => studio(["run", "freeform_video", "--input", "idea=x"], runRoutes()));
  assert.equal(no.code, 0);
  assert.deepEqual(paths(no.calls), [`POST ${S}/agents/freeform_video/estimate`]);
  assert.match(no.out, /Not confirmed; nothing was bought/);
  const yes = await withTTYAnswer("y\n", () => studio(["run", "freeform_video", "--input", "idea=x"], runRoutes()));
  assert.equal(yes.code, 0);
  assert.deepEqual(paths(yes.calls), [`POST ${S}/agents/freeform_video/estimate`, `POST ${S}/runs`]);
});

test("run: --json keeps stdout one JSON document (the price preview goes to stderr)", async () => {
  const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "120", "--json"], runRoutes());
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).id, RUN);
  assert.match(r.err, /at most 120 credits/);
});

test("run: 409 PRICE_CHANGED shows the new price, buys nothing and exits 1", async () => {
  const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "500"], runRoutes({
    [`POST ${S}/runs`]: { status: 409, body: { error: "the price for this brief changed", code: "PRICE_CHANGED", price_credits: 150 } },
  }));
  assert.equal(r.code, 1);
  assert.match(r.err, /now 150 credits at most\. Nothing was bought/);
});

/* ---------------------------------------------------------------- plan and --intake (Amendment 1) */

const INTAKE_ON = { enabled: true, free_readiness: true, available: true, quote: { mode: "shadow", estimatedCredits: 0 } };
const ASK = { ask: { key: "tone", text: "What tone should it have?", why: "it sets the voice", options: [{ value: "playful", label: "Playful" }, { value: "calm and warm", label: "Calm" }], other: true }, asked: 1, charged_credits: 0 };
const PLAN = {
  id: "si_1", agent_id: "freeform_video", agent_reason: "a short teaser", plan_summary: "A 20 s playful teaser",
  brief: { agent_id: "freeform_video", tier: "standard", inputs: { idea: "a cat on a skateboard", duration_s: 20 }, targets: [{ network: "instagram", aspect_ratio: "9:16" }] },
  notes: {}, facts: [], references: [], readiness: { state: "ready" }, missing: [], warnings: ["check the language"], charged_credits: 0, created_at: 1,
};
const planRoutes = (answer, extra = {}) => routes({
  [`GET ${S}/intake`]: { status: 200, body: INTAKE_ON },
  [`POST ${S}/intake`]: { status: 200, body: answer },
  ...extra,
});

test("plan: asks GET /intake for the quote, posts the idea with it and turns [], and prints the question as --answer flags", async () => {
  const r = await studio(["plan", "a cat on a skateboard", "for our launch", "--platform", "instagram", "--platform", "youtube",
    "--language", "en", "--duration", "20", "--aspect", "9:16", "--agent", "freeform_video"], planRoutes(ASK));
  assert.equal(r.code, 0);
  assert.deepEqual(paths(r.calls), [`GET ${S}/intake`, `POST ${S}/intake`]);
  assert.deepEqual(r.calls[1].body, {
    idea: "a cat on a skateboard for our launch", platforms: ["instagram", "youtube"], language: "en", duration_s: 20,
    aspect_ratio: "9:16", prefer_agent: "freeform_video", turns: [], quote: { mode: "shadow", estimatedCredits: 0 },
  });
  assert.equal(r.calls[1].headers["Idempotency-Key"], undefined, "planning is not a purchase");
  assert.match(r.out, /The planner asks \(answer key "tone"\): What tone should it have\?/);
  assert.match(r.out, /--answer tone=playful\s+Playful/);
  assert.match(r.out, /--answer 'tone=calm and warm'\s+Calm/);
  assert.match(r.out, /--answer tone="<your own words>"/);
  assert.match(r.out, /Nothing was spent or started\. Answer by running the same command again with --answer tone=<answer>/);
});

test("plan: a question asked after Studio watched an attached video says what that step cost (ENG-643)", async () => {
  const brand = { ask: { key: "source_video:brand", text: "Whose brand should your version end on?", why: "Nothing of the source is copied.", options: [{ value: "none", label: "No brand" }], other: true }, charged_credits: 7 };
  const r = await studio(["plan", "make one like this", "--answer", "source_video:use=own_version"], planRoutes(brand));
  assert.equal(r.code, 0);
  assert.match(r.out, /--answer source_video:brand=none\s+No brand/);
  assert.match(r.out, /This step cost 7 credits; nothing was started\. Answer by running the same command again/);
});

test("plan --answer: each answer becomes the assistant's question turn and the person's answer, in order; a number stays a number", async () => {
  const r = await studio(["plan", "a cat on a skateboard", "--answer", "tone=calm and warm", "--answer", "duration_s=30"], planRoutes(ASK));
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[1].body.turns, [
    { role: "assistant", text: "", answer_key: "tone" },
    { role: "person", text: "calm and warm", answer_key: "tone", value: "calm and warm" },
    { role: "assistant", text: "", answer_key: "duration_s" },
    { role: "person", text: "30", answer_key: "duration_s", value: 30 },
  ]);
});

test("plan: a plan prints its id, agent, readiness, brief and the exact sdm studio run --intake command; --json prints it whole", async () => {
  const r = await studio(["plan", "a cat on a skateboard"], planRoutes(PLAN));
  assert.equal(r.code, 0);
  assert.match(r.out, /Plan si_1 for agent freeform_video \(readiness: ready\)\./);
  assert.match(r.out, /duration_s: 20/);
  assert.match(r.out, /Warning: check the language/);
  assert.match(r.out, /^ {2}sdm studio run freeform_video --intake si_1 --target instagram:9:16$/m);
  const j = await studio(["plan", "a cat on a skateboard", "--json"], planRoutes(PLAN));
  assert.equal(j.code, 0);
  assert.deepEqual(JSON.parse(j.out), PLAN);
});

test("ASOS-978: the safety screen's refusals print the server's exact message and code, and exit 1", async () => {
  const blocked = "Blocked by our safety check: violent crimes or threats of violence. See our Acceptable Use Policy.";
  const url = "https://socialdigitalmarketer.com/legal/acceptable-use";
  const b = await studio(["plan", "a threat against a person"], planRoutes(null, {
    [`POST ${S}/intake`]: { status: 422, body: { error: blocked, code: "SAFETY_BLOCKED", categories: ["violent_crimes"], acceptable_use_url: url } },
  }));
  assert.equal(b.code, 1, b.err);
  assert.equal(b.err, `API error 422 (SAFETY_BLOCKED): ${blocked} Nothing was generated or charged.\nAcceptable Use Policy: ${url}`);
  const u = await studio(["plan", "a cat on a skateboard"], planRoutes(null, {
    [`POST ${S}/intake`]: { status: 503, body: { error: "Safety check unavailable, please try again shortly", code: "SAFETY_UNAVAILABLE", acceptable_use_url: url } },
  }));
  assert.equal(u.code, 1);
  assert.equal(u.err, "API error 503 (SAFETY_UNAVAILABLE): Safety check unavailable, please try again shortly. Nothing was generated or charged; try again in a minute.");
});

test("plan: a summary on two lines prints with a space between them, never run together (ASOS-920)", async () => {
  // The engine joins the summary's parts with a line break; stage printed "Music: calm, low energy.You asked for: …".
  const r = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, plan_summary: "Music: calm, low energy.\nYou asked for: no people." }));
  assert.equal(r.code, 0);
  assert.match(r.out, /Music: calm, low energy\. You asked for: no people\./);
  assert.doesNotMatch(r.out, /energy\.You/);
});

/* ASOS-926 (ENG-593): a story's cast before its scenes are fixed (the plan's `plan_cast`, credits only). */
const CAST = {
  members: [
    { id: "cast:a", label: "Hirkani", role: "mother", part: "carries her child down the fort", presence: "named", age_band: null, speaks: true, sheet: true },
    { id: "cast:b", label: "regulars", role: "regulars at the stall", part: "", presence: "extra", age_band: null, speaks: false, sheet: false },
  ],
  origin: "studio", confirmed: false, ask: false, question: "", sheets: 1, credits: 4,
};

test("plan --cast: keep, decide or words go after the answers as one setting:cast person turn; empty or too long calls nothing", async () => {
  for (const value of ["keep", "decide", "add regulars at the stall"]) {
    const r = await studio(["plan", "a cat on a skateboard", "--answer", "tone=calm", "--cast", value], planRoutes(PLAN));
    assert.equal(r.code, 0);
    assert.deepEqual(r.calls[1].body.turns, [
      { role: "assistant", text: "", answer_key: "tone" },
      { role: "person", text: "calm", answer_key: "tone", value: "calm" },
      { role: "person", answer_key: "setting:cast", text: value },
    ]);
  }
  for (const value of ["  ", "x".repeat(301)]) {
    const r = await studio(["plan", "a cat on a skateboard", "--cast", value], planRoutes(PLAN));
    assert.equal(r.code, 2);
    assert.deepEqual(r.calls, []);
  }
});

test("ASOS-992: plan sends files, links, presenter, site, blueprint, brand and details as Studio does, and the four settings as setting turns after --cast", async () => {
  const r = await studio([
    "plan", "a cat on a skateboard", "--attach", "asset_mike=Mike", "--attach", "video:asset_src", "--link", "https://kesar.example/menu",
    "--presenter", "av_1", "--site", "https://kesar.example/", "--brand", "profile:kit", "--answer", "tone=calm", "--resolve", "c1=keep 30 seconds",
    "--cast", "keep", "--video-model", "fal/fal-ai/kling-video/o3/pro/image-to-video", "--scene-count", "6", "--voice", "female", "--tier", "premium",
  ], planRoutes(PLAN));
  assert.equal(r.code, 0, r.err);
  const body = r.calls[1].body;
  assert.deepEqual(body.attachments, [
    { kind: "image", asset_id: "asset_mike", name: "Mike" }, { kind: "video", asset_id: "asset_src" }, { kind: "url", url: "https://kesar.example/menu" },
  ]);
  assert.equal(body.avatar_id, "av_1");
  assert.equal(body.site_url, "https://kesar.example/");
  assert.deepEqual(body.brand, { kind: "profile", id: "kit" });
  assert.deepEqual(body.turns, [
    { role: "assistant", text: "", answer_key: "tone" },
    { role: "person", text: "calm", answer_key: "tone", value: "calm" },
    { role: "person", text: "keep 30 seconds", resolves: "c1" },
    { role: "person", answer_key: "setting:cast", text: "keep" },
    { role: "person", text: "fal/fal-ai/kling-video/o3/pro/image-to-video", answer_key: "setting:video_model" },
    { role: "person", text: "6", answer_key: "setting:scene_count" },
    { role: "person", text: "female", answer_key: "setting:voice" },
    { role: "person", text: "premium", answer_key: "setting:tier" },
  ]);
  // a setting given with --answer is the same single person turn (an assistant turn before it made the engine refuse the plan)
  const a = await studio(["plan", "a cat on a skateboard", "--answer", "setting:video_model=google/veo-3.1"], planRoutes(PLAN));
  assert.deepEqual(a.calls[1].body.turns, [{ role: "person", text: "google/veo-3.1", answer_key: "setting:video_model" }]);
  // a remake needs no idea
  const b = await studio(["plan", "--blueprint", "bp_1", "--blueprint-cast", "cast_9"], planRoutes(PLAN));
  assert.equal(b.code, 0, b.err);
  assert.deepEqual(b.calls[1].body.inputs, { source_blueprint_asset: "bp_1", cast_ref: "cast_9" });
  assert.equal(b.calls[1].body.idea, undefined);
  for (const bad of [["--attach", "pdf:x"], ["--link", "http://plain.example"], ["--site", "ftp://x"], ["--scene-count", "six"], ["--blueprint-cast", "c"],
    ...Array.from({ length: 1 }, () => Array.from({ length: 7 }, (_, i) => ["--attach", `a${i}`]).flat())]) {
    const x = await studio(["plan", "a cat on a skateboard", ...bad], planRoutes(PLAN));
    assert.equal(x.code, 2, bad.join(" "));
    assert.deepEqual(x.calls, []);
  }
});

test("ASOS-992: a photo question says which attached file it is about", async () => {
  const ask = { key: "photo:abc", text: "Who is in this photo?", why: "Faces stay the same.", other: false,
    options: [{ value: "character:Mike", label: "Mike" }], photo: { asset_id: "asset_mike", name: "Mike", consent_key: "photo:abc:consent" } };
  const r = await studio(["plan", "a cat on a skateboard", "--attach", "asset_mike=Mike"], planRoutes(null, { [`POST ${S}/intake`]: { status: 200, body: { ask, asked: 1, charged_credits: 0 } } }));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /About the attached photo asset_mike \(Mike\)\./);
  assert.match(r.out, /--answer photo:abc=character:Mike/);
});

test("ASOS-992: studio avatars and studio brands list the ids --presenter and --brand take", async () => {
  const av = await studio(["avatars"], routes({ [`GET ${S}/avatars`]: { status: 200, body: { avatars: [
    { id: "av_1", name: "Priya", voice: "Kore", language: "mr-IN", usable: true, unavailableReason: null },
    { id: "av_2", name: "Ravi", voice: "Orus", language: "hi-IN", usable: false, unavailableReason: "permission_required" },
  ] } } }));
  assert.equal(av.code, 0, av.err);
  assert.match(av.out, /av_1.*Priya.*yes/);
  assert.match(av.out, /av_2.*no \(permission_required\)/);
  const br = await studio(["brands"], routes({ [`GET ${S}/brands`]: { status: 200, body: { brands: [{ id: "kit", name: "Kesar", source: "kit", tagline: "Spice it right" }] } } }));
  assert.equal(br.code, 0, br.err);
  assert.match(br.out, /kit.*Kesar.*kit.*Spice it right/);
  const none = await studio(["avatars"], routes({ [`GET ${S}/avatars`]: { status: 200, body: { avatars: [] } } }));
  assert.match(none.out, /No saved presenters/);
});

test("plan: a story's cast prints each person, its face sheets and their credits, and how to keep or change it", async () => {
  const r = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, plan_cast: CAST }));
  assert.equal(r.code, 0);
  assert.match(r.out, /Who is in it \(the Studio's cast\):/);
  assert.match(r.out, /Hirkani · mother · carries her child down the fort \(speaks, same face in every scene\)/);
  assert.match(r.out, /regulars · regulars at the stall \(in the background\)/);
  assert.match(r.out, /1 face sheet: about 4 credits of the price\./);
  assert.match(r.out, /--cast keep, --cast decide or --cast "<your words>"/);
  assert.match(r.out, /sdm studio run freeform_video --intake si_1/);
  assert.doesNotMatch(r.out, /usd|\$/);
  // a cast the plan asks about: no run command until it is answered
  const asks = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, plan_cast: { ...CAST, ask: true, question: "The story could use 5 named people. Keep them, let me decide, or say who should be in it." } }));
  assert.match(asks.out, /The planner asks: The story could use 5 named people/);
  assert.match(asks.out, /Answer who is in it with --cast first/);
  assert.doesNotMatch(asks.out, /sdm studio run/);
  // kept: no keep or decide offered; an older server (no plan_cast) prints no cast
  const kept = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, plan_cast: { ...CAST, confirmed: true, credits: null } }));
  assert.match(kept.out, /the Studio's cast, kept/);
  assert.match(kept.out, /1 face sheet\.\n/);
  assert.doesNotMatch(kept.out, /--cast keep/);
  const older = await studio(["plan", "a cat on a skateboard"], planRoutes(PLAN));
  assert.doesNotMatch(older.out, /Who is in it|--cast/);
});

test("plan: a plan that is not ready says so and prints no run command; a question it still has is printed as --answer flags", async () => {
  const r = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, readiness: { state: "needs_detail" }, missing: ["product name"] }));
  assert.equal(r.code, 0);
  assert.match(r.out, /readiness: needs_detail/);
  assert.match(r.out, /Missing: product name/);
  assert.match(r.out, /not ready to run/);
  assert.doesNotMatch(r.out, /sdm studio run/);
  const n = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, readiness: { state: null } }));
  assert.match(n.out, /readiness: not checked/);
  assert.doesNotMatch(n.out, /sdm studio run/);
  const a = await studio(["plan", "a cat on a skateboard"], planRoutes({ ...PLAN, readiness: { state: "needs_detail" }, ask: ASK.ask }));
  assert.match(a.out, /The planner asks \(answer key "tone"\)/);
  assert.match(a.out, /--answer tone=playful/);
  assert.doesNotMatch(a.out, /sdm studio run/);
});

test("plan refuses with no POST when planning is off, unavailable or paid; a short idea or a bad --answer calls nothing (exit 2)", async () => {
  const cases = [
    [{ enabled: false }, /planning is off for this workspace \(enabled: false\)/],
    [{ ...INTAKE_ON, available: false }, /not available right now/],
    [{ enabled: true, available: true, quote: { mode: "on", estimatedCredits: 5 } }, /may cost up to 5 credits, above --max-credits 0/],
  ];
  for (const [status, message] of cases) {
    const r = await studio(["plan", "a cat on a skateboard"], routes({ [`GET ${S}/intake`]: { status: 200, body: status } }));
    assert.equal(r.code, 1);
    assert.deepEqual(paths(r.calls), [`GET ${S}/intake`]);
    assert.match(r.err, message);
  }
  for (const args of [["plan", "a cat"], ["plan", "a cat on a skateboard", "--answer", "playful"], ["plan", "a cat on a skateboard", "--duration", "long"]]) {
    const r = await studio(args, planRoutes(ASK));
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.calls.length, 0, args.join(" "));
  }
});

test("run --intake: reads the plan to show it, then prices and starts with intake_id and no inputs on both calls", async () => {
  const handler = runRoutes({ [`GET ${S}/intake/si_1`]: { status: 200, body: PLAN } });
  const r = await studio(["run", "freeform_video", "--intake", "si_1", "--target", "instagram:9:16", "--yes", "--max-credits", "120"], handler);
  assert.equal(r.code, 0);
  assert.deepEqual(paths(r.calls), [`GET ${S}/intake/si_1`, `POST ${S}/agents/freeform_video/estimate`, `POST ${S}/runs`]);
  assert.deepEqual(r.calls[1].body, { tier: "animatic", intake_id: "si_1" });
  assert.deepEqual(r.calls[2].body, {
    agent_id: "freeform_video", tier: "animatic", intake_id: "si_1", quoted_credits: 120,
    targets: [{ network: "instagram", aspect_ratio: "9:16" }],
  });
  assert.match(r.out, /Plan si_1: A 20 s playful teaser/);
  assert.match(r.out, /from plan si_1/);
  const est = await studio(["estimate", "freeform_video", "--intake", "si_1"], handler);
  assert.equal(est.code, 0);
  assert.deepEqual(est.calls[1].body, { tier: "animatic", intake_id: "si_1" });
});

test("run --intake: with --input or --inputs-file it is a usage error with no API call; a plan for another agent is refused before any price", async () => {
  const handler = runRoutes({ [`GET ${S}/intake/si_1`]: { status: 200, body: PLAN } });
  for (const extra of [["--input", "idea=x"], ["--inputs-file", "brief.json"]]) {
    const r = await studio(["run", "freeform_video", "--intake", "si_1", ...extra, "--yes", "--max-credits", "120"], handler);
    assert.equal(r.code, 2);
    assert.equal(r.calls.length, 0);
    assert.match(r.err, /--intake uses the plan's own inputs/);
  }
  const other = await studio(["run", "story_video", "--intake", "si_1", "--yes", "--max-credits", "120"], handler);
  assert.equal(other.code, 2);
  assert.deepEqual(paths(other.calls), [`GET ${S}/intake/si_1`]);
  assert.match(other.err, /Plan si_1 is for agent freeform_video: run sdm studio run freeform_video --intake si_1/);
});

test("run refused with READINESS_REQUIRED points to sdm studio plan and --intake (exit 1)", async () => {
  const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "120"], runRoutes({
    [`POST ${S}/agents/freeform_video/estimate`]: { status: 422, body: { error: "Check the brief again before getting a price or starting a video.", code: "READINESS_REQUIRED" } },
  }));
  assert.equal(r.code, 1);
  assert.match(r.err, /needs a planned brief.*sdm studio plan "<idea>".*sdm studio run <agent> --intake <id>/s);
});

/* ---------------------------------------------------------------- gates, cancel, retry */

const atGate = (gate = GATE) => runView({ status: "awaiting_approval", awaiting: gate });

test("gate without an action prints the open gate's decisions and prices; nothing is posted", async () => {
  const r = await studio(["gate", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() } }));
  assert.equal(r.code, 0);
  assert.deepEqual(paths(r.calls), [`GET ${S}/runs/${RUN}`]);
  assert.match(r.out, /waiting at the "keyframes" gate/);
  assert.match(r.out, /approve\s+premium\s+300 credits/);
  assert.match(r.out, /redo\s+free/);
});

test("gate approve --tier premium is priced: refused without --max-credits off a terminal, then posts quoted_credits", async () => {
  const handler = routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() },
    [`POST ${S}/runs/${RUN}/gate`]: { status: 200, body: runView() },
  });
  const refused = await studio(["gate", RUN, "approve", "--tier", "premium", "--yes"], handler);
  assert.equal(refused.code, 2);
  assert.deepEqual(paths(refused.calls), [`GET ${S}/runs/${RUN}`]);
  const ok = await studio(["gate", RUN, "approve", "--tier", "premium", "--yes", "--max-credits", "300"], handler);
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.calls[1].body, { action: "approve", tier: "premium", quoted_credits: 300 });
});

test("gate raise sends the suggested new total in `credits`", async () => {
  const r = await studio(["gate", RUN, "raise", "--yes", "--max-credits", "400"], routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate({ gate: "spend", decisions: [{ action: "raise", priced: true, credits: 400 }, { action: "stop", priced: false }] }) },
    [`POST ${S}/runs/${RUN}/gate`]: { status: 200, body: runView() },
  }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[1].body, { action: "raise", credits: 400 });
});

test("gate: an unpriced decision still asks (refused without --yes off a terminal), then posts no price; --scenes maps to redo", async () => {
  const handler = routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() },
    [`POST ${S}/runs/${RUN}/gate`]: { status: 200, body: runView() },
  });
  const refused = await studio(["gate", RUN, "redo", "--scenes", "s1,s2"], handler);
  assert.equal(refused.code, 2);
  assert.equal(refused.calls.length, 1);
  const ok = await studio(["gate", RUN, "redo", "--scenes", "s1,s2", "--notes", "brighter", "--yes"], handler);
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.calls[1].body, { action: "redo", redo: ["s1", "s2"], notes: "brighter" });
});

test("gate --body-file cannot carry its own price (that would skip the spend confirmation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const file = join(dir, "g.json");
    writeFileSync(file, JSON.stringify({ quoted_credits: 1 }));
    const r = await studio(["gate", RUN, "approve", "--body-file", file, "--yes"], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() } }));
    assert.equal(r.code, 2);
    assert.deepEqual(paths(r.calls), [`GET ${S}/runs/${RUN}`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gate: a decision the gate does not offer is a usage error naming the choices; a run not at a gate exits 1", async () => {
  const bad = await studio(["gate", RUN, "approve", "--tier", "standard", "--yes"], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() } }));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /approve --tier premium/);
  assert.equal(bad.calls.length, 1);
  const notWaiting = await studio(["gate", RUN, "approve", "--yes"], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() } }));
  assert.equal(notWaiting.code, 1);
  assert.match(notWaiting.err, /not waiting at a gate/);
});

test("cancel: says what cancelling charges and asks; refused without --yes off a terminal; posts with --yes", async () => {
  const handler = routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ credits: { held: 760, spent: 0, cancel_charge: 92 } }) },
    [`POST ${S}/runs/${RUN}/cancel`]: { status: 200, body: runView({ status: "cancelled" }) },
  });
  const refused = await studio(["cancel", RUN], handler);
  assert.equal(refused.code, 2);
  // ASOS-917: spent is 0 until the run settles; the notice says what the cancel takes (sr_af72f772 said "0 spent", then charged 92)
  assert.match(refused.out, /cancelling now charges 92 credits for the work done so far, at most the 760 held\. The rest of the hold is released\./);
  assert.doesNotMatch(refused.out, /0 credits spent so far/);
  assert.deepEqual(paths(refused.calls), [`GET ${S}/runs/${RUN}`]);
  const ok = await studio(["cancel", RUN, "--yes"], handler);
  assert.equal(ok.code, 0);
  assert.deepEqual(paths(ok.calls), [`GET ${S}/runs/${RUN}`, `POST ${S}/runs/${RUN}/cancel`]);
});

test("cancel: names credits charged before (an earlier edit), and keeps the old notice when the server sends no cancel_charge", async () => {
  const earlier = await studio(["cancel", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ credits: { held: 200, spent: 40, cancel_charge: 15 } }) } }));
  assert.match(earlier.out, /cancelling now charges 15 credits for the work done so far, at most the 200 held \(40 credits were charged before this\)/);
  const old = await studio(["cancel", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ credits: { held: 120, spent: 35 } }) } }));
  assert.match(old.out, /35 credits spent so far, 120 held/);
});

const retryQuote = { quote_id: "q1", total_credits: 90, expires_at: 1, payment_notice: "You pay for what is made, at most 90 credits." };

test("retry: quotes, confirms, then retries with {quote_id, quoted_credits}", async () => {
  const r = await studio(["retry", RUN, "--yes", "--max-credits", "90"], routes({
    [`POST ${S}/runs/${RUN}/retry/quote`]: { status: 200, body: retryQuote },
    [`POST ${S}/runs/${RUN}/retry`]: { status: 202, body: runView({ status: "queued" }) },
  }));
  assert.equal(r.code, 0);
  assert.deepEqual(paths(r.calls), [`POST ${S}/runs/${RUN}/retry/quote`, `POST ${S}/runs/${RUN}/retry`]);
  assert.deepEqual(r.calls[1].body, { quote_id: "q1", quoted_credits: 90 });
  assert.match(r.out, /at most 90 credits/);
});

test("retry: RETRY_QUOTE_CHANGED resubmits once when the new total is not above the confirmed one, and refuses when it is", async () => {
  // the v1 route's 409 carries the new quote as retry_quote.quote_id (app/src/app/api/v1/ai-studio/runs/[runId]/retry/route.ts)
  const changed = (total, quote = { quote_id: "q2" }) => ({ status: 409, body: { code: "RETRY_QUOTE_CHANGED", error: "x", price_credits: total, retry_quote: { ...quote, total_credits: total } } });
  let n = 0;
  const same = await studio(["retry", RUN, "--yes", "--max-credits", "90"], routes({
    [`POST ${S}/runs/${RUN}/retry/quote`]: { status: 200, body: retryQuote },
    [`POST ${S}/runs/${RUN}/retry`]: () => (n++ === 0 ? changed(85) : { status: 202, body: runView() }),
  }));
  assert.equal(same.code, 0);
  assert.equal(same.calls.length, 3);
  assert.deepEqual(same.calls[2].body, { quote_id: "q2", quoted_credits: 85 });

  // the browser's shape (`id`) is read too
  let m = 0;
  const browser = await studio(["retry", RUN, "--yes", "--max-credits", "90"], routes({
    [`POST ${S}/runs/${RUN}/retry/quote`]: { status: 200, body: retryQuote },
    [`POST ${S}/runs/${RUN}/retry`]: () => (m++ === 0 ? changed(85, { id: "q3" }) : { status: 202, body: runView() }),
  }));
  assert.equal(browser.code, 0);
  assert.deepEqual(browser.calls[2].body, { quote_id: "q3", quoted_credits: 85 });

  const dearer = await studio(["retry", RUN, "--yes", "--max-credits", "500"], routes({
    [`POST ${S}/runs/${RUN}/retry/quote`]: { status: 200, body: retryQuote },
    [`POST ${S}/runs/${RUN}/retry`]: changed(95),
  }));
  assert.equal(dearer.code, 1);
  assert.equal(dearer.calls.length, 2, "never a second retry above what was confirmed");
  assert.match(dearer.err, /now 95 credits, above the 90 you confirmed/);

  const noId = await studio(["retry", RUN, "--yes", "--max-credits", "90"], routes({
    [`POST ${S}/runs/${RUN}/retry/quote`]: { status: 200, body: retryQuote },
    [`POST ${S}/runs/${RUN}/retry`]: changed(85, {}),
  }));
  assert.equal(noId.code, 1);
  assert.equal(noId.calls.length, 2);
  assert.match(noId.err, /no usable new quote/);
});

/* ---------------------------------------------------------------- edits, dubs, generations */

test("edit <run> text: plans, quotes each step, confirms the total, then posts each edit with its own hold", async () => {
  const plan = { kind: "plan", steps: [
    { action: "re_voice", scene_id: "s1", payload: { vo: "new line" }, summary: "New voice line", credits: 5, hold_credits: 8 },
    { action: "regenerate_clip", scene_id: "s2", payload: { prompt: "faster" }, credits: 20, hold_credits: 30 },
  ], credits_total: 25, hold_credits: 38 };
  const quotes = { re_voice: { credits: 5, hold_credits: 8, impact: null, model_change: null }, regenerate_clip: { credits: 20, hold_credits: 30, impact: null, model_change: null, warnings: ["the clip changes"] } };
  const handler = routes({
    [`POST ${S}/runs/${RUN}/edits/plan`]: { status: 200, body: plan },
    [`POST ${S}/runs/${RUN}/edits/quote`]: ({ body }) => ({ status: 200, body: quotes[body.action] }),
    [`POST ${S}/runs/${RUN}/edits`]: { status: 202, body: runView() },
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed" }) },
  });
  const over = await studio(["edit", RUN, "make it punchier", "--yes", "--max-credits", "37"], handler);
  assert.equal(over.code, 2, "the total maximum (38) is above --max-credits 37");
  assert.ok(!paths(over.calls).includes(`POST ${S}/runs/${RUN}/edits`));

  const r = await studio(["edit", RUN, "make it punchier", "--scene", "s1", "--yes", "--max-credits", "38"], handler);
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[0].body, { text: "make it punchier", scene_id: "s1" });
  assert.deepEqual(paths(r.calls), [
    `POST ${S}/runs/${RUN}/edits/plan`, `POST ${S}/runs/${RUN}/edits/quote`, `POST ${S}/runs/${RUN}/edits/quote`,
    `POST ${S}/runs/${RUN}/edits`, `GET ${S}/runs/${RUN}`, `POST ${S}/runs/${RUN}/edits`,
  ]);
  assert.deepEqual(r.calls[1].body, { action: "re_voice", scene_id: "s1", payload: { vo: "new line" } });
  assert.deepEqual(r.calls[3].body, { action: "re_voice", scene_id: "s1", payload: { vo: "new line" }, quoted_credits: 8 });
  assert.deepEqual(r.calls[5].body, { action: "regenerate_clip", scene_id: "s2", payload: { prompt: "faster" }, quoted_credits: 30 });
  assert.match(r.out, /expected 25 credits, at most 38 credits/);
  assert.match(r.out, /warning: the clip changes/);
});

test("edit --action: quotes the one clip edit, then edits with its hold; a planner question buys nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const payload = join(dir, "p.json");
    writeFileSync(payload, JSON.stringify({ seconds: 4 }));
    const r = await studio(["edit", RUN, "--action", "retime", "--scene", "s3", "--payload-file", payload, "--yes", "--max-credits", "10"], routes({
      [`POST ${S}/runs/${RUN}/edits/quote`]: { status: 200, body: { credits: 2, hold_credits: 3 } },
      [`POST ${S}/runs/${RUN}/edits`]: { status: 202, body: runView() },
    }));
    assert.equal(r.code, 0);
    assert.deepEqual(r.calls[1].body, { action: "retime", scene_id: "s3", payload: { seconds: 4 }, quoted_credits: 3 });

    const ask = await studio(["edit", RUN, "change it", "--yes", "--max-credits", "10"], routes({
      [`POST ${S}/runs/${RUN}/edits/plan`]: { status: 200, body: { kind: "ask", question: "Which scene?", options: ["s1", "s2"] } },
    }));
    assert.equal(ask.code, 0);
    assert.equal(ask.calls.length, 1);
    assert.match(ask.out, /The planner asks: Which scene\?/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dub: prices with the localization_dub estimate, then buys with quoted_credits and an Idempotency-Key", async () => {
  const r = await studio(["dub", RUN, "--lang", "es, fr", "--voice", "v1", "--yes", "--max-credits", "60"], routes({
    [`POST ${S}/agents/localization_dub/estimate`]: { status: 200, body: { credits: 40, hold_credits: 60 } },
    [`POST ${S}/runs/${RUN}/dubs`]: { status: 201, body: runView({ id: "sr_dub1", agent_id: "localization_dub" }) },
  }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[0].body, { tier: "standard", source_run_id: RUN, inputs: { languages: ["es", "fr"] } });
  assert.deepEqual(r.calls[1].body, { languages: ["es", "fr"], voice: "v1", quoted_credits: 60 });
  assert.match(r.calls[1].headers["Idempotency-Key"], UUID);
  const missing = await studio(["dub", RUN], () => ({ status: 200, body: {} }));
  assert.equal(missing.code, 2);
  assert.equal(missing.calls.length, 0);
});

test("generate: uses the featured model of the kind, quotes one output, then generates with quotedCredits and an Idempotency-Key", async () => {
  const r = await studio(["generate", "image", "--prompt", "a red bike", "--aspect", "1:1", "--yes", "--max-credits", "12"], routes({
    [`GET ${S}/options`]: { status: 200, body: { models: [
      { id: "vid-1", kind: "video", featured: true },
      { id: "img-2", kind: "image" },
      { id: "img-1", kind: "image", featured: true },
    ] } },
    [`POST ${S}/generations/quote`]: { status: 200, body: { credits: 12 } },
    [`POST ${S}/generations`]: { status: 202, body: { id: "gen_1", status: "queued" } },
  }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[1].body, { modelId: "img-1", prompt: "a red bike", params: { aspect: "1:1" }, count: 1 });
  assert.deepEqual(r.calls[2].body, { modelId: "img-1", prompt: "a red bike", params: { aspect: "1:1" }, quotedCredits: 12 });
  assert.match(r.calls[2].headers["Idempotency-Key"], UUID);
  assert.match(r.out, /Generation gen_1: queued/);
});

test("generate: lip sync fields and an unknown kind are refused with no API call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const body = join(dir, "b.json");
    writeFileSync(body, JSON.stringify({ videoConsent: true }));
    const lip = await studio(["generate", "video", "--prompt", "x", "--model", "m", "--body-file", body], () => ({ status: 200, body: {} }));
    assert.equal(lip.code, 2);
    assert.equal(lip.calls.length, 0);
    const kind = await studio(["generate", "gif", "--prompt", "x"], () => ({ status: 200, body: {} }));
    assert.equal(kind.code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------- watch */

const eventsPath = `${S}/runs/${RUN}/events`;
const streamOk = (chunks) => ({ status: 200, stream: chunks, headers: { "content-type": "text/event-stream" } });

test("watch: prints progress, stops at a gate with its decisions, exit 0; follows from the run view's last event", async () => {
  const r = await studio(["watch", RUN], routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
    [`GET ${eventsPath}`]: streamOk([": ping\n\n", sse("progress", { seq: 4, type: "progress", step: "keyframes", data: { message: "drawing" } }), sse("gate", { awaiting: GATE })]),
  }));
  assert.equal(r.code, 0);
  assert.equal(r.calls[1].searchParams.get("after_seq"), "3");
  assert.match(r.out, /\[4\] keyframes drawing/);
  assert.match(r.out, /waiting at the "keyframes" gate/);
  assert.match(r.out, /approve\s+premium\s+300 credits/);
});

test("watch: done completed exits 0; failed and cancelled exit 1", async () => {
  for (const [status, code] of [["completed", 0], ["failed", 1], ["cancelled", 1]]) {
    const r = await studio(["watch", RUN], routes({
      [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
      [`GET ${eventsPath}`]: streamOk([sse("state", { status: "running", stage: "render", progress: 0.9 }), sse("done", { status })]),
    }));
    assert.equal(r.code, code, `done ${status}`);
    assert.match(r.out, new RegExp(`Run ${RUN} ${status}\\.`));
  }
});

test("watch: a stream that closes before the end (or on its time limit) is reopened with after_seq of the last event", async () => {
  let n = 0;
  const r = await studio(["watch", RUN], routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
    [`GET ${eventsPath}`]: () => {
      n++;
      // 1: closes with no done; 2: ends on the server's 15-minute limit; 3: the run completes
      if (n === 1) return streamOk([sse("progress", { seq: 7, type: "progress", step: "clips", data: {} })]);
      if (n === 2) return streamOk([sse("progress", { seq: 9, type: "progress", step: "render", data: {} }), sse("done", { status: "timeout" })]);
      return streamOk([sse("done", { status: "completed" })]);
    },
  }));
  assert.equal(r.code, 0);
  const afterSeqs = r.calls.filter((c) => c.pathname === eventsPath).map((c) => c.searchParams.get("after_seq"));
  assert.deepEqual(afterSeqs, ["3", "7", "9"]);
});

test("watch --json prints each event as one JSON line", async () => {
  const r = await studio(["watch", RUN, "--json"], routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
    [`GET ${eventsPath}`]: streamOk([sse("progress", { seq: 4, type: "progress", step: "script", data: {} }), sse("done", { status: "completed" })]),
  }));
  assert.equal(r.code, 0);
  const lines = r.logs.map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ["state", "progress", "done"]);
  assert.equal(lines[1].data.seq, 4);
});

test("watch: an ACCESS_REVOKED error event stops the follow with exit 1 and says why", async () => {
  const r = await studio(["watch", RUN], routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
    [`GET ${eventsPath}`]: streamOk([sse("error", { error: "access to this run has been withdrawn", code: "ACCESS_REVOKED" })]),
  }));
  assert.equal(r.code, 1);
  assert.match(r.err, /access to this run has been withdrawn/);
  assert.equal(r.calls.filter((c) => c.pathname === eventsPath).length, 1, "no reconnect after the access is gone");
});

test("watch: a run already at a gate or finished returns at once without opening the stream", async () => {
  const gate = await studio(["watch", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: atGate() } }));
  assert.equal(gate.code, 0);
  assert.equal(gate.calls.length, 1);
  const failed = await studio(["watch", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "failed" }) } }));
  assert.equal(failed.code, 1);
});

test("run --watch starts the run, then follows it", async () => {
  const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "120", "--watch"], runRoutes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "queued", events: [] }) },
    [`GET ${eventsPath}`]: streamOk([sse("gate", { awaiting: GATE })]),
  }));
  assert.equal(r.code, 0);
  assert.equal(r.calls.at(-1).searchParams.get("after_seq"), null);
  assert.match(r.out, /Started run sr_abc123/);
});

test("the event-stream reader keeps a line whose \\r\\n is split across chunks", async () => {
  const seen = [];
  for await (const ev of parseSSE(streamOf(["event: gate\r", "\ndata: {\"awaiting\":{\"gate\":\"script\"}}\r", "\n\r", "\n"]))) seen.push(ev);
  assert.deepEqual(seen, [{ event: "gate", data: { awaiting: { gate: "script" } } }]);
});

/** A ctx for the lib functions, as cli.js builds it. */
function libCtx() {
  const auth = { apiKey: API_KEY, baseUrl: "http://localhost:3400" };
  return { jsonMode: true, api: (m, p, o = {}) => apiRequest(m, p, { ...o, auth }), stream: (m, p, o = {}) => apiStream(m, p, { ...o, auth }), print() {}, table() {} };
}

test("watch: a stream that sends nothing for the idle time stops with a clear error", async () => {
  const mock = installMockFetch(routes({
    [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() },
    [`GET ${eventsPath}`]: { status: 200, stream: [": ping\n\n"], stall: true, headers: { "content-type": "text/event-stream" } },
  }));
  try {
    await assert.rejects(followRun(libCtx(), RUN, { quiet: true, idleMs: 50 }), /run sr_abc123 sent nothing for 0\.05 s.*sdm studio status sr_abc123/);
  } finally {
    mock.restore();
  }
});

/* ---------------------------------------------------------------- download and draft */

const content = (bytes, type, name) => ({
  status: 200, stream: [bytes.slice(0, 3), bytes.slice(3)],
  headers: { "content-type": type, "content-length": String(bytes.length), ...(name ? { "content-disposition": `attachment; filename="${name}"` } : {}) },
});

test("download <run>: streams the final video to <out>/<id>.<ext> and prints the path, never a URL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const r = await studio(["download", RUN, "--out", dir], routes({
      [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed", final: { asset_id: "as_final", width: 1080, height: 1920 }, outputs: { items: [{ asset_ref: "as_other" }] } }) },
      "GET /api/v1/media/assets/as_final/content": content("videobytes", "video/mp4", "as_final.mp4"),
    }));
    assert.equal(r.code, 0);
    assert.equal(readFileSync(join(dir, "as_final.mp4"), "utf8"), "videobytes");
    assert.deepEqual(readdirSync(dir), ["as_final.mp4"], "only the final, and no .part file left behind");
    assert.match(r.out, /Saved .*as_final\.mp4 \(10 bytes\)/);
    assert.doesNotMatch(r.out + r.err, /https?:\/\/|localhost/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download --all also saves the run's outputs (deduplicated); an asset id downloads that asset; --json lists files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const handler = routes({
      [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed", final: { asset_id: "as_final" }, outputs: { items: [{ asset_ref: "as_final" }, { asset_ref: "as_thumb" }] } }) },
      "GET /api/v1/media/assets/as_final/content": content("aaaa", "video/mp4"),
      "GET /api/v1/media/assets/as_thumb/content": content("bbbbb", "image/png"),
    });
    const all = await studio(["download", RUN, "--all", "--out", dir], handler);
    assert.equal(all.code, 0);
    assert.deepEqual(readdirSync(dir).sort(), ["as_final.mp4", "as_thumb.png"]);
    const one = await studio(["download", "as_thumb", "--out", join(dir, "sub"), "--json"], handler);
    assert.equal(one.code, 0);
    const files = JSON.parse(one.out).files;
    assert.equal(files.length, 1);
    assert.equal(files[0].bytes, 5);
    assert.ok(existsSync(join(dir, "sub", "as_thumb.png")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download: a path-like id is refused before any request; a run with no final yet exits 1; a short body is not kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const bad = await studio(["download", "../etc", "--out", dir], () => ({ status: 200, body: {} }));
    assert.equal(bad.code, 2);
    assert.equal(bad.calls.length, 0);
    const none = await studio(["download", RUN, "--out", dir], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView() } }));
    assert.equal(none.code, 1);
    assert.match(none.err, /no final video/);
    const short = await studio(["download", "as_x", "--out", dir], routes({
      "GET /api/v1/media/assets/as_x/content": { status: 200, stream: ["abc"], headers: { "content-type": "video/mp4", "content-length": "10" } },
    }));
    assert.equal(short.code, 1);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download: a body that stalls stops after the idle time with a clear error, and no file is left", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  const mock = installMockFetch(routes({
    "GET /api/v1/media/assets/as_x/content": { status: 200, stream: ["abc"], stall: true, headers: { "content-type": "video/mp4", "content-length": "10" } },
  }));
  try {
    await assert.rejects(downloadAsset(libCtx(), "as_x", dir, { idleMs: 50 }), /download of as_x stalled: no data for 0\.05 s\. Nothing was saved/);
    assert.deepEqual(readdirSync(dir), [], "the .part file was removed");
  } finally {
    mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download: the temporary file is a new file (wx): a link planted at <file>.part is never written through", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-studio-"));
  try {
    const out = join(dir, "out");
    mkdirSync(out);
    const victim = join(dir, "victim.txt");
    writeFileSync(victim, "keep me");
    symlinkSync(victim, join(out, "as_x.mp4.part"));
    const r = await studio(["download", "as_x", "--out", out], routes({ "GET /api/v1/media/assets/as_x/content": content("videobytes", "video/mp4") }));
    assert.equal(r.code, 0);
    assert.equal(readFileSync(victim, "utf8"), "keep me");
    assert.equal(readFileSync(join(out, "as_x.mp4"), "utf8"), "videobytes");
    assert.deepEqual(readdirSync(out).sort(), ["as_x.mp4", "as_x.mp4.part"], "only the final file is new; the planted link is left alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("draft: posts {title, text, channels}, prints the draft item ids and that approval is still needed", async () => {
  const r = await studio(["draft", RUN, "--text", "Our launch video", "--channel", "conn_1", "--channel", "linkedin", "--title", "Launch"], routes({
    [`POST ${S}/runs/${RUN}/drafts`]: { status: 201, body: { project: { id: "pack_1" }, items: [{ id: "item_1" }, { id: "item_2" }] } },
  }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[0].body, { title: "Launch", text: "Our launch video", channels: ["conn_1", "linkedin"] });
  assert.match(r.out, /Draft items: item_1, item_2/);
  assert.match(r.out, /Nothing is published\. Next: sdm submit <itemId>, then sdm approve <itemId> with an approve-only key/);
  for (const args of [["draft", RUN, "--channel", "c"], ["draft", RUN, "--text", "x"]]) {
    const bad = await studio(args, () => ({ status: 201, body: {} }));
    assert.equal(bad.code, 2);
    assert.equal(bad.calls.length, 0);
  }
});

/* ---------------------------------------------------------------- errors and help */

test("a key without the opt-in studio scope gets told to create a key with AI Studio ticked (exit 1)", async () => {
  const r = await studio(["agents"], () => ({ status: 403, body: { error: "lacks studio", code: "insufficient_scope", requiredScope: "studio" } }));
  assert.equal(r.code, 1);
  assert.match(r.err, /create a new key with "AI Studio" ticked in Studio > Developers/);
});

test("the workspace and per-key daily caps and the environment budget are explained (exit 1)", async () => {
  const cases = [
    [{ status: 402, body: { error: "Today's AI Studio limit for this workspace is reached: 500 credits.", code: "AI_STUDIO_DAILY_CREDIT_CAP" } }, /today's AI Studio credit limit for this workspace is reached/],
    [{ status: 402, body: { error: "cap", code: "API_KEY_DAILY_CREDIT_CAP", cap_credits: 200, used_credits: 190 } }, /this API key's daily credit cap is reached: 190 of 200 credits/],
    // ASOS-920: the stage case, a fresh 300-credit key and a 340-credit hold, and a hold above what is left today.
    [{ status: 402, body: { error: "x", code: "API_KEY_DAILY_CREDIT_CAP", cap_credits: 300, used_credits: 0, requested_credits: 340 } }, /this holds up to 340 credits, more than this API key's daily cap of 300 credits\. Nothing was bought\. A key's cap can only be lowered, so this needs a new key with a higher cap/],
    [{ status: 402, body: { error: "x", code: "API_KEY_DAILY_CREDIT_CAP", cap_credits: 300, used_credits: 200, requested_credits: 150 } }, /more than the 100 left today under this API key's daily cap of 300 credits \(200 used\)\. Nothing was bought\. The cap resets at 00:00 UTC/],
    [{ status: 429, body: { error: "budget", code: "ai_budget_reached" } }, /daily AI budget of this environment is reached/],
  ];
  for (const [answer, message] of cases) {
    const r = await studio(["run", "freeform_video", "--input", "idea=x", "--yes", "--max-credits", "500"], runRoutes({ [`POST ${S}/runs`]: answer }));
    assert.equal(r.code, 1);
    assert.match(r.err, message);
  }
});

test("help: sdm studio --help lists every command; sdm studio <command> --help shows that command; unknown commands exit 2", async () => {
  const names = ["agents", "agent", "options", "limits", "plan", "estimate", "run", "runs", "status", "watch", "gate", "cancel", "retry",
    "edit", "render", "dub", "download", "draft", "generate", "generations", "generation"];
  let cap = captureConsole();
  let code = await run(["studio", "--help"], { env: ENV });
  cap.restore();
  assert.equal(code, 0);
  const group = cap.logs.join("\n");
  for (const n of names) assert.match(group, new RegExp(`sdm studio ${n}\\b`), `group help lists ${n}`);
  assert.match(group, /opt-in "studio" scope/);
  assert.match(group, /never publishes/);

  cap = captureConsole();
  code = await run(["studio", "run", "--help"], { env: ENV });
  cap.restore();
  assert.equal(code, 0);
  assert.match(cap.logs.join("\n"), /^Usage: sdm studio run <agentId>/);
  assert.match(cap.logs.join("\n"), /--max-credits <N>/);

  cap = captureConsole();
  code = await run(["studio"], { env: ENV });
  cap.restore();
  assert.equal(code, 0);
  assert.match(cap.logs.join("\n"), /Usage: sdm studio <command>/);

  const unknown = await studio(["frobnicate"], () => ({ status: 200, body: {} }));
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /Unknown studio command frobnicate/);
  const secret = await studio(["--api-key=sdm_live_secret"], () => ({ status: 200, body: {} }));
  assert.equal(secret.code, 2);
  assert.doesNotMatch(secret.err, /sdm_live_secret/);
});

/* ---------------------------------------------------------------- ENG-577: still scenes of a finished video */

test("status of a finished video names the scenes shown as pictures because their clips broke, and how to make one move", async () => {
  const report = { scenes_as_stills: ["b2", "b3", "b5"], still_reasons: { b2: "expired", b5: "chosen" } }; // b3 was set to the still model
  const r = await studio(["status", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed", final: { asset_id: "as_final" }, report }) } }));
  assert.equal(r.code ?? 0, 0);
  assert.match(r.out, /Still pictures, because their clips broke: b2 \(nobody chose within 7 days\), b5 \(you finished with stills\)\n/);
  assert.match(r.out, new RegExp(`Make one move \\(priced first\\): sdm studio edit ${RUN} --action regenerate_clip --scene <id>`));
  assert.doesNotMatch(r.out, /b3/);
  const older = await studio(["status", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed", report: { scenes_as_stills: ["b2"] } }) } }));
  assert.match(older.out, /Still pictures, because their clips broke: b2\n/); // a report older than the reasons
  const none = await studio(["status", RUN], routes({ [`GET ${S}/runs/${RUN}`]: { status: 200, body: runView({ status: "completed", report: { scenes_as_stills: ["b3"], still_reasons: {} } }) } }));
  assert.doesNotMatch(none.out, /Still pictures/);
});
