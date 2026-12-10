import { sanitizeText } from "../lib/format.js";
import { parseFlags } from "../lib/flags.js";

export const list = {
  name: "list",
  summary: "List packs",
  usage: "sdm list [--limit N]",
  help: `Usage: sdm list [--limit N]

List your content packs, newest first.

Options:
  --limit N   Max packs to return (default 20, max 100).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["limit"] });
    const res = await ctx.api("GET", "/api/v1/packs", { query: { limit: flags.limit } });
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    console.log(`Total: ${sanitizeText(res.total)}`);
    ctx.table(
      res.packs.map((p) => ({
        id: p.id,
        status: p.status,
        items: p.itemCount,
        title: p.title.slice(0, 40),
        created: new Date(p.createdAt).toISOString().slice(0, 16),
      })),
    );
    return 0;
  },
};
