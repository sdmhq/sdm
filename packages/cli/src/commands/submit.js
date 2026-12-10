import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { encodeIdSegment } from "../lib/ids.js";
import { parseFlags } from "../lib/flags.js";

export const submit = {
  name: "submit",
  summary: "Submit a draft item for review",
  usage: "sdm submit <itemId>",
  help: `Usage: sdm submit <itemId>

Move a "draft" item to "pending_approval" (POST /api/v1/items/:id/submit) so
it shows up in \`sdm pending\` for an OWNER/ADMIN to approve or reject.

OWNER, ADMIN or EDITOR may submit; VIEWER is refused (403). Only a "draft"
item can be submitted — 409 for anything else (already pending, scheduled,
published, ...).

Arguments:
  <itemId>   Item id to submit (from \`sdm status <packId>\`).

See also: sdm pending, sdm approve, sdm reject, sdm history.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: [] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${submit.usage}`);
    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(itemId)}/submit`);
    ctx.print(res);
    if (!ctx.jsonMode) {
      console.log(`\nStatus: ${sanitizeText(res.status)}. Awaiting review. See: sdm pending`);
    }
    return 0;
  },
};
