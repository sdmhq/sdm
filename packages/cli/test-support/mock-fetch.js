/**
 * Minimal fetch stub — avoids depending on node:test's t.mock (Node 20.1+)
 * so the test suite stays runnable on the package's stated engines (>=18).
 *
 * `handler({ method, pathname, searchParams, headers, body }) -> { status, body }`
 *
 * For a streamed answer (an event stream, a file download) the handler returns
 * `{ status, stream: [chunk, ...], headers }` instead: the chunks (strings or
 * bytes) arrive as a real Response body, one chunk at a time. With `stall: true`
 * the body then stays open with nothing more to read (a stalled connection).
 */
export function installMockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const call = {
      method: init.method ?? "GET",
      pathname: u.pathname,
      searchParams: u.searchParams,
      headers: init.headers ?? {},
      // A JSON body is parsed; raw bytes (an upload chunk or a storage PUT) are kept as they were sent.
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    };
    calls.push(call);
    const result = await handler(call);
    if (result.stream !== undefined) {
      return new Response(streamOf(result.stream, { stall: result.stall }), { status: result.status, headers: result.headers });
    }
    return {
      ok: result.status < 400,
      status: result.status,
      json: async () => result.body,
    };
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

/** A ReadableStream that yields each chunk separately (strings are UTF-8 encoded), then ends unless `stall`. */
export function streamOf(chunks, { stall = false } = {}) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      if (!stall) controller.close();
    },
  });
}

/** One server-sent event, as the v1 event routes write it. */
export const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
