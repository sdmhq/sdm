/**
 * Unit tests for sdm-sdk. HTTP is mocked — no network, no live server.
 * Run with: node --test (see package.json "test" script).
 */

import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Sdm,
  SdmError,
  isApiKeyDailyCreditCap,
  isEntitlementExceeded,
  isInsufficientScope,
  isPriceChanged,
  isPriceRequired,
  isSafetyBlocked,
  studioSettingTurn,
  isSafetyPaused,
  isSafetyUnavailable,
  isWorkspaceLocked,
} from "./index.ts";

// ---------------------------------------------------------------------------
// fetch mock helper
// ---------------------------------------------------------------------------

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

const originalFetch = globalThis.fetch;
let calls: Call[] = [];
let nextResponse: { status: number; body: unknown } = { status: 200, body: {} };

function installFetchMock() {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init?.method ?? "GET", url, headers, body });
    const { status, body: respBody } = nextResponse;
    return new Response(JSON.stringify(respBody), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

function setNextResponse(status: number, body: unknown) {
  nextResponse = { status, body };
}

beforeEach(() => {
  calls = [];
  nextResponse = { status: 200, body: {} };
  installFetchMock();
});

after(() => {
  globalThis.fetch = originalFetch;
});

const client = () => Sdm({ apiKey: "sdm_live_test", baseUrl: "https://api.example.com" });

// ---------------------------------------------------------------------------
// Transport behavior
// ---------------------------------------------------------------------------

describe("transport", () => {
  it("sends the Bearer auth header on every request", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    await client().listPacks();
    assert.equal(calls[0].headers.get("authorization"), "Bearer sdm_live_test");
  });

  it("strips a trailing slash from baseUrl", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    const dp = Sdm({ apiKey: "k", baseUrl: "https://api.example.com/" });
    await dp.listPacks();
    assert.equal(calls[0].url.origin + calls[0].url.pathname, "https://api.example.com/api/v1/packs");
  });

  it("defaults baseUrl to https://app.socialdigitalmarketer.com", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    const dp = Sdm({ apiKey: "k" });
    await dp.listPacks();
    assert.equal(calls[0].url.origin, "https://app.socialdigitalmarketer.com");
  });

  // ASOS-88 (smdm -> sdm rename) AC#4: the client never validates or rejects
  // an apiKey by its prefix — both a new sdm_live_ key and a legacy
  // smdm_live_ one must be sent through unchanged.
  it("sends both a new sdm_live_ and a legacy smdm_live_ apiKey through unchanged (no prefix validation)", async () => {
    for (const apiKey of ["sdm_live_test", "smdm_live_test"]) {
      setNextResponse(200, { packs: [], total: 0 });
      const dp = Sdm({ apiKey, baseUrl: "https://api.example.com" });
      await dp.listPacks();
      assert.equal(calls.at(-1)!.headers.get("authorization"), `Bearer ${apiKey}`);
    }
  });

  it("omits undefined query params instead of sending them empty", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    await client().listPacks({ limit: 10 });
    assert.equal(calls[0].url.searchParams.get("limit"), "10");
    assert.equal(calls[0].url.searchParams.has("offset"), false);
  });

  // Review round 2 (minor items list): a query value can arrive here as an
  // explicit JSON `null` (e.g. a caller reading `{ limit: someJson.limit }`
  // where someJson.limit is `null`) despite the TS types only allowing
  // `undefined` — the type system doesn't enforce this at runtime. Before
  // this fix, `null` serialized via `String(v)` into the literal query
  // string `?limit=null`, silently changing the request instead of omitting
  // the param. Mutation-checked: removing the `v !== null` check from
  // request()'s query-building loop turns this test red (`limit` comes back
  // as the string "null" instead of being absent); restoring it is green.
  it("omits an explicit null query param instead of sending it as the literal string \"null\"", async () => {
    setNextResponse(200, { items: [], nextCursor: null, total: 0 });
    // listPendingApprovals's opts are typed without `null`, so reach the
    // same runtime path a loosely-typed/plain-JS caller would.
    await client().listPendingApprovals({ limit: null as unknown as number, cursor: undefined });
    assert.equal(calls[0].url.searchParams.has("limit"), false);
    assert.equal(calls[0].url.searchParams.has("cursor"), false);
  });

  it("does not send a Content-Type or body on bodyless GET requests", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    await client().listPacks();
    assert.equal(calls[0].headers.has("content-type"), false);
    assert.equal(calls[0].body, undefined);
  });

  it("sends a JSON body and Content-Type on POST requests", async () => {
    setNextResponse(202, { id: "p1", status: "created", statusUrl: "/api/v1/packs/p1" });
    await client().createPack({ source: { type: "text", text: "hello" } });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].headers.get("content-type"), "application/json");
    assert.deepEqual(calls[0].body, { source: { type: "text", text: "hello" } });
  });

  it("throws SdmError with status and parsed body on non-2xx responses", async () => {
    setNextResponse(404, { error: "pack not found" });
    await assert.rejects(
      () => client().getPack("missing"),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 404);
        assert.deepEqual(err.body, { error: "pack not found" });
        assert.match(err.message, /404/);
        return true;
      },
    );
  });

  it("surfaces 429 rate-limit errors the same way as other errors", async () => {
    setNextResponse(429, { error: "rate limited", retryAfterSeconds: 30 });
    await assert.rejects(
      () => client().listPacks(),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 429);
        assert.equal((err.body as { retryAfterSeconds: number }).retryAfterSeconds, 30);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Transport: insecure baseUrl guard
// ---------------------------------------------------------------------------

describe("insecure baseUrl guard", () => {
  it("refuses an http: baseUrl against a non-loopback host by default", () => {
    assert.throws(() => Sdm({ apiKey: "k", baseUrl: "http://api.example.com" }), /insecure "http:" baseUrl/);
  });

  it("allows an http: baseUrl against a non-loopback host when allowInsecure is true", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    const dp = Sdm({ apiKey: "k", baseUrl: "http://api.example.com", allowInsecure: true });
    await dp.listPacks();
    assert.equal(calls[0].url.origin, "http://api.example.com");
  });

  for (const host of ["http://localhost:3400", "http://127.0.0.1:3400", "http://[::1]:3400"]) {
    it(`allows http: against the loopback host ${host} without allowInsecure`, async () => {
      setNextResponse(200, { packs: [], total: 0 });
      const dp = Sdm({ apiKey: "k", baseUrl: host });
      await dp.listPacks();
      assert.equal(calls[0].url.protocol, "http:");
    });
  }

  it("allows https: against any host without allowInsecure", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    const dp = Sdm({ apiKey: "k", baseUrl: "https://api.example.com" });
    await dp.listPacks();
    assert.equal(calls[0].url.origin, "https://api.example.com");
  });

  it("throws a clear error for an unparseable baseUrl", () => {
    assert.throws(() => Sdm({ apiKey: "k", baseUrl: "not a url" }), /invalid baseUrl/);
  });
});

// ---------------------------------------------------------------------------
// Transport: path-id encoding (confused-deputy hardening — ASOS-40 review)
// ---------------------------------------------------------------------------

describe("path-id encoding", () => {
  // Methods that build a request path from a single caller-supplied id,
  // paired with the path template around that id (so we can assert the
  // exact resulting pathname for every case below).
  const idMethods: Array<{
    name: string;
    call: (dp: ReturnType<typeof client>, id: string) => Promise<unknown>;
    template: (encoded: string) => string;
    okBody: unknown;
  }> = [
    {
      name: "getPack",
      call: (dp, id) => dp.getPack(id),
      template: (e) => `/api/v1/packs/${e}`,
      okBody: { id: "x", title: "t", status: "ready", statusDetail: null, createdAt: 1, items: [], transcriptAvailable: true },
    },
    {
      name: "regenerateItem",
      call: (dp, id) => dp.regenerateItem(id),
      template: (e) => `/api/v1/items/${e}/regenerate`,
      okBody: { jobId: "job1" },
    },
    {
      name: "publishItem",
      call: (dp, id) => dp.publishItem(id),
      template: (e) => `/api/v1/items/${e}/publish`,
      okBody: { id: "x", projectId: "p1", platform: "x", kind: "post", status: "publishing", scheduledAt: null, publishedAt: null, externalUrl: null },
    },
    {
      name: "scoreItem",
      call: (dp, id) => dp.scoreItem(id),
      template: (e) => `/api/v1/items/${e}/score`,
      okBody: { jobId: "job1" },
    },
    {
      name: "getItemScore",
      call: (dp, id) => dp.getItemScore(id),
      template: (e) => `/api/v1/items/${e}/score`,
      okBody: { score: null },
    },
    {
      name: "getItemMetrics",
      call: (dp, id) => dp.getItemMetrics(id),
      template: (e) => `/api/v1/items/${e}/metrics`,
      okBody: { support: {}, latest: null, history: [] },
    },
    {
      name: "deleteWebhook",
      call: (dp, id) => dp.deleteWebhook(id),
      template: (e) => `/api/v1/webhooks/${e}`,
      okBody: { ok: true },
    },
    {
      name: "deleteRssWatch",
      call: (dp, id) => dp.deleteRssWatch(id),
      template: (e) => `/api/v1/rss-watches/${e}`,
      okBody: { ok: true },
    },
    {
      name: "renameWorkspace",
      call: (dp, id) => dp.renameWorkspace(id, { name: "renamed" }),
      template: (e) => `/api/v1/workspaces/${e}`,
      okBody: { id: "x", name: "renamed", role: "OWNER" },
    },
    {
      name: "deleteItem",
      call: (dp, id) => dp.deleteItem(id),
      template: (e) => `/api/v1/items/${e}`,
      okBody: { deleted: true, id: "x", projectId: "p1", cancelledJobs: 0 },
    },
    {
      name: "duplicateItem",
      call: (dp, id) => dp.duplicateItem(id),
      template: (e) => `/api/v1/items/${e}/duplicate`,
      okBody: { id: "y", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null, sourceItemId: "x" },
    },
    {
      name: "submitItem",
      call: (dp, id) => dp.submitItem(id),
      template: (e) => `/api/v1/items/${e}/submit`,
      okBody: { id: "x", projectId: "p1", platform: "x", kind: "post", status: "pending_approval", scheduledAt: null, publishedAt: null, externalUrl: null },
    },
    {
      name: "approveItem",
      call: (dp, id) => dp.approveItem(id, { expectedContentHash: "h" }),
      template: (e) => `/api/v1/items/${e}/approve`,
      okBody: { id: "x", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null },
    },
    {
      name: "rejectItem",
      call: (dp, id) => dp.rejectItem(id, { comment: "no" }),
      template: (e) => `/api/v1/items/${e}/reject`,
      okBody: { id: "x", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null },
    },
    {
      name: "getApprovalHistory",
      call: (dp, id) => dp.getApprovalHistory(id),
      template: (e) => `/api/v1/items/${e}/approval-history`,
      okBody: { history: [] },
    },
  ];

  // Each case documents the raw id, and the exact percent-encoded segment we
  // expect it to become. A wrong or missing encoding here would let the id
  // redirect the request onto a different route (e.g. "../publish#" turning
  // a regenerateItem() call into a request against a totally different
  // path) or a different HTTP method's endpoint.
  const encodedCases: Array<{ label: string; id: string; encoded: string }> = [
    { label: "slash", id: "a/b", encoded: "a%2Fb" },
    { label: "query-like", id: "a?b=c", encoded: "a%3Fb%3Dc" },
    { label: "fragment-like", id: "a#frag", encoded: "a%23frag" },
    { label: "dot-dot + fragment (route-confusion attempt)", id: "../publish#", encoded: "..%2Fpublish%23" },
    { label: "three dots (not a dot-segment)", id: "...", encoded: "..." },
    { label: "leading dot-dot", id: "..a", encoded: "..a" },
  ];

  // Ids that must be rejected outright rather than encoded: a raw ".", "..",
  // or "" segment gets normalized away by the WHATWG URL parser's
  // dot-segment collapsing *even when percent-encoded* (RFC 3986 / URL
  // Standard treat "%2e"/"%2E" as equivalent to "." for this check — see the
  // encodePathId() doc comment in src/index.ts) — so there is no safe
  // encoding, and every one of these methods must throw instead of silently
  // hitting a different route.
  const rejectedIds = ["", ".", ".."];

  for (const { name, call, template, okBody } of idMethods) {
    for (const { label, id, encoded } of encodedCases) {
      it(`${name} encodes an id with a ${label} and hits exactly ${template(encoded)}`, async () => {
        setNextResponse(200, okBody);
        await call(client(), id);
        assert.equal(calls[0].url.pathname, template(encoded));
      });
    }

    for (const id of rejectedIds) {
      it(`${name} rejects the id ${JSON.stringify(id)} instead of silently hitting a different route`, () => {
        // The id is interpolated into the path template synchronously (it's
        // evaluated before request() is ever called), so this throws
        // synchronously rather than returning a rejected promise.
        assert.throws(() => {
          void call(client(), id);
        }, /refusing to build a request path/);
        assert.equal(calls.length, 0, "no request should have been sent");
      });
    }

    it(`${name} rejects a non-string id that stringifies to ".." (plain-JS callers)`, () => {
      assert.throws(() => {
        void call(client(), [".."] as unknown as string);
      }, /refusing to build a request path/);
      assert.equal(calls.length, 0, "no request should have been sent");
    });
  }
});

// ---------------------------------------------------------------------------
// Core loop: packs / drafts
// ---------------------------------------------------------------------------

describe("packs / drafts", () => {
  it("createPack POSTs to /api/v1/packs", async () => {
    setNextResponse(202, { id: "p1", status: "created", statusUrl: "/api/v1/packs/p1" });
    const res = await client().createPack({ source: { type: "video", url: "https://youtube.com/watch?v=x" } });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/packs");
    assert.equal(res.status, "created");
  });

  it("listPacks GETs /api/v1/packs with pagination params", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    await client().listPacks({ limit: 5, offset: 10 });
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/packs");
    assert.equal(calls[0].url.searchParams.get("limit"), "5");
    assert.equal(calls[0].url.searchParams.get("offset"), "10");
  });

  it("getPack GETs /api/v1/packs/{id}", async () => {
    setNextResponse(200, { id: "p1", title: "t", status: "ready", statusDetail: null, createdAt: 1, items: [], transcriptAvailable: true });
    const pack = await client().getPack("p1");
    assert.equal(calls[0].url.pathname, "/api/v1/packs/p1");
    assert.equal(pack.status, "ready");
  });

  it("regenerateItem POSTs to /api/v1/items/{id}/regenerate", async () => {
    setNextResponse(200, { jobId: "job1" });
    const res = await client().regenerateItem("item1", { instruction: "shorter" });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/regenerate");
    assert.deepEqual(calls[0].body, { instruction: "shorter" });
    assert.equal(res.jobId, "job1");
  });
});

// ---------------------------------------------------------------------------
// Manual create (ASOS-50/ASOS-57) — source.type "manual", no AI required
// ---------------------------------------------------------------------------

describe("manual create (source.type: manual)", () => {
  it("createPack sends source.type manual, text, and channels — exactly the v1 route's field names", async () => {
    setNextResponse(201, { id: "pack_1", status: "ready", statusUrl: "/api/v1/packs/pack_1" });
    const res = await client().createPack({
      source: { type: "manual", text: "Ship day! Here's what shipped..." },
      channels: ["conn_x", "linkedin"],
    });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/packs");
    assert.deepEqual(calls[0].body, {
      source: { type: "manual", text: "Ship day! Here's what shipped..." },
      channels: ["conn_x", "linkedin"],
    });
    assert.equal(res.status, "ready");
  });

  it("createPack forwards optional variants and media asset ids for a manual post", async () => {
    setNextResponse(201, { id: "pack_2", status: "ready", statusUrl: "/api/v1/packs/pack_2" });
    await client().createPack({
      source: { type: "manual", text: "shared text" },
      channels: ["x", "linkedin"],
      title: "Launch day",
      variants: { linkedin: "a longer LinkedIn-specific version" },
      mediaAssetIds: ["asset_1"],
      mediaOverrides: { x: ["asset_1", "asset_2"] },
    });
    assert.deepEqual(calls[0].body, {
      source: { type: "manual", text: "shared text" },
      channels: ["x", "linkedin"],
      title: "Launch day",
      variants: { linkedin: "a longer LinkedIn-specific version" },
      mediaAssetIds: ["asset_1"],
      mediaOverrides: { x: ["asset_1", "asset_2"] },
    });
  });

  it("a manual createPack returns 201 with status ready synchronously (no polling needed)", async () => {
    setNextResponse(201, { id: "pack_3", status: "ready", statusUrl: "/api/v1/packs/pack_3" });
    const res = await client().createPack({ source: { type: "manual", text: "hi" }, channels: ["x"] });
    assert.equal(res.status, "ready");
  });

  it("surfaces a 400 AI_DISABLED SdmError for a non-manual source when the AI flag is off, unlike manual", async () => {
    setNextResponse(400, { error: "AI generation is not enabled", code: "AI_DISABLED" });
    await assert.rejects(
      () => client().createPack({ source: { type: "text", text: "hi" } }),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 400);
        assert.equal((err.body as { code: string }).code, "AI_DISABLED");
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Core loop: workspaces
// ---------------------------------------------------------------------------

describe("workspaces", () => {
  it("listWorkspaces GETs /api/v1/workspaces", async () => {
    setNextResponse(200, { workspaces: [{ id: "w1", name: "Acme", role: "OWNER" }] });
    const res = await client().listWorkspaces();
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/workspaces");
    assert.deepEqual(res.workspaces, [{ id: "w1", name: "Acme", role: "OWNER" }]);
  });

  it("createWorkspace POSTs to /api/v1/workspaces", async () => {
    setNextResponse(201, { id: "w1", name: "Acme", role: "OWNER" });
    const res = await client().createWorkspace({ name: "Acme" });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/workspaces");
    assert.deepEqual(calls[0].body, { name: "Acme" });
    assert.equal(res.role, "OWNER");
  });

  it("createWorkspace surfaces a 402 SdmError when the ownedWorkspaces limit is exceeded", async () => {
    setNextResponse(402, { error: "limit exceeded", code: "ENTITLEMENT_EXCEEDED", entitlement: "ownedWorkspaces", upgradeUrl: "/upgrade", used: 3, limit: 3 });
    await assert.rejects(
      () => client().createWorkspace({ name: "Acme" }),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 402);
        return true;
      },
    );
  });

  it("renameWorkspace PATCHes /api/v1/workspaces/{id}", async () => {
    setNextResponse(200, { id: "w1", name: "New name", role: "ADMIN" });
    const res = await client().renameWorkspace("w1", { name: "New name" });
    assert.equal(calls[0].method, "PATCH");
    assert.equal(calls[0].url.pathname, "/api/v1/workspaces/w1");
    assert.deepEqual(calls[0].body, { name: "New name" });
    assert.equal(res.name, "New name");
  });
});

// ---------------------------------------------------------------------------
// 402 WORKSPACE_LOCKED (ASOS-174, paid plans only)
// ---------------------------------------------------------------------------

describe("403 insufficient_scope (ASOS-243)", () => {
  it("approveItem without the approve scope surfaces a recognisable SdmError 403", async () => {
    const body = { error: 'this API key lacks the "approve" scope', code: "insufficient_scope", requiredScope: "approve" };
    setNextResponse(403, body);
    await assert.rejects(
      () => client().approveItem("item1", { expectedContentHash: "h" }),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 403);
        assert.ok(isInsufficientScope(err));
        if (isInsufficientScope(err)) assert.equal(err.body.requiredScope, "approve");
        return true;
      },
    );
  });

  it("a role 403 (no code) is not insufficient_scope", async () => {
    setNextResponse(403, { error: "only an OWNER or ADMIN can approve content" });
    await assert.rejects(
      () => client().approveItem("item1", { expectedContentHash: "h" }),
      (err: unknown) => {
        assert.equal(isInsufficientScope(err), false);
        return true;
      },
    );
  });
});

describe("402 WORKSPACE_LOCKED", () => {
  const lockedBody = {
    error: "This workspace is read-only because it has no active plan. Choose a plan to create, schedule and publish.",
    code: "WORKSPACE_LOCKED",
    lockReason: "trial_expired",
    workspaceId: "ws_1",
    billingUrl: "/studio/billing",
  };

  it("a write on a locked workspace surfaces SdmError 402 with the lock body intact", async () => {
    setNextResponse(402, lockedBody);
    await assert.rejects(
      () => client().publishItem("item1"),
      (err: unknown) => {
        assert.ok(err instanceof SdmError);
        assert.equal(err.status, 402);
        assert.deepEqual(err.body, lockedBody);
        assert.ok(isWorkspaceLocked(err));
        assert.equal(isEntitlementExceeded(err), false);
        if (isWorkspaceLocked(err)) {
          assert.equal(err.body.lockReason, "trial_expired");
          assert.equal(err.body.workspaceId, "ws_1");
          assert.equal(err.body.billingUrl, "/studio/billing");
        }
        return true;
      },
    );
  });

  it("ENTITLEMENT_EXCEEDED is a different 402, not a lock", async () => {
    setNextResponse(402, { error: "limit", code: "ENTITLEMENT_EXCEEDED", entitlement: "ownedWorkspaces", upgradeUrl: "/studio/billing", used: 3, limit: 3 });
    await assert.rejects(
      () => client().createWorkspace({ name: "Acme" }),
      (err: unknown) => {
        assert.equal(isWorkspaceLocked(err), false);
        assert.ok(isEntitlementExceeded(err));
        return true;
      },
    );
  });

  it("the guards are false for non-402s and non-SdmErrors", () => {
    assert.equal(isWorkspaceLocked(new SdmError(409, { code: "WORKSPACE_LOCKED" }, "x")), false);
    assert.equal(isWorkspaceLocked(new Error("x")), false);
    assert.equal(isWorkspaceLocked(new SdmError(402, null, "x")), false);
  });
});

// ---------------------------------------------------------------------------
// Core loop: publish / schedule
// ---------------------------------------------------------------------------

describe("publish / schedule", () => {
  it("publishItem POSTs to /api/v1/items/{id}/publish with no bypass/downgrade fields", async () => {
    setNextResponse(200, {
      id: "item1", projectId: "p1", platform: "x", kind: "post", status: "publishing",
      scheduledAt: null, publishedAt: null, externalUrl: null,
    });
    await client().publishItem("item1");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/publish");
    // Only the two documented fields are ever sent — there is no parameter that
    // changes what gets published, but see the JSDoc: this call does not itself
    // record an "approval" — use submitItem()/approveItem() (ASOS-23.2).
    assert.deepEqual(Object.keys(calls[0].body as object).sort(), []);
  });

  it("publishItem forwards scheduledAt for future scheduling", async () => {
    setNextResponse(200, {
      id: "item1", projectId: "p1", platform: "x", kind: "post", status: "scheduled",
      scheduledAt: 4102444800000, publishedAt: null, externalUrl: null,
    });
    const future = Date.now() + 3600_000;
    const res = await client().publishItem("item1", { scheduledAt: future, connectionId: "conn1" });
    assert.deepEqual(calls[0].body, { scheduledAt: future, connectionId: "conn1" });
    assert.equal(res.status, "scheduled");
  });

  it("listSlots GETs /api/v1/slots with a count param", async () => {
    setNextResponse(200, { slots: [{ iso: "2026-10-01T09:30:00.000Z", label: "Thu 09:30" }] });
    const res = await client().listSlots({ count: 3 });
    assert.equal(calls[0].url.pathname, "/api/v1/slots");
    assert.equal(calls[0].url.searchParams.get("count"), "3");
    assert.equal(res.slots.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Item lifecycle — delete / duplicate (ASOS-168)
// ---------------------------------------------------------------------------

describe("item lifecycle: delete / duplicate", () => {
  it("deleteItem DELETEs /api/v1/items/{id} with no body and returns the deletion receipt", async () => {
    setNextResponse(200, { deleted: true, id: "item1", projectId: "p1", cancelledJobs: 1 });
    const res = await client().deleteItem("item1");
    assert.equal(calls[0].method, "DELETE");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1");
    assert.equal(calls[0].body, undefined);
    assert.deepEqual(res, { deleted: true, id: "item1", projectId: "p1", cancelledJobs: 1 });
  });

  for (const code of ["item_published", "item_publishing", "item_has_receipts"] as const) {
    it(`deleteItem surfaces a 409 SdmError with body.code "${code}"`, async () => {
      setNextResponse(409, { error: "refused", code });
      await assert.rejects(
        () => client().deleteItem("item1"),
        (err: unknown) =>
          err instanceof SdmError && err.status === 409 && (err.body as { code?: string }).code === code,
      );
    });
  }

  it("deleteItem surfaces a 403 SdmError with body.code \"not_author\" for an EDITOR's foreign item", async () => {
    setNextResponse(403, { error: "not yours", code: "not_author" });
    await assert.rejects(
      () => client().deleteItem("item1"),
      (err: unknown) =>
        err instanceof SdmError && err.status === 403 && (err.body as { code?: string }).code === "not_author",
    );
  });

  it("duplicateItem POSTs to /api/v1/items/{id}/duplicate with no body and returns the new draft", async () => {
    setNextResponse(201, { id: "item2", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null, sourceItemId: "item1" });
    const res = await client().duplicateItem("item1");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/duplicate");
    assert.equal(calls[0].body, undefined);
    assert.equal(res.id, "item2");
    assert.equal(res.status, "draft");
    assert.equal(res.sourceItemId, "item1");
  });
});

// ---------------------------------------------------------------------------
// Approvals — the review workflow (ASOS-23.2)
// ---------------------------------------------------------------------------

describe("approvals: submit / approve / reject / pending queue / history", () => {
  it("submitItem POSTs to /api/v1/items/{id}/submit with no body", async () => {
    setNextResponse(200, { id: "item1", projectId: "p1", platform: "x", kind: "post", status: "pending_approval", scheduledAt: null, publishedAt: null, externalUrl: null });
    const res = await client().submitItem("item1");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/submit");
    assert.equal(calls[0].body, undefined);
    assert.equal(res.status, "pending_approval");
  });

  it("approveItem always POSTs expectedContentHash, and forwards comment when given", async () => {
    setNextResponse(200, { id: "item1", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
    await client().approveItem("item1", { expectedContentHash: "abc123" });
    assert.deepEqual(calls[0].body, { expectedContentHash: "abc123" });

    setNextResponse(200, { id: "item1", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
    await client().approveItem("item1", { expectedContentHash: "abc123", comment: "looks good" });
    assert.deepEqual(calls[1].body, { expectedContentHash: "abc123", comment: "looks good" });
  });

  it("rejectItem POSTs the required comment, unchanged with no expectedContentHash", async () => {
    setNextResponse(200, { id: "item1", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
    await client().rejectItem("item1", { comment: "needs a stronger hook" });
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/reject");
    assert.deepEqual(calls[0].body, { comment: "needs a stronger hook" });
  });

  it("rejectItem (ASOS-74/75) forwards expectedContentHash when given", async () => {
    setNextResponse(200, { id: "item1", projectId: "p1", platform: "x", kind: "post", status: "draft", scheduledAt: null, publishedAt: null, externalUrl: null });
    await client().rejectItem("item1", { comment: "needs a stronger hook", expectedContentHash: "fp_abc" });
    assert.deepEqual(calls[0].body, { comment: "needs a stronger hook", expectedContentHash: "fp_abc" });
  });

  it("rejectItem surfaces a 409 SdmError when expectedContentHash is stale", async () => {
    setNextResponse(409, { error: "the item's content has changed since you reviewed it" });
    await assert.rejects(
      () => client().rejectItem("item1", { comment: "x", expectedContentHash: "stale" }),
      (err: unknown) => err instanceof SdmError && err.status === 409,
    );
  });

  it("listPendingApprovals GETs /api/v1/items/pending and surfaces each item's contentFingerprint (no-option call unchanged)", async () => {
    setNextResponse(200, {
      items: [
        {
          id: "item1",
          projectId: "p1",
          platform: "x",
          kind: "post",
          content: '{"text":"hi"}',
          contentFingerprint: "abc123",
          submittedBy: "u1",
          submittedAt: 123,
        },
      ],
      nextCursor: null,
      total: 1,
    });
    const res = await client().listPendingApprovals();
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/items/pending");
    // No-option call sends no query params at all — matches pre-ASOS-74 behavior.
    assert.deepEqual([...calls[0].url.searchParams.keys()], []);
    assert.equal(res.items.length, 1);
    assert.equal(res.nextCursor, null);
    assert.equal(res.total, 1);
    // The fingerprint round-trips into approveItem()'s expectedContentHash — see
    // "approveItem always POSTs expectedContentHash..." above for the forwarding assertion.
    assert.equal(res.items[0]!.contentFingerprint, "abc123");
  });

  it("listPendingApprovals (ASOS-74/75) sends limit/cursor/id as query params", async () => {
    setNextResponse(200, { items: [], nextCursor: "cur_2", total: 5 });
    const res = await client().listPendingApprovals({ limit: 50, cursor: "cur_1" });
    assert.equal(calls[0].url.searchParams.get("limit"), "50");
    assert.equal(calls[0].url.searchParams.get("cursor"), "cur_1");
    assert.equal(calls[0].url.searchParams.has("id"), false);
    assert.equal(res.nextCursor, "cur_2");
    assert.equal(res.total, 5);

    setNextResponse(200, { items: [], nextCursor: null, total: 5 });
    await client().listPendingApprovals({ id: "item_9" });
    assert.equal(calls[1].url.searchParams.get("id"), "item_9");
    assert.equal(calls[1].url.searchParams.has("limit"), false);
    assert.equal(calls[1].url.searchParams.has("cursor"), false);
  });

  it("iteratePendingApprovals (ASOS-74/75) follows nextCursor across a 3-page fake to the end", async () => {
    const pages: Record<string, unknown> = {
      // first call: no cursor
      "": { items: [{ id: "i1", projectId: "p1", platform: "x", kind: "post", content: "a", contentFingerprint: "f1", submittedBy: null, submittedAt: 1 }], nextCursor: "cur_2", total: 3 },
      cur_2: { items: [{ id: "i2", projectId: "p1", platform: "x", kind: "post", content: "b", contentFingerprint: "f2", submittedBy: null, submittedAt: 2 }], nextCursor: "cur_3", total: 3 },
      cur_3: { items: [{ id: "i3", projectId: "p1", platform: "x", kind: "post", content: "c", contentFingerprint: "f3", submittedBy: null, submittedAt: 3 }], nextCursor: null, total: 3 },
    };
    const originalFetchLocal = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const cursor = url.searchParams.get("cursor") ?? "";
      calls.push({ method: "GET", url, headers: new Headers(), body: undefined });
      return new Response(JSON.stringify(pages[cursor]), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const seen: string[] = [];
      for await (const item of client().iteratePendingApprovals({ limit: 1 })) {
        seen.push(item.id);
      }
      assert.deepEqual(seen, ["i1", "i2", "i3"]);
      assert.equal(calls.length, 3);
      assert.equal(calls[0].url.searchParams.get("limit"), "1");
    } finally {
      globalThis.fetch = originalFetchLocal;
    }
  });

  // Review round 2 (minor items list): iteratePendingApprovals had no guard
  // against a server that returns a nextCursor which never advances — same
  // class of bug already fixed for `sdm pending --all`
  // (packages/cli/src/commands/pending.js, review round 1). Without a
  // guard, this generator would `for await` forever. Mutation-checked:
  // removing the `seenCursors` guard from iteratePendingApprovals turns
  // this test red (it hangs instead of rejecting — verified, then
  // restored); with the guard, it rejects instead of looping.
  it("iteratePendingApprovals refuses instead of looping forever on a server nextCursor that doesn't advance", async () => {
    const originalFetchLocal = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [{ id: "i1", projectId: "p1", platform: "x", kind: "post", content: "a", contentFingerprint: "f1", submittedBy: null, submittedAt: 1 }],
          nextCursor: "cur_loop",
          total: 99,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    try {
      await assert.rejects(
        async () => {
          for await (const _item of client().iteratePendingApprovals()) {
            // draining the generator is the point of the test
          }
        },
        /refusing to loop forever/,
      );
    } finally {
      globalThis.fetch = originalFetchLocal;
    }
  });

  it("getApprovalHistory GETs /api/v1/items/{id}/approval-history", async () => {
    setNextResponse(200, { history: [{ id: "h1", actorId: "u1", action: "submit", comment: null, createdAt: 123 }] });
    const res = await client().getApprovalHistory("item1");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/approval-history");
    assert.equal(res.history[0]!.action, "submit");
  });

  it("a 403/409 from any of these surfaces as SdmError with the right status (e.g. wrong role, or a status conflict)", async () => {
    setNextResponse(403, { error: "only an OWNER or ADMIN can approve content" });
    await assert.rejects(client().approveItem("item1", { expectedContentHash: "h" }), (e: unknown) => e instanceof SdmError && e.status === 403);

    setNextResponse(409, { error: "a scheduled item can't be submitted for review — only a draft can" });
    await assert.rejects(client().submitItem("item1"), (e: unknown) => e instanceof SdmError && e.status === 409);
  });
});

// ---------------------------------------------------------------------------
// Core loop: quality / insights
// ---------------------------------------------------------------------------

describe("quality / insights", () => {
  it("scoreItem POSTs to /api/v1/items/{id}/score", async () => {
    setNextResponse(200, { jobId: "job1" });
    await client().scoreItem("item1");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/score");
  });

  it("getItemScore GETs /api/v1/items/{id}/score", async () => {
    setNextResponse(200, { score: null });
    const res = await client().getItemScore("item1");
    assert.equal(calls[0].method, "GET");
    assert.equal(res.score, null);
  });

  it("getItemMetrics GETs /api/v1/items/{id}/metrics", async () => {
    setNextResponse(200, { support: {}, latest: null, history: [] });
    await client().getItemMetrics("item1");
    assert.equal(calls[0].url.pathname, "/api/v1/items/item1/metrics");
  });

  it("getInsights GETs /api/v1/insights", async () => {
    setNextResponse(200, { performance: {}, goals: [], memories: [], generatedAt: "2026-01-01T00:00:00.000Z" });
    await client().getInsights();
    assert.equal(calls[0].url.pathname, "/api/v1/insights");
  });

  it("listGoals GETs /api/v1/goals", async () => {
    setNextResponse(200, { goals: [] });
    await client().listGoals();
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/goals");
  });

  it("createGoal POSTs to /api/v1/goals", async () => {
    setNextResponse(201, {
      id: 1, name: "grow X", metric: "views", platform: null, targetValue: 10000,
      period: "week", active: 1, createdAt: "2026-01-01T00:00:00.000Z", progress: null,
    });
    const res = await client().createGoal({ name: "grow X", metric: "views", targetValue: 10000, period: "week" });
    assert.equal(calls[0].method, "POST");
    assert.equal(res.metric, "views");
  });
});

// ---------------------------------------------------------------------------
// Core loop: search, connections, voices
// ---------------------------------------------------------------------------

describe("search / connections / voices", () => {
  it("search GETs /api/v1/search with q, type, limit", async () => {
    setNextResponse(200, { results: [] });
    await client().search("hello", { type: "items", limit: 5 });
    assert.equal(calls[0].url.pathname, "/api/v1/search");
    assert.equal(calls[0].url.searchParams.get("q"), "hello");
    assert.equal(calls[0].url.searchParams.get("type"), "items");
    assert.equal(calls[0].url.searchParams.get("limit"), "5");
  });

  it("getCapabilities GETs /api/v1/capabilities", async () => {
    setNextResponse(200, { version: 3, features: { api_access: { enabled: false, reason: "plan" } } });
    const caps = await client().getCapabilities();
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/capabilities");
    assert.equal(caps.version, 3);
    assert.deepEqual(caps.features.api_access, { enabled: false, reason: "plan" });
  });

  it("getCapabilities passes the catalog filters (ASOS-990.1)", async () => {
    setNextResponse(200, { version: 1, features: {}, catalog: [{ id: "approvals" }], waysOfWorking: [] });
    const caps = await client().getCapabilities({ category: "review", surface: "mcp" });
    assert.equal(calls[0].url.searchParams.get("category"), "review");
    assert.equal(calls[0].url.searchParams.get("surface"), "mcp");
    assert.equal(caps.catalog[0]!.id, "approvals");
  });

  it("listNews GETs /api/v1/news with unseen and limit; markNewsSeen POSTs the id (ASOS-990.1)", async () => {
    setNextResponse(200, { entries: [], unseenCount: 0, lastSeenId: null });
    await client().listNews({ unseen: true, limit: 5 });
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/news");
    assert.equal(calls[0].url.searchParams.get("unseen"), "true");
    assert.equal(calls[0].url.searchParams.get("limit"), "5");
    setNextResponse(200, { lastSeenId: "2026-12-09-a", unseenCount: 0 });
    const seen = await client().markNewsSeen("2026-12-09-a");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].url.pathname, "/api/v1/news/seen");
    assert.deepEqual(calls[1].body, { id: "2026-12-09-a" });
    assert.equal(seen.lastSeenId, "2026-12-09-a");
  });

  it("listConnections GETs /api/v1/connections", async () => {
    setNextResponse(200, { connections: [] });
    await client().listConnections();
    assert.equal(calls[0].url.pathname, "/api/v1/connections");
  });

  it("listVoices GETs /api/v1/voices", async () => {
    setNextResponse(200, { voices: [] });
    await client().listVoices();
    assert.equal(calls[0].url.pathname, "/api/v1/voices");
  });

  it("listCreditHistory GETs /api/v1/credits/history with cursor and limit", async () => {
    setNextResponse(200, { source: "ledger", entries: [], nextCursor: null });
    const page = await client().listCreditHistory({ cursor: "j42", limit: 10 });
    assert.equal(calls[0].url.pathname, "/api/v1/credits/history");
    assert.equal(calls[0].url.searchParams.get("cursor"), "j42");
    assert.equal(calls[0].url.searchParams.get("limit"), "10");
    assert.equal(page.nextCursor, null);
  });

  it("listCreditHistory without the opt-in billing:read scope rejects with isInsufficientScope", async () => {
    setNextResponse(403, { error: 'this API key lacks the "billing:read" scope', code: "insufficient_scope", requiredScope: "billing:read" });
    await assert.rejects(
      () => client().listCreditHistory(),
      (err: unknown) => {
        assert.ok(isInsufficientScope(err));
        if (isInsufficientScope(err)) assert.equal(err.body.requiredScope, "billing:read");
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Core loop: webhooks
// ---------------------------------------------------------------------------

describe("webhooks", () => {
  it("listWebhooks GETs /api/v1/webhooks", async () => {
    setNextResponse(200, { endpoints: [] });
    await client().listWebhooks();
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, "/api/v1/webhooks");
  });

  it("createWebhook POSTs to /api/v1/webhooks", async () => {
    setNextResponse(201, {
      id: "wh1", url: "https://example.com/hook", events: ["pack.ready"], enabled: true,
      lastStatus: null, lastDeliveryAt: null, createdAt: 1, secret: "shown-once",
    });
    const res = await client().createWebhook({ url: "https://example.com/hook", events: ["pack.ready"] });
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(calls[0].body, { url: "https://example.com/hook", events: ["pack.ready"] });
    assert.equal(res.secret, "shown-once");
  });

  it("deleteWebhook DELETEs /api/v1/webhooks/{id}", async () => {
    setNextResponse(200, { ok: true });
    const res = await client().deleteWebhook("wh1");
    assert.equal(calls[0].method, "DELETE");
    assert.equal(calls[0].url.pathname, "/api/v1/webhooks/wh1");
    assert.deepEqual(res, { ok: true });
  });
});

// ---------------------------------------------------------------------------
// Core loop: automation (RSS watch mode)
// ---------------------------------------------------------------------------

describe("automation (rss watches)", () => {
  it("listRssWatches GETs /api/v1/rss-watches", async () => {
    setNextResponse(200, { watches: [] });
    await client().listRssWatches();
    assert.equal(calls[0].url.pathname, "/api/v1/rss-watches");
  });

  it("createRssWatch POSTs to /api/v1/rss-watches", async () => {
    setNextResponse(201, {
      id: "rw1", feedUrl: "https://example.com/feed.xml", label: "feed", active: true,
      autoCreate: "off", lastItemGuid: null, lastCheckedAt: null, createdAt: 1,
    });
    await client().createRssWatch({ feedUrl: "https://example.com/feed.xml" });
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(calls[0].body, { feedUrl: "https://example.com/feed.xml" });
  });

  it("deleteRssWatch DELETEs /api/v1/rss-watches/{id}", async () => {
    setNextResponse(200, { ok: true });
    await client().deleteRssWatch("rw1");
    assert.equal(calls[0].method, "DELETE");
    assert.equal(calls[0].url.pathname, "/api/v1/rss-watches/rw1");
  });
});

// ---------------------------------------------------------------------------
// Core loop: assistant chat + meta
// ---------------------------------------------------------------------------

describe("assistant / meta", () => {
  it("assistantChat POSTs to /api/v1/assistant/chat", async () => {
    setNextResponse(200, { threadId: "t1", message: { content: "hi", actions: [] } });
    const res = await client().assistantChat({ message: "how did my week go?" });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/assistant/chat");
    assert.equal(res.threadId, "t1");
  });

  it("getOpenApiSpec GETs /api/v1/openapi.json", async () => {
    setNextResponse(200, { openapi: "3.1.0" });
    await client().getOpenApiSpec();
    assert.equal(calls[0].url.pathname, "/api/v1/openapi.json");
  });
});

// ---------------------------------------------------------------------------
// AI Studio (beta, RFC-0016)
// ---------------------------------------------------------------------------

/** Replace fetch for one test: `handler` answers each call (recorded in `calls` like the default mock). */
function installHandler(handler: (call: Call, n: number) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return handler(call, calls.length - 1);
  }) as typeof fetch;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** An SSE response whose body arrives in the given chunks (to test events split across reads). */
function sse(chunks: string[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(enc.encode(chunk));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "sr_1", agent_id: "freeform_video", tier: "animatic", status, stage: null, progress: 0,
  credits: { held: 0, spent: 0, next_step: null }, error: null, awaiting: null, final: null, outputs: null, events: [], inputs: {}, ...extra,
});

describe("AI Studio: transport headers", () => {
  it("sends X-SDM-Client: sdk-ts on every request, old methods included", async () => {
    setNextResponse(200, { packs: [], total: 0 });
    await client().listPacks();
    setNextResponse(200, { groups: [] });
    await client().listStudioAgents();
    for (const c of calls) assert.equal(c.headers.get("x-sdm-client"), "sdk-ts");
  });

  it("sends x-workspace-id only when workspaceId is set", async () => {
    await client().getStudioSpendLimits();
    assert.equal(calls[0].headers.has("x-workspace-id"), false);
    await Sdm({ apiKey: "k", baseUrl: "https://api.example.com", workspaceId: "ws_9" }).getStudioSpendLimits();
    assert.equal(calls[1].headers.get("x-workspace-id"), "ws_9");
    assert.equal(calls[1].url.pathname, "/api/v1/ai-studio/spend-limits");
  });
});

describe("AI Studio: discover and runs", () => {
  it("reads agents, one agent, options and runs at their v1 paths", async () => {
    const dp = client();
    await dp.listStudioAgents();
    await dp.getStudioAgent("freeform video/x");
    await dp.getStudioOptions();
    await dp.listStudioRuns({ limit: 5, cursor: "123:sr_1" });
    await dp.getStudioRun("sr_1");
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), [
      "GET /api/v1/ai-studio/agents",
      "GET /api/v1/ai-studio/agents/freeform%20video%2Fx",
      "GET /api/v1/ai-studio/options",
      "GET /api/v1/ai-studio/runs",
      "GET /api/v1/ai-studio/runs/sr_1",
    ]);
    assert.equal(calls[3].url.searchParams.get("limit"), "5");
    assert.equal(calls[3].url.searchParams.get("cursor"), "123:sr_1");
  });

  it("ASOS-992: lists the saved presenters and the brand profiles at their v1 paths", async () => {
    const dp = client();
    setNextResponse(200, { avatars: [{ id: "a1", name: "Priya", usable: true }] });
    const avatars = await dp.listStudioAvatars();
    assert.equal(avatars.avatars[0].id, "a1");
    setNextResponse(200, { brands: [{ id: "kit", name: "Kesar", source: "kit" }] });
    const brands = await dp.listStudioBrands();
    assert.equal(brands.brands[0].source, "kit");
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), ["GET /api/v1/ai-studio/avatars", "GET /api/v1/ai-studio/brands"]);
  });

  it("refuses a dot-segment run id instead of sending it to another route", () => {
    assert.throws(() => client().getStudioRun(".."), TypeError);
  });

  it("estimates with the snake_case body as given", async () => {
    setNextResponse(200, { credits: 40, hold_credits: 60, spend_readiness: {} });
    const est = await client().estimateStudioRun("freeform_video", { tier: "animatic", inputs: { idea: "a cat" }, duration_s: 15 });
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url.pathname, "/api/v1/ai-studio/agents/freeform_video/estimate");
    assert.deepEqual(calls[0].body, { tier: "animatic", inputs: { idea: "a cat" }, duration_s: 15 });
    assert.equal(est.hold_credits, 60);
  });

  it("purchases send a random Idempotency-Key, a new one per call", async () => {
    const dp = client();
    const body = { agent_id: "freeform_video", tier: "animatic" as const, inputs: {}, quoted_credits: 40 };
    setNextResponse(201, run("queued"));
    await dp.createStudioRun(body);
    await dp.createStudioRun(body);
    await dp.createStudioDubs("sr_1", { languages: ["mr-IN"], quoted_credits: 12 });
    await dp.createStudioGeneration({ modelId: "img-1", prompt: "a cat", quotedCredits: 3 });
    const keys = calls.map((c) => c.headers.get("idempotency-key") ?? "");
    for (const k of keys) assert.match(k, UUID);
    assert.equal(new Set(keys).size, 4);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), [
      "POST /api/v1/ai-studio/runs",
      "POST /api/v1/ai-studio/runs",
      "POST /api/v1/ai-studio/runs/sr_1/dubs",
      "POST /api/v1/ai-studio/generations",
    ]);
    assert.deepEqual(calls[0].body, body);
    assert.deepEqual(calls[3].body, { modelId: "img-1", prompt: "a cat", quotedCredits: 3 });
  });

  it("purchases use the caller's Idempotency-Key, so a retried call cannot buy twice", async () => {
    const dp = client();
    setNextResponse(200, run("queued", { idempotent_replay: true }));
    const r = await dp.createStudioRun({ agent_id: "a", tier: "animatic", inputs: {}, quoted_credits: 1 }, { idempotencyKey: "k-1" });
    await dp.createStudioDubs("sr_1", { languages: ["fr"], quoted_credits: 2 }, { idempotencyKey: "k-2" });
    await dp.createStudioGeneration({ modelId: "m", quotedCredits: 3 }, { idempotencyKey: "k-3" });
    assert.deepEqual(calls.map((c) => c.headers.get("idempotency-key")), ["k-1", "k-2", "k-3"]);
    assert.equal(r.idempotent_replay, true);
  });

  it("non-purchases send no Idempotency-Key", async () => {
    await client().decideStudioGate("sr_1", { action: "approve", tier: "standard", quoted_credits: 30 });
    assert.equal(calls[0].headers.has("idempotency-key"), false);
    assert.equal(calls[0].url.pathname, "/api/v1/ai-studio/runs/sr_1/gate");
    assert.deepEqual(calls[0].body, { action: "approve", tier: "standard", quoted_credits: 30 });
  });

  it("cancel, retry quote, retry, edits, render, dubs, timeline and drafts hit their run sub-paths", async () => {
    const dp = client();
    await dp.cancelStudioRun("sr_1");
    await dp.quoteStudioRetry("sr_1");
    await dp.retryStudioRun("sr_1", { quote_id: "q1", quoted_credits: 9 });
    await dp.planStudioEdit("sr_1", { text: "make it shorter" });
    await dp.quoteStudioEdit("sr_1", { action: "retime", scene_id: "s1", payload: { seconds: 3 } });
    await dp.editStudioRun("sr_1", { action: "retime", scene_id: "s1", payload: { seconds: 3 }, quoted_credits: 4 });
    await dp.renderStudioRun("sr_1");
    await dp.listStudioDubs("sr_1");
    await dp.getStudioTimeline("sr_1");
    await dp.createStudioDrafts("sr_1", { text: "New video", channels: ["linkedin"] });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname.replace("/api/v1/ai-studio/runs/sr_1", "")}`), [
      "POST /cancel",
      "POST /retry/quote",
      "POST /retry",
      "POST /edits/plan",
      "POST /edits/quote",
      "POST /edits",
      "POST /render",
      "GET /dubs",
      "GET /timeline",
      "POST /drafts",
    ]);
    assert.deepEqual(calls[2].body, { quote_id: "q1", quoted_credits: 9 });
    assert.deepEqual(calls[5].body, { action: "retime", scene_id: "s1", payload: { seconds: 3 }, quoted_credits: 4 });
    assert.deepEqual(calls[9].body, { text: "New video", channels: ["linkedin"] });
  });

  it("lists, quotes and reads Image & Video generations (camelCase)", async () => {
    const dp = client();
    await dp.listStudioGenerations({ limit: 10 });
    setNextResponse(200, { credits: 8 });
    const q = await dp.quoteStudioGeneration({ modelId: "m", prompt: "p", count: 2 });
    await dp.getStudioGeneration("g_1");
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), [
      "GET /api/v1/ai-studio/generations",
      "POST /api/v1/ai-studio/generations/quote",
      "GET /api/v1/ai-studio/generations/g_1",
    ]);
    assert.equal(calls[0].url.searchParams.get("limit"), "10");
    assert.deepEqual(calls[1].body, { modelId: "m", prompt: "p", count: 2 });
    assert.equal(q.credits, 8);
  });
});

describe("AI Studio: guided intake (Amendment 1)", () => {
  it("reads the status, plans with the quote sent back, and reads one plan, at their v1 paths", async () => {
    const dp = client();
    setNextResponse(200, { enabled: true, free_readiness: true, available: true, quote: { mode: "shadow", estimatedCredits: 0 } });
    const status = await dp.getStudioIntakeStatus();
    assert.ok(status.enabled);
    const body = {
      idea: "a cat on a skateboard",
      platforms: ["instagram"],
      turns: [
        { role: "assistant" as const, text: "What tone?", answer_key: "tone" },
        { role: "person" as const, text: "Playful", answer_key: "tone", value: "playful" },
      ],
      quote: status.quote,
    };
    setNextResponse(200, { id: "si_1", agent_id: "freeform_video", brief: { inputs: { idea: "x" } }, missing: [], warnings: [], charged_credits: 0 });
    const answer = await dp.createStudioIntake(body);
    assert.ok("brief" in answer && answer.id === "si_1");
    await dp.getStudioIntake("si_1");
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), [
      "GET /api/v1/ai-studio/intake",
      "POST /api/v1/ai-studio/intake",
      "GET /api/v1/ai-studio/intake/si_1",
    ]);
    assert.deepEqual(calls[1].body, { ...body, quote: { mode: "shadow", estimatedCredits: 0 } });
    for (const c of calls) assert.equal(c.headers.has("idempotency-key"), false, "planning is not a purchase");
    assert.throws(() => dp.getStudioIntake(".."), TypeError);
  });

  it("ASOS-992: sends attachments, a presenter, a site, a blueprint and setting turns as Studio does", async () => {
    const dp = client();
    const quote = { mode: "off" as const, estimatedCredits: 0 };
    const body = {
      idea: "Mike meets the Smilers on a Brooklyn street",
      attachments: [{ kind: "image" as const, asset_id: "asset_mike", name: "Mike" }, { kind: "url" as const, url: "https://kesar.example/" }],
      avatar_id: "avatar_1",
      site_url: "https://kesar.example/",
      turns: [studioSettingTurn("video_model", "fal/fal-ai/kling-video/o3/pro/image-to-video"), studioSettingTurn("scene_count", 8)],
      quote,
    };
    setNextResponse(200, { ask: { key: "photo:abc", text: "Who is in this photo?", photo: { asset_id: "asset_mike", consent_key: "photo:abc:consent" } }, charged_credits: 0 });
    const answer = await dp.createStudioIntake(body);
    assert.ok("ask" in answer && answer.ask.photo?.asset_id === "asset_mike");
    assert.deepEqual(calls[0].body, body);
    assert.deepEqual((calls[0].body as { turns: unknown[] }).turns, [
      { role: "person", answer_key: "setting:video_model", text: "fal/fal-ai/kling-video/o3/pro/image-to-video" },
      { role: "person", answer_key: "setting:scene_count", text: "8" },
    ]);
    // a saved blueprint needs no idea; neither is refused before any request
    setNextResponse(200, { ask: { key: "cast", text: "Keep the cast?" }, charged_credits: 0 });
    await dp.createStudioIntake({ inputs: { source_blueprint_asset: "bp_1", cast_ref: "cast_1" }, quote });
    assert.deepEqual(calls[1].body, { inputs: { source_blueprint_asset: "bp_1", cast_ref: "cast_1" }, quote });
    assert.throws(() => dp.createStudioIntake({ quote }), TypeError);
    assert.equal(calls.length, 2);
  });

  it("sends intake_id without inputs on the estimate and the run create", async () => {
    const dp = client();
    setNextResponse(200, { credits: 40, hold_credits: 60, spend_readiness: {} });
    await dp.estimateStudioRun("freeform_video", { tier: "animatic", intake_id: "si_1" });
    setNextResponse(201, run("queued"));
    await dp.createStudioRun({ agent_id: "freeform_video", tier: "animatic", quoted_credits: 60, intake_id: "si_1" });
    assert.deepEqual(calls[0].body, { tier: "animatic", intake_id: "si_1" });
    assert.deepEqual(calls[1].body, { agent_id: "freeform_video", tier: "animatic", quoted_credits: 60, intake_id: "si_1" });
  });

  it("a READINESS_REQUIRED refusal is an SdmError with the code", async () => {
    setNextResponse(422, { error: "Check the brief again before getting a price or starting a video.", code: "READINESS_REQUIRED" });
    const err = await client().estimateStudioRun("freeform_video", { tier: "animatic", inputs: {} }).catch((e: unknown) => e);
    assert.ok(err instanceof SdmError);
    assert.equal(err.status, 422);
    assert.equal((err.body as { code: string }).code, "READINESS_REQUIRED");
  });
});

describe("AI Studio: price and cap errors", () => {
  it("isPriceChanged recognises a 409 PRICE_CHANGED with the new price", async () => {
    setNextResponse(409, { error: "the price for this brief changed", code: "PRICE_CHANGED", price_credits: 55 });
    const err = await client().createStudioRun({ agent_id: "a", tier: "animatic", inputs: {}, quoted_credits: 40 }).catch((e: unknown) => e);
    assert.ok(isPriceChanged(err));
    assert.equal(err.body.price_credits, 55);
    assert.equal(isPriceRequired(err), false);
  });

  it("isPriceRequired recognises a 400 PRICE_REQUIRED, and neither helper matches another code or status", () => {
    assert.ok(isPriceRequired(new SdmError(400, { error: "x", code: "PRICE_REQUIRED" }, "x")));
    assert.equal(isPriceRequired(new SdmError(409, { error: "x", code: "PRICE_REQUIRED" }, "x")), false);
    assert.equal(isPriceChanged(new SdmError(409, { error: "x", code: "RETRY_QUOTE_CHANGED" }, "x")), false);
    assert.equal(isPriceChanged(new Error("PRICE_CHANGED")), false);
  });

  it("isApiKeyDailyCreditCap recognises the key's 402 with cap and usage", () => {
    const err = new SdmError(402, { error: "cap", code: "API_KEY_DAILY_CREDIT_CAP", cap_credits: 100, used_credits: 90 }, "x");
    assert.ok(isApiKeyDailyCreditCap(err));
    assert.equal(err.body.cap_credits, 100);
    assert.equal(isWorkspaceLocked(err), false);
    assert.equal(isApiKeyDailyCreditCap(new SdmError(402, { error: "x", code: "AI_STUDIO_DAILY_CREDIT_CAP" }, "x")), false);
  });
});

describe("ASOS-978: the AI safety screen's refusals", () => {
  it("isSafetyBlocked recognises a 422 SAFETY_BLOCKED with the server's message and categories", async () => {
    const error = "Blocked by our safety check: violent crimes or threats of violence. See our Acceptable Use Policy.";
    setNextResponse(422, { error, code: "SAFETY_BLOCKED", categories: ["violent_crimes"], acceptable_use_url: "https://socialdigitalmarketer.com/legal/acceptable-use" });
    const err = await client().createPack({ source: { type: "text", text: "hello" } }).catch((e: unknown) => e);
    assert.ok(isSafetyBlocked(err));
    assert.equal(err.body.error, error);
    assert.deepEqual(err.body.categories, ["violent_crimes"]);
    assert.equal(err.body.acceptable_use_url, "https://socialdigitalmarketer.com/legal/acceptable-use");
    assert.equal(isSafetyPaused(err), false);
    assert.equal(isSafetyUnavailable(err), false);
  });

  it("isSafetyPaused and isSafetyUnavailable match only their own code and status", () => {
    assert.ok(isSafetyPaused(new SdmError(403, { error: "paused", code: "SAFETY_PAUSED" }, "x")));
    assert.ok(isSafetyUnavailable(new SdmError(503, { error: "Safety check unavailable, please try again shortly", code: "SAFETY_UNAVAILABLE" }, "x")));
    assert.equal(isSafetyPaused(new SdmError(403, { error: "x", code: "insufficient_scope" }, "x")), false);
    assert.equal(isSafetyBlocked(new SdmError(400, { error: "x", code: "SAFETY_BLOCKED" }, "x")), false);
    assert.equal(isSafetyUnavailable(new Error("SAFETY_UNAVAILABLE")), false);
  });
});

describe("AI Studio: run events (SSE)", () => {
  it("parses events split across reads, skips pings and unknown events, and sends after_seq", async () => {
    installHandler(() =>
      sse([
        ": ping\n\n",
        "event: progress\ndata: {\"seq\":4,",
        "\"type\":\"step\"}\n\nevent: future_thing\ndata: {}\n\n",
        "event: state\r\ndata: {\"status\":\"running\",\"stage\":\"keyframes\",\"progress\":40}\r\n\r\n",
        "event: gate\ndata: {\"awaiting\":{\"gate\":\"keyframes\",\"decisions\":[{\"action\":\"approve\",\"priced\":false}]}}\n\n",
        "event: done\ndata: {\"status\":\"completed\"}\n\n",
      ]),
    );
    const seen = [];
    for await (const ev of client().studioRunEvents("sr_1", { afterSeq: 3 })) seen.push(ev);
    assert.equal(calls[0].url.pathname, "/api/v1/ai-studio/runs/sr_1/events");
    assert.equal(calls[0].url.searchParams.get("after_seq"), "3");
    assert.equal(calls[0].headers.get("accept"), "text/event-stream");
    assert.deepEqual(seen, [
      { event: "progress", data: { seq: 4, type: "step" } },
      { event: "state", data: { status: "running", stage: "keyframes", progress: 40 } },
      { event: "gate", data: { awaiting: { gate: "keyframes", decisions: [{ action: "approve", priced: false }] } } },
      { event: "done", data: { status: "completed" } },
    ]);
  });

  it("keeps an event whose \\r\\n line ends are split across reads (a chunk ending in \\r)", async () => {
    installHandler(() => sse(["event: gate\r", "\ndata: {\"awaiting\":{\"gate\":\"script\"}}\r", "\n\r", "\n"]));
    const seen = [];
    for await (const ev of client().studioRunEvents("sr_1")) seen.push(ev);
    assert.deepEqual(seen, [{ event: "gate", data: { awaiting: { gate: "script" } } }]);
  });

  it("still ends a line at a lone \\r (a CR-only stream), including at the very end", async () => {
    installHandler(() => sse(["event: progress\rdata: {\"seq\":2}\r\r", "event: done\rdata: {\"status\":\"completed\"}\r\r"]));
    const seen = [];
    for await (const ev of client().studioRunEvents("sr_1")) seen.push(ev);
    assert.deepEqual(seen, [{ event: "progress", data: { seq: 2 } }, { event: "done", data: { status: "completed" } }]);
  });

  it("joins multi-line data and throws SdmError on a non-2xx stream answer", async () => {
    installHandler(() => sse(["event: progress\ndata: {\"seq\":1,\ndata: \"type\":\"x\"}\n\n"]));
    const seen = [];
    for await (const ev of client().studioRunEvents("sr_1")) seen.push(ev);
    assert.deepEqual(seen, [{ event: "progress", data: { seq: 1, type: "x" } }]);
    installHandler(() => json(404, { error: "not found", code: "RUN_NOT_FOUND" }));
    await assert.rejects(async () => {
      for await (const _ of client().studioRunEvents("sr_x")) { /* no events */ }
    }, (err: unknown) => err instanceof SdmError && err.status === 404);
  });

  it("throws SdmError 403 with code ACCESS_REVOKED when the stream reports the access is gone", async () => {
    installHandler(() => sse(["event: progress\ndata: {\"seq\":1}\n\n", "event: error\ndata: {\"error\":\"access to this run has been withdrawn\",\"code\":\"ACCESS_REVOKED\"}\n\n"]));
    const seen: unknown[] = [];
    await assert.rejects(async () => {
      for await (const ev of client().studioRunEvents("sr_1")) seen.push(ev);
    }, (err: unknown) => err instanceof SdmError && err.status === 403 && (err.body as { code?: string }).code === "ACCESS_REVOKED");
    assert.deepEqual(seen, [{ event: "progress", data: { seq: 1 } }]);
  });

  it("waitForStudioRun returns at once when the run already waits at a gate", async () => {
    installHandler(() => json(200, run("awaiting_approval", { awaiting: { gate: "keyframes", decisions: [] } })));
    const r = await client().waitForStudioRun("sr_1", { until: "gate" });
    assert.equal(r.status, "awaiting_approval");
    assert.equal(calls.length, 1);
  });

  it("waitForStudioRun follows the stream, reconnects after the last seq when it closes, and returns the finished run", async () => {
    installHandler((call, n) => {
      if (call.url.pathname.endsWith("/events")) {
        return n === 1
          ? sse(["event: progress\ndata: {\"seq\":7,\"type\":\"step\"}\n\n"]) // the server's 15-minute close
          : sse(["event: done\ndata: {\"status\":\"completed\"}\n\n"]);
      }
      return json(200, n < 4 ? run("running", { events: [{ seq: 5, type: "start" }] }) : run("completed"));
    });
    const r = await client().waitForStudioRun("sr_1", { until: "done", timeoutMs: 10_000 });
    assert.equal(r.status, "completed");
    const paths = calls.map((c) => `${c.url.pathname.replace("/api/v1/ai-studio/runs/sr_1", "")}?${c.url.searchParams}`);
    assert.deepEqual(paths, ["?", "/events?after_seq=5", "?", "/events?after_seq=7", "?"]);
  });

  it("waitForStudioRun for a gate also ends when the run finishes instead", async () => {
    installHandler((call, n) =>
      call.url.pathname.endsWith("/events") ? sse(["event: done\ndata: {\"status\":\"failed\"}\n\n"]) : json(200, run(n === 0 ? "running" : "failed")),
    );
    const r = await client().waitForStudioRun("sr_1", { until: "gate" });
    assert.equal(r.status, "failed");
  });

  it("waitForStudioRun until done also returns at a gate (a run cannot finish before its gate is decided)", async () => {
    installHandler(() => json(200, run("awaiting_approval", { awaiting: { gate: "script", decisions: [] } })));
    const r = await client().waitForStudioRun("sr_1", { timeoutMs: 1_000 });
    assert.equal(r.status, "awaiting_approval");
    assert.equal(calls.length, 1);
    installHandler((call, n) =>
      call.url.pathname.endsWith("/events")
        ? sse(["event: gate\ndata: {\"awaiting\":{\"gate\":\"keyframes\"}}\n\n"])
        : json(200, n === 0 ? run("running") : run("awaiting_approval", { awaiting: { gate: "keyframes", decisions: [] } })),
    );
    calls = [];
    const g = await client().waitForStudioRun("sr_1", { until: "done", timeoutMs: 1_000 });
    assert.equal(g.status, "awaiting_approval");
  });

  it("waitForStudioRun rejects after timeoutMs", async () => {
    installHandler((call, _n) => {
      if (!call.url.pathname.endsWith("/events")) return json(200, run("running"));
      // a stream that never sends anything until it is aborted
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
    });
    await assert.rejects(() => client().waitForStudioRun("sr_1", { timeoutMs: 50 }), /did not reach "done" within 50 ms/);
  });
});

describe("AI Studio: downloads", () => {
  it("getMediaAssetContent returns the successful Response with the bytes", async () => {
    installHandler(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "video/mp4" } }));
    const res = await client().getMediaAssetContent("as_1");
    assert.equal(calls[0].url.pathname, "/api/v1/media/assets/as_1/content");
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
  });

  it("getMediaAssetContent throws SdmError on a refusal (e.g. still processing)", async () => {
    installHandler(() => json(409, { error: "asset is still processing" }));
    await assert.rejects(() => client().getMediaAssetContent("as_1"), (err: unknown) => err instanceof SdmError && err.status === 409);
  });

  it("downloadAsset streams the bytes to the file, and leaves no file when the download fails", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sdm-sdk-dl-"));
    try {
      const target = path.join(dir, "final.mp4");
      installHandler(() => sse(["abc", "def"]));
      const out = await client().downloadAsset("as_1", target);
      assert.deepEqual(out, { path: target, bytes: 6, contentType: "text/event-stream" });
      assert.equal(readFileSync(target, "utf8"), "abcdef");

      const failing = path.join(dir, "broken.mp4");
      installHandler(() => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode("partial"));
            c.error(new Error("connection reset"));
          },
        });
        return new Response(body, { status: 200 });
      });
      await assert.rejects(() => client().downloadAsset("as_2", failing), /connection reset/);
      assert.equal(existsSync(failing), false);

      installHandler(() => json(404, { error: "asset not found" }));
      await assert.rejects(() => client().downloadAsset("as_3", path.join(dir, "missing.mp4")), (err: unknown) => err instanceof SdmError && err.status === 404);
      assert.equal(existsSync(path.join(dir, "missing.mp4")), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Uploads and the credit balance (ASOS-872)", () => {
  it("each upload step, the asset view and the balance call their v1 route", async () => {
    const dp = client();
    await dp.startMediaUpload({ filename: "shoe.png", size: 3, mime: "image/png" });
    await dp.signMediaUploadParts("up_1", [1, 2]);
    await dp.completeMediaUpload("up_1", { declaration: { rightsConfirmed: true, containsPerson: false } });
    await dp.abortMediaUpload("up_1");
    await dp.getMediaAsset("as_1");
    await dp.getCreditBalance();
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), [
      "POST /api/v1/media/uploads",
      "POST /api/v1/media/uploads/up_1/parts",
      "POST /api/v1/media/uploads/up_1/complete",
      "DELETE /api/v1/media/uploads/up_1",
      "GET /api/v1/media/assets/as_1",
      "GET /api/v1/credits/balance",
    ]);
    assert.deepEqual(calls[0].body, { filename: "shoe.png", size: 3, mime: "image/png" });
    assert.deepEqual(calls[1].body, { partNumbers: [1, 2] });
    assert.deepEqual(calls[2].body, { declaration: { rightsConfirmed: true, containsPerson: false } });
  });

  it("putMediaUploadChunk sends the chunk's raw bytes", async () => {
    let seen: unknown;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = {
        method: init?.method,
        path: new URL(String(input)).pathname,
        type: new Headers(init?.headers).get("content-type"),
        bytes: [...(init?.body as Uint8Array)],
      };
      return json(200, { received: 1, totalChunks: 2 });
    }) as typeof fetch;
    assert.deepEqual(await client().putMediaUploadChunk("up_1", 0, new Uint8Array([7, 8, 9])), { received: 1, totalChunks: 2 });
    assert.deepEqual(seen, { method: "PUT", path: "/api/v1/media/uploads/up_1/chunks/0", type: "application/octet-stream", bytes: [7, 8, 9] });
  });
});

// ---------------------------------------------------------------------------
// Coverage. packages/connectors.json (ASOS-872) maps every v1 operationId to
// each connector's name for it; its `sdk` value is this package's method, or
// {"none": why} for a deliberate gap. app/tests/connector-parity.test.ts checks
// that file against openapi.ts on every CI run; here each named method must
// exist. Skipped outside the monorepo (e.g. a published tarball).
// ---------------------------------------------------------------------------

describe("coverage of the v1 API", () => {
  const mapPath = fileURLToPath(new URL("../../connectors.json", import.meta.url));
  const specPath = fileURLToPath(new URL("../../../app/src/app/api/v1/openapi.ts", import.meta.url));
  const skip = !existsSync(mapPath) && "packages/connectors.json not checked out alongside packages/sdk (e.g. published tarball)";
  const operations = () =>
    (JSON.parse(readFileSync(mapPath, "utf8")) as { operations: Record<string, { sdk: string | { none: string } }> }).operations;

  it("has a client method for every operation the connector map names", { skip }, () => {
    const dp = client() as unknown as Record<string, unknown>;
    const missing = Object.entries(operations())
      .filter(([, c]) => typeof c.sdk === "string" && typeof dp[c.sdk] !== "function")
      .map(([id, c]) => `${id} -> ${String(c.sdk)}`);
    assert.deepEqual(missing, []);
  });

  it("leaves out only the SSE pack-events stream", { skip }, () => {
    const gaps = Object.entries(operations()).filter(([, c]) => typeof c.sdk !== "string").map(([id]) => id);
    assert.deepEqual(gaps, ["packEvents"]);
  });

  it("the map has every operationId in app/src/app/api/v1/openapi.ts", { skip: (skip || !existsSync(specPath)) && "app/ or the map not checked out" }, () => {
    const live = [...readFileSync(specPath, "utf8").matchAll(/operationId:\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(live.length > 0, "expected to find at least one operationId in openapi.ts");
    assert.deepEqual(Object.keys(operations()).sort(), [...live].sort());
  });
});
