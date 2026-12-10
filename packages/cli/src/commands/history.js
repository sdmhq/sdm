import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { parseFlags } from "../lib/flags.js";

export const history = {
  name: "history",
  summary: "Show an item's submit/approve/reject history",
  usage: "sdm history <itemId>",
  help: `Usage: sdm history <itemId>

An item's full submit/approve/reject trail, oldest first (GET
/api/v1/items/:id/approval-history) — actor, action, timestamp, and comment
(present for reject, optional for approve, always empty for submit). Any
member of the item's workspace may read this.

Arguments:
  <itemId>   Item id (from \`sdm status <packId>\` or \`sdm pending\`).

See also: sdm pending, sdm approve, sdm reject.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: [] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${history.usage}`);
    const res = await ctx.api("GET", `/api/v1/items/${encodeIdSegment(itemId)}/approval-history`);
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    const rows = res.history ?? [];
    ctx.table(
      rows.map((h) => ({
        action: h.action,
        actorId: h.actorId,
        comment: h.comment ?? "",
        createdAt: new Date(h.createdAt).toISOString(),
      })),
    );
    return 0;
  },
};
