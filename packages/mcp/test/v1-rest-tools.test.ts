/**
 * ASOS-873 part 2: the MCP reaches every v1 operation the SDKs reach. Each new tool sends the request the TS SDK sends
 * for the same operation (packages/connectors.json), and an action that cannot be undone, replaces content, spends
 * without a further call or sends the workspace's data out needs `confirmed_by_user: true` before any request.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ApiClient } from "../src/client.ts";
import { TOOLS, handleTool, ToolInputError } from "../src/tools.ts";

type Seen = { method: string; path: string; body: unknown; confirmed: string | undefined };

async function withServer(fn: (client: ApiClient, seen: Seen[]) => Promise<void>): Promise<void> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      seen.push({
        method: req.method ?? "",
        path: `${url.pathname}${url.search}`,
        body: raw ? JSON.parse(raw) : undefined,
        confirmed: req.headers["x-sdm-agent-confirmed"] as string | undefined,
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(new ApiClient({ apiKey: "sdm_live_test", baseUrl: `http://127.0.0.1:${port}` }), seen);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const yes = { confirmed_by_user: true };
/** tool, its arguments, and the request the TS SDK sends for the same operation; `confirm`: needs confirmed_by_user. */
const CASES: Array<{ tool: string; args: Record<string, unknown>; method: string; path: string; body?: unknown; confirm?: true }> = [
  { tool: "list_workspaces", args: {}, method: "GET", path: "/api/v1/workspaces" },
  { tool: "create_workspace", args: { name: "Acme", ...yes }, method: "POST", path: "/api/v1/workspaces", body: { name: "Acme" }, confirm: true },
  { tool: "rename_workspace", args: { workspace_id: "ws_1", name: "Acme India" }, method: "PATCH", path: "/api/v1/workspaces/ws_1", body: { name: "Acme India" } },
  { tool: "delete_item", args: { item_id: "it_1", ...yes }, method: "DELETE", path: "/api/v1/items/it_1", confirm: true },
  { tool: "duplicate_item", args: { item_id: "it_1" }, method: "POST", path: "/api/v1/items/it_1/duplicate" },
  {
    tool: "regenerate_item", args: { item_id: "it_1", instruction: "shorter", ...yes }, method: "POST", path: "/api/v1/items/it_1/regenerate",
    body: { instruction: "shorter" }, confirm: true,
  },
  { tool: "list_slots", args: { count: 3 }, method: "GET", path: "/api/v1/slots?count=3" },
  { tool: "list_webhooks", args: {}, method: "GET", path: "/api/v1/webhooks" },
  {
    tool: "create_webhook", args: { url: "https://hooks.example.com/sdm", events: ["pack.ready"], ...yes }, method: "POST", path: "/api/v1/webhooks",
    body: { url: "https://hooks.example.com/sdm", events: ["pack.ready"] }, confirm: true,
  },
  { tool: "delete_webhook", args: { webhook_id: "wh_1", ...yes }, method: "DELETE", path: "/api/v1/webhooks/wh_1", confirm: true },
  { tool: "list_rss_watches", args: {}, method: "GET", path: "/api/v1/rss-watches" },
  {
    tool: "create_rss_watch", args: { feed_url: "https://blog.example.com/feed", label: "Blog", auto_create: "create", ...yes }, method: "POST",
    path: "/api/v1/rss-watches", body: { feedUrl: "https://blog.example.com/feed", label: "Blog", autoCreate: "create" }, confirm: true,
  },
  { tool: "delete_rss_watch", args: { watch_id: "rw_1", ...yes }, method: "DELETE", path: "/api/v1/rss-watches/rw_1", confirm: true },
  { tool: "list_goals", args: {}, method: "GET", path: "/api/v1/goals" },
  {
    tool: "create_goal", args: { name: "Reach", metric: "views", target_value: 10000, period: "week", platform: "x" }, method: "POST", path: "/api/v1/goals",
    body: { name: "Reach", metric: "views", targetValue: 10000, period: "week", platform: "x" },
  },
];

test("each new tool is listed, and sends the request the SDK sends for its operation", async () => {
  const names = new Set(TOOLS.map((t) => t.name));
  for (const c of CASES) assert.ok(names.has(c.tool as never), `${c.tool} is not listed`);
  await withServer(async (client, seen) => {
    for (const c of CASES) {
      await handleTool(client, c.tool, c.args);
      const got = seen.at(-1)!;
      assert.deepEqual({ method: got.method, path: got.path, body: got.body }, { method: c.method, path: c.path, body: c.body }, c.tool);
      assert.equal(got.confirmed, c.confirm ? "true" : undefined, `${c.tool}: X-SDM-Agent-Confirmed`);
    }
    assert.equal(seen.length, CASES.length);
  });
});

test("an action that cannot be undone or sends data out is refused without confirmed_by_user, before any request", async () => {
  const guarded = CASES.filter((c) => c.confirm);
  assert.deepEqual(guarded.map((c) => c.tool).sort(), [
    "create_rss_watch", "create_webhook", "create_workspace", "delete_item", "delete_rss_watch", "delete_webhook", "regenerate_item",
  ]);
  await withServer(async (client, seen) => {
    for (const c of guarded) {
      for (const flag of [undefined, false, "true"]) {
        const args = { ...c.args, confirmed_by_user: flag };
        await assert.rejects(handleTool(client, c.tool, args), (err: unknown) => {
          assert.ok(err instanceof ToolInputError, `${c.tool}: ${String(err)}`);
          assert.match((err as Error).message, /confirmed_by_user must be exactly true.*No request was sent/s);
          return true;
        });
      }
      const schema = TOOLS.find((t) => t.name === c.tool)!.inputSchema as { required?: readonly string[]; properties: Record<string, { const?: unknown }> };
      assert.ok(schema.required?.includes("confirmed_by_user"), `${c.tool}: schema requires confirmed_by_user`);
      assert.equal(schema.properties.confirmed_by_user?.const, true);
    }
    assert.equal(seen.length, 0);
  });
});

test("a missing name, URL or feed is refused before any request; an empty instruction is not sent", async () => {
  await withServer(async (client, seen) => {
    for (const [tool, args] of [
      ["create_goal", { metric: "views", target_value: 5, period: "week" }],
      ["create_workspace", { name: " ", ...yes }],
      ["rename_workspace", { workspace_id: "ws_1" }],
      ["create_webhook", { events: ["pack.ready"], ...yes }],
      ["create_webhook", { url: "https://hooks.example.com/sdm", events: [], ...yes }],
      ["create_rss_watch", { ...yes }],
      ["delete_item", { item_id: "..", ...yes }],
    ] as const) {
      await assert.rejects(handleTool(client, tool, args as Record<string, unknown>), ToolInputError, tool);
    }
    assert.equal(seen.length, 0);
    await handleTool(client, "regenerate_item", { item_id: "it_1", instruction: "  ", ...yes });
    assert.deepEqual(seen.at(-1)!.body, {});
  });
});
