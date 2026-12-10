/**
 * Server configuration, resolved from environment variables.
 *
 *   SDM_API_KEY   (required) — API key created in the Studio (/studio/api).
 *   SDM_API_URL   (optional) — defaults to https://app.socialdigitalmarketer.com
 *                   (the product's primary domain). Set to another SDM instance
 *                   you were given (a test one) or http://localhost:3400
 *                   for local development; non-localhost http:// URLs are rejected
 *                   (the API key would be sent in plaintext over the network).
 *
 *   SDM_APPROVE_API_KEY (optional, ASOS-629.1) — a second, approve-only key (Studio > Developers, only
 *                   the `approve` scope ticked). When set, approve_item and reject_item send THIS key
 *                   and every other tool keeps SDM_API_KEY, so one MCP server can submit with one key
 *                   and approve with another. The server requires the two to be separate principals
 *                   (ASOS-365: approve is exclusive with draft/schedule, and a key never approves what
 *                   it submitted), so this key must differ from SDM_API_KEY. It never changes any
 *                   approval rule: confirmed_by_user + content_fingerprint are still required per item.
 *
 *   SDM_WORKSPACE_ID (optional, RFC-0016 §11) — sent as `x-workspace-id` on every request. Unset = the key's
 *                   bound workspace, else the key owner's personal workspace. A workspace-bound key that names
 *                   another workspace is refused by the server (403 key_workspace_bound).
 *   SDM_DOWNLOAD_DIR (optional, RFC-0016 §11, T4) — the only directory studio_download_asset writes to
 *                   (default ./sdm-downloads, created when first needed). File names are generated.
 *   SDM_UPLOAD_DIR (optional, ASOS-850, RFC-0016 §9 R3, T3) — the only directory studio_upload reads from. No
 *                   default: unset, studio_upload reads nothing and says how to set it. Paths outside it, `..` and
 *                   symbolic links that lead out of it are refused.
 *
 * ASOS-88 (smdm -> sdm rename) compatibility: both vars fall back to their
 * pre-rename `SMDM_*` name (one-line deprecation notice on stderr via
 * console.error; `SDM_*` wins when both are set) so existing MCP client
 * configs still work unmodified — see envWithLegacyFallback().
 */

export interface Config {
  apiKey: string;
  baseUrl: string;
  /** ASOS-629.1: approve-only key used ONLY by approve_item / reject_item. Unset = use apiKey. */
  approveApiKey?: string;
  /** RFC-0016: sent as `x-workspace-id` on every request. Unset = the server's default workspace. */
  workspaceId?: string;
  /** RFC-0016 T4: the only directory downloads are written to. loadConfig sets the default. */
  downloadDir?: string;
  /** ASOS-850 (RFC-0016 R3, T3): the only directory studio_upload reads from. Unset = no uploads. */
  uploadDir?: string;
  /**
   * ASOS-936.3: the `X-SDM-Client` value (default `mcp`). The hosted server sends `mcp/<version> host=<client>` so the
   * audit row still says `mcp` and the logs name the MCP client.
   */
  clientHeader?: string;
  /** ASOS-936.3: extra headers on every request (the hosted server passes on the caller's address for the audit row). */
  headers?: Record<string, string>;
}

const DEFAULT_BASE_URL = "https://app.socialdigitalmarketer.com";
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
const DEFAULT_DOWNLOAD_DIR = "./sdm-downloads";
/** A header-safe id: printable ASCII, no spaces, so it can never split or inject a header. */
const WORKSPACE_ID = /^[\x21-\x7e]{1,128}$/;

/**
 * Reads `env[primaryName]`, falling back to `env[legacyName]` (the pre-ASOS-88
 * `SMDM_*` name) with a one-line deprecation notice on stderr (console.error).
 * `undefined` if neither is set.
 */
function envWithLegacyFallback(
  env: NodeJS.ProcessEnv,
  primaryName: string,
  legacyName: string,
): string | undefined {
  if (env[primaryName] !== undefined) return env[primaryName];
  if (env[legacyName] !== undefined) {
    console.error(`Warning: ${legacyName} is deprecated — use ${primaryName} instead.`);
    return env[legacyName];
  }
  return undefined;
}

/**
 * Resolve a {@link Config} from an environment map (defaults to `process.env`).
 * Throws a plain `Error` with a clear, actionable message when `SDM_API_KEY`
 * is missing or empty, or when `SDM_API_URL` is an insecure (http://) URL
 * pointed at a non-local host — callers (the CLI bootstrap) should catch
 * this, write it to stderr, and exit non-zero rather than starting a server
 * that can never authenticate or that would leak the API key in plaintext.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = envWithLegacyFallback(env, "SDM_API_KEY", "SMDM_API_KEY")?.trim();
  if (!apiKey) {
    throw new Error(
      "SDM_API_KEY is required. Create a key in the Studio (Settings → API, " +
        "or /studio/api) and set it in your MCP client config, e.g.\n" +
        '  { "env": { "SDM_API_KEY": "sdm_live_..." } }',
    );
  }

  const rawBaseUrl = envWithLegacyFallback(env, "SDM_API_URL", "SMDM_API_URL")?.trim() || DEFAULT_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    throw new Error(`SDM_API_URL is not a valid URL: ${JSON.stringify(rawBaseUrl)}`);
  }
  if (parsed.protocol === "http:" && !LOCAL_HOSTNAMES.has(parsed.hostname)) {
    throw new Error(
      `SDM_API_URL uses http:// for a non-local host (${parsed.hostname}); refusing to send ` +
        "the API key over plaintext. Use https://, or http:// only for localhost/127.0.0.1.",
    );
  }

  const baseUrl = rawBaseUrl.replace(/\/$/, "");

  const workspaceId = env.SDM_WORKSPACE_ID?.trim() || undefined;
  if (workspaceId !== undefined && !WORKSPACE_ID.test(workspaceId)) {
    throw new Error(
      "SDM_WORKSPACE_ID is not a workspace id (1-128 printable characters, no spaces). Copy the id from " +
        "Studio, or remove SDM_WORKSPACE_ID to use the key's own workspace.",
    );
  }
  const downloadDir = env.SDM_DOWNLOAD_DIR?.trim() || DEFAULT_DOWNLOAD_DIR;
  if (downloadDir.includes("\0")) throw new Error("SDM_DOWNLOAD_DIR must not contain a NUL character.");
  const uploadDir = env.SDM_UPLOAD_DIR?.trim() || undefined;
  if (uploadDir?.includes("\0")) throw new Error("SDM_UPLOAD_DIR must not contain a NUL character.");
  const base = { apiKey, baseUrl, downloadDir, ...(workspaceId ? { workspaceId } : {}), ...(uploadDir ? { uploadDir } : {}) };

  const approveApiKey = env.SDM_APPROVE_API_KEY?.trim();
  if (!approveApiKey) return base;
  if (approveApiKey === apiKey) {
    throw new Error(
      "SDM_APPROVE_API_KEY must be a different key from SDM_API_KEY. Approval needs a separate, " +
        "approve-only key (Studio > Developers, only the approve scope ticked); the same key can never both " +
        "submit and approve. Remove SDM_APPROVE_API_KEY, or set it to the approve-only key.",
    );
  }
  return { ...base, approveApiKey };
}
