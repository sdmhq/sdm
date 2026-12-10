#!/usr/bin/env node
/**
 * @sdmhq/mcp (bin `sdm-mcp`) — stdio MCP server for SDM (Social Digital Marketer).
 *
 * Thin bootstrap: resolve config, fail fast on a missing/unsafe config, then
 * connect the server of ./server.ts (the same one the app hosts at /mcp) to stdio.
 *
 * Env vars: see ./config.ts.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig, type Config } from "./config.js";
import { ApiClient } from "./client.js";
import { createSdmServer } from "./server.js";

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const client = new ApiClient(config);
// ASOS-629.1: approve-only key, used only by approve_item / reject_item (see ./config.ts).
const approveClient = config.approveApiKey
  ? new ApiClient({ apiKey: config.approveApiKey, baseUrl: config.baseUrl, workspaceId: config.workspaceId })
  : undefined;
// RFC-0016 §11: the studio_* tools are listed only when the capability says AI Studio is usable (asked at the first
// listing, not at start-up, so starting the server sends no request). ASOS-936.3: the same server as the hosted /mcp.
const server = createSdmServer(client, {
  approveClient,
  studioOptions: { downloadDir: config.downloadDir, uploadDir: config.uploadDir },
});

const transport = new StdioServerTransport();
await server.connect(transport);
