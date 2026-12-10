import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { encodeIdSegment } from "../lib/ids.js";
import { parseFlags } from "../lib/flags.js";

export const score = {
  name: "score",
  summary: "Enqueue or check an item's AI quality score",
  usage: "sdm score <itemId> [--check]",
  help: `Usage: sdm score <itemId> [--check]

Without --check: enqueue an AI quality score for an item (async; POST
/api/v1/items/:id/score). With --check: fetch the latest score (GET
/api/v1/items/:id/score), or null if it hasn't finished yet.

Arguments:
  <itemId>   Item id to score.

Options:
  --check   Fetch the latest score instead of enqueueing a new one.`,
  async run(args, ctx) {
    // ASOS-60 review round 1 (ux, medium): `--check` is a pure switch and
    // must never consume the following positional as its value — without
    // `boolean: ["check"]`, `sdm score --check <itemId>` (flag before the
    // positional, previously supported by the ad hoc pre-ASOS-60 parser)
    // parsed to `{ check: "<itemId>", _: [] }`, losing itemId entirely.
    const flags = parseFlags(args, { allowed: ["check"], boolean: ["check"] });
    const itemId = flags._[0];
    const check = !!flags.check;
    if (!itemId) throw new UsageError(`Usage: ${score.usage}`);

    if (check) {
      const res = await ctx.api("GET", `/api/v1/items/${encodeIdSegment(itemId)}/score`);
      ctx.print(res);
      return 0;
    }

    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(itemId)}/score`);
    ctx.print(res);
    if (!ctx.jsonMode) {
      console.log(
        `Score enqueued (job ${sanitizeText(res.jobId)}). Check later with: sdm score ${itemId} --check`,
      );
    }
    return 0;
  },
};
