import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";

const CATEGORIES = ["create", "video", "review", "schedule", "channels", "brand", "insights", "automation", "team", "account"];

/**
 * ASOS-873: which features the workspace can use now (GET /api/v1/capabilities), as the MCP reads them on start.
 * ASOS-990.1: and what SDM can do (the same response's `catalog`), each capability with where to find it.
 */
export const capabilities = {
  name: "capabilities",
  summary: "Show what SDM can do, and which features this workspace can use now",
  usage: "sdm capabilities [--category <name>]",
  help: `Usage: sdm capabilities [--category <name>] [--json]

What SDM can do: each capability with a one-line summary, its category and the sdm commands that reach
it, then the client-visible features this workspace can use right now, each with whether it is on and
why (GET /api/v1/capabilities). For example ai_studio_access: AI Studio is on for this workspace and it
is in the beta, so sdm studio works. The server stays the judge of every request; this is a hint.

Options:
  --category <name>   Only capabilities in this category: ${CATEGORIES.join(", ")}
  --json              The whole answer as JSON (catalog, waysOfWorking, features)

See also: sdm whats-new (what changed lately).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["category"] });
    const category = flags.category;
    if (category !== undefined && !CATEGORIES.includes(category)) {
      throw new UsageError(`--category must be one of ${CATEGORIES.join(", ")}.`);
    }
    const res = await ctx.api("GET", "/api/v1/capabilities", { query: { category } });
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    const catalog = Array.isArray(res?.catalog) ? res.catalog : [];
    if (catalog.length) {
      ctx.table(
        catalog.map((c) => ({
          capability: sanitizeText(c?.title ?? c?.id),
          category: sanitizeText(c?.category),
          summary: sanitizeText(c?.summary),
          commands: Array.isArray(c?.cli) ? c.cli.map((x) => `sdm ${sanitizeText(x)}`).join(", ") : "",
        })),
      );
    } else if (category) {
      console.log(`No capability in ${category}.`);
    }
    if (category) return 0;
    console.log("");
    ctx.table(
      Object.entries(res?.features ?? {}).map(([feature, f]) => ({
        feature: sanitizeText(feature),
        enabled: f?.enabled ? "yes" : "no",
        reason: sanitizeText(String(f?.reason ?? "")),
      })),
    );
    return 0;
  },
};
