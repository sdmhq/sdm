/**
 * A minimal `text/event-stream` reader (no dependencies). Yields `{event, data}` for each event block; `data` is
 * parsed as JSON when it parses, else kept as text. Comment lines (`: ping`) and blocks with no data are skipped.
 *
 * @param {AsyncIterable<Uint8Array|string>} body  A fetch Response body (a web ReadableStream is async iterable).
 */
export async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    // Only CRLF is normalised: a chunk may end on "\r" with its "\n" in the next chunk, which this join then catches.
    buf = (buf + (typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }))).replace(/\r\n/g, "\n");
    let end;
    while ((end = buf.indexOf("\n\n")) !== -1) {
      const event = parseBlock(buf.slice(0, end));
      buf = buf.slice(end + 2);
      if (event) yield event;
    }
  }
  buf += decoder.decode();
  const last = parseBlock(buf);
  if (last) yield last;
}

function parseBlock(block) {
  let event = "message";
  const data = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  const text = data.join("\n");
  try {
    return { event, data: JSON.parse(text) };
  } catch {
    return { event, data: text };
  }
}
