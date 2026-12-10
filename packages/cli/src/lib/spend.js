/**
 * Spend confirmation for the paid `sdm studio` commands (RFC-0016 §6, §12).
 *
 * This is a LOCAL check on top of the server's own limits (the agreed price, the hold, the workspace and per-key daily
 * caps), never instead of them. A paid command shows the expected and the maximum credits, then:
 *   - with `--yes` AND `--max-credits N`: proceeds without a prompt (a script always states its ceiling);
 *   - else on a TTY: asks y/N;
 *   - else (no TTY): refuses.
 * It always refuses when the maximum (the hold) is above `--max-credits`.
 */

import { randomUUID } from "node:crypto";
import { confirmLocally } from "./confirm.js";
import { UsageError } from "./http.js";

/** `--max-credits N` as a whole number of credits, or undefined when not given. */
export function maxCreditsOf(flags) {
  if (flags["max-credits"] === undefined) return undefined;
  const raw = String(flags["max-credits"]);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new UsageError("--max-credits needs a whole number of credits, e.g. --max-credits 500.");
  }
  return Number(raw);
}

/** A fresh Idempotency-Key for each new purchase. Never derived from the request (keys never expire server-side, S3). */
export const purchaseKey = () => randomUUID();

/** The y/N prompt and its preview go to stderr in --json mode, so stdout stays one JSON document. */
export const sayFor = (ctx) => (ctx.jsonMode ? console.error : console.log);

/**
 * @param {object} ctx     Command ctx (`jsonMode`).
 * @param {object} flags   Parsed flags (`yes`, `max-credits`).
 * @param {{ what: string, expected?: number|null, max: number }} price  `max` is the hold: the most this can cost.
 * @returns {Promise<boolean>} true to proceed; false when the person answered no.
 */
export async function confirmSpend(ctx, flags, { what, expected, max }, { input = process.stdin } = {}) {
  const say = sayFor(ctx);
  const cap = maxCreditsOf(flags);
  if (!Number.isSafeInteger(max) || max < 0) {
    throw new Error(`The server did not return a usable price for ${what}; nothing was bought.`);
  }
  const exp = Number.isSafeInteger(expected) ? `expected ${expected} credits, ` : "";
  say(`${what}: ${exp}at most ${max} credits (the hold; you pay for the work done, including failed attempts, at most this).`);
  if (cap !== undefined && max > cap) {
    throw new UsageError(`Refusing: the maximum (${max} credits) is above --max-credits ${cap}. Nothing was bought.`);
  }
  if (flags.yes && cap !== undefined) return true;
  if (!input.isTTY) {
    throw new UsageError(
      "Refusing to spend credits without confirmation in a non-interactive session: pass BOTH --yes and " +
        "--max-credits N (the most you allow this command to hold). Nothing was bought.",
    );
  }
  return confirmLocally({}, `Spend at most ${max} credits? [y/N]: `, {
    input,
    output: ctx.jsonMode ? process.stderr : process.stdout,
  });
}

/** A free action that still asks first (an unpriced gate decision, cancel): y/N on a TTY, `--yes` otherwise. */
export function confirmAction(ctx, flags, message, { input = process.stdin } = {}) {
  return confirmLocally(flags, message, { input, output: ctx.jsonMode ? process.stderr : process.stdout });
}
