import { group, positionals } from "../lib/group.js";
import { encodeIdSegment } from "../lib/ids.js";

const rows = (list) => list.map((w) => ({ id: w.id, name: w.name, role: w.role }));

/** `sdm workspaces`: listWorkspaces, createWorkspace and renameWorkspace (ASOS-873). */
export const workspaces = group({
  name: "workspaces",
  summary: "List, create and rename workspaces",
  intro: `The workspaces your API key's owner belongs to, with their role in each. Act in one with
--workspace <id> (or SDM_WORKSPACE_ID) on any command.`,
  subcommands: [
    {
      name: "list",
      usage: "sdm workspaces list",
      summary: "Every workspace you belong to, with your role",
      help: "Lists every workspace the key's owner belongs to, with their role (GET /api/v1/workspaces).",
      async run(flags, ctx) {
        const res = await ctx.api("GET", "/api/v1/workspaces");
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows(res?.workspaces ?? []));
      },
    },
    {
      name: "create",
      usage: "sdm workspaces create <name>",
      summary: "Create a workspace (you become its owner)",
      help: `Creates a workspace, for example one per client; the key's owner becomes OWNER
(POST /api/v1/workspaces). Your plan limits how many workspaces you own: past it the server
answers 402 ENTITLEMENT_EXCEEDED.`,
      async run(flags, ctx) {
        const [name] = positionals(flags, ["name"], this.usage);
        const res = await ctx.api("POST", "/api/v1/workspaces", { body: { name } });
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows([res]));
        console.log(`Act in it with: --workspace ${res.id}`);
      },
    },
    {
      name: "rename",
      usage: "sdm workspaces rename <workspaceId> <name>",
      summary: "Rename a workspace (owner or admin)",
      help: "Renames a workspace (PATCH /api/v1/workspaces/:id). Only its OWNER or an ADMIN may (403 otherwise).",
      async run(flags, ctx) {
        const [id, name] = positionals(flags, ["workspaceId", "name"], this.usage);
        const res = await ctx.api("PATCH", `/api/v1/workspaces/${encodeIdSegment(id)}`, { body: { name } });
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows([res]));
      },
    },
  ],
});
