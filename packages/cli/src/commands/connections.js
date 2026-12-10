import { parseFlags } from "../lib/flags.js";

export const connections = {
  name: "connections",
  summary: "List publish destinations",
  usage: "sdm connections",
  help: `Usage: sdm connections

List your configured publish destinations (id, platform, label, status).
Use a connection id as a \`sdm draft --type manual --channels <id>\`
target, or with \`sdm schedule\`/\`sdm publish\` via --connection <id>.`,
  async run(args, ctx) {
    parseFlags(args, { allowed: [] });
    const res = await ctx.api("GET", "/api/v1/connections");
    ctx.table(res.connections.map((c) => ({ id: c.id, platform: c.platform, label: c.label, status: c.status })));
    return 0;
  },
};
