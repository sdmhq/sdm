import { sanitizeText } from "../lib/format.js";
import { parseFlags } from "../lib/flags.js";

export const insights = {
  name: "insights",
  summary: "Performance summary, goal progress, and assistant memories",
  usage: "sdm insights",
  help: `Usage: sdm insights

Get a snapshot of recent performance (GET /api/v1/insights): the last
published items' performance summary, progress toward any active goals
(see the Studio to create goals), and the assistant's recent memories.`,
  async run(args, ctx) {
    parseFlags(args, { allowed: [] });
    const res = await ctx.api("GET", "/api/v1/insights");
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    console.log(`Insights as of ${sanitizeText(res.generatedAt)}`);
    console.log("");
    console.log("Performance (recent published items):");
    console.log(JSON.stringify(res.performance ?? {}, null, 2));
    console.log("");
    console.log(`Goals (${res.goals?.length ?? 0}):`);
    ctx.table(
      (res.goals ?? []).map((g) => ({
        name: g.goal?.name ?? g.name,
        metric: g.goal?.metric ?? g.metric,
        current: g.current ?? "",
        target: g.target ?? g.goal?.targetValue ?? "",
        pct: g.pct !== undefined ? `${g.pct}%` : "",
      })),
    );
    console.log("");
    console.log(`Assistant memories: ${res.memories?.length ?? 0}`);
    return 0;
  },
};
