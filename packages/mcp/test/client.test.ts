import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ApiClient, ApiError } from "../src/client.ts";

async function withMockServer(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("ApiClient.get sends a Bearer Authorization header and query params", async () => {
  let seenAuth: string | undefined;
  let seenUrl: string | undefined;
  await withMockServer(
    (req, res) => {
      seenAuth = req.headers.authorization;
      seenUrl = req.url;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    },
    async (baseUrl) => {
      const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl });
      const result = await client.get("/api/v1/packs", { limit: 5, offset: 10 });
      assert.deepEqual(result, { ok: true });
    },
  );
  assert.equal(seenAuth, "Bearer sdm_live_test");
  assert.equal(seenUrl, "/api/v1/packs?limit=5&offset=10");
});

test("ApiClient.post sends a JSON body and Content-Type header", async () => {
  let seenContentType: string | undefined;
  let seenBody = "";
  await withMockServer(
    (req, res) => {
      seenContentType = req.headers["content-type"];
      req.on("data", (chunk) => (seenBody += chunk));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ received: true }));
      });
    },
    async (baseUrl) => {
      const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl });
      const result = await client.post("/api/v1/packs", { title: "hi" });
      assert.deepEqual(result, { received: true });
    },
  );
  assert.equal(seenContentType, "application/json");
  assert.deepEqual(JSON.parse(seenBody), { title: "hi" });
});

// Review round 1 (minor items list): an explicit JSON `null` for an
// optional query value (as opposed to omitting the property) used to
// serialize via String(null) into the literal query string
// "?limit=null&cursor=null", silently changing what was requested instead
// of just omitting the param.
test("ApiClient.get omits a query param whose value is null, same as undefined", async () => {
  let seenUrl: string | undefined;
  await withMockServer(
    (req, res) => {
      seenUrl = req.url;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    },
    async (baseUrl) => {
      const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl });
      // @ts-expect-error — QueryValue's type says this can't happen, but
      // runtime JSON-RPC input (an MCP tool call) can send it anyway.
      const result = await client.get("/api/v1/items/pending", { limit: null, cursor: null, id: "item_1" });
      assert.deepEqual(result, { ok: true });
    },
  );
  assert.equal(seenUrl, "/api/v1/items/pending?id=item_1");
});

test("ApiClient throws ApiError with status + body on a non-2xx response", async () => {
  await withMockServer(
    (_req, res) => {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "pack not found" }));
    },
    async (baseUrl) => {
      const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl });
      await assert.rejects(
        () => client.get("/api/v1/packs/missing"),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 404);
          assert.deepEqual(err.body, { error: "pack not found" });
          return true;
        },
      );
    },
  );
});

// RFC-0016 A.2: the client names itself on every request, carries the configured workspace, and takes per-call
// headers (Idempotency-Key, X-SDM-Agent-Confirmed) without letting them replace the key.
test("ApiClient sends X-SDM-Client: mcp always, x-workspace-id only when configured, and per-call headers", async () => {
  const seen: import("node:http").IncomingHttpHeaders[] = [];
  await withMockServer(
    (req, res) => {
      seen.push(req.headers);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    },
    async (baseUrl) => {
      await new ApiClient({ apiKey: "sdm_live_test", baseUrl }).get("/api/v1/packs");
      const bound = new ApiClient({ apiKey: "sdm_live_test", baseUrl, workspaceId: "ws_1" });
      await bound.post("/api/v1/x", { a: 1 }, { "Idempotency-Key": "k-1", "X-SDM-Agent-Confirmed": "true", Authorization: "Bearer other" });
    },
  );
  assert.equal(seen[0]!["x-sdm-client"], "mcp");
  assert.equal(seen[0]!["x-workspace-id"], undefined);
  assert.equal(seen[1]!["x-sdm-client"], "mcp");
  assert.equal(seen[1]!["x-workspace-id"], "ws_1");
  assert.equal(seen[1]!["idempotency-key"], "k-1");
  assert.equal(seen[1]!["x-sdm-agent-confirmed"], "true");
  assert.equal(seen[1]!.authorization, "Bearer sdm_live_test", "a per-call header never replaces the API key");
});

test("ApiClient.raw returns the response for streaming and throws ApiError on a non-2xx", async () => {
  await withMockServer(
    (req, res) => {
      if (req.url === "/bytes") {
        res.setHeader("content-type", "image/png");
        res.end(Buffer.from([1, 2, 3]));
        return;
      }
      res.statusCode = 403;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ code: "insufficient_scope", requiredScope: "studio" }));
    },
    async (baseUrl) => {
      const client = new ApiClient({ apiKey: "sdm_live_test", baseUrl });
      const res = await client.raw("GET", "/bytes");
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array([1, 2, 3]));
      await assert.rejects(
        () => client.raw("GET", "/denied"),
        (err: unknown) => err instanceof ApiError && err.status === 403 && (err.body as { requiredScope: string }).requiredScope === "studio",
      );
    },
  );
});
