import { UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";

/**
 * ASOS-60 review round 1 (correctness, medium): `search`'s positional
 * argument is free-text search-query content, not a fixed flag or id — it
 * can legitimately contain a token that starts with `--` (a caption quoting
 * a CLI flag, or a `--`-prefixed hashtag/heading). The shared allowlisted
 * `parseFlags()` treats ANY such token, anywhere in argv, as an attempted
 * flag name to validate, which regressed `sdm search <query with a
 * ---looking token>` (previously handled fine; verified against the
 * pre-ASOS-60 implementation). AC#2's own caveat ("for all commands if
 * safe") doesn't cover this command, so `search` keeps its own scan instead
 * of `parseFlags`: only the exact tokens `--type`/`--limit` are recognized
 * as flags; every other token — `--`-looking or not — is query text. A
 * `--type`/`--limit` given without a following value (end of args) is
 * silently omitted, exactly as before ASOS-60, instead of the shared
 * parser's boolean fallback, which would send the literal string "true" to
 * the server.
 */
function parseSearchArgs(args) {
  const typeIdx = args.indexOf("--type");
  const type = typeIdx !== -1 ? args[typeIdx + 1] : undefined;
  const limitIdx = args.indexOf("--limit");
  const limit = limitIdx !== -1 ? args[limitIdx + 1] : undefined;
  const q = args
    .filter((a, i) => {
      if (a === "--type" || a === "--limit") return false;
      if (args[i - 1] === "--type" || args[i - 1] === "--limit") return false;
      return true;
    })
    .join(" ");
  return { q, type, limit };
}

export const search = {
  name: "search",
  summary: "Full-text search across packs and items",
  usage: "sdm search <query> [--type packs|items] [--limit N]",
  help: `Usage: sdm search <query> [--type packs|items] [--limit N]

Full-text search across pack titles/transcripts and generated items.

Options:
  --type packs|items   Restrict to one hit type (default: both).
  --limit N            Max results.

Note: <query> is free text. A word in it that happens to start with "--"
(e.g. a hashtag or a heading) is treated as part of the query, not as an
unrecognized flag.`,
  async run(args, ctx) {
    const { q, type, limit } = parseSearchArgs(args);
    if (!q) throw new UsageError(`Usage: ${search.usage}`);

    const res = await ctx.api("GET", "/api/v1/search", { query: { q, type, limit } });
    if (ctx.jsonMode) {
      ctx.print(res);
      return 0;
    }
    console.log(`${res.results.length} result(s):`);
    for (const r of res.results) {
      console.log(
        `  [${sanitizeText(r.type)}] ${sanitizeText(r.id)}  ${sanitizeText(r.title)}  ${sanitizeText(r.platform ?? "")}  ${sanitizeText(r.kind ?? "")}`,
      );
      console.log(`    ${sanitizeText(r.snippetHtml.replace(/<[^>]+>/g, "")).slice(0, 100)}`);
    }
    return 0;
  },
};
