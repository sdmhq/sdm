/**
 * Shared LOCAL confirmation gate for `publish` and `schedule`.
 *
 * IMPORTANT — this is a client-side terminal prompt only, separate from and
 * additional to the server-side approval gate. The server enforces
 * "approval is always required" itself: items carry approvedBy/approvedAt
 * (+ an approved-content hash), and the publish endpoint 409s unless an
 * OWNER/ADMIN approved the item's current content first — either in Studio,
 * or via `sdm approve` (POST /api/v1/items/{id}/approve, ASOS-23.2). This
 * local confirmation does not substitute for that approval. It exists so a
 * human (or an explicit, auditable --confirm/--yes flag) has to consciously
 * trigger a publish from this CLI.
 */

import { prompt } from "./prompt.js";
import { UsageError } from "./http.js";

/**
 * @param {Record<string, unknown>} flags   Parsed command flags (parseFlags() output).
 * @param {string} message                   y/N prompt text shown on a TTY.
 * @param {{ input?: NodeJS.ReadableStream & { isTTY?: boolean }, output?: NodeJS.WritableStream }} [io]
 *   Streams for the prompt. `output` defaults to stdout; `--json` callers pass
 *   stderr so the prompt stays visible while stdout remains pure JSON.
 * @returns {Promise<boolean>} true if the caller should proceed.
 * @throws {UsageError} if stdin is not a TTY and neither --confirm nor --yes was passed.
 */
export async function confirmLocally(flags, message, { input = process.stdin, output = process.stdout } = {}) {
  if (flags.confirm || flags.yes) return true;

  if (!input.isTTY) {
    throw new UsageError(
      "Refusing to proceed without confirmation in a non-interactive session; pass --confirm (or --yes) " +
        "to skip the interactive prompt. This is a LOCAL confirmation only — it is not recorded as a " +
        "server-side approval (see --help).",
    );
  }

  const ans = await prompt(message, { input, output });
  return /^y(es)?$/i.test(ans);
}
