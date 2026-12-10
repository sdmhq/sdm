import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeIdSegment } from "../src/lib/ids.js";
import { UsageError } from "../src/lib/http.js";

test("encodeIdSegment percent-encodes '/' so it can't add an extra path segment", () => {
  const encoded = encodeIdSegment("a/b");
  const url = new URL(`http://localhost:3400/api/v1/items/${encoded}/metrics`);
  assert.equal(url.pathname, "/api/v1/items/a%2Fb/metrics");
  // A single path segment, not two — "/b" never becomes a sibling segment.
  // ["", "api", "v1", "items", "a%2Fb", "metrics"]
  assert.equal(url.pathname.split("/").length, 6);
});

test("encodeIdSegment percent-encodes '?' so it can't start a query string", () => {
  const encoded = encodeIdSegment("a?b=c");
  const url = new URL(`http://localhost:3400/api/v1/items/${encoded}/metrics`);
  assert.equal(url.search, "", "the id's '?' must not be interpreted as the start of a query string");
  assert.ok(url.pathname.includes("a%3Fb%3Dc"));
});

test("encodeIdSegment percent-encodes '#' so it can't start a fragment", () => {
  const encoded = encodeIdSegment("a#b");
  const url = new URL(`http://localhost:3400/api/v1/items/${encoded}/metrics`);
  assert.equal(url.hash, "", "the id's '#' must not be interpreted as the start of a fragment");
  assert.ok(url.pathname.includes("a%23b"));
});

test("encodeIdSegment rejects '..' outright (a URL path segment can never literally be '..')", () => {
  // encodeURIComponent("..") === "..": percent-encoding doesn't change it,
  // and the WHATWG URL parser's dot-segment removal treats %2e the same as
  // a literal '.' by design (RFC 3986), so there is no encoding that
  // prevents `/items/../metrics` from collapsing to `/metrics`. Since no
  // real item/pack id is ever "..", reject it instead of silently hitting
  // the wrong endpoint.
  assert.throws(() => encodeIdSegment(".."), UsageError);
});

test("encodeIdSegment rejects '.' and the empty string", () => {
  assert.throws(() => encodeIdSegment("."), UsageError);
  assert.throws(() => encodeIdSegment(""), UsageError);
});

test("encodeIdSegment leaves an ordinary id untouched", () => {
  assert.equal(encodeIdSegment("item_abc123"), "item_abc123");
});
