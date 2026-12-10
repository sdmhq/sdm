import { parseFlags } from "../lib/flags.js";
import { positionals, textFlag } from "../lib/group.js";
import { encodeIdSegment } from "../lib/ids.js";
import { sanitizeText } from "../lib/format.js";
import { confirmAction, sayFor } from "../lib/spend.js";

/** `sdm delete`, `sdm duplicate` and `sdm regenerate`: deleteItem, duplicateItem and regenerateItem (ASOS-873). */

export const deleteItem = {
  name: "delete",
  summary: "Delete an item that was never published (asks first)",
  usage: "sdm delete <itemId> [--yes]",
  help: `Usage: sdm delete <itemId> [--yes]

Permanently deletes an item that was never published (DELETE /api/v1/items/:id): a draft, one pending
review, a scheduled one (its scheduled publish is cancelled) or a failed one. A published item, one being
published or one with publish attempts on record is refused (409); copy it with sdm duplicate instead.
An EDITOR may delete only items they wrote; a VIEWER none.

Asks y/N first; without a terminal pass --yes.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["yes", "confirm"], boolean: ["yes", "confirm"] });
    const [id] = positionals(flags, ["itemId"], deleteItem.usage);
    if (!(await confirmAction(ctx, flags, `Delete item ${id} for good? [y/N]: `))) {
      sayFor(ctx)("Not confirmed; nothing deleted.");
      return 0;
    }
    const res = await ctx.api("DELETE", `/api/v1/items/${encodeIdSegment(id)}`);
    if (ctx.jsonMode) return ctx.print(res) ?? 0;
    const cancelled = res?.cancelledJobs ? ` (${res.cancelledJobs} queued job${res.cancelledJobs === 1 ? "" : "s"} cancelled)` : "";
    console.log(`Deleted item ${sanitizeText(id)}${cancelled}.`);
    return 0;
  },
};

export const duplicate = {
  name: "duplicate",
  summary: "Copy an item into a new draft",
  usage: "sdm duplicate <itemId>",
  help: `Usage: sdm duplicate <itemId>

Copies an item's text, media and design into a NEW draft in the same pack (POST /api/v1/items/:id/duplicate).
Works from any status, including published. The copy is not approved: it needs its own approval to publish.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: [] });
    const [id] = positionals(flags, ["itemId"], duplicate.usage);
    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(id)}/duplicate`);
    if (ctx.jsonMode) return ctx.print(res) ?? 0;
    console.log(`New draft ${sanitizeText(res?.id)} (${sanitizeText(res?.platform)} ${sanitizeText(res?.kind)}), copied from ${sanitizeText(id)}.`);
    return 0;
  },
};

export const regenerate = {
  name: "regenerate",
  summary: "Rewrite a draft with AI (asks first)",
  usage: "sdm regenerate <itemId> [--instruction <text>] [--yes]",
  help: `Usage: sdm regenerate <itemId> [--instruction <text>] [--yes]

Rewrites a draft item with AI, optionally guided (POST /api/v1/items/:id/regenerate). The new text REPLACES the
draft's text, and the rewrite is charged in credits. Only a draft can be rewritten. It runs in the background:
see the result with sdm status <packId>.

Options:
  --instruction <text>   e.g. "shorter, and end with a question".
  --yes                  Skip the y/N prompt (required without a terminal).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["instruction", "yes", "confirm"], boolean: ["yes", "confirm"] });
    const [id] = positionals(flags, ["itemId"], regenerate.usage);
    const instruction = textFlag(flags, "instruction");
    if (!(await confirmAction(ctx, flags, `Replace the text of draft ${id} with a rewrite (charged in credits)? [y/N]: `))) {
      sayFor(ctx)("Not confirmed; nothing changed or charged.");
      return 0;
    }
    const res = await ctx.api("POST", `/api/v1/items/${encodeIdSegment(id)}/regenerate`, { body: instruction ? { instruction } : {} });
    if (ctx.jsonMode) return ctx.print(res) ?? 0;
    console.log(`Rewriting draft ${sanitizeText(id)} (job ${sanitizeText(res?.jobId)}). See it with sdm status <packId>.`);
    return 0;
  },
};
