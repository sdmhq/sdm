import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { parseFlags } from "../lib/flags.js";

export const metrics = {
  name: "metrics",
  summary: "Get post-publish performance metrics for an item",
  usage: "sdm metrics <itemId>",
  help: `Usage: sdm metrics <itemId>

Get post-publish metrics for an item: platform support descriptor, latest
snapshot, and up to 30 historical snapshots (oldest first).

Arguments:
  <itemId>   Item id (must already be published on a platform with metrics support).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: [] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${metrics.usage}`);
    const res = await ctx.api("GET", `/api/v1/items/${encodeIdSegment(itemId)}/metrics`);
    ctx.print(res);
    return 0;
  },
};
