import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { encodeIdSegment } from "../lib/ids.js";
import { parseFlags } from "../lib/flags.js";
import { parseSSE } from "../lib/sse.js";
import { IDLE_MS, idleChunks } from "../lib/studio.js";

const t = sanitizeText;

/**
 * ASOS-873: `--follow` reads the pack's event stream (GET /api/v1/packs/:id/events, packEvents): a `status` event
 * every 2 s until the pack is ready or failed, then `done`. A status line is printed when it changes. The stream ends
 * by itself after 15 minutes (`done` with status "timeout"); the pack is shown as it is then.
 */
async function follow(ctx, id, { idleMs = IDLE_MS } = {}) {
  const say = ctx.jsonMode ? console.error : console.log;
  const res = await ctx.stream("GET", `/api/v1/packs/${encodeIdSegment(id)}/events`);
  const stalled = `the event stream of pack ${id} sent nothing for ${idleMs / 1000} s; check it with sdm status ${id}`;
  let last = "";
  for await (const { event, data } of parseSSE(res.body ? idleChunks(res.body, idleMs, stalled) : [])) {
    if (event === "error") throw new Error(`pack ${id}: ${t(data?.error ?? "the event stream failed")}`);
    if (event === "status") {
      const line = `${t(data?.status)}${data?.statusDetail ? ` (${t(data.statusDetail)})` : ""}, ${Number(data?.itemCount) || 0} items`;
      if (line !== last) say(`Pack ${t(id)}: ${line}`);
      last = line;
    } else if (event === "done") {
      if (data?.status === "timeout") say(`Still not finished after 15 minutes; check again with sdm status ${t(id)} --follow`);
      return data?.status;
    }
  }
  return undefined;
}

export const status = {
  name: "status",
  summary: "Get pack status and its items (--follow until it is ready)",
  usage: "sdm status <packId> [--follow]",
  help: `Usage: sdm status <packId> [--follow]

Get a pack's status (created -> ingesting -> transcribing -> generating ->
ready | failed) and list its items (id, platform, kind, item status).

Arguments:
  <packId>   Pack id (from \`sdm draft\` or \`sdm list\`).

Options:
  --follow   Follow the pack's progress until it is ready or failed (at most
             15 minutes), then list its items. Exits 1 if it failed.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["follow"], boolean: ["follow"] });
    const id = flags._[0];
    if (!id) throw new UsageError(`Usage: ${status.usage}`);
    const ended = flags.follow ? await follow(ctx, id) : undefined;
    const pack = await ctx.api("GET", `/api/v1/packs/${encodeIdSegment(id)}`);
    if (ctx.jsonMode) {
      ctx.print(pack);
    } else {
      console.log(`Pack: ${t(pack.id)}  Status: ${t(pack.status)}  Title: ${t(pack.title)}`);
      console.log(`Items: ${pack.items.length}`);
      ctx.table(pack.items.map((i) => ({ id: i.id, platform: i.platform, kind: i.kind, status: i.status })));
    }
    return ended === "failed" || (flags.follow && pack.status === "failed") ? 1 : 0;
  },
};
