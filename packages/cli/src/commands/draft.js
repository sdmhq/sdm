import { parseFlags } from "../lib/flags.js";
import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { encodeIdSegment } from "../lib/ids.js";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return chunks.join("");
}

const ALLOWED_FLAGS = new Set(["type", "title", "voice", "channels", "variant", "wait"]);

/** Parse one `--variant <channel>=<text>` occurrence; `text` may itself contain `=`. */
function parseVariantEntry(raw) {
  // ASOS-60 review round 1 (correctness, medium x3 — deduped): parseFlags()
  // resolves a flag with no following non-flag token (end of args, or
  // immediately followed by another recognized `--flag`, e.g. a bare
  // `--variant` or `--variant --wait`) to the boolean `true`, not a string —
  // see lib/flags.js. Guard before `.indexOf` so that hits this same clean
  // UsageError/exit-2 path as every other malformed --variant input, instead
  // of an uncaught `TypeError: raw.indexOf is not a function` that cli.js's
  // generic catch turns into exit code 1 and an internal-looking message.
  if (typeof raw !== "string") {
    throw new UsageError(
      "--variant requires a value in the form <channel>=<text> (got no value) — " +
        'e.g. --variant linkedin="…".',
    );
  }
  const eq = raw.indexOf("=");
  if (eq <= 0) {
    throw new UsageError(
      `Invalid --variant value ${JSON.stringify(raw)} — expected <channel>=<text>, e.g. --variant linkedin="…".`,
    );
  }
  const channel = raw.slice(0, eq).trim();
  if (!channel) {
    throw new UsageError(
      `Invalid --variant value ${JSON.stringify(raw)} — expected <channel>=<text>, e.g. --variant linkedin="…".`,
    );
  }
  return { channel, text: raw.slice(eq + 1) };
}

/**
 * Resolve one `--channels` token (a connectionId or a platform code, in
 * either case) to its lowercase platform code — mirrors the v1 route's own
 * resolution exactly (`resolveManualChannel`,
 * app/src/lib/social/manualChannels.ts: match by connection id first, else
 * by platform code lowercased). `available` is the `connections` array from
 * `GET /api/v1/connections` (each `{ id, platform, ... }`; `platform` is
 * already lowercased server-side). Returns `undefined` when the token names
 * neither a connection id nor a connected platform in this workspace.
 */
function resolveChannelPlatform(available, token) {
  const byId = available.find((c) => c.id === token);
  if (byId) return byId.platform;
  const byPlatform = available.find((c) => c.platform === token.toLowerCase());
  return byPlatform?.platform;
}

/**
 * Build the v1 `variants` map (ASOS-60/R-045) from repeated
 * `--variant <channel>=<text>` flags.
 *
 * `<channel>` must name one of `--channels` — either the exact token typed
 * there (matched case-insensitively), or the platform that token resolves
 * to. A variant naming neither, a malformed entry, or the same target given
 * twice is rejected locally (exit 2, never silently dropped).
 *
 * ASOS-60 review round 1 (correctness, high + medium — deduped): the v1
 * route keys `variants` by the *resolved platform code*
 * (app/src/lib/manualCompose.ts::createManualPack, via
 * resolveManualChannel), not by whatever token `--channels` used — which
 * may be a connectionId, or a platform code in a different case than the
 * server's canonical lowercase form. Sending the raw `--channels` token as
 * the `variants` key therefore fails server-side (400) whenever `--channels`
 * holds a connectionId or non-lowercase platform code, even though the CLI
 * accepted it. So this resolves every `--channels` entry to its platform via
 * `GET /api/v1/connections` (the same lookup `sdm connections` already
 * uses) and keys the object actually sent to the API by that resolved
 * platform — exactly what the server expects.
 *
 * ASOS-60 fix (correctness): matching a `--variant` entry against only the
 * *raw* `--channels` token (as round 1 did) breaks the moment `--channels`
 * is given as connectionIds — every other surface (API/MCP/SDKs) keys
 * `variants` by platform regardless of how the target channel was
 * identified, so `--channels <connectionId>` + `--variant <platform>=...`
 * (the natural spelling once you don't have the platform name memorized as
 * the id) must resolve too, not just `--variant <connectionId>=...`.
 */
async function buildVariants(rawEntries, channels, ctx) {
  const parsed = rawEntries.map(parseVariantEntry);

  // A --variant naming the exact same --channels token twice is a mistake
  // this can catch without any network call — do that first so it stays
  // free of the connections lookup below.
  const seenTokens = new Set();
  for (const { channel } of parsed) {
    const directToken = channels.find((c) => c.toLowerCase() === channel.toLowerCase());
    if (!directToken) continue;
    const dedupeKey = directToken.toLowerCase();
    if (seenTokens.has(dedupeKey)) {
      throw new UsageError(`--variant given more than once for channel "${directToken}".`);
    }
    seenTokens.add(dedupeKey);
  }

  const connRes = await ctx.api("GET", "/api/v1/connections");
  const available = Array.isArray(connRes?.connections) ? connRes.connections : [];
  const resolved = channels.map((token) => ({ token, platform: resolveChannelPlatform(available, token) }));

  // ASOS-60 review round 1 (security, info): build on a null-prototype
  // object, not `{}` — a channel token literally named "__proto__" (e.g. a
  // connection whose resolved platform happened to be that string) would
  // otherwise hit `Object.prototype`'s `__proto__` setter instead of
  // creating an own property, silently dropping that variant rather than
  // sending it (or polluting the prototype, had the assigned value been an
  // object instead of a string).
  const variants = Object.create(null);
  for (const { channel, text } of parsed) {
    let target = resolved.find((r) => r.token.toLowerCase() === channel.toLowerCase());
    if (!target) {
      // No exact --channels token matches — fall back to the *resolved
      // platform* of a targeted channel, so --variant can be written by
      // platform name even when --channels used connectionIds.
      const byPlatform = resolved.filter((r) => r.platform && r.platform.toLowerCase() === channel.toLowerCase());
      if (byPlatform.length > 1) {
        throw new UsageError(
          `--variant "${channel}" matches more than one of --channels on that platform — target one of ` +
            `them by its connection id instead (see \`sdm connections\`).`,
        );
      }
      target = byPlatform[0];
    }
    if (!target) {
      throw new UsageError(
        `--variant channel "${channel}" is not one of --channels (${channels.join(", ")}).`,
      );
    }
    if (!target.platform) {
      throw new UsageError(
        `--channels value "${target.token}" does not match a connected channel in this workspace ` +
          "(see `sdm connections`).",
      );
    }
    if (Object.prototype.hasOwnProperty.call(variants, target.platform)) {
      // ASOS-60 review round 1 (security, info): `target.platform` comes
      // from the server's `GET /api/v1/connections` response, not from
      // anything the user typed. cli.js prints a UsageError's `message`
      // straight to stderr with no sanitization (unlike ApiError/generic
      // error paths, which do sanitize) — sanitize this server-controlled
      // value the same way before it goes into the message.
      throw new UsageError(
        `--variant targets platform "${sanitizeText(target.platform)}" more than once (via different ` +
          "--channels values that resolve to the same platform).",
      );
    }
    variants[target.platform] = text;
  }
  return variants;
}

export const draft = {
  name: "draft",
  summary: "Create a content pack (draft items) from a URL, text, or manually",
  usage:
    "sdm draft <url|text|-> [--type video|article|rss|text|manual] [--title <t>] [--voice <id>] " +
    "[--channels <c1,c2,...>] [--variant <channel>=<text>]... [--wait]",
  help: `Usage: sdm draft <url|text|-> [options]

Create a content pack: Social Digital Marketer ingests the source and generates platform-ready
draft items (an X thread, a LinkedIn post, Instagram captions, ...). Item
status starts as "draft" — nothing is published until you run \`sdm publish\`
or \`sdm schedule\` on a specific item id (each requires a local
confirmation first; see \`sdm publish --help\`).

Manual create (--type manual): writes one draft item per targeted channel
directly from your own text — no model call, no AI feature flag needed,
always available. The pack is ready synchronously (no need for --wait).
Requires --channels (comma-separated connectionIds or platform codes; see
\`sdm connections\`). Every other --type calls AI generation and is refused
if the AI feature is off server-side.

Arguments:
  <url|text|->   Source URL (video/article/rss), the text itself (--type text
                 or manual), or "-" to read text from stdin.

Options:
  --type video|article|rss|text|manual   Source type (default: article; text if stdin).
  --title "My title"                     Optional pack title.
  --voice <id>                           Brand voice id (see \`sdm brand\`); ignored for --type manual.
  --channels <c1,c2,...>                 Required for --type manual. Comma-separated connectionIds
                                          or platform codes (see \`sdm connections\`).
  --variant <channel>=<text>             --type manual only. Per-channel text override, sent as the
                                          v1 \`variants\` field. Repeatable. <channel> must match one
                                          of --channels — either the exact token you typed there, or
                                          the platform it resolves to (case-insensitively either way;
                                          a channel matching neither is a usage error). --channels may
                                          be a connectionId or a platform code — either way, the CLI
                                          looks up its connected platform (\`GET /api/v1/connections\`,
                                          same as \`sdm connections\`) and sends \`variants\` keyed by
                                          that platform code, since that's what the v1 route expects
                                          (never the raw --channels token you typed). Example:
                                            sdm draft "base text" --type manual \\
                                              --channels linkedin,bluesky \\
                                              --variant linkedin="a longer LinkedIn-specific version"
  --wait                                  Poll until the pack is ready, print the final pack.

Alias: sdm create (same command, kept for backwards compatibility).`,
  async run(args, ctx) {
    const flags = parseFlags(args, { allowed: ALLOWED_FLAGS, repeatable: ["variant"] });
    if (flags.variant !== undefined && flags.type !== "manual") {
      throw new UsageError("--variant is only valid with --type manual (see `sdm draft --help`).");
    }
    const urlOrDash = flags._[0];
    let source;
    let channels;
    let variants;

    if (flags.type === "manual") {
      let text;
      if (urlOrDash === "-") {
        text = await readStdin();
      } else {
        if (!urlOrDash) {
          throw new UsageError(`Usage: ${draft.usage}`);
        }
        text = urlOrDash;
      }
      if (typeof flags.channels !== "string" || flags.channels.trim().length === 0) {
        throw new UsageError(
          "--channels is required for --type manual (comma-separated connectionIds or platform codes; see `sdm connections`).",
        );
      }
      channels = flags.channels.split(",").map((c) => c.trim()).filter(Boolean);
      if (channels.length === 0) {
        throw new UsageError(
          "--channels is required for --type manual (comma-separated connectionIds or platform codes; see `sdm connections`).",
        );
      }
      if (Array.isArray(flags.variant) && flags.variant.length > 0) {
        variants = await buildVariants(flags.variant, channels, ctx);
      }
      source = { type: "manual", text };
    } else if (urlOrDash === "-") {
      const text = await readStdin();
      source = { type: flags.type ?? "text", text };
    } else {
      if (!urlOrDash) {
        throw new UsageError(`Usage: ${draft.usage}`);
      }
      // ASOS-933: `--type text` names the text itself, not a URL; the API refuses a text source with no `text`.
      source = flags.type === "text" ? { type: "text", text: urlOrDash } : { type: flags.type ?? "article", url: urlOrDash };
    }

    const body = { source };
    if (flags.title) body.title = flags.title;
    if (flags.voice && flags.type !== "manual") body.options = { voiceId: flags.voice };
    if (channels) body.channels = channels;
    if (variants) body.variants = variants;

    const res = await ctx.api("POST", "/api/v1/packs", { body });

    if (!flags.wait) {
      ctx.print(res);
      if (!ctx.jsonMode) console.log(`\nPoll: sdm status ${sanitizeText(res.id)}`);
      return 0;
    }

    if (!ctx.jsonMode) process.stderr.write(`Creating pack ${sanitizeText(res.id)}…`);
    let pack = await ctx.api("GET", `/api/v1/packs/${encodeIdSegment(res.id)}`);
    let last = "";
    while (pack.status !== "ready" && pack.status !== "failed") {
      if (!ctx.jsonMode && pack.status !== last) {
        process.stderr.write(` ${sanitizeText(pack.status)}`);
        last = pack.status;
      }
      await new Promise((r) => setTimeout(r, 4000));
      pack = await ctx.api("GET", `/api/v1/packs/${encodeIdSegment(pack.id)}`);
    }
    if (!ctx.jsonMode) process.stderr.write(` ${sanitizeText(pack.status)}\n`);
    ctx.print(pack);
    return 0;
  },
};
