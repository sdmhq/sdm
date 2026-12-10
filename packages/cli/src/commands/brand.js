import { parseFlags } from "../lib/flags.js";

export const brand = {
  name: "brand",
  summary: "List brand voices",
  usage: "sdm brand",
  help: `Usage: sdm brand

List your brand voices (GET /api/v1/voices). Pass a voice id as
\`sdm draft ... --voice <id>\` to generate a draft in that voice.`,
  async run(args, ctx) {
    parseFlags(args, { allowed: [] });
    const res = await ctx.api("GET", "/api/v1/voices");
    ctx.table(res.voices.map((v) => ({ id: v.id, name: v.name, default: v.isDefault ? "yes" : "" })));
    return 0;
  },
};
