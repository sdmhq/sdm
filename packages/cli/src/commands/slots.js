import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { textFlag } from "../lib/group.js";

/** `sdm slots`: listSlots (ASOS-873). */
export const slots = {
  name: "slots",
  summary: "Suggested publish times from your posting cadence",
  usage: "sdm slots [--count <N>]",
  help: `Usage: sdm slots [--count <N>]

The next suggested publish times, from your autopilot cadence (GET /api/v1/slots). Pass one to
sdm schedule <itemId> --at <ISO>.

Options:
  --count <N>   How many, 1 to 20 (default 5).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["count"] });
    const raw = textFlag(flags, "count");
    const count = raw === undefined ? undefined : Number(raw);
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 20)) {
      throw new UsageError("--count must be a whole number from 1 to 20.");
    }
    const res = await ctx.api("GET", "/api/v1/slots", { query: { count } });
    if (ctx.jsonMode) return ctx.print(res) ?? 0;
    ctx.table((res?.slots ?? []).map((s) => ({ at: s.iso, label: s.label })));
    return 0;
  },
};
