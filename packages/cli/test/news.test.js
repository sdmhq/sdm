import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.js";
import { NEWS_CHECK_INTERVAL_MS, newsCheckPath, newsNoticeLine, newsNoticeWanted } from "../src/lib/newsNotice.js";
import { installMockFetch } from "../test-support/mock-fetch.js";
import { captureConsole } from "../test-support/capture-console.js";

// ASOS-990.1: `sdm whats-new`, `sdm capabilities` with the catalog, and the once-a-day news line on stderr.

const API_KEY = "sdm_live_test0000000000000000000000000000000000";
const AUTH_ARGS = ["--api-key", API_KEY, "--url", "http://localhost:3400"];
const ENV = {
  SDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".sdm.json"),
  SMDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".smdm.json"),
};
const ENTRY = (id, seen = false) => ({ id, date: id.slice(0, 10), title: `Title ${id}`, body: `Body ${id}`, capabilities: ["product-news"], major: false, seen });

const routes = (map) => (call) => {
  const r = map[`${call.method} ${call.pathname}`];
  if (!r) return { status: 599, body: { error: `unexpected ${call.method} ${call.pathname}` } };
  return typeof r === "function" ? r(call) : r;
};

async function cli(args, handler) {
  const mock = installMockFetch(handler);
  const cap = captureConsole();
  try {
    const code = await run([...args, ...AUTH_ARGS], { env: ENV });
    return { code, calls: mock.calls, out: cap.logs.join("\n"), err: cap.errors.join("\n") };
  } finally {
    mock.restore();
    cap.restore();
  }
}

test("whats-new shows the unseen entries and marks the newest one seen", async () => {
  const r = await cli(["whats-new"], routes({
    "GET /api/v1/news": { status: 200, body: { entries: [ENTRY("2026-12-09-b"), ENTRY("2026-12-08-a")], unseenCount: 2, lastSeenId: null } },
    "POST /api/v1/news/seen": { status: 200, body: { lastSeenId: "2026-12-09-b", unseenCount: 0 } },
  }));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls[0].searchParams.get("unseen"), "true");
  assert.deepEqual(r.calls[1].body, { id: "2026-12-09-b" });
  assert.match(r.out, /2026-12-09 {2}Title 2026-12-09-b\n {2}Body 2026-12-09-b/);
  assert.match(r.out, /Title 2026-12-08-a/);
});

test("whats-new with nothing unseen says so and records nothing", async () => {
  const r = await cli(["whats-new"], routes({ "GET /api/v1/news": { status: 200, body: { entries: [], unseenCount: 0, lastSeenId: "x" } } }));
  assert.equal(r.code, 0);
  assert.equal(r.calls.length, 1);
  assert.match(r.out, /Nothing new since you last looked/);
});

test("whats-new --all --json lists everything as JSON, marks the unseen newest, and checks --limit", async () => {
  const r = await cli(["whats-new", "--all", "--limit", "5", "--json"], routes({
    "GET /api/v1/news": { status: 200, body: { entries: [ENTRY("2026-12-09-b"), ENTRY("2026-12-08-a", true)], unseenCount: 1, lastSeenId: "2026-12-08-a" } },
    "POST /api/v1/news/seen": { status: 200, body: { lastSeenId: "2026-12-09-b", unseenCount: 0 } },
  }));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls[0].searchParams.get("unseen"), null);
  assert.equal(r.calls[0].searchParams.get("limit"), "5");
  assert.equal(JSON.parse(r.out).entries.length, 2);
  const bad = await cli(["whats-new", "--limit", "0"], () => ({ status: 599, body: {} }));
  assert.equal(bad.code, 2);
  assert.equal(bad.calls.length, 0);
});

test("capabilities lists the catalog with its commands, then the features; --category narrows it", async () => {
  const body = {
    version: 1,
    features: { ai_studio_access: { enabled: true, reason: "ok" } },
    catalog: [{ id: "approvals", title: "Review and approval", category: "review", summary: "Send drafts for review.", cli: ["submit", "approve"] }],
    waysOfWorking: [],
  };
  const all = await cli(["capabilities"], routes({ "GET /api/v1/capabilities": { status: 200, body } }));
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /Review and approval[\s\S]*review[\s\S]*sdm submit, sdm approve/);
  assert.match(all.out, /ai_studio_access[\s\S]*yes/);
  const one = await cli(["capabilities", "--category", "review"], routes({ "GET /api/v1/capabilities": { status: 200, body } }));
  assert.equal(one.calls[0].searchParams.get("category"), "review");
  assert.doesNotMatch(one.out, /ai_studio_access/);
  const bad = await cli(["capabilities", "--category", "nope"], () => ({ status: 599, body: {} }));
  assert.equal(bad.code, 2);
});

test("the news line is wanted only on a terminal, without --json, with a key, unless SDM_NO_NEWS=1", () => {
  const base = { env: {}, jsonMode: false, command: "list", isTTY: true, auth: { apiKey: "k" } };
  assert.equal(newsNoticeWanted(base), true);
  assert.equal(newsNoticeWanted({ ...base, env: { SDM_NO_NEWS: "1" } }), false);
  assert.equal(newsNoticeWanted({ ...base, jsonMode: true }), false);
  assert.equal(newsNoticeWanted({ ...base, isTTY: false }), false);
  assert.equal(newsNoticeWanted({ ...base, auth: { apiKey: "" } }), false);
  assert.equal(newsNoticeWanted({ ...base, command: "whats-new" }), false);
});

test("the news line checks at most once a day, never throws, and says nothing when the check fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-news-"));
  const env = { SDM_CONFIG_PATH: join(dir, "config.json") };
  const auth = { apiKey: "k", baseUrl: "http://localhost:3400" };
  try {
    let asked = 0;
    const answer = (unseenCount) => async () => {
      asked++;
      return { entries: [], unseenCount };
    };
    const now = 1_800_000_000_000;
    assert.match(await newsNoticeLine({ env, auth, now, request: answer(3) }), /3 new updates[\s\S]*sdm whats-new[\s\S]*SDM_NO_NEWS=1/);
    assert.equal(JSON.parse(readFileSync(newsCheckPath(env), "utf8")).checkedAt, now);
    assert.equal(await newsNoticeLine({ env, auth, now: now + 1000, request: answer(3) }), null);
    assert.equal(asked, 1);
    const later = now + NEWS_CHECK_INTERVAL_MS + 1;
    assert.equal(await newsNoticeLine({ env, auth, now: later, request: answer(0) }), null);
    const failing = async () => {
      throw new Error("down");
    };
    writeFileSync(newsCheckPath(env), "not json");
    assert.equal(await newsNoticeLine({ env, auth, now: later + NEWS_CHECK_INTERVAL_MS + 1, request: failing }), null);
    assert.equal(asked, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // No writable place for the check time: no check at all (never one per command).
  let asked = 0;
  const line = await newsNoticeLine({ env: ENV, auth, request: async () => (asked++, { unseenCount: 1 }) });
  assert.equal(line, null);
  assert.equal(asked, 0);
});
