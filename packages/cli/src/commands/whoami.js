import { maskKey } from "../lib/config.js";
import { UsageError } from "../lib/http.js";
import { parseFlags } from "../lib/flags.js";

export const whoami = {
  name: "whoami",
  summary: "Show current auth info",
  usage: "sdm whoami",
  help: `Usage: sdm whoami

Show the API URL, masked API key, and where the key came from
(flag | env | config | none), then confirm it works by counting your packs.`,
  async run(args, ctx) {
    parseFlags(args, { allowed: [] });
    if (!ctx.auth.apiKey) {
      throw new UsageError("Not logged in. Run: sdm login (or pass --api-key / set SDM_API_KEY)");
    }
    const res = await ctx.api("GET", "/api/v1/packs", { query: { limit: 1 } });
    ctx.print({
      apiUrl: ctx.auth.baseUrl,
      keySource: ctx.auth.source,
      keyPrefix: maskKey(ctx.auth.apiKey),
      totalPacks: res.total,
    });
    return 0;
  },
};
