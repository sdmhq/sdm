import { UsageError } from "./http.js";

/**
 * Percent-encode a user-supplied id before splicing it into a URL path
 * segment (e.g. `/api/v1/items/${encodeIdSegment(itemId)}/publish`).
 *
 * `encodeURIComponent` alone handles the common injection cases correctly:
 * "/" -> "%2F" (can't add an extra path segment or hit a different route),
 * "?" -> "%3F" (can't start a query string), "#" -> "%23" (can't start a
 * fragment). It does NOT help for a literal "." or ".." id: the WHATWG URL
 * parser's dot-segment removal recognizes "%2e"/"%2E" as equivalent to "."
 * for that check *by design* (RFC 3986 has no way to represent a path
 * segment whose value is exactly "." or ".." — that's reserved for
 * relative-path resolution), so `/items/${encodeURIComponent("..")}/x`
 * still collapses to `/x` no matter how it's encoded. Since no real id
 * from this API is ever "." or "..", we reject those outright instead of
 * silently sending the request to a different, unintended endpoint.
 */
export function encodeIdSegment(id) {
  const value = String(id ?? "");
  if (value === "" || value === "." || value === "..") {
    throw new UsageError(`Invalid id: ${JSON.stringify(value)}`);
  }
  return encodeURIComponent(value);
}
