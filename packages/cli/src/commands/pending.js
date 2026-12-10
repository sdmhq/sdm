import { sanitizeText } from "../lib/format.js";
import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";

export const pending = {
  name: "pending",
  summary: "List items awaiting review (the approval queue)",
  usage: "sdm pending [--limit <n>] [--cursor <cursor>] [--all]",
  help: `Usage: sdm pending [--limit <n>] [--cursor <cursor>] [--all]

List "pending_approval" items in the resolved workspace, oldest submission
first (GET /api/v1/items/pending) — OWNER/ADMIN only (403 for
EDITOR/VIEWER, same as \`sdm approve\`/\`sdm reject\`).

ASOS-74/75: the queue is keyset-paginated. By default this shows one page
(server default up to 200 items, oldest first) plus the overall total
("showing N of TOTAL"). Pass --limit (1-200) to change the page size,
--cursor (an opaque value from a previous --json response's nextCursor) to
fetch a specific page, or --all to follow every page and print the complete
queue in one call (ignoring the 200-item single-page cap). --json output
always includes nextCursor (null once every page has been followed) and
total.

Each item includes its content and a contentFingerprint (in --json output
and, truncated, in the table below); \`sdm approve\`/\`sdm reject\` use the
fingerprint to bind a decision to the exact content listed here — read the
content column (or re-run with --json for the full text) before deciding.

Options:
  --limit <n>        Page size (1-200; server default 200).
  --cursor <cursor>  Opaque cursor from a previous --json response's nextCursor.
  --all              Follow every page instead of showing just one.

See also: sdm approve, sdm reject, sdm history.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["limit", "cursor", "all"], boolean: ["all"] });

    // Review round 1, ux/medium: `--cursor` with no following value (or
    // followed by another `--flag`) parses as the boolean `true` (flags.js's
    // value-if-present-else-true rule), same as any other missing-value
    // flag. Silently treating that as "no cursor" would re-fetch page 1 and
    // report it as a normal, successful page — exactly the paging-went-wrong
    // case a scripted/agent caller (building `--cursor "$cursor"` from a
    // previous response) most needs a hard signal for. Match --fingerprint's
    // own missing/empty-value handling elsewhere in this package.
    if (flags.cursor !== undefined && typeof flags.cursor !== "string") {
      throw new UsageError(
        "--cursor requires a value (an opaque cursor string from a previous --json response's nextCursor).",
      );
    }

    let items = [];
    let cursor = flags.cursor;
    let total = 0;
    let nextCursor = null;
    let first = true;
    // Review round 1, security/medium (minor items list): guard --all
    // against a server that returns a nextCursor which never advances (a
    // repeat, or a short cycle) — without this, a paging bug on the server
    // turns `--all` into an infinite loop that never returns.
    const seenCursors = new Set();
    while (first || (flags.all && nextCursor)) {
      first = false;
      const res = await ctx.api("GET", "/api/v1/items/pending", { query: { limit: flags.limit, cursor } });
      items = items.concat(res.items ?? []);
      total = res.total ?? items.length;
      nextCursor = res.nextCursor ?? null;
      if (flags.all && nextCursor !== null) {
        if (seenCursors.has(nextCursor)) {
          // Review round 2, security (minor items list): `total` (and
          // `items.length`, defensively) come straight from the server
          // response — UsageError's .message is printed verbatim by
          // cli.js's catch block (unlike ApiError/generic Error, which go
          // through sanitizeText() there), so an unsanitized server value
          // could smuggle terminal control/escape sequences into this
          // message. Sanitize both before interpolating, same as the
          // non-error "showing N of TOTAL" line below.
          throw new UsageError(
            `sdm pending --all: the server returned a cursor it had already returned on an earlier page ` +
              `(possible server-side paging bug) — refusing to loop forever. Fetched ${sanitizeText(items.length)} of ` +
              `${sanitizeText(total)} items before stopping; retry without --all and page manually with --cursor, or report ` +
              `this to whoever operates the server at --url.`,
          );
        }
        seenCursors.add(nextCursor);
      }
      cursor = nextCursor ?? undefined;
    }

    if (ctx.jsonMode) {
      ctx.print({ items, nextCursor, total });
      return 0;
    }
    console.log(`Pending review: showing ${sanitizeText(items.length)} of ${sanitizeText(total)}`);
    ctx.table(
      items.map((i) => ({
        id: i.id,
        projectId: i.projectId,
        platform: i.platform,
        kind: i.kind,
        content: sanitizeText(i.content ?? "").replace(/\s+/g, " ").slice(0, 60),
        fingerprint: typeof i.contentFingerprint === "string" ? i.contentFingerprint.slice(0, 12) : "",
        submittedBy: i.submittedBy ?? "",
        submittedAt: i.submittedAt ? new Date(i.submittedAt).toISOString().slice(0, 16) : "",
      })),
    );
    return 0;
  },
};
