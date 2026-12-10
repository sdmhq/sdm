import { parseFlags } from "../lib/flags.js";
import { publishItem } from "../lib/publish.js";
import { confirmLocally } from "../lib/confirm.js";
import { UsageError } from "../lib/http.js";

export const schedule = {
  name: "schedule",
  summary: "Confirm locally, then schedule a draft item for a future time",
  usage: "sdm schedule <itemId> --at <ISO> [--connection <id>] [--confirm|--yes]",
  help: `Usage: sdm schedule <itemId> --at <ISO> [--connection <id>] [--confirm|--yes]

Schedule a draft item to publish automatically at a future time (POST
/api/v1/items/:id/publish with a future scheduledAt).

This command requires the same LOCAL confirmation as \`sdm publish\`: on a
TTY it asks an interactive y/N question; without a TTY (CI, scripts) it
refuses unless you pass --confirm or --yes. That confirmation is NOT
recorded server-side as an approval, and doesn't replace one: the server
separately enforces that an OWNER/ADMIN has approved this item's current
content first, and refuses with a 409 if not. Approve it first with
\`sdm approve <itemId>\` (POST /api/v1/items/:id/approve, ASOS-23.2), or in
Studio. This local confirmation only stops this CLI from calling the API
without someone (or something with an explicit, auditable flag) saying so.

Arguments:
  <itemId>   Item id to schedule (from \`sdm status <packId>\`).

Options:
  --at <ISO>          Required. Future ISO 8601 datetime, e.g. 2026-12-01T09:00:00Z.
  --connection <id>   Destination connection id (see \`sdm connections\`).
  --confirm, --yes    Skip the interactive prompt (required in non-TTY sessions).

To publish immediately instead, use \`sdm publish\`.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["at", "connection", "confirm", "yes"] });
    const itemId = flags._[0];
    if (!itemId || !flags.at || flags.at === true) {
      throw new UsageError(`Usage: ${schedule.usage}`);
    }

    const when = new Date(flags.at);
    if (Number.isNaN(when.getTime())) {
      throw new UsageError(`Invalid --at value: ${flags.at} (expected ISO 8601, e.g. 2026-12-01T09:00:00Z)`);
    }
    if (when.getTime() <= Date.now()) {
      throw new UsageError("--at must be in the future.");
    }

    const proceed = await confirmLocally(flags, `Schedule item ${itemId} for ${when.toISOString()}? [y/N]: `);
    if (!proceed) {
      console.log("Not confirmed; nothing scheduled.");
      return 0;
    }

    const res = await publishItem(ctx, itemId, { connectionId: flags.connection, scheduledAt: when.getTime() });
    ctx.print(res);
    return 0;
  },
};
