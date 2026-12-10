import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.js";
import { installMockFetch, sse } from "../test-support/mock-fetch.js";
import { captureConsole } from "../test-support/capture-console.js";

// ASOS-873 part 2: the CLI reaches every v1 operation the SDKs reach (packages/connectors.json): workspaces, webhooks,
// RSS watches, goals, slots, delete, duplicate, regenerate, the assistant and a pack's event stream.

const API_KEY = "sdm_live_test0000000000000000000000000000000000";
const AUTH_ARGS = ["--api-key", API_KEY, "--url", "http://localhost:3400"];
const ENV = {
  SDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".sdm.json"),
  SMDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".smdm.json"),
};

/** Runs `sdm <args>` against `handler` (or `{ok: true}` for every call); returns the exit code, calls and output. */
async function sdm(args, handler = () => ({ status: 200, body: { ok: true } })) {
  const mock = installMockFetch(handler);
  const cap = captureConsole();
  try {
    const code = await run([...args, ...AUTH_ARGS], { env: ENV });
    return { code, calls: mock.calls, logs: cap.logs, errors: cap.errors };
  } finally {
    cap.restore();
    mock.restore();
  }
}

const CASES = [
  { args: ["workspaces"], method: "GET", path: "/api/v1/workspaces" },
  { args: ["workspaces", "list"], method: "GET", path: "/api/v1/workspaces" },
  { args: ["workspaces", "create", "Acme"], method: "POST", path: "/api/v1/workspaces", body: { name: "Acme" } },
  { args: ["workspaces", "rename", "ws_1", "Acme India"], method: "PATCH", path: "/api/v1/workspaces/ws_1", body: { name: "Acme India" } },
  { args: ["delete", "it_1", "--yes"], method: "DELETE", path: "/api/v1/items/it_1" },
  { args: ["duplicate", "it_1"], method: "POST", path: "/api/v1/items/it_1/duplicate" },
  { args: ["regenerate", "it_1", "--instruction", "shorter", "--yes"], method: "POST", path: "/api/v1/items/it_1/regenerate", body: { instruction: "shorter" } },
  { args: ["regenerate", "it_1", "--yes"], method: "POST", path: "/api/v1/items/it_1/regenerate", body: {} },
  { args: ["slots", "--count", "3"], method: "GET", path: "/api/v1/slots", query: "count=3" },
  { args: ["webhooks", "list"], method: "GET", path: "/api/v1/webhooks" },
  {
    args: ["webhooks", "create", "https://hooks.example.com/sdm", "--event", "pack.ready", "--event", "item.failed"], method: "POST",
    path: "/api/v1/webhooks", body: { url: "https://hooks.example.com/sdm", events: ["pack.ready", "item.failed"] },
  },
  { args: ["webhooks", "delete", "wh_1", "--yes"], method: "DELETE", path: "/api/v1/webhooks/wh_1" },
  { args: ["rss", "list"], method: "GET", path: "/api/v1/rss-watches" },
  {
    args: ["rss", "create", "https://blog.example.com/feed", "--label", "Blog", "--auto", "create"], method: "POST", path: "/api/v1/rss-watches",
    body: { feedUrl: "https://blog.example.com/feed", label: "Blog", autoCreate: "create" },
  },
  { args: ["rss", "delete", "rw_1", "--yes"], method: "DELETE", path: "/api/v1/rss-watches/rw_1" },
  { args: ["goals", "list"], method: "GET", path: "/api/v1/goals" },
  {
    args: ["goals", "create", "Reach", "--metric", "views", "--target", "10000", "--period", "week", "--platform", "x"], method: "POST",
    path: "/api/v1/goals", body: { name: "Reach", metric: "views", targetValue: 10000, period: "week", platform: "x" },
  },
  {
    args: ["assistant", "What", "should", "I", "post?", "--thread", "th_1", "--item", "it_1"], method: "POST", path: "/api/v1/assistant/chat",
    body: { message: "What should I post?", threadId: "th_1", context: { itemId: "it_1" } },
  },
];

test("each new command sends the request the SDK sends for its operation", async () => {
  for (const c of CASES) {
    for (const json of [false, true]) {
      const { code, calls, errors } = await sdm(json ? ["--json", ...c.args] : c.args);
      assert.equal(code, 0, `sdm ${c.args.join(" ")}: ${errors.join("\n")}`);
      assert.equal(calls.length, 1, c.args.join(" "));
      const [call] = calls;
      assert.deepEqual(
        { method: call.method, path: call.pathname, body: call.body, query: call.searchParams.toString() },
        { method: c.method, path: c.path, body: c.body, query: c.query ?? "" },
        c.args.join(" "),
      );
    }
  }
});

test("delete, regenerate and deleting a webhook or a feed ask first: without a terminal or --yes, nothing is sent", async () => {
  for (const args of [["delete", "it_1"], ["regenerate", "it_1"], ["webhooks", "delete", "wh_1"], ["rss", "delete", "rw_1"]]) {
    const { code, calls, errors } = await sdm(args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(calls.length, 0, args.join(" "));
    assert.match(errors.join("\n"), /--confirm \(or --yes\)/);
  }
});

test("a usage error is refused before any request", async () => {
  for (const args of [
    ["workspaces", "fly"],
    ["workspaces", "create"],
    ["workspaces", "rename", "ws_1"],
    ["webhooks", "create", "https://hooks.example.com/sdm"],
    ["webhooks", "create", "https://hooks.example.com/sdm", "--event", "pack.exploded"],
    ["rss", "create", "https://blog.example.com/feed", "--auto", "always"],
    ["goals", "create", "Reach", "--metric", "views", "--target", "1.5", "--period", "week"],
    ["goals", "create", "Reach", "--metric", "fame", "--target", "10", "--period", "week"],
    ["slots", "--count", "21"],
    ["assistant"],
    ["duplicate"],
    ["delete", "--yes"],
  ]) {
    const { code, calls } = await sdm(args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(calls.length, 0, args.join(" "));
  }
});

test("webhooks create prints the signing secret once; list never has one to print", async () => {
  const endpoint = { id: "wh_1", url: "https://hooks.example.com/sdm", events: ["pack.ready"], enabled: true, lastStatus: null, lastDeliveryAt: null, createdAt: 1 };
  const made = await sdm(["webhooks", "create", endpoint.url, "--event", "pack.ready"], () => ({ status: 201, body: { ...endpoint, secret: "whsec_abc" } }));
  assert.match(made.logs.join("\n"), /Signing secret \(shown only now; store it\): whsec_abc/);
  const listed = await sdm(["webhooks", "list"], () => ({ status: 200, body: { endpoints: [endpoint] } }));
  assert.doesNotMatch(listed.logs.join("\n"), /secret/i);
});

test("the assistant's proposed actions are listed, not done, and the thread is named to continue", async () => {
  const { logs, calls } = await sdm(["assistant", "Plan my week"], () => ({
    status: 200,
    body: { threadId: "th_9", message: { content: "Post the clip on Tuesday.", actions: [{ type: "suggest_schedule", itemId: "it_1", atIso: "2026-12-08T09:00:00Z" }] } },
  }));
  assert.equal(calls.length, 1);
  const out = logs.join("\n");
  assert.match(out, /Post the clip on Tuesday\./);
  assert.match(out, /Proposed \(not done; do it yourself if you agree\):\n {2}- suggest_schedule: \{"itemId":"it_1","atIso":"2026-12-08T09:00:00Z"\}/);
  assert.match(out, /--thread th_9/);
});

test("status --follow prints each change of the pack's progress, then its items; a failed pack exits 1", async () => {
  const pack = (status) => ({ id: "pk_1", status, title: "Launch", items: status === "ready" ? [{ id: "it_1", platform: "x", kind: "thread", status: "draft" }] : [] });
  const stream = (final) => ({
    status: 200,
    headers: { "content-type": "text/event-stream" },
    stream: [
      sse("status", { status: "generating", statusDetail: "writing", itemCount: 0 }),
      sse("status", { status: "generating", statusDetail: "writing", itemCount: 0 }),
      sse("status", { status: final, statusDetail: null, itemCount: final === "ready" ? 1 : 0 }),
      sse("done", { status: final, itemCount: final === "ready" ? 1 : 0 }),
    ],
  });
  for (const final of ["ready", "failed"]) {
    const { code, calls, logs } = await sdm(["status", "pk_1", "--follow"], ({ pathname }) =>
      pathname.endsWith("/events") ? stream(final) : { status: 200, body: pack(final) });
    assert.deepEqual(calls.map((c) => c.pathname), ["/api/v1/packs/pk_1/events", "/api/v1/packs/pk_1"]);
    const out = logs.join("\n");
    assert.equal(out.match(/Pack pk_1: generating \(writing\), 0 items/g)?.length, 1, "an unchanged status is printed once");
    assert.match(out, new RegExp(`Pack: pk_1 {2}Status: ${final}`));
    assert.equal(code, final === "failed" ? 1 : 0);
  }
  const plain = await sdm(["status", "pk_1"], () => ({ status: 200, body: pack("failed") }));
  assert.equal(plain.code, 0, "without --follow, status only reports");
  assert.equal(plain.calls.length, 1);
});

test("status --follow says when the stream's 15 minutes ran out, and shows the pack as it is", async () => {
  const { code, logs } = await sdm(["status", "pk_1", "--follow"], ({ pathname }) =>
    pathname.endsWith("/events")
      ? { status: 200, stream: [sse("status", { status: "generating", itemCount: 0 }), sse("done", { status: "timeout" })] }
      : { status: 200, body: { id: "pk_1", status: "generating", title: "Launch", items: [] } });
  assert.equal(code, 0);
  assert.match(logs.join("\n"), /Still not finished after 15 minutes; check again with sdm status pk_1 --follow/);
});
