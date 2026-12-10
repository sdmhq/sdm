import { ApiError, UsageError } from "./http.js";
import { sanitizeText } from "./format.js";
import { confirmLocally } from "./confirm.js";

/**
 * ASOS-74/75: resolve the content + fingerprint an `approve`/`reject`
 * command should bind to when `--fingerprint` is omitted — a **by-id**
 * lookup against the review queue (`GET /api/v1/items/pending?id=<id>`)
 * instead of scanning the first (<=200-item) page, so an item at any
 * position in the queue can still be found — followed by a LOCAL
 * confirmation of the exact content shown. Shared by `sdm approve` and
 * `sdm reject` so both get identical behavior and wording style.
 *
 * Any lookup failure (network error, non-2xx) is a hard `UsageError` — it
 * must never fall back to an unbound approve/reject. An item not currently
 * pending (never submitted, already decided, or an id in another workspace)
 * is likewise a hard `UsageError`, never a silent unbound action.
 *
 * @param {object} ctx         Command ctx (`ctx.api`, `ctx.jsonMode`)
 * @param {string} itemId
 * @param {object} flags       Parsed command flags (for confirmLocally's --confirm/--yes check)
 * @param {{ verb: "approve"|"reject", promptMessage: string }} opts
 * @returns {Promise<{ confirmed: true, fingerprint: string } | { confirmed: false }>}
 */
export async function resolvePendingFingerprint(ctx, itemId, flags, { verb, promptMessage }) {
  let res;
  try {
    res = await ctx.api("GET", "/api/v1/items/pending", { query: { id: itemId } });
  } catch (err) {
    if (err instanceof ApiError) {
      throw new UsageError(
        `Could not look up item ${itemId}'s reviewed content (API error ${err.status}: ` +
          `${sanitizeText(err.message)}). Refusing to ${verb} without binding to a fingerprint — retry, or pass ` +
          `--fingerprint <hash> explicitly if you already know the exact content hash you're ${verb === "approve" ? "approving" : "rejecting"}.`,
      );
    }
    throw err;
  }
  // Review round 1, security/medium: bind to the item whose id actually
  // matches itemId, never just whatever the response happens to list first.
  // A server that ignores `?id=` (an older/self-hosted deployment predating
  // ASOS-74, or a future regression in its id-mode filtering) would
  // otherwise hand back the unfiltered first page, and this command would
  // show item Y's content, get it confirmed, and bind the decision to item
  // X regardless — the exact "reviewed content" guarantee this lookup
  // exists to provide.
  const match = (res.items ?? []).find((i) => i && i.id === itemId);
  if (!match || typeof match.contentFingerprint !== "string") {
    throw new UsageError(
      `Item ${itemId} is not in the review queue (\`sdm pending\`), so there is no reviewed content to bind ` +
        `this ${verb === "approve" ? "approval" : "rejection"} to. Run \`sdm submit ${itemId}\` first, or pass --fingerprint <hash> explicitly if you ` +
        `already know the exact content hash you're ${verb === "approve" ? "approving" : "rejecting"}.`,
    );
  }

  // Show the exact content + fingerprint being bound BEFORE asking for
  // confirmation — always, so it's visible even with --yes/--confirm (not
  // only when an interactive prompt happens). In --json mode the preview,
  // the y/N prompt and the "not confirmed" note go to STDERR: stdout must
  // stay a single parseable JSON document, but the human must still see
  // exactly what they're acting on before answering y (ASOS-57 review round
  // 3 — suppressing the preview while still prompting let `--json` on a TTY
  // approve content never shown; the same logic applies to reject).
  const say = ctx.jsonMode ? console.error : console.log;
  say(`About to ${verb} item ${itemId}. Content currently in the review queue:\n`);
  say(sanitizeText(match.content));
  say(`\nFingerprint: ${sanitizeText(match.contentFingerprint)}\n`);

  const proceed = await confirmLocally(flags, promptMessage, {
    output: ctx.jsonMode ? process.stderr : process.stdout,
  });
  if (!proceed) return { confirmed: false };
  return { confirmed: true, fingerprint: match.contentFingerprint };
}
