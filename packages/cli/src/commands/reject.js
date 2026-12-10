import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { resolvePendingFingerprint } from "../lib/pendingLookup.js";

export const reject = {
  name: "reject",
  summary: "Reject a pending item back to draft (OWNER/ADMIN, comment required)",
  usage: "sdm reject <itemId> --comment <text> [--fingerprint <hash>] [--confirm|--yes]",
  help: `Usage: sdm reject <itemId> --comment <text> [--fingerprint <hash>] [--confirm|--yes]

Reject a "pending_approval" item back to "draft" (POST
/api/v1/items/:id/reject) — OWNER or ADMIN only (403 otherwise). --comment
is REQUIRED and is shown to whoever submitted the item (see
\`sdm history <itemId>\`) and in a notification. Only a "pending_approval"
item can be rejected — 409 for anything else, or (ASOS-74/75) if the
content-fingerprint binding below no longer matches.

Content fingerprint: like \`sdm approve\`, a reject is ALWAYS pinned to the
exact content reviewed — this command never sends an unbound reject. If
--fingerprint is omitted, it looks the item up directly by id (\`GET
/api/v1/items/pending?id=<itemId>\`, ASOS-74/75 — finds the item at any
position in the queue), prints the exact content and fingerprint found
there, and asks you to confirm (y/N on a TTY; non-interactively, refuse
with exit 2 unless --confirm/--yes is also passed) before sending THAT
fingerprint (as expectedContentHash) — so you never reject content you
didn't just see. If the item isn't currently pending review, the command
refuses. A failed lookup (e.g. a network error, or a 5xx) is reported as an
error, never swallowed into an unbound reject.

Arguments:
  <itemId>   Item id to reject (from \`sdm pending\`).

Options:
  --comment <text>       Required. Shown to whoever submitted the item.
  --fingerprint <hash>   Explicit content fingerprint to bind to (skips the
                          by-id lookup and the confirmation prompt below —
                          use this for scripted/agent rejects that already
                          know the exact hash they're rejecting).
  --confirm, --yes       Skip the interactive y/N prompt when --fingerprint is
                          omitted (required in non-TTY sessions).

See also: sdm pending, sdm approve, sdm history.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["comment", "fingerprint", "confirm", "yes"] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${reject.usage}`);
    if (typeof flags.comment !== "string" || flags.comment.trim().length === 0) {
      throw new UsageError("--comment <text> is required to reject an item.");
    }

    let expectedContentHash;
    if (typeof flags.fingerprint === "string") {
      if (flags.fingerprint.trim().length === 0) {
        throw new UsageError("--fingerprint requires a non-empty value.");
      }
      expectedContentHash = flags.fingerprint;
    } else {
      // No --fingerprint: never reject without binding to content the
      // reviewer actually saw. Look the item up by id (ASOS-74/75 — finds
      // it at any queue position), show it, and require an explicit local
      // confirmation of THAT exact fingerprint before sending it.
      const result = await resolvePendingFingerprint(ctx, itemId, flags, {
        verb: "reject",
        promptMessage: "Reject exactly this content? [y/N]: ",
      });
      if (!result.confirmed) {
        (ctx.jsonMode ? console.error : console.log)("Not confirmed; nothing rejected.");
        return 0;
      }
      expectedContentHash = result.fingerprint;
    }

    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(itemId)}/reject`, {
      body: { comment: flags.comment, expectedContentHash },
    });
    ctx.print(res);
    return 0;
  },
};
