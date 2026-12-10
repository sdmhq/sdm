/** ASOS-936.3: the server over streamable HTTP (./src/http.ts), as the app's /mcp route runs it. */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// The built module: src/http.ts imports its siblings by their .js names, which only the build has (npm test builds first).
import { CORE_TOOL_NAMES, handleMcpHttp, PurchaseBooks, type RemoteFiles } from "../dist/http.js";
import { SERVER_INFO } from "../dist/meta.js";

const files: RemoteFiles = {
  contentUrl: (id) => `https://app.test/api/v1/media/assets/${id}/content`,
  fetchToFile: async () => {
    throw new Error("no link should be read here");
  },
};

/** A stand-in v1 API: AI Studio on, a connection list, and every request it saw. */
async function withApi(fn: (apiUrl: string, seen: IncomingMessage[]) => Promise<void>): Promise<void> {
  const seen: IncomingMessage[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req);
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/api/v1/capabilities")) res.end(JSON.stringify({ features: { ai_studio_access: { enabled: true } } }));
    else if (req.url?.startsWith("/api/v1/connections")) res.end(JSON.stringify({ connections: [{ id: "c1", platform: "bluesky", label: "B" }] }));
    else if (req.url?.startsWith("/api/v1/media/assets/")) res.end(JSON.stringify({ id: "a1", status: "ready", mimeType: "video/mp4", sizeBytes: 42 }));
    else res.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://app.test/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("initialize names SDM; tools/list and tools/call reach the API with the caller's key and name the client", async () => {
  await withApi(async (apiUrl, seen) => {
    const calls: Array<{ tool: string; client: string; ok: boolean }> = [];
    const opts = { apiKey: "sdm_live_caller", apiUrl, remoteFiles: files, forwardHeaders: { "x-real-ip": "203.0.113.9" }, onToolCall: (e: { tool: string; client: string; ok: boolean }) => calls.push(e) };
    const init = await handleMcpHttp(
      post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } } }),
      opts,
    );
    assert.equal(init.status, 200);
    const initBody = (await init.json()) as { result: { serverInfo: unknown } };
    assert.deepEqual(initBody.result.serverInfo, SERVER_INFO);
    assert.equal(init.headers.get("mcp-session-id"), null, "stateless: no session id");

    const list = await handleMcpHttp(post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, { "mcp-protocol-version": "2025-06-18" }), opts);
    const names = ((await list.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    assert.ok(names.includes("approve_item") && names.includes("studio_upload"));

    const call = await handleMcpHttp(
      post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_connections", arguments: {} } }, { "user-agent": "ChatGPT-Connector/1.0" }),
      opts,
    );
    const result = ((await call.json()) as { result: { content: Array<{ text: string }> } }).result;
    assert.match(result.content[0]!.text, /"c1"/);
    const api = seen.find((r) => r.url?.startsWith("/api/v1/connections"))!;
    assert.equal(api.headers.authorization, "Bearer sdm_live_caller");
    assert.match(String(api.headers["x-sdm-client"]), /^mcp\/\S+ transport=http host=ChatGPT-Connector$/);
    assert.equal(api.headers["x-real-ip"], "203.0.113.9");
    assert.deepEqual(calls, [{ tool: "list_connections", ok: true, ms: (calls[0] as { ms: number }).ms, client: "ChatGPT-Connector" }]);
  });
});

test("only POST; a body that is not JSON is a JSON-RPC parse error", async () => {
  await withApi(async (apiUrl) => {
    const opts = { apiKey: "k", apiUrl, remoteFiles: files };
    assert.equal((await handleMcpHttp(new Request("http://app.test/mcp", { method: "GET" }), opts)).status, 405);
    const bad = await handleMcpHttp(post("{not json"), opts);
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: number } }).error.code, -32700);
  });
});

test("studio_download_asset gives the asset's address on the SDM API; studio_upload refuses a link that is not https", async () => {
  await withApi(async (apiUrl) => {
    const opts = { apiKey: "k", apiUrl, remoteFiles: files, purchases: new PurchaseBooks() };
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await (await handleMcpHttp(post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), opts)).json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      }).result;
    const dl = await call("studio_download_asset", { asset_id: "a1" });
    assert.equal(dl.isError, undefined);
    assert.deepEqual(JSON.parse(dl.content[0]!.text), {
      asset_id: "a1",
      url: "https://app.test/api/v1/media/assets/a1/content",
      status: "ready",
      mime: "video/mp4",
      bytes: 42,
      how: "GET the url with the header Authorization: Bearer <the same SDM API key>. The address works only with that key.",
    });
    const up = await call("studio_upload", { url: "http://example.com/a.jpg", rights_confirmed_by_user: true, contains_person: false });
    assert.equal(up.isError, true);
    assert.match(up.content[0]!.text, /https link/);
  });
});

test("purchase books keep one store per id, and forget it after its time", () => {
  const books = new PurchaseBooks(1_000, 2);
  const a = books.get("a", 0);
  assert.equal(books.get("a", 500), a);
  assert.notEqual(books.get("a", 2_000), a);
});

test("ASOS-936.7: toolset core lists the 35 core tools only and refuses a studio tool before any request; unset lists all 60", async () => {
  await withApi(async (apiUrl, seen) => {
    const list = async (toolset?: "core" | "all") => {
      const res = await handleMcpHttp(post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, { "mcp-protocol-version": "2025-06-18" }), {
        apiKey: "k",
        apiUrl,
        remoteFiles: files,
        ...(toolset ? { toolset } : {}),
      });
      return ((await res.json()) as { result: { tools: Array<{ name: string; title?: string }> } }).result.tools;
    };
    const core = await list("core");
    assert.deepEqual(core.map((t) => t.name), [...CORE_TOOL_NAMES]);
    assert.equal(core.length, 35);
    assert.ok(core.every((t) => !t.name.startsWith("studio_") && t.title), "no studio tool; titles kept");
    assert.equal((await list()).length, 60);
    assert.equal((await list("all")).length, 60);

    const before = seen.length;
    const call = await handleMcpHttp(post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "studio_list_agents", arguments: {} } }), {
      apiKey: "k",
      apiUrl,
      remoteFiles: files,
      toolset: "core",
    });
    const result = ((await call.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /studio_list_agents is not available in this connection: it offers SDM's core tools only/);
    assert.equal(seen.length, before, "nothing reached the API");
  });
});
