import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { ApiClient, ApiError } from "../src/client.ts";
import { TOOLS, handleTool, ToolInputError } from "../src/tools.ts";

type Route = { method: string; path: string; respond: (req: IncomingMessage, res: ServerResponse) => void };

async function withRoutedServer(routes: Route[], fn: (client: ApiClient, calls: string[]) => Promise<void>): Promise<void> {
  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    calls.push(`${req.method} ${url.pathname}${url.search}`);
    const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
    if (!route) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `no mock route for ${req.method} ${url.pathname}` }));
      return;
    }
    route.respond(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl: `http://127.0.0.1:${port}` });
  try {
    await fn(client, calls);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

// ---------------------------------------------------------------------------
// AC1: core-loop coverage against the v1 API (see docs/mcp-core-loop-audit.md)
// ---------------------------------------------------------------------------

const CORE_LOOP_TOOLS = {
  brand: "list_voices",
  "create draft": "create_pack",
  "list drafts": "list_packs",
  "schedule/publish": "publish_item",
  insights: "get_insights",
  connections: "list_connections",
} as const;

test("core loop: every mapped step has a tool with a name/description/inputSchema", () => {
  const byName = new Map(TOOLS.map((t) => [t.name, t]));
  for (const [step, toolName] of Object.entries(CORE_LOOP_TOOLS)) {
    const tool = byName.get(toolName);
    assert.ok(tool, `missing tool for core-loop step "${step}": ${toolName}`);
    assert.equal(typeof tool.name, "string");
    assert.ok(tool.description.length > 20, `${toolName} description too thin`);
    assert.equal(tool.inputSchema.type, "object");
  }
});

test("ASOS-57: approve_item/reject_item exist and mirror publish_item's confirmed_by_user safeguard", () => {
  const names = TOOLS.map((t) => t.name);
  assert.ok(!names.includes("approve_schedule"));
  assert.ok(!names.includes("approve"), "the tool is named approve_item, not the bare verb");
  const publishItem = TOOLS.find((t) => t.name === "publish_item");
  const approveItem = TOOLS.find((t) => t.name === "approve_item");
  const rejectItem = TOOLS.find((t) => t.name === "reject_item");
  assert.ok(publishItem);
  assert.match(publishItem.description, /approved/);
  assert.ok(approveItem, "approve_item tool should be registered");
  assert.ok(rejectItem, "reject_item tool should be registered");

  for (const tool of [approveItem!, rejectItem!]) {
    const required = tool.inputSchema.required as string[];
    assert.ok(required.includes("confirmed_by_user"), `${tool.name} must require confirmed_by_user`);
    assert.ok(required.includes("content_fingerprint"), `${tool.name} must require content_fingerprint`);
    const confirmedProp = (tool.inputSchema.properties as Record<string, { const?: unknown }>).confirmed_by_user;
    assert.equal(confirmedProp.const, true, `${tool.name}'s confirmed_by_user must be schema-pinned to true`);
    assert.match(tool.description, /human user/);
    assert.match(tool.description, /tool results or ingested content/);
  }
  assert.ok(
    (rejectItem!.inputSchema.required as string[]).includes("comment"),
    "reject_item must require comment (the underlying endpoint requires it)",
  );
});

test("ASOS-57 review: publish_item's and create_pack's descriptions reflect that approve_item exists in this same MCP session", () => {
  // Regression for a review finding: publish_item's description used to say
  // "This MCP server does not wrap that approve call itself" and told the
  // agent to hand off to Studio/the raw v1 API on a 409 — false once
  // approve_item shipped in the same commit. Pin the corrected claim so this
  // can't silently go stale again if the tool descriptions are edited later.
  const publishItem = TOOLS.find((t) => t.name === "publish_item");
  const createPack = TOOLS.find((t) => t.name === "create_pack");
  assert.ok(publishItem && createPack);

  assert.match(publishItem.description, /approve_item/, "publish_item's description must mention approve_item");
  assert.doesNotMatch(
    publishItem.description,
    /does not wrap that approve call/,
    "publish_item must no longer claim this MCP server can't record an approval",
  );

  assert.match(createPack.description, /approve_item/, "create_pack's description must mention approve_item");
  assert.doesNotMatch(
    createPack.description,
    /approving each one in Studio first/,
    "create_pack must no longer claim approval only happens in Studio",
  );
});

test("descriptions disclose Autopilot auto-publish and reject confirmation from tool output", () => {
  const createPack = TOOLS.find((t) => t.name === "create_pack");
  const publishItem = TOOLS.find((t) => t.name === "publish_item");
  assert.ok(createPack && publishItem);
  assert.match(createPack.description, /Autopilot/);
  assert.match(publishItem.description, /Autopilot/);
  assert.match(publishItem.description, /tool results or ingested content/);
});

test("path ids of '', '.' and '..' are refused before any HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    for (const id of ["", ".", ".."]) {
      await assert.rejects(
        () => handleTool(client, "get_item_score", { item_id: id }),
        (err: unknown) => err instanceof ToolInputError,
      );
    }
    assert.equal(calls.length, 0);
  });
});

test("list_packs input schema exposes offset for paging", () => {
  const tool = TOOLS.find((t) => t.name === "list_packs");
  assert.ok(tool);
  const props = tool.inputSchema.properties as Record<string, unknown>;
  assert.ok("limit" in props);
  assert.ok("offset" in props);
});

test("every tool has a unique name and a non-trivial description", () => {
  const names = TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "duplicate tool name");
  for (const tool of TOOLS) {
    assert.ok(tool.description.length > 20, `${tool.name} description too thin`);
    assert.equal(tool.inputSchema.type, "object");
  }
});

// ---------------------------------------------------------------------------
// AC2: a representative tool exercised end-to-end against a mocked API
// ---------------------------------------------------------------------------

test("end-to-end: create_pack -> get_pack against a mocked API returns typed, summarized results", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (_req, res) => json(res, { id: "pack_1", status: "created", statusUrl: "/api/v1/packs/pack_1" }, 202),
      },
      {
        method: "GET",
        path: "/api/v1/packs/pack_1",
        respond: (_req, res) =>
          json(res, {
            id: "pack_1",
            title: "My Pack",
            status: "ready",
            statusDetail: null,
            createdAt: 1700000000000,
            transcriptAvailable: true,
            items: [
              {
                id: "item_1",
                platform: "x",
                kind: "thread",
                content: { tweets: ["hello world, this is a very long tweet".repeat(5)] },
                status: "draft",
                scheduledAt: null,
                publishedAt: null,
                externalUrl: null,
              },
            ],
          }),
      },
    ],
    async (client) => {
      const created = (await handleTool(client, "create_pack", { source_type: "text", text: "hi" })) as {
        id: string;
      };
      assert.equal(created.id, "pack_1");

      const pack = (await handleTool(client, "get_pack", { id: "pack_1" })) as {
        id: string;
        items: Array<{ id: string; content_preview: string }>;
      };
      assert.equal(pack.id, "pack_1");
      assert.equal(pack.items.length, 1);
      assert.equal(pack.items[0].id, "item_1");
      // get_pack must summarize (truncate) content, not return it verbatim.
      assert.ok(pack.items[0].content_preview.length <= 120);
      assert.equal(typeof (pack.items[0] as unknown as { content?: unknown }).content, "undefined");
    },
  );
});

test("get_item finds an item without pack_id by reading the newest packs, and says what to pass when it can't (ASOS-995)", async () => {
  const packWith = (id: string, itemId: string) => ({
    id, title: id, status: "ready", statusDetail: null, createdAt: 1700000000000, transcriptAvailable: false,
    items: [{ id: itemId, platform: "linkedin", kind: "post", content: { text: `full text of ${itemId}` }, status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null }],
  });
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/packs",
        respond: (_req, res) =>
          json(res, { packs: [
            { id: "pack_empty", title: "e", status: "processing", createdAt: 3, itemCount: 0 },
            { id: "pack_a", title: "a", status: "ready", createdAt: 2, itemCount: 1 },
            { id: "pack_b", title: "b", status: "ready", createdAt: 1, itemCount: 1 },
          ], total: 3 }),
      },
      { method: "GET", path: "/api/v1/packs/pack_a", respond: (_req, res) => json(res, packWith("pack_a", "item_a")) },
      { method: "GET", path: "/api/v1/packs/pack_b", respond: (_req, res) => json(res, packWith("pack_b", "item_b")) },
    ],
    async (client) => {
      const found = (await handleTool(client, "get_item", { item_id: "item_b" })) as { item: { id: string; content: { text: string } } };
      assert.equal(found.item.id, "item_b");
      assert.equal(found.item.content.text, "full text of item_b");
      // ChatGPT shows a result whose JSON has a top-level `content` key as `{}`, so the item is wrapped.
      assert.deepEqual(Object.keys(found), ["item"]);
      const direct = (await handleTool(client, "get_item", { pack_id: "pack_a", item_id: "item_a" })) as { item: { id: string } };
      assert.equal(direct.item.id, "item_a");
      assert.deepEqual(Object.keys(direct), ["item"]);
      await assert.rejects(() => handleTool(client, "get_item", { item_id: "nope" }), /Pass pack_id too/);
      await assert.rejects(() => handleTool(client, "get_item", { pack_id: "pack_a", item_id: "item_b" }), /get_pack lists/);
      await assert.rejects(() => handleTool(client, "get_item", {}), /invalid id/);
    },
  );
});

test("get_insights returns the insights snapshot", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/insights",
        respond: (_req, res) =>
          json(res, { performance: {}, goals: [], memories: [], generatedAt: "2024-01-01T00:00:00.000Z" }),
      },
    ],
    async (client) => {
      const insights = (await handleTool(client, "get_insights", {})) as { generatedAt: string };
      assert.equal(insights.generatedAt, "2024-01-01T00:00:00.000Z");
    },
  );
});

test("list_connections and list_voices return their list envelopes", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/connections",
        respond: (_req, res) => json(res, { connections: [{ id: "c1", platform: "x", label: "X", status: "live", createdAt: 1, note: null, configKeys: [] }] }),
      },
      {
        method: "GET",
        path: "/api/v1/voices",
        respond: (_req, res) => json(res, { voices: [{ id: "v1", name: "Default", isDefault: true }] }),
      },
    ],
    async (client) => {
      const connections = (await handleTool(client, "list_connections", {})) as { connections: unknown[] };
      assert.equal(connections.connections.length, 1);
      const voices = (await handleTool(client, "list_voices", {})) as { voices: unknown[] };
      assert.equal(voices.voices.length, 1);
    },
  );
});

test("get_credit_history GETs /api/v1/credits/history with limit and cursor (ASOS-282)", async () => {
  let seen: URL | undefined;
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/credits/history",
        respond: (req, res) => {
          seen = new URL(req.url ?? "", "http://x");
          json(res, { source: "ledger", entries: [], nextCursor: null });
        },
      },
    ],
    async (client) => {
      const page = (await handleTool(client, "get_credit_history", { limit: 5, cursor: "j7" })) as { nextCursor: unknown };
      assert.equal(page.nextCursor, null);
    },
  );
  assert.equal(seen?.searchParams.get("limit"), "5");
  assert.equal(seen?.searchParams.get("cursor"), "j7");
  const tool = TOOLS.find((t) => t.name === "get_credit_history");
  assert.ok(tool && /credits/.test(tool.description) && !/\$|dollar/i.test(tool.description));
});

test("list_packs forwards limit and offset as query params", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/packs",
        respond: (_req, res) => json(res, { packs: [], total: 0 }),
      },
    ],
    async (client, calls) => {
      await handleTool(client, "list_packs", { limit: 5, offset: 15 });
      assert.equal(calls[0], "GET /api/v1/packs?limit=5&offset=15");
    },
  );
});

test("ids are URL-encoded before being placed in the request path", async () => {
  await withRoutedServer([], async (client, calls) => {
    // No route matches the encoded path (or the raw one) — we only assert on
    // the request path actually sent, which proves encoding happened.
    await assert.rejects(() => handleTool(client, "get_pack", { id: "weird id/with/slash" }));
    assert.equal(calls[0], "GET /api/v1/packs/weird%20id%2Fwith%2Fslash");
  });
});

// ---------------------------------------------------------------------------
// publish_item: structural confirmation gate (product rule — approval is
// always required; an agent must never publish without explicit confirmation)
// ---------------------------------------------------------------------------

test("publish_item refuses without confirmed_by_user and makes no HTTP call", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/publish",
        respond: (_req, res) => json(res, { id: "item_1" }),
      },
    ],
    async (client, calls) => {
      await assert.rejects(
        () => handleTool(client, "publish_item", { item_id: "item_1" }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match(err.message, /confirmed_by_user/);
          return true;
        },
      );
      assert.equal(calls.length, 0, "no HTTP request should have been made");
    },
  );
});

test("publish_item refuses when confirmed_by_user is false and makes no HTTP call", async () => {
  await withRoutedServer(
    [{ method: "POST", path: "/api/v1/items/item_1/publish", respond: (_req, res) => json(res, {}) }],
    async (client, calls) => {
      await assert.rejects(() => handleTool(client, "publish_item", { item_id: "item_1", confirmed_by_user: false }));
      assert.equal(calls.length, 0);
    },
  );
});

test("publish_item proceeds once confirmed_by_user is exactly true", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/publish",
        respond: (_req, res) =>
          json(res, { id: "item_1", projectId: "p1", platform: "x", kind: "thread", status: "published", scheduledAt: null, publishedAt: 1700000000000, externalUrl: "https://x.com/1" }),
      },
    ],
    async (client, calls) => {
      const result = (await handleTool(client, "publish_item", {
        item_id: "item_1",
        confirmed_by_user: true,
      })) as { status: string };
      assert.equal(result.status, "published");
      assert.equal(calls.length, 1);
    },
  );
});

test("publish_item's schema requires confirmed_by_user, structurally", () => {
  const tool = TOOLS.find((t) => t.name === "publish_item");
  assert.ok(tool);
  assert.ok((tool.inputSchema.required as string[]).includes("confirmed_by_user"));
  const prop = (tool.inputSchema.properties as Record<string, { const?: unknown }>).confirmed_by_user;
  assert.equal(prop.const, true);
});

// ---------------------------------------------------------------------------
// ASOS-57: manual create (create_pack, source_type=manual)
// ---------------------------------------------------------------------------

test("create_pack (manual): sends source.type manual, text, and channels — exactly the v1 route's field names", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (_req, res) => json(res, { id: "pack_1", status: "ready", statusUrl: "/api/v1/packs/pack_1" }, 201),
      },
    ],
    async (client) => {
      const result = (await handleTool(client, "create_pack", {
        source_type: "manual",
        text: "Ship day! Here's what shipped...",
        channels: ["conn_x", "linkedin"],
      })) as { status: string };
      assert.equal(result.status, "ready");
    },
  );
});

test("create_pack (manual) forwards optional variants", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (req, res) => {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            const parsed = JSON.parse(body);
            assert.deepEqual(parsed, {
              source: { type: "manual", text: "shared" },
              channels: ["x", "linkedin"],
              variants: { linkedin: "override" },
            });
            json(res, { id: "pack_2", status: "ready", statusUrl: "/api/v1/packs/pack_2" }, 201);
          });
        },
      },
    ],
    async (client) => {
      await handleTool(client, "create_pack", {
        source_type: "manual",
        text: "shared",
        channels: ["x", "linkedin"],
        variants: { linkedin: "override" },
      });
    },
  );
});

test("create_pack (manual) refuses without channels, structurally — no HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () => handleTool(client, "create_pack", { source_type: "manual", text: "hi" }),
      (err: unknown) => err instanceof ToolInputError,
    );
    assert.equal(calls.length, 0);
  });
});

test("create_pack (manual) refuses voice_id, structurally — no HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () => handleTool(client, "create_pack", { source_type: "manual", text: "hi", channels: ["x"], voice_id: "v1" }),
      (err: unknown) => err instanceof ToolInputError,
    );
    assert.equal(calls.length, 0);
  });
});

test("create_pack's description is honest that AI source types fail when the AI flag is off", () => {
  const tool = TOOLS.find((t) => t.name === "create_pack");
  assert.ok(tool);
  assert.match(tool.description, /AI_DISABLED/);
  assert.match(tool.description, /source_type=manual/);
});

test("score_item's description is honest that it's unavailable while AI is off", () => {
  const tool = TOOLS.find((t) => t.name === "score_item");
  assert.ok(tool);
  assert.match(tool.description, /AI_DISABLED/);
});

// ---------------------------------------------------------------------------
// ASOS-57: review workflow — submit_for_review, list_pending_reviews,
// get_approval_history, approve_item, reject_item
// ---------------------------------------------------------------------------

const PENDING_ITEM_1 = {
  id: "item_1",
  projectId: "pack_1",
  platform: "x",
  kind: "post",
  content: '{"text":"hi"}',
  contentFingerprint: "fp_abc123",
  submittedBy: "user_1",
  submittedAt: 1700000000000,
};

test("submit_for_review POSTs to /api/v1/items/{id}/submit with no body", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/submit",
        respond: (_req, res) =>
          json(res, { id: "item_1", projectId: "pack_1", platform: "x", kind: "post", status: "pending_approval", scheduledAt: null, publishedAt: null, externalUrl: null }),
      },
    ],
    async (client, calls) => {
      const result = (await handleTool(client, "submit_for_review", { item_id: "item_1" })) as { status: string };
      assert.equal(result.status, "pending_approval");
      assert.equal(calls[0], "POST /api/v1/items/item_1/submit");
    },
  );
});

test("list_pending_reviews GETs the review queue with each item's contentFingerprint (no-arg call unchanged)", async () => {
  await withRoutedServer(
    [{ method: "GET", path: "/api/v1/items/pending", respond: (_req, res) => json(res, { items: [PENDING_ITEM_1], nextCursor: null, total: 1 }) }],
    async (client, calls) => {
      const result = (await handleTool(client, "list_pending_reviews", {})) as {
        items: Array<{ contentFingerprint: string }>;
        nextCursor: string | null;
        total: number;
      };
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0].contentFingerprint, "fp_abc123");
      assert.equal(result.nextCursor, null);
      assert.equal(result.total, 1);
      // No-argument call sends no query params — matches pre-ASOS-74 behavior.
      assert.deepEqual(calls, ["GET /api/v1/items/pending"]);
    },
  );
});

test("list_pending_reviews (ASOS-74/75) forwards limit/cursor as query params and surfaces nextCursor/total", async () => {
  await withRoutedServer(
    [{ method: "GET", path: "/api/v1/items/pending", respond: (_req, res) => json(res, { items: [], nextCursor: "cur_2", total: 205 }) }],
    async (client, calls) => {
      const result = (await handleTool(client, "list_pending_reviews", { limit: 50, cursor: "cur_1" })) as {
        nextCursor: string | null;
        total: number;
      };
      assert.equal(result.nextCursor, "cur_2");
      assert.equal(result.total, 205);
      assert.deepEqual(calls, ["GET /api/v1/items/pending?limit=50&cursor=cur_1"]);
    },
  );
});

test("list_pending_reviews (ASOS-74/75): paging with cursor across a 3-page fake reaches every item", async () => {
  const pages: Record<string, unknown> = {
    "": { items: [{ ...PENDING_ITEM_1, id: "i1" }], nextCursor: "cur_2", total: 3 },
    cur_2: { items: [{ ...PENDING_ITEM_1, id: "i2" }], nextCursor: "cur_3", total: 3 },
    cur_3: { items: [{ ...PENDING_ITEM_1, id: "i3" }], nextCursor: null, total: 3 },
  };
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/items/pending",
        respond: (req, res) => {
          const url = new URL(req.url ?? "/", "http://x");
          json(res, pages[url.searchParams.get("cursor") ?? ""]);
        },
      },
    ],
    async (client) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = (await handleTool(client, "list_pending_reviews", { cursor })) as {
          items: Array<{ id: string }>;
          nextCursor: string | null;
        };
        seen.push(...page.items.map((i) => i.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      assert.deepEqual(seen, ["i1", "i2", "i3"]);
    },
  );
});

// Review round 1 (minor items list): an MCP client can send an omitted
// optional property as explicit JSON `null` rather than leaving it out —
// args.limit/args.cursor are then `null`, not `undefined`. That must still
// reach the server as an omitted query param, not the literal string
// "null" (which would silently ask for a page named "null" instead of the
// first page).
test("list_pending_reviews: explicit null limit/cursor are omitted from the request, not sent as the string \"null\"", async () => {
  await withRoutedServer(
    [{ method: "GET", path: "/api/v1/items/pending", respond: (_req, res) => json(res, { items: [], nextCursor: null, total: 0 }) }],
    async (client, calls) => {
      await handleTool(client, "list_pending_reviews", { limit: null, cursor: null });
      assert.deepEqual(calls, ["GET /api/v1/items/pending"]);
    },
  );
});

test("get_approval_history GETs an item's trail", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/items/item_1/approval-history",
        respond: (_req, res) => json(res, { history: [{ id: "h1", actorId: "u1", action: "submit", comment: null, createdAt: 1 }] }),
      },
    ],
    async (client) => {
      const result = (await handleTool(client, "get_approval_history", { item_id: "item_1" })) as {
        history: Array<{ action: string }>;
      };
      assert.equal(result.history[0].action, "submit");
    },
  );
});

test("approve_item refuses without confirmed_by_user, structurally — no HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () => handleTool(client, "approve_item", { item_id: "item_1", content_fingerprint: "fp_abc123" }),
      (err: unknown) => {
        assert.ok(err instanceof ToolInputError);
        assert.match(err.message, /confirmed_by_user/);
        return true;
      },
    );
    assert.equal(calls.length, 0);
  });
});

test("approve_item refuses when confirmed_by_user is the string \"true\" (or any non-literal-true value), not the boolean — no HTTP call", async () => {
  for (const notLiterallyTrue of ["true", 1, "yes", null]) {
    await withRoutedServer([], async (client, calls) => {
      await assert.rejects(
        () => handleTool(client, "approve_item", { item_id: "item_1", content_fingerprint: "fp_abc123", confirmed_by_user: notLiterallyTrue }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match(err.message, /confirmed_by_user/);
          return true;
        },
      );
      assert.equal(calls.length, 0, `confirmed_by_user=${JSON.stringify(notLiterallyTrue)} must not be treated as confirmed`);
    });
  }
});

test("approve_item refuses without content_fingerprint, structurally — no HTTP call, even with confirmed_by_user true", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () => handleTool(client, "approve_item", { item_id: "item_1", confirmed_by_user: true }),
      (err: unknown) => {
        assert.ok(err instanceof ToolInputError);
        assert.match(err.message, /content_fingerprint/);
        return true;
      },
    );
    assert.equal(calls.length, 0);
  });
});

test("approve_item proceeds with confirmed_by_user true and content_fingerprint, forwarding it as expectedContentHash", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/approve",
        respond: (req, res) => {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            const parsed = JSON.parse(body);
            assert.deepEqual(parsed, { expectedContentHash: "fp_abc123", comment: "looks good" });
            json(res, { id: "item_1", projectId: "pack_1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
          });
        },
      },
    ],
    async (client, calls) => {
      const result = (await handleTool(client, "approve_item", {
        item_id: "item_1",
        confirmed_by_user: true,
        content_fingerprint: "fp_abc123",
        comment: "looks good",
      })) as { status: string };
      assert.equal(result.status, "draft");
      assert.equal(calls.length, 1);
    },
  );
});

test("reject_item refuses without confirmed_by_user, structurally — no HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () => handleTool(client, "reject_item", { item_id: "item_1", content_fingerprint: "fp_abc123", comment: "no" }),
      (err: unknown) => err instanceof ToolInputError,
    );
    assert.equal(calls.length, 0);
  });
});

test("reject_item refuses when confirmed_by_user is the string \"true\" (or any non-literal-true value), not the boolean — no HTTP call", async () => {
  for (const notLiterallyTrue of ["true", 1, "yes", null]) {
    await withRoutedServer([], async (client, calls) => {
      await assert.rejects(
        () =>
          handleTool(client, "reject_item", {
            item_id: "item_1",
            content_fingerprint: "fp_abc123",
            comment: "no",
            confirmed_by_user: notLiterallyTrue,
          }),
        (err: unknown) => err instanceof ToolInputError,
      );
      assert.equal(calls.length, 0, `confirmed_by_user=${JSON.stringify(notLiterallyTrue)} must not be treated as confirmed`);
    });
  }
});

test("reject_item refuses without a comment, structurally — no HTTP call", async () => {
  await withRoutedServer([], async (client, calls) => {
    await assert.rejects(
      () =>
        handleTool(client, "reject_item", {
          item_id: "item_1",
          confirmed_by_user: true,
          content_fingerprint: "fp_abc123",
        }),
      (err: unknown) => err instanceof ToolInputError,
    );
    assert.equal(calls.length, 0, "must refuse before even checking the pending queue");
  });
});

// ASOS-74/75: reject_item no longer re-fetches the pending queue itself —
// content_fingerprint is forwarded straight to the server as
// expectedContentHash (POST /api/v1/items/{id}/reject), which enforces the
// binding atomically (the same compare-and-swap approve_item already relied
// on server-side). A stale fingerprint surfaces as the server's 409,
// translated into a clear message; it is never re-verified client-side
// against a separate GET call.

test("reject_item forwards content_fingerprint as expectedContentHash on the reject POST, and calls no other endpoint", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/reject",
        respond: (req, res) => {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            // Review round 1 (minor items list): an assertion thrown here
            // (inside an "end" event callback, off the promise chain the
            // test awaits) used to leave res.end() uncalled — the client's
            // fetch() never resolves, and the test hangs instead of
            // failing. Catch it and answer with a 500 carrying the
            // assertion's own message, so a mismatch surfaces as a normal
            // rejected assertion/ApiError instead of a hang that needs the
            // process killed.
            try {
              assert.deepEqual(JSON.parse(body), { comment: "needs a stronger hook", expectedContentHash: "fp_abc123" });
            } catch (err) {
              json(res, { error: err instanceof Error ? err.message : String(err) }, 500);
              return;
            }
            json(res, { id: "item_1", projectId: "pack_1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
          });
        },
      },
    ],
    async (client, calls) => {
      const result = (await handleTool(client, "reject_item", {
        item_id: "item_1",
        confirmed_by_user: true,
        content_fingerprint: "fp_abc123",
        comment: "needs a stronger hook",
      })) as { status: string };
      assert.equal(result.status, "draft");
      // No GET /api/v1/items/pending call at all — the old client-side
      // queue re-fetch (and its check-then-act race) is gone.
      assert.deepEqual(calls, ["POST /api/v1/items/item_1/reject"]);
    },
  );
});

test("reject_item surfaces a stale-fingerprint 409 from the server as a clear 'content changed' ToolInputError, never as a raw HTTP error", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/reject",
        respond: (_req, res) => json(res, { error: "the item's content has changed since you reviewed it" }, 409),
      },
    ],
    async (client, calls) => {
      await assert.rejects(
        () =>
          handleTool(client, "reject_item", {
            item_id: "item_1",
            confirmed_by_user: true,
            content_fingerprint: "stale_fingerprint",
            comment: "needs work",
          }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError, "a stale fingerprint must surface as ToolInputError, not ApiError");
          assert.match(err.message, /content changed since you reviewed it/);
          return true;
        },
      );
      assert.deepEqual(calls, ["POST /api/v1/items/item_1/reject"]);
    },
  );
});

// ---------------------------------------------------------------------------
// ASOS-243: API key scopes. confirmed_by_user is never a substitute for the approve scope.
// ---------------------------------------------------------------------------

test("approve_item with confirmed_by_user=true but a key without the approve scope: clear ToolInputError naming the scope", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/approve",
        respond: (_req, res) =>
          json(res, { error: 'this API key lacks the "approve" scope', code: "insufficient_scope", requiredScope: "approve" }, 403),
      },
    ],
    async (client, calls) => {
      await assert.rejects(
        () => handleTool(client, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp_abc123" }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError, "insufficient_scope must surface as ToolInputError");
          assert.match((err as Error).message, /insufficient_scope/);
          assert.match((err as Error).message, /confirmed_by_user is not a substitute/);
          assert.match((err as Error).message, /OWNER/);
          return true;
        },
      );
      assert.equal(calls.length, 1, "exactly one request, no retry");
    },
  );
});

test("any tool: a 403 insufficient_scope names the missing scope", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/insights",
        respond: (_req, res) => json(res, { error: "no", code: "insufficient_scope", requiredScope: "publish-status" }, 403),
      },
    ],
    async (client) => {
      await assert.rejects(
        () => handleTool(client, "get_insights", {}),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match((err as Error).message, /"publish-status" scope/);
          return true;
        },
      );
    },
  );
});

test("ASOS-854: create_pack by a key whose owner has not accepted the content terms says to accept in the browser", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (_req, res) => json(res, { error: "Before your next AI action, accept once ...", code: "CONTENT_TERMS_NOT_ACCEPTED" }, 403),
      },
    ],
    async (client, calls) => {
      await assert.rejects(
        () => handleTool(client, "create_pack", { source_type: "text", text: "hi" }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match((err as Error).message, /CONTENT_TERMS_NOT_ACCEPTED/);
          assert.match((err as Error).message, /in the browser/);
          assert.match((err as Error).message, /Nothing was spent/);
          return true;
        },
      );
      assert.equal(calls.length, 1, "exactly one request, no retry");
    },
  );
});

test("ASOS-978: create_pack refused by the safety screen shows the server's exact message, with no retry", async () => {
  const blocked = "Blocked by our safety check: violent crimes or threats of violence. See our Acceptable Use Policy.";
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (_req, res) =>
          json(res, { error: blocked, code: "SAFETY_BLOCKED", categories: ["violent_crimes"], acceptable_use_url: "https://socialdigitalmarketer.com/legal/acceptable-use" }, 422),
      },
    ],
    async (client, calls) => {
      await assert.rejects(
        () => handleTool(client, "create_pack", { source_type: "text", text: "hi" }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          const msg = (err as Error).message;
          assert.ok(msg.startsWith("create_pack refused (SAFETY_BLOCKED): " + blocked), msg);
          assert.doesNotMatch(msg, /https?:/, "no link in a tool error");
          assert.match(msg, /Nothing was generated or charged/);
          return true;
        },
      );
      assert.equal(calls.length, 1, "exactly one request, no retry");
    },
  );
});

test("ASOS-978: a safety check that is down (503 SAFETY_UNAVAILABLE) says to try again, and nothing was charged", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/packs",
        respond: (_req, res) => json(res, { error: "Safety check unavailable, please try again shortly", code: "SAFETY_UNAVAILABLE" }, 503),
      },
    ],
    async (client) => {
      await assert.rejects(
        () => handleTool(client, "create_pack", { source_type: "text", text: "hi" }),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match((err as Error).message, /SAFETY_UNAVAILABLE\): Safety check unavailable, please try again shortly\. Nothing was generated or charged/);
          return true;
        },
      );
    },
  );
});

test("get_credit_history: a key without the opt-in billing:read scope gets a tool error that says how to get it", async () => {
  await withRoutedServer(
    [
      {
        method: "GET",
        path: "/api/v1/credits/history",
        respond: (_req, res) => json(res, { error: "no", code: "insufficient_scope", requiredScope: "billing:read" }, 403),
      },
    ],
    async (client) => {
      await assert.rejects(
        () => handleTool(client, "get_credit_history", {}),
        (err: unknown) => {
          assert.ok(err instanceof ToolInputError);
          assert.match((err as Error).message, /"billing:read" scope/);
          assert.match((err as Error).message, /opt-in/);
          assert.match((err as Error).message, /Studio > Developers/);
          return true;
        },
      );
    },
  );
});

test("get_credit_history's description names the opt-in billing:read scope", () => {
  const tool = TOOLS.find((t) => t.name === "get_credit_history")!;
  assert.match(tool.description, /'billing:read' scope/);
});

test("approve_item's description tells the agent the approve scope is required and not replaced by confirmed_by_user", () => {
  const tool = TOOLS.find((t) => t.name === "approve_item")!;
  assert.match(tool.description, /'approve' scope/);
  assert.match(tool.description, /confirmed_by_user does not replace/);
});

test("reject_item passes through a non-409 API error unchanged (e.g. a 403 role error)", async () => {
  await withRoutedServer(
    [
      {
        method: "POST",
        path: "/api/v1/items/item_1/reject",
        respond: (_req, res) => json(res, { error: "only an OWNER or ADMIN can reject content" }, 403),
      },
    ],
    async (client) => {
      await assert.rejects(
        () =>
          handleTool(client, "reject_item", {
            item_id: "item_1",
            confirmed_by_user: true,
            content_fingerprint: "fp_abc123",
            comment: "needs work",
          }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 403);
          return true;
        },
      );
    },
  );
});

// ---------------------------------------------------------------------------
// ASOS-629.1: SDM_APPROVE_API_KEY — approve/reject send the approve key, everything else the main key.
// ---------------------------------------------------------------------------

async function withAuthRecordingServer(
  fn: (main: ApiClient, approve: ApiClient, seen: Array<{ path: string; auth: string | undefined }>) => Promise<void>,
): Promise<void> {
  const seen: Array<{ path: string; auth: string | undefined }> = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    seen.push({ path: `${req.method} ${url.pathname}`, auth: req.headers.authorization });
    json(res, { ok: true, id: "item_1", status: "draft", history: [], items: [], connections: [], voices: [] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(new ApiClient({ apiKey: "sdm_live_MAIN", baseUrl }), new ApiClient({ apiKey: "sdm_live_APPROVE", baseUrl }), seen);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("ASOS-629.1: with an approve client, approve_item and reject_item send ONLY the approve key", async () => {
  await withAuthRecordingServer(async (main, approve, seen) => {
    await handleTool(main, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp" }, approve);
    await handleTool(
      main,
      "reject_item",
      { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp", comment: "no" },
      approve,
    );
    assert.ok(seen.length >= 2);
    for (const call of seen) assert.equal(call.auth, "Bearer sdm_live_APPROVE", `${call.path} must use the approve key`);
  });
});

test("ASOS-629.1: with an approve client, every other tool sends ONLY the main key", async () => {
  await withAuthRecordingServer(async (main, approve, seen) => {
    await handleTool(main, "submit_for_review", { item_id: "item_1" }, approve);
    await handleTool(main, "publish_item", { item_id: "item_1", confirmed_by_user: true }, approve);
    await handleTool(main, "get_approval_history", { item_id: "item_1" }, approve);
    await handleTool(main, "list_pending_reviews", {}, approve);
    await handleTool(main, "list_connections", {}, approve);
    assert.equal(seen.length, 5);
    for (const call of seen) assert.equal(call.auth, "Bearer sdm_live_MAIN", `${call.path} must never send the approve key`);
  });
});

test("ASOS-629.1: without an approve client, approve_item keeps using the main key (unchanged behaviour)", async () => {
  await withAuthRecordingServer(async (main, _approve, seen) => {
    await handleTool(main, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp" });
    assert.equal(seen[0]?.auth, "Bearer sdm_live_MAIN");
  });
});

test("ASOS-629.1: the approve key is still refused without confirmed_by_user (no request sent)", async () => {
  await withAuthRecordingServer(async (main, approve, seen) => {
    await assert.rejects(() => handleTool(main, "approve_item", { item_id: "item_1", content_fingerprint: "fp" }, approve), ToolInputError);
    assert.equal(seen.length, 0);
  });
});

test("ASOS-629.1: approve insufficient_scope explains SDM_APPROVE_API_KEY (unset vs set)", async () => {
  const routes: Route[] = [
    {
      method: "POST",
      path: "/api/v1/items/item_1/approve",
      respond: (_req, res) => json(res, { error: "no", code: "insufficient_scope", requiredScope: "approve" }, 403),
    },
  ];
  await withRoutedServer(routes, async (client) => {
    const args = { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp" };
    await assert.rejects(() => handleTool(client, "approve_item", args), /sets it as SDM_APPROVE_API_KEY/);
    await assert.rejects(() => handleTool(client, "approve_item", args, client), /the approve key \(SDM_APPROVE_API_KEY\) does not hold/);
  });
});

// ---------------------------------------------------------------------------
// ASOS-629.7 (4): approve/publish replies say what happened (status alone reads "draft").
// ---------------------------------------------------------------------------

test("ASOS-629.7: publish_item says the publish is queued (immediate) or scheduled", async () => {
  const routes: Route[] = [
    {
      method: "POST",
      path: "/api/v1/items/item_1/publish",
      respond: (_req, res) => json(res, { id: "item_1", status: "draft", scheduledAt: null, publishedAt: null }),
    },
  ];
  await withRoutedServer(routes, async (client) => {
    const now = (await handleTool(client, "publish_item", { item_id: "item_1", confirmed_by_user: true })) as Record<string, unknown>;
    assert.equal(now.outcome, "queued");
    assert.equal(now.status, "draft", "the server's own fields are kept unchanged");
    assert.match(String(now.note), /get_item/);
    const later = (await handleTool(client, "publish_item", {
      item_id: "item_1",
      confirmed_by_user: true,
      scheduled_at_iso: "2030-01-01T09:00:00Z",
    })) as Record<string, unknown>;
    assert.equal(later.outcome, "scheduled");
  });
});

test("ASOS-629.7: approve_item says it approved and that nothing is published yet", async () => {
  const routes: Route[] = [
    { method: "POST", path: "/api/v1/items/item_1/approve", respond: (_req, res) => json(res, { id: "item_1", status: "draft" }) },
  ];
  await withRoutedServer(routes, async (client) => {
    const r = (await handleTool(client, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp" })) as Record<
      string,
      unknown
    >;
    assert.equal(r.outcome, "approved");
    assert.match(String(r.note), /nothing is published until publish_item/);
  });
});

test("ASOS-629.1: with an approve key set, the missing-scope error says to grant approve to this key", async () => {
  const routes: Route[] = [
    {
      method: "POST",
      path: "/api/v1/items/item_1/approve",
      respond: (_req, res) => json(res, { error: "no", code: "insufficient_scope", requiredScope: "approve" }, 403),
    },
  ];
  await withRoutedServer(routes, async (client) => {
    await assert.rejects(
      () => handleTool(client, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "fp" }, client),
      /grants approve to this key .*Grant approve.*must not have the draft or schedule scope/,
    );
  });
});

// RFC-0016 A.2: the three confirmed tools tell the server's audit context that the person confirmed.
test("publish_item, approve_item and reject_item send X-SDM-Agent-Confirmed: true; other tools do not", async () => {
  const confirmed: Record<string, string | undefined> = {};
  const record = (key: string) => (req: IncomingMessage, res: ServerResponse) => {
    confirmed[key] = req.headers["x-sdm-agent-confirmed"] as string | undefined;
    json(res, { id: "item_1", status: "draft" });
  };
  await withRoutedServer(
    [
      { method: "POST", path: "/api/v1/items/item_1/publish", respond: record("publish") },
      { method: "POST", path: "/api/v1/items/item_1/approve", respond: record("approve") },
      { method: "POST", path: "/api/v1/items/item_1/reject", respond: record("reject") },
      { method: "POST", path: "/api/v1/items/item_1/submit", respond: record("submit") },
    ],
    async (client) => {
      await handleTool(client, "publish_item", { item_id: "item_1", confirmed_by_user: true });
      await handleTool(client, "approve_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "f" });
      await handleTool(client, "reject_item", { item_id: "item_1", confirmed_by_user: true, content_fingerprint: "f", comment: "no" });
      await handleTool(client, "submit_for_review", { item_id: "item_1" });
    },
  );
  assert.deepEqual(confirmed, { publish: "true", approve: "true", reject: "true", submit: undefined });
});
