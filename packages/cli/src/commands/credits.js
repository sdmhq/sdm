import { sanitizeText } from "../lib/format.js";
import { parseFlags } from "../lib/flags.js";

const fmtChange = (n) => (n > 0 ? `+${n}` : n < 0 ? String(n) : "");

export const credits = {
  name: "credits",
  summary: "Show the workspace's credit history, or its balance",
  usage: "sdm credits [--limit N] [--cursor C] | sdm credits --balance",
  help: `Usage: sdm credits [--limit N] [--cursor C]
       sdm credits --balance

The workspace's credit history, newest first (GET /api/v1/credits/history):
what used credits (for example a published post, per channel), what was
returned, top-ups, monthly allowances and expiries. In credits only.

"change" is the change to the credits you can spend: a hold sets credits
aside, the charge after it changes nothing more, a release returns them.
Any member of the workspace may read it.

The API key needs the "billing:read" scope. It is opt-in: keys do not get it
by default, so create a key with "billing:read" ticked in Studio > Developers.

--balance shows the credits you can spend now (GET /api/v1/credits/balance): what an
AI Studio run is checked against. It needs "billing:read" or the "studio" scope.
Credits are bought in Studio > Billing, never with a key.

Options:
  --limit N    Entries per page (default 25, max 100).
  --cursor C   The "next" cursor printed under the previous page.
  --balance    The balance instead of the history.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["limit", "cursor", "balance"], boolean: ["balance"] });
    let res;
    try {
      res = flags.balance
        ? await ctx.api("GET", "/api/v1/credits/balance")
        : await ctx.api("GET", "/api/v1/credits/history", { query: { limit: flags.limit, cursor: flags.cursor } });
    } catch (err) {
      // Founder decision 2026-10-07: credit history needs the opt-in "billing:read" key scope.
      if (err?.status === 403 && err?.body?.code === "insufficient_scope") {
        const scope = sanitizeText(String(err.body.requiredScope ?? "billing:read"));
        console.error(
          `API error 403: this API key does not hold the "${scope}" scope. Credit history is opt-in: ` +
            `create a key with "${scope}" ticked in Studio > Developers and log in with it (sdm login).` +
            (flags.balance ? ' A key with the "studio" scope can read the balance too.' : ""),
        );
        return 1;
      }
      throw err;
    }
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    if (flags.balance) {
      console.log(`${res.remaining} credits can be spent now${res.locked ? " (the workspace has no active plan, so none can be spent)" : ""}.`);
      console.log(`Plan allowance left: ${res.allowanceRemaining} of ${res.limit}; bought packs: ${res.addOnBalance}.`);
      return 0;
    }
    ctx.table(
      (res.entries ?? []).map((e) => ({
        date: new Date(e.createdAt).toISOString().slice(0, 16),
        change: fmtChange(e.change),
        entry: e.label,
        legacy: e.legacy ? "yes" : "",
      })),
    );
    if (res.nextCursor) console.log(`More: sdm credits --cursor ${sanitizeText(res.nextCursor)}`);
    return 0;
  },
};
