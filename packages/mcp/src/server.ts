/**
 * ASOS-936.3: the SDM MCP server, built once for every transport. `sdm-mcp` (./index.ts) connects it to stdio, and the
 * app serves it over streamable HTTP at /mcp (./http.ts), so the two always offer the same tools with the same rules:
 * TOOLS + handleTool (./tools.ts) and the studio_* tools (./studio.ts).
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import type { ApiClient } from "./client.js";
import { TOOLS, handleTool } from "./tools.js";
import { StudioSession, isStudioTool, type StudioOptions } from "./studio.js";
import { SERVER_INFO, SERVER_INSTRUCTIONS } from "./meta.js";
import { annotateTools } from "./annotations.js";

export { TOOLS } from "./tools.js";
export { STUDIO_TOOLS, HTTP_STUDIO_TOOLS, StudioSession, type RemoteFiles, type StudioOptions } from "./studio.js";
export { ApiClient, ApiError } from "./client.js";
export { SERVER_INFO, SERVER_INSTRUCTIONS, PACKAGE_NAME, PACKAGE_VERSION } from "./meta.js";
export { TOOL_ANNOTATIONS, HTTP_TOOL_ANNOTATIONS, annotateTools, type ToolAnnotations } from "./annotations.js";

/**
 * ASOS-936.7: which tools a connection gets. `all`: the 35 core tools (./tools.ts) and, when AI Studio is usable, the 25
 * studio_* tools (./studio.ts). `core`: the core tools only, for the Claude connectors directory and the ChatGPT apps
 * directory (founder, 2026-12-07: their terms refuse AI media generation and question credit-spending tools). One
 * source of truth: `core` is exactly TOOLS; nothing is forked or listed by hand.
 */
export type Toolset = "all" | "core";

/** The names a `core` connection may list and call: TOOLS, the same array the stdio server lists first. */
export const CORE_TOOL_NAMES: readonly string[] = TOOLS.map((t) => t.name);

/** One tool call, as the host logs it. */
export interface ToolCallEvent {
  tool: string;
  ok: boolean;
  ms: number;
}

export interface SdmServerOptions {
  /** ASOS-629.1: an approve-only client for approve_item / reject_item. Unset = `client`. */
  approveClient?: ApiClient;
  /** A studio session to reuse (the hosted server keeps one per key, so a purchase_key outlives one request). */
  studio?: StudioSession;
  /** Options for the studio session made here when `studio` is not given. */
  studioOptions?: StudioOptions;
  /** Called after every tool call (the hosted server logs it with the client's name). */
  onToolCall?: (event: ToolCallEvent) => void;
  /** ASOS-936.7: `core` lists and serves the core tools only (a directory client). Unset = `all`. */
  toolset?: Toolset;
}

/** The MCP server: tools/list and tools/call over `client` (the v1 API with the caller's key). */
export function createSdmServer(client: ApiClient, opts: SdmServerOptions = {}): Server {
  const studio = opts.studio ?? new StudioSession(client, opts.studioOptions);
  const core = opts.toolset === "core";
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });

  // ASOS-936.7: each tool with its title and read-only / destructive hints (./annotations.ts), on both transports.
  // A `core` connection lists TOOLS alone: no studio tool, and no AI Studio access check either.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: annotateTools(core ? [...TOOLS] : await studio.listTools(TOOLS), studio.filesOverLinks),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const started = Date.now();
    const done = <T,>(result: T): T => {
      opts.onToolCall?.({ tool: name, ok: !(result as { isError?: boolean }).isError, ms: Date.now() - started });
      return result;
    };
    if (isStudioTool(name)) {
      if (core) {
        // Refused before anything is sent: a directory connection never reaches AI Studio through MCP.
        return done({
          content: [{ type: "text" as const, text: `Error: ${name} is not available in this connection: it offers SDM's core tools only (drafts, review, approval, scheduling, publishing, insights), not AI Studio. No request was sent.` }],
          isError: true,
        });
      }
      return done(await studio.callTool(name, (args ?? {}) as Record<string, unknown>));
    }
    try {
      const result = await handleTool(client, name, (args ?? {}) as Record<string, unknown>, opts.approveClient);
      return done({ content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return done({ content: [{ type: "text" as const, text: `Error: ${msg}` }], isError: true });
    }
  });

  return server;
}
