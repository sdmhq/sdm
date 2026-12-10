import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
// `pretest` (npm run build) guarantees dist/index.js is fresh before this runs;
// this exercises the actual published entry point, not the TS source.
const entry = path.join(here, "..", "dist", "index.js");

function run(env: Record<string, string | undefined>): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // The server would otherwise sit waiting on stdio if it started; give it
    // a moment then force-close in case a bug caused it to stay alive.
    setTimeout(() => {
      if (!child.killed) child.kill();
    }, 3000);
  });
}

test("exits non-zero with a clear stderr message when SDM_API_KEY is missing", async () => {
  // Also unset the legacy SMDM_API_KEY (ASOS-88) so this "missing" case is
  // genuinely missing, not accidentally satisfied by a fallback.
  const { code, stderr } = await run({ SDM_API_KEY: undefined, SMDM_API_KEY: undefined });
  assert.notEqual(code, 0);
  assert.match(stderr, /SDM_API_KEY is required/);
});

test("ASOS-88: still starts (exits via stdio close, not the SDM_API_KEY-required error) with only the legacy SMDM_API_KEY set", async () => {
  const { stderr } = await run({ SDM_API_KEY: undefined, SMDM_API_KEY: "smdm_live_test" });
  assert.doesNotMatch(stderr, /SDM_API_KEY is required/);
  assert.match(stderr, /SMDM_API_KEY is deprecated/);
});

test("exits non-zero with a clear stderr message when SDM_API_KEY is blank", async () => {
  const { code, stderr } = await run({ SDM_API_KEY: "   " });
  assert.notEqual(code, 0);
  assert.match(stderr, /SDM_API_KEY is required/);
});

test("exits non-zero when SDM_API_URL is an insecure non-local URL", async () => {
  const { code, stderr } = await run({
    SDM_API_KEY: "sdm_live_test",
    SDM_API_URL: "http://example.com",
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /refusing to send the API key over plaintext/);
});

// RFC-0016 §11, end to end over stdio: the published entry point lists the studio tools only when the capability
// says so, and a studio tool answers through the MCP protocol (here an image block from studio_view_asset).
async function mcpSession(
  capsEnabled: boolean,
): Promise<{ listed: string[]; view: { content: Array<Record<string, unknown>>; isError?: boolean }; clientHeaders: string[] }> {
  const { createServer } = await import("node:http");
  const clientHeaders: string[] = [];
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const api = createServer((req, res) => {
    clientHeaders.push(String(req.headers["x-sdm-client"]));
    if (req.url === "/api/v1/capabilities") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ features: { ai_studio_access: { enabled: capsEnabled } } }));
    } else if (req.url === "/api/v1/media/assets/as_k1/content?preview=1") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(png);
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const port = (api.address() as import("node:net").AddressInfo).port;
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, SDM_API_KEY: "sdm_live_test", SDM_API_URL: `http://127.0.0.1:${port}`, SMDM_API_KEY: undefined },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = new Map<number, unknown>();
  let buffer = "";
  const waiters: Array<() => void> = [];
  child.stdout.on("data", (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const msg = JSON.parse(buffer.slice(0, nl)) as { id?: number; result?: unknown };
      buffer = buffer.slice(nl + 1);
      if (typeof msg.id === "number") replies.set(msg.id, msg.result);
      waiters.splice(0).forEach((w) => w());
    }
  });
  const send = (msg: unknown) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  const reply = async (id: number) => {
    while (!replies.has(id)) await new Promise<void>((resolve) => waiters.push(resolve));
    return replies.get(id);
  };
  try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    await reply(1);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = ((await reply(2)) as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "studio_view_asset", arguments: { asset_id: "as_k1" } } });
    const view = (await reply(3)) as { content: Array<Record<string, unknown>>; isError?: boolean };
    return { listed, view, clientHeaders };
  } finally {
    child.kill();
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
}

test("over stdio: capability on lists 60 tools and studio_view_asset returns an MCP image block", async () => {
  const { listed, view, clientHeaders } = await mcpSession(true);
  assert.equal(listed.length, 60);
  assert.ok(listed.includes("publish_item") && listed.includes("studio_start_run"));
  assert.equal(view.isError, undefined);
  assert.deepEqual(view.content[0], { type: "image", data: Buffer.from("89504e470d0a1a0a", "hex").toString("base64"), mimeType: "image/png" });
  assert.ok(clientHeaders.length >= 2 && clientHeaders.every((h) => h === "mcp"));
});

test("over stdio: capability off lists only the 35 core tools and refuses a studio call", async () => {
  const { listed, view } = await mcpSession(false);
  assert.equal(listed.length, 35);
  assert.ok(!listed.some((n) => n.startsWith("studio_")));
  assert.equal(view.isError, true);
  assert.match(String(view.content[0]!.text), /not available for this workspace/);
});
