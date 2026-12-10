import { group, positionals } from "../lib/group.js";
import { UsageError } from "../lib/http.js";
import { encodeIdSegment } from "../lib/ids.js";
import { sanitizeText } from "../lib/format.js";
import { confirmAction, sayFor } from "../lib/spend.js";

export const WEBHOOK_EVENTS = ["pack.ready", "pack.failed", "item.published", "item.failed", "product.news"];
const when = (ms) => (typeof ms === "number" ? new Date(ms).toISOString() : "");
const rows = (list) => list.map((w) => ({
  id: w.id, url: w.url, events: (w.events ?? []).join(","), enabled: w.enabled ? "yes" : "no",
  last_status: w.lastStatus ?? "", last_delivery: when(w.lastDeliveryAt),
}));

/** `sdm webhooks`: listWebhooks, createWebhook and deleteWebhook (ASOS-873). */
export const webhooks = group({
  name: "webhooks",
  summary: "List, add and delete webhook endpoints",
  intro: `Webhook endpoints get a signed POST when a pack is ready or fails and when an item publishes or
fails. Events: ${WEBHOOK_EVENTS.join(", ")}.`,
  subcommands: [
    {
      name: "list",
      usage: "sdm webhooks list",
      summary: "Your webhook endpoints (secrets never shown)",
      help: "Lists the workspace's webhook endpoints and their last delivery (GET /api/v1/webhooks). Secrets are never listed.",
      async run(flags, ctx) {
        const res = await ctx.api("GET", "/api/v1/webhooks");
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows(res?.endpoints ?? []));
      },
    },
    {
      name: "create",
      usage: "sdm webhooks create <https-url> --event <event> [--event <event>]",
      summary: "Add an endpoint; prints its signing secret once",
      allowed: ["event"],
      repeatable: ["event"],
      help: `Adds a webhook endpoint (POST /api/v1/webhooks). The server makes the signing secret and shows it
only in this answer: store it now, it is never shown again.

Options:
  --event <event>   Repeatable. One of ${WEBHOOK_EVENTS.join(", ")}.`,
      async run(flags, ctx) {
        const [url] = positionals(flags, ["https-url"], this.usage);
        const events = [flags.event ?? []].flat();
        if (!events.length) throw new UsageError(`Name at least one --event (${WEBHOOK_EVENTS.join(", ")}).`);
        const unknown = events.filter((e) => !WEBHOOK_EVENTS.includes(e));
        if (unknown.length) throw new UsageError(`Unknown --event ${sanitizeText(String(unknown[0]))}: use ${WEBHOOK_EVENTS.join(", ")}.`);
        const res = await ctx.api("POST", "/api/v1/webhooks", { body: { url, events: [...new Set(events)] } });
        if (ctx.jsonMode) return ctx.print(res);
        ctx.table(rows([res]));
        if (typeof res?.secret === "string") {
          console.log(`Signing secret (shown only now; store it): ${sanitizeText(res.secret)}`);
        }
      },
    },
    {
      name: "delete",
      usage: "sdm webhooks delete <webhookId> [--yes]",
      summary: "Delete an endpoint (asks first)",
      boolean: ["yes", "confirm"],
      help: `Deletes a webhook endpoint (DELETE /api/v1/webhooks/:id). Asks y/N first; without a terminal pass --yes.`,
      async run(flags, ctx) {
        const [id] = positionals(flags, ["webhookId"], this.usage);
        if (!(await confirmAction(ctx, flags, `Delete webhook ${id}? [y/N]: `))) {
          sayFor(ctx)("Not confirmed; nothing deleted.");
          return 0;
        }
        const res = await ctx.api("DELETE", `/api/v1/webhooks/${encodeIdSegment(id)}`);
        if (ctx.jsonMode) return ctx.print(res);
        console.log(`Deleted webhook ${sanitizeText(id)}.`);
      },
    },
  ],
});
