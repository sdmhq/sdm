/** Thin fetch-based client for the Social Digital Marketer public API (/api/v1/**). */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/** RFC-0016 A.2: every request names the client that made it, for the audit log. */
export const CLIENT_HEADER = "X-SDM-Client";
export const CLIENT_NAME = "cli";

/** True for localhost / 127.0.0.1 / ::1 / *.localhost — hosts where a plain
 * http:// request never leaves the machine, so cleartext isn't a real risk. */
function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(hostname) || hostname.endsWith(".localhost");
}

export class ApiError extends Error {
  constructor(status, body) {
    const msg = (body && typeof body === "object" && "error" in body) ? body.error : JSON.stringify(body);
    super(msg ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/** Thrown for CLI usage mistakes (bad args, missing auth). Exit code 2. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.code = 2;
  }
}

/**
 * Sends one request and returns the raw Response.
 *
 * @param {string} method
 * @param {string} path
 * @param {{body?: unknown, bytes?: Uint8Array, query?: Record<string, string|number|undefined>, headers?: Record<string, string>,
 *   auth: {apiKey: string, baseUrl: string, insecure?: boolean, workspaceId?: string}}} opts
 *   `bytes` is a raw body (an upload chunk), sent as application/octet-stream instead of `body`'s JSON.
 *   `signal` aborts the request (the daily news notice's short timeout, ASOS-990.1).
 *   `headers` are per-request extras (for example `Idempotency-Key`). `auth.workspaceId` (from `--workspace` or
 *   `SDM_WORKSPACE_ID`) is sent as `x-workspace-id` (RFC-0016 §5).
 */
async function send(method, path, opts) {
  const { body, bytes, query, auth, headers, signal } = opts;
  if (!auth?.apiKey) {
    throw new UsageError("Not logged in. Run `sdm login`, or pass --api-key, or set SDM_API_KEY.");
  }

  const url = new URL(auth.baseUrl + path);
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname) && !auth.insecure) {
    throw new UsageError(
      `Refusing to send your API key over plain HTTP to "${url.hostname}" (not a loopback host). ` +
        `Use an https:// --url, or pass --insecure to override (not recommended).`,
    );
  }
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }

  return fetch(url.toString(), {
    method,
    headers: {
      ...headers,
      Authorization: `Bearer ${auth.apiKey}`,
      [CLIENT_HEADER]: CLIENT_NAME,
      ...(auth.workspaceId ? { "x-workspace-id": auth.workspaceId } : {}),
      ...(bytes ? { "Content-Type": "application/octet-stream" } : body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(bytes ? { body: bytes } : body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** A JSON request: the parsed body, or an ApiError for a non-2xx answer. */
export async function apiRequest(method, path, opts) {
  const res = await send(method, path, opts);
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

/**
 * A streaming request (an event stream, a file download): the Response itself, whose `body` the caller reads.
 * A non-2xx answer is read as JSON and thrown as an ApiError, as apiRequest does.
 */
export async function apiStream(method, path, opts) {
  const res = await send(method, path, opts);
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  return res;
}
