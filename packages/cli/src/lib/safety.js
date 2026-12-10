/**
 * ASOS-978: the server's AI safety screen. Every input that drives AI generation (a pack's text, a regenerate
 * instruction, a Studio brief or chat message, an uploaded image or video frame) is checked before anything is generated
 * or charged. A refusal carries one of three codes and the server's own message, printed as it is:
 *
 *   422 SAFETY_BLOCKED      the input hit a blocked category ("Blocked by our safety check: <category in plain words>.
 *                           See our Acceptable Use Policy."); `categories` names them
 *   403 SAFETY_PAUSED       repeated blocks paused the person's AI generation until staff review it
 *   503 SAFETY_UNAVAILABLE  the check could not answer ("Safety check unavailable, please try again shortly")
 */
import { ApiError } from "./http.js";
import { sanitizeText } from "./format.js";

export const SAFETY_CODES = ["SAFETY_BLOCKED", "SAFETY_PAUSED", "SAFETY_UNAVAILABLE"];

const NEXT = {
  SAFETY_BLOCKED: "Nothing was generated or charged.",
  SAFETY_PAUSED: "Nothing was generated or charged.",
  SAFETY_UNAVAILABLE: "Nothing was generated or charged; try again in a minute.",
};

/** `API error <status> (<code>): <the server's message> <what happened>`, plus the policy's link; null for other errors. */
export function safetyErrorHint(err) {
  if (!(err instanceof ApiError)) return null;
  const b = err.body && typeof err.body === "object" ? err.body : {};
  if (!SAFETY_CODES.includes(b.code)) return null;
  let said = sanitizeText(typeof b.error === "string" && b.error.trim() ? b.error.trim() : b.code);
  if (!/[.!?]$/.test(said)) said += ".";
  const url = typeof b.acceptable_use_url === "string" && /^https:\/\/[^\s]+$/.test(b.acceptable_use_url) ? b.acceptable_use_url : null;
  const lines = [`API error ${err.status} (${b.code}): ${said} ${NEXT[b.code]}`];
  if (url && b.code !== "SAFETY_UNAVAILABLE") lines.push(`Acceptable Use Policy: ${sanitizeText(url)}`);
  return lines.join("\n");
}
