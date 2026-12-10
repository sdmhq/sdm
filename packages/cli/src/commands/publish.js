import { parseFlags } from "../lib/flags.js";
import { publishItem } from "../lib/publish.js";
import { confirmLocally } from "../lib/confirm.js";
import { UsageError } from "../lib/http.js";

export const publish = {
  name: "publish",
  summary: "Confirm locally, then publish an item immediately",
  usage: "sdm publish <itemId> [--connection <id>] [--confirm|--yes]",
  help: `Usage: sdm publish <itemId> [--connection <id>] [--confirm|--yes]

Publish an item immediately (POST /api/v1/items/:id/publish).

This command requires a LOCAL confirmation before it calls the API: on a
TTY it asks an interactive y/N question; without a TTY (CI, scripts) it
refuses unless you pass --confirm or --yes. That confirmation is NOT
recorded server-side as an approval, and doesn't replace one: the server
separately enforces that an OWNER/ADMIN has approved this item's current
content first, and refuses with a 409 if not. Approve it first with
\`sdm approve <itemId>\` (POST /api/v1/items/:id/approve, ASOS-23.2), or in
Studio. This local confirmation only stops this CLI from calling the API
without someone (or something with an explicit, auditable flag) saying so.

Read the item's content first with \`sdm status <packId>\`.

Arguments:
  <itemId>   Item id to publish (from \`sdm status <packId>\`).

Options:
  --connection <id>   Destination connection id (see \`sdm connections\`).
  --confirm, --yes    Skip the interactive prompt (required in non-TTY sessions).

To publish at a future time instead, use \`sdm schedule\`.
To record the required approval first, use \`sdm approve <itemId>\` — a real
command now, not an alias of this one; expect a 409 here without it.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["connection", "confirm", "yes"] });
    const itemId = flags._[0];
    if (!itemId) throw new UsageError(`Usage: ${publish.usage}`);

    const proceed = await confirmLocally(flags, `Publish item ${itemId} now? [y/N]: `);
    if (!proceed) {
      console.log("Not confirmed; nothing published.");
      return 0;
    }

    const res = await publishItem(ctx, itemId, { connectionId: flags.connection });
    ctx.print(res);
    return 0;
  },
};
