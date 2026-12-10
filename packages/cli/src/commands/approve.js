import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { resolvePendingFingerprint } from "../lib/pendingLookup.js";

export const approve = {
  name: "approve",
  summary: "Approve an item so it can publish (OWNER/ADMIN)",
  usage: "sdm approve <itemId> [--comment <text>] [--fingerprint <hash>] [--connection <id>] [--confirm|--yes]",
  help: `Usage: sdm approve <itemId> [--comment <text>] [--fingerprint <hash>] [--connection <id>] [--confirm|--yes]

Record an approval on an item (POST /api/v1/items/:id/approve) — OWNER or
ADMIN only (403 otherwise). This is what clears the 409
\`sdm publish\`/\`sdm schedule\` get for an unapproved item. If the item is
currently "pending_approval" (was submitted for review), approving also
moves it back to "draft" (now schedulable).

Content fingerprint: an approval is ALWAYS pinned to the exact content
reviewed — this command never sends an unbound approval. If --fingerprint
is omitted, it looks the item up directly by id (\`GET
/api/v1/items/pending?id=<itemId>\`, ASOS-74/75 — finds the item at any
position in the queue, not just the first page), prints the exact content
and fingerprint found there, and asks you to confirm (y/N on a TTY;
non-interactively, refuse with exit 2 unless --confirm/--yes is also
passed) before sending THAT fingerprint — so you never approve content you
didn't just see. If the item isn't currently pending review (never
submitted, or already decided), the command refuses — run
\`sdm submit <itemId>\` first, or pass --fingerprint <hash> explicitly if
you already know the exact content hash you're approving (e.g. from
\`sdm pending --json\`). A failed lookup (e.g. a network error, or a 5xx) is
reported as an error, never swallowed into an unbound approval.

Self-approval (approving your own submission) is allowed by default; if the
workspace's "require a different approver" setting is on, it's refused (403).

Arguments:
  <itemId>   Item id to approve (from \`sdm pending\` or \`sdm status <packId>\`).

Separate keys (ASOS-365): approving needs an approve-only key. The approve
scope is exclusive with draft and schedule, a key cannot approve an item it
submitted itself (403), and a key that held approve together with draft or
schedule has lost approve (403 insufficient_scope): create a separate key.

Options:
  --comment <text>       Optional note attached to the approval.
  --connection <id>      The connected account this approval allows the post to
                          go to (see \`sdm connections\`). Default: the account
                          the publisher would use now.
  --fingerprint <hash>   Explicit content fingerprint to bind to (skips the
                          by-id lookup and the confirmation prompt below —
                          use this for scripted/agent approvals that already
                          know the exact hash they're approving).
  --confirm, --yes       Skip the interactive y/N prompt when --fingerprint is
                          omitted (required in non-TTY sessions).

See also: sdm pending, sdm reject, sdm history, sdm publish.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["comment", "fingerprint", "connection", "confirm", "yes"] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${approve.usage}`);

    let expectedContentHash;
    if (typeof flags.fingerprint === "string") {
      if (flags.fingerprint.trim().length === 0) {
        throw new UsageError("--fingerprint requires a non-empty value.");
      }
      expectedContentHash = flags.fingerprint;
    } else {
      // No --fingerprint: never approve without binding to content the
      // approver actually saw. Look the item up by id (ASOS-74/75 — finds
      // it at any queue position), show it, and require an explicit local
      // confirmation of THAT exact fingerprint before sending it.
      const result = await resolvePendingFingerprint(ctx, itemId, flags, {
        verb: "approve",
        promptMessage: "Approve exactly this content? [y/N]: ",
      });
      if (!result.confirmed) {
        (ctx.jsonMode ? console.error : console.log)("Not confirmed; nothing approved.");
        return 0;
      }
      expectedContentHash = result.fingerprint;
    }

    const body = { expectedContentHash };
    if (typeof flags.comment === "string") body.comment = flags.comment;
    if (typeof flags.connection === "string" && flags.connection.trim()) body.connectionId = flags.connection;

    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(itemId)}/approve`, { body });
    ctx.print(res);
    if (!ctx.jsonMode) {
      console.log(`\nApproved. Publish with: sdm publish ${itemId}`);
    }
    return 0;
  },
};
