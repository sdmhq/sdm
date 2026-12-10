// ASOS-990.1: whats_new and list_capabilities, in every tool set (the directory's `core` set too).
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { ApiClient } from "../src/client.ts";
import { TOOLS, handleTool } from "../src/tools.ts";
import { TOOL_ANNOTATIONS } from "../src/annotations.ts";
import { SERVER_INSTRUCTIONS } from "../src/meta.ts";

type Handler = (req: IncomingMessage, url: URL, body: unknown, res: ServerResponse) => void;

async function withApi(handler: Handler, fn: (client: ApiClient, calls: string[]) => Promise<void>): Promise<void> {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += String(c)));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      calls.push(`${req.method} ${url.pathname}${url.search}${raw ? ` ${raw}` : ""}`);
      res.setHeader("content-type", "application/json");
      handler(req, url, raw ? JSON.parse(raw) : undefined, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  try {
    await fn(client, calls);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const entry = (id: string, seen = false) => ({ id, date: id.slice(0, 10), title: id, body: "b", capabilities: ["product-news"], major: false, seen });

test("both tools are in TOOLS (so in the core directory set), never destructive, and named in the server instructions", () => {
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes("whats_new") && names.includes("list_capabilities"));
  // list_capabilities changes nothing. whats_new records what this person has seen, so it is not read-only (OpenAI's
  // scan, ASOS-995), but it never deletes, spends or sends anything, and a second call changes nothing more.
  assert.equal(TOOL_ANNOTATIONS.list_capabilities.readOnlyHint, true);
  assert.equal(TOOL_ANNOTATIONS.whats_new.readOnlyHint, false);
  assert.equal(TOOL_ANNOTATIONS.whats_new.idempotentHint, true);
  for (const n of ["whats_new", "list_capabilities"] as const) {
    assert.equal(TOOL_ANNOTATIONS[n].destructiveHint, false, n);
    assert.match(SERVER_INSTRUCTIONS, new RegExp(n));
  }
  // The existing promise stays first and unchanged.
  assert.match(SERVER_INSTRUCTIONS, /^SDM \(Social Digital Marketer\) drafts, schedules and publishes/);
  assert.match(SERVER_INSTRUCTIONS, /Nothing is ever published without a person's approval/);
});

test("whats_new lists the unseen entries and records the newest as seen", async () => {
  await withApi(
    (req, url, _body, res) => {
      if (req.method === "GET" && url.pathname === "/api/v1/news") res.end(JSON.stringify({ entries: [entry("2026-12-09-b"), entry("2026-12-08-a")], unseenCount: 2, lastSeenId: null }));
      else if (req.method === "POST" && url.pathname === "/api/v1/news/seen") res.end(JSON.stringify({ lastSeenId: "2026-12-09-b", unseenCount: 0 }));
      else res.writeHead(404).end("{}");
    },
    async (client, calls) => {
      const out = (await handleTool(client, "whats_new", {})) as { entries: unknown[]; unseenBefore: number; unseenNow: number };
      assert.equal(out.entries.length, 2);
      assert.equal(out.unseenBefore, 2);
      assert.equal(out.unseenNow, 0);
      assert.deepEqual(calls, ["GET /api/v1/news?unseen=true", 'POST /api/v1/news/seen {"id":"2026-12-09-b"}']);
    },
  );
});

test("whats_new with all: true lists everything; nothing unseen means no write", async () => {
  await withApi(
    (req, url, _body, res) => {
      if (req.method === "GET" && url.pathname === "/api/v1/news") res.end(JSON.stringify({ entries: [entry("2026-12-09-b", true)], unseenCount: 0, lastSeenId: "2026-12-09-b" }));
      else res.writeHead(404).end("{}");
    },
    async (client, calls) => {
      const out = (await handleTool(client, "whats_new", { all: true, limit: 5 })) as { entries: unknown[]; unseenNow: number };
      assert.equal(out.entries.length, 1);
      assert.equal(out.unseenNow, 0);
      assert.deepEqual(calls, ["GET /api/v1/news?limit=5"]);
    },
  );
});

test("list_capabilities passes the filters and returns the catalog and the ways of working", async () => {
  await withApi(
    (_req, url, _body, res) => {
      if (url.pathname === "/api/v1/capabilities") res.end(JSON.stringify({ version: 1, features: {}, catalog: [{ id: "approvals" }], waysOfWorking: [{ surface: "mcp" }] }));
      else res.writeHead(404).end("{}");
    },
    async (client, calls) => {
      const out = await handleTool(client, "list_capabilities", { category: "review", surface: "mcp" });
      assert.deepEqual(out, { capabilities: [{ id: "approvals" }], waysOfWorking: [{ surface: "mcp" }] });
      assert.deepEqual(calls, ["GET /api/v1/capabilities?category=review&surface=mcp"]);
    },
  );
});
