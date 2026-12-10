/** Typed fetch wrapper for the Social Digital Marketer v1 API. */

import type { Config } from "./config.js";

/** Thrown when the API responds with a non-2xx status. */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`Social Digital Marketer API ${status}: ${JSON.stringify(body)}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export type QueryValue = string | number | boolean | undefined;

export interface RequestOptions {
  /** A JSON body. */
  body?: unknown;
  /** ASOS-850: a raw binary body instead (an upload chunk), sent as `application/octet-stream`. */
  bytes?: Uint8Array;
  query?: Record<string, QueryValue>;
  /** RFC-0016 A.2: per-call headers such as `Idempotency-Key` and `X-SDM-Agent-Confirmed: true`. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** RFC-0016 A.2: names this client in the server's audit context. */
export const CLIENT_HEADER = { "X-SDM-Client": "mcp" } as const;

export class ApiClient {
  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  private url(path: string, query?: Record<string, QueryValue>): string {
    const url = new URL(this.config.baseUrl + path);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        // Review round 1 (minor items list): an MCP tool call may supply an
        // optional property as explicit JSON `null` rather than omitting it
        // — the inputSchema doesn't forbid that, and some strict clients do
        // it routinely. `QueryValue`'s type says that can't happen, but this
        // is runtime data from a JSON-RPC call, not something the type
        // system actually enforces here. Without this check, `null` would
        // serialize via `String(value)` into the literal query string
        // `?limit=null&cursor=null`, silently changing the request's
        // meaning instead of just omitting the param as intended.
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  /**
   * The response itself, for the content route and the event stream (RFC-0016 §8, A.4). A non-2xx
   * response is read as JSON and thrown as an {@link ApiError}, as `request` does.
   */
  async raw(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    const hasBody = options.body !== undefined;
    const bytes = !hasBody ? options.bytes : undefined;
    const res = await fetch(this.url(path, options.query), {
      method,
      headers: {
        ...this.config.headers,
        ...options.headers,
        Authorization: `Bearer ${this.config.apiKey}`,
        ...(this.config.clientHeader ? { "X-SDM-Client": this.config.clientHeader } : CLIENT_HEADER),
        ...(this.config.workspaceId ? { "x-workspace-id": this.config.workspaceId } : {}),
        ...(hasBody ? { "Content-Type": "application/json" } : bytes ? { "Content-Type": "application/octet-stream" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(options.body) } : bytes ? { body: bytes as unknown as BodyInit } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res;
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    const res = await this.raw(method, path, options);
    return res.json().catch(() => null);
  }

  get(path: string, query?: Record<string, QueryValue>, headers?: Record<string, string>): Promise<unknown> {
    return this.request("GET", path, { query, headers });
  }

  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<unknown> {
    return this.request("POST", path, { body, headers });
  }
}
