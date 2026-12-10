import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";

/**
 * ASOS-990.1: SDM's product news (GET /api/v1/news). Shows what this person hasn't seen, then records the newest one
 * shown as seen (POST /api/v1/news/seen), the same record Studio, the API and the MCP `whats_new` tool use.
 */
export const whatsNew = {
  name: "whats-new",
  summary: "Show what's new in SDM since you last looked",
  usage: "sdm whats-new [--all] [--limit <n>]",
  help: `Usage: sdm whats-new [--all] [--limit <n>] [--json]

SDM's product news you haven't seen yet, newest first (GET /api/v1/news). What it shows is then marked
as seen for you, in Studio, the API and Claude or ChatGPT too, so the next run says "Nothing new".

Options:
  --all         Every entry, not only the unseen ones (each marked "new" if you hadn't seen it)
  --limit <n>   At most n entries (1 to 100, default 20)
  --json        The entries as JSON

After other commands, sdm prints one line on stderr, at most once a day, when there is news you haven't
seen. Set SDM_NO_NEWS=1 to turn that off; it never shows with --json or when output is not a terminal.

See also: sdm capabilities (everything SDM can do).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["all", "limit"], boolean: ["all"] });
    let limit;
    if (flags.limit !== undefined) {
      limit = Number(flags.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError("--limit must be a whole number from 1 to 100.");
    }
    const all = flags.all === true;
    const page = await ctx.api("GET", "/api/v1/news", { query: { unseen: all ? undefined : "true", limit } });
    const entries = Array.isArray(page?.entries) ? page.entries : [];
    const newest = entries.find((e) => !e?.seen);
    if (newest) await ctx.api("POST", "/api/v1/news/seen", { body: { id: newest.id } });
    if (ctx.jsonMode) {
      ctx.print({ entries, unseenCount: page?.unseenCount ?? 0 });
      return 0;
    }
    if (!entries.length) {
      console.log(all ? "No news yet." : "Nothing new since you last looked. (sdm whats-new --all lists everything.)");
      return 0;
    }
    for (const e of entries) {
      const tag = all && !e.seen ? " [new]" : "";
      console.log(`${sanitizeText(e.date)}  ${sanitizeText(e.title)}${tag}`);
      console.log(`  ${sanitizeText(e.body)}`);
      console.log("");
    }
    return 0;
  },
};
