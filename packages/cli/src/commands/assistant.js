import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { textFlag } from "../lib/group.js";

/** `sdm assistant`: assistantChat (ASOS-873). */
export const assistant = {
  name: "assistant",
  summary: "Ask the content assistant (charged in credits)",
  usage: "sdm assistant <message> [--thread <id>] [--item <itemId>] [--pack <packId>]",
  help: `Usage: sdm assistant <message> [--thread <id>] [--item <itemId>] [--pack <packId>]

Asks the content assistant (POST /api/v1/assistant/chat). Its answer draws on your performance, goals and
what it has learned about your preferences. Each answer is charged in credits.

It may propose actions (an edit, a time to schedule, a goal). They are only listed here; nothing is changed
until you do it yourself (for example with sdm schedule or sdm goals create).

Options:
  --thread <id>     Continue a conversation (the id the last answer printed).
  --item <itemId>   Ask about this item.
  --pack <packId>   Ask about this pack.`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ["thread", "item", "pack"] });
    const message = flags._.join(" ").trim();
    if (!message) throw new UsageError(`Missing <message>. Usage: ${assistant.usage}`);
    const threadId = textFlag(flags, "thread");
    const itemId = textFlag(flags, "item");
    const projectId = textFlag(flags, "pack");
    const context = itemId || projectId ? { ...(itemId ? { itemId } : {}), ...(projectId ? { projectId } : {}) } : undefined;
    const res = await ctx.api("POST", "/api/v1/assistant/chat", {
      body: { message, ...(threadId ? { threadId } : {}), ...(context ? { context } : {}) },
    });
    if (ctx.jsonMode) return ctx.print(res) ?? 0;
    console.log(sanitizeText(res?.message?.content ?? ""));
    const actions = Array.isArray(res?.message?.actions) ? res.message.actions : [];
    if (actions.length) {
      console.log("\nProposed (not done; do it yourself if you agree):");
      for (const { type, ...rest } of actions) console.log(`  - ${sanitizeText(type)}: ${sanitizeText(JSON.stringify(rest))}`);
    }
    console.log(`\nThread: ${sanitizeText(res?.threadId)} (continue with --thread ${sanitizeText(res?.threadId)})`);
    return 0;
  },
};
