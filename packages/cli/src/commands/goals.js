import { group, positionals, textFlag } from "../lib/group.js";
import { UsageError } from "../lib/http.js";

export const GOAL_METRICS = ["views", "likes", "reposts", "replies", "engagement", "engagement_rate", "posts_published"];
const PERIODS = ["week", "month"];
const rows = (list) => list.map((g) => ({
  id: g.id, name: g.name, metric: g.metric, platform: g.platform ?? "all", target: g.targetValue, period: g.period,
  progress: g.progress ? `${g.progress.current}/${g.progress.target} (${g.progress.pct}%)` : "",
}));

/** `sdm goals`: listGoals and createGoal (ASOS-873). */
export const goals = group({
  name: "goals",
  summary: "List and set performance goals",
  intro: `Performance goals (e.g. 10,000 views on X this week) with their progress. The assistant and
sdm insights measure against them.`,
  subcommands: [
    {
      name: "list",
      usage: "sdm goals list",
      summary: "Your goals and their progress",
      help: "Lists the goals with their progress this period (GET /api/v1/goals).",
      async run(flags, ctx) {
        const res = await ctx.api("GET", "/api/v1/goals");
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows(res?.goals ?? []));
      },
    },
    {
      name: "create",
      usage: "sdm goals create <name> --metric <metric> --target <N> --period week|month [--platform <code>]",
      summary: "Set a goal",
      allowed: ["metric", "target", "period", "platform"],
      help: `Sets a performance goal (POST /api/v1/goals).

Options:
  --metric <metric>    ${GOAL_METRICS.join(", ")}.
  --target <N>         The whole number to reach in each period.
  --period week|month
  --platform <code>    One network, e.g. x or linkedin (default: all).`,
      async run(flags, ctx) {
        const [name] = positionals(flags, ["name"], this.usage);
        const metric = textFlag(flags, "metric");
        const period = textFlag(flags, "period");
        const platform = textFlag(flags, "platform");
        const target = Number(textFlag(flags, "target"));
        if (!GOAL_METRICS.includes(metric)) throw new UsageError(`--metric must be one of ${GOAL_METRICS.join(", ")}.`);
        if (!PERIODS.includes(period)) throw new UsageError("--period must be week or month.");
        if (!Number.isSafeInteger(target) || target < 1) throw new UsageError("--target must be a whole number, 1 or more.");
        const body = { name, metric, targetValue: target, period, ...(platform ? { platform } : {}) };
        const res = await ctx.api("POST", "/api/v1/goals", { body });
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows([res]));
      },
    },
  ],
});
