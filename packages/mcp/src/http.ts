/**
 * ASOS-936.3: the SDM MCP server over streamable HTTP, for the app's /mcp route. Stateless: every POST builds the
 * server of ./server.ts afresh (no session id, JSON responses), signed in with the caller's own API key, so every tool
 * call reaches the v1 API with that key and keeps its scopes, rate limits and audit rows. Only the studio purchase keys
 * are kept per key, in this process, for a short while.
 *
 * The host (the app) checks the key before calling {@link handleMcpHttp}; this module never sees a refused key.
 */
import { createHash } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { ApiClient } from "./client.js";
import { PACKAGE_VERSION } from "./meta.js";
import { createSdmServer, type ToolCallEvent, type Toolset } from "./server.js";
import { StudioSession, type Purchase, type RemoteFiles } from "./studio.js";

export { createSdmServer, CORE_TOOL_NAMES, type ToolCallEvent, type Toolset } from "./server.js";
export type { RemoteFiles } from "./studio.js";

/** A header-safe id: printable ASCII, no spaces (the same rule as SDM_WORKSPACE_ID). */
const WORKSPACE_ID = /^[\x21-\x7e]{1,128}$/;
/** A client name as logged: letters, digits and a few marks, at most 64. */
const clientNameOf = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const clean = raw.replace(/[^\w .:@+-]/g, "").trim().slice(0, 64);
  return clean || undefined;
};

/**
 * Purchase keys per API key (and workspace), so a purchase_key from a quote still works on the next request. Kept for
 * `ttlMs` after last use, at most `max` books. A request that reaches another replica does not know the key and is
 * refused with "ask for a new quote": nothing is ever bought twice.
 */
export class PurchaseBooks {
  private readonly books = new Map<string, { book: Map<string, Purchase>; usedAt: number }>();
  private readonly ttlMs: number;
  private readonly max: number;

  constructor(ttlMs = 15 * 60_000, max = 500) {
    this.ttlMs = ttlMs;
    this.max = max;
  }

  get(id: string, now = Date.now()): Map<string, Purchase> {
    for (const [k, v] of this.books) if (now - v.usedAt > this.ttlMs) this.books.delete(k);
    const book = this.books.get(id)?.book ?? new Map<string, Purchase>();
    this.books.delete(id);
    this.books.set(id, { book, usedAt: now });
    while (this.books.size > this.max) this.books.delete(this.books.keys().next().value as string);
    return book;
  }
}

export interface McpHttpOptions {
  /** The caller's API key, already checked by the host. */
  apiKey: string;
  /** Where the v1 API is: the host itself (the app passes its own loopback address). */
  apiUrl: string;
  /** How the hosted studio tools give and take files. */
  remoteFiles: RemoteFiles;
  /** Headers to pass on to the API (the caller's address, for the audit row). */
  forwardHeaders?: Record<string, string>;
  /** Purchase keys kept across requests (one store per process). */
  purchases?: PurchaseBooks;
  /** Called after every tool call, with the client's name. */
  onToolCall?: (event: ToolCallEvent & { client: string }) => void;
  /** Called on initialize, with the client's name and version. */
  onInitialize?: (client: { name: string; version?: string }) => void;
  /** ASOS-936.7: the host's choice for this caller (a directory OAuth client gets `core`). Unset = `all`. */
  toolset?: Toolset;
}

const jsonRpcError = (status: number, code: number, message: string) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Answer one POST to /mcp: one JSON-RPC message (or a batch) in, its answers out as JSON. */
export async function handleMcpHttp(req: Request, opts: McpHttpOptions): Promise<Response> {
  if (req.method !== "POST") return jsonRpcError(405, -32000, "Method not allowed: this server is stateless; send each message with POST.");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonRpcError(400, -32700, "Parse error: the body must be JSON-RPC.");
  }
  const messages = (Array.isArray(body) ? body : [body]) as Array<{ method?: unknown; params?: { clientInfo?: { name?: unknown; version?: unknown } } }>;
  const init = messages.find((m) => m && m.method === "initialize");
  const initName = clientNameOf(init?.params?.clientInfo?.name);
  if (init) opts.onInitialize?.({ name: initName ?? "unknown", ...(clientNameOf(init.params?.clientInfo?.version) ? { version: clientNameOf(init.params?.clientInfo?.version) } : {}) });
  // Stateless: later requests carry no clientInfo, so the User-Agent names the client.
  const client = initName ?? clientNameOf(req.headers.get("user-agent")?.split(/[\s/]/, 1)[0]) ?? "unknown";

  const header = req.headers.get("x-workspace-id")?.trim();
  if (header !== undefined && header !== "" && !WORKSPACE_ID.test(header)) {
    return jsonRpcError(400, -32602, "x-workspace-id is not a workspace id (1-128 printable characters, no spaces).");
  }
  const workspaceId = header || undefined;
  const api = new ApiClient({
    apiKey: opts.apiKey,
    baseUrl: opts.apiUrl.replace(/\/$/, ""),
    ...(workspaceId ? { workspaceId } : {}),
    clientHeader: `mcp/${PACKAGE_VERSION} transport=http host=${client.replace(/\s+/g, "_")}`,
    ...(opts.forwardHeaders ? { headers: opts.forwardHeaders } : {}),
  });
  const bookId = createHash("sha256").update(`${opts.apiKey}\0${workspaceId ?? ""}`).digest("hex");
  const studio = new StudioSession(api, { remoteFiles: opts.remoteFiles, ...(opts.purchases ? { purchases: opts.purchases.get(bookId) } : {}) });
  const server = createSdmServer(api, {
    studio,
    onToolCall: (e) => opts.onToolCall?.({ ...e, client }),
    ...(opts.toolset ? { toolset: opts.toolset } : {}),
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req, { parsedBody: body });
  } finally {
    await server.close().catch(() => undefined);
  }
}
