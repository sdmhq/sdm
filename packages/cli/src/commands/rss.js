import { group, positionals, textFlag } from "../lib/group.js";
import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { sanitizeText } from "../lib/format.js";
import { confirmAction, sayFor } from "../lib/spend.js";

const AUTO = ["off", "create", "autopilot"];
const when = (ms) => (typeof ms === "number" ? new Date(ms).toISOString() : "");
const rows = (list) => list.map((w) => ({
  id: w.id, label: w.label, feed: w.feedUrl, auto: w.autoCreate, active: w.active ? "yes" : "no", last_checked: when(w.lastCheckedAt),
}));

/** `sdm rss`: listRssWatches, createRssWatch and deleteRssWatch (ASOS-873). */
export const rss = group({
  name: "rss",
  summary: "Watch RSS feeds for new items",
  intro: `RSS watches check a feed for new items. With --auto create or autopilot, each new item becomes a
content pack of DRAFTS (AI generation, charged in credits). Nothing publishes without an approval.`,
  subcommands: [
    {
      name: "list",
      usage: "sdm rss list",
      summary: "Your feed watches",
      help: "Lists the RSS feeds being watched (GET /api/v1/rss-watches).",
      async run(flags, ctx) {
        const res = await ctx.api("GET", "/api/v1/rss-watches");
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows(res?.watches ?? []));
      },
    },
    {
      name: "create",
      usage: "sdm rss create <feed-url> [--label <text>] [--auto off|create|autopilot]",
      summary: "Watch a feed",
      allowed: ["label", "auto"],
      help: `Watches an RSS feed for new items (POST /api/v1/rss-watches).

Options:
  --label <text>                 A name for the watch.
  --auto off|create|autopilot    What a new feed item does (default off: only recorded). create and
                                  autopilot both make a content pack of drafts (charged in credits).
                                  If the account's Autopilot setting is "auto", those drafts are also
                                  scheduled as proposals; each still needs an approval to publish.`,
      async run(flags, ctx) {
        const [feedUrl] = positionals(flags, ["feed-url"], this.usage);
        const label = textFlag(flags, "label");
        const auto = textFlag(flags, "auto");
        if (auto !== undefined && !AUTO.includes(auto)) throw new UsageError(`--auto must be one of ${AUTO.join(", ")}.`);
        const body = { feedUrl, ...(label ? { label } : {}), ...(auto ? { autoCreate: auto } : {}) };
        const res = await ctx.api("POST", "/api/v1/rss-watches", { body });
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows([res]));
      },
    },
    {
      name: "delete",
      usage: "sdm rss delete <watchId> [--yes]",
      summary: "Stop watching a feed (asks first)",
      boolean: ["yes", "confirm"],
      help: "Stops watching a feed (DELETE /api/v1/rss-watches/:id). Asks y/N first; without a terminal pass --yes.",
      async run(flags, ctx) {
        const [id] = positionals(flags, ["watchId"], this.usage);
        if (!(await confirmAction(ctx, flags, `Stop watching feed ${id}? [y/N]: `))) {
          sayFor(ctx)("Not confirmed; nothing deleted.");
          return 0;
        }
        const res = await ctx.api("DELETE", `/api/v1/rss-watches/${encodeIdSegment(id)}`);
        if (ctx.jsonMode) return ctx.print(res);
        console.log(`Deleted feed watch ${sanitizeText(id)}.`);
      },
    },
  ],
});
