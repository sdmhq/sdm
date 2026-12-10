import { sanitizeText } from "../lib/format.js";
import { promptSecret, prompt } from "../lib/prompt.js";
import { saveConfig, maskKey, configPath, apiKeyFromEnv, urlFromEnv } from "../lib/config.js";
import { UsageError } from "../lib/http.js";
import { parseFlags } from "../lib/flags.js";

export const login = {
  name: "login",
  summary: "Authenticate and save credentials",
  usage: "sdm login [--api-key <key>] [--url <apiUrl>] [--insecure]",
  help: `Usage: sdm login [--api-key <key>] [--url <apiUrl>] [--insecure]

Authenticate with a Social Digital Marketer API key (from /studio/api)
and save it to ~/.sdm.json (mode 0600) for reuse by other commands.

The key is never printed back to the terminal — only a short, non-secret
prefix is shown for confirmation (see \`sdm whoami\`).

--api-key/--url/--insecure are global flags (see \`sdm --help\`): they're
recognized anywhere in the argument list, not just before \`login\`, e.g.
either of these work identically:
  sdm --api-key sdm_live_... --url https://api.example.com login
  sdm login --api-key sdm_live_... --url https://api.example.com

Prefer SDM_API_KEY or the interactive prompt over --api-key: a key passed
on the command line can be captured in your shell history and is visible to
other processes on the machine via \`ps\`.

Non-interactive use (CI, scripts): pass --api-key (or set SDM_API_KEY) and
--url (or set SDM_API_URL); the interactive prompts are skipped whenever
stdin is not a TTY.

Options:
  --api-key <key>   API key (sdm_live_...). Prompted for if omitted on a TTY.
                     Prefer SDM_API_KEY or the prompt (see above).
  --url <apiUrl>    API base URL. Prompted for if omitted on a TTY.
                     Defaults to https://app.socialdigitalmarketer.com otherwise
                     (or point it at another SDM instance you were given).
  --insecure        Allow a plain http:// --url against a non-loopback host
                     (refused by default). Not recommended.`,
  async run(args, ctx) {
    // login's only options (--api-key/--url/--insecure) are GLOBAL flags —
    // already extracted before dispatch (see cli.js) — so this command has
    // no flags of its own; still parse with an empty allowlist so a stray
    // `--foo` here fails loudly instead of being silently ignored (ASOS-60).
    parseFlags(args, { allowed: [] });
    const interactive = !!process.stdin.isTTY;

    // Only an explicit override for *this* invocation (flag or env) skips
    // the prompt — an old saved config file should not silently re-log-in.
    // apiKeyFromEnv() honors a legacy SMDM_API_KEY too (ASOS-88).
    let apiKey = ctx.flags.apiKey || apiKeyFromEnv(ctx.env);
    if (!apiKey) {
      if (!interactive) {
        throw new UsageError(
          "API key required: pass --api-key, or set SDM_API_KEY (no TTY available for an interactive prompt).",
        );
      }
      apiKey = await promptSecret("Social Digital Marketer API key (sdm_live_...): ");
    }
    if (!apiKey) {
      throw new UsageError("API key must not be empty.");
    }

    let url = ctx.flags.url || urlFromEnv(ctx.env);
    if (!url && interactive) {
      const entered = await prompt(`API URL [${ctx.auth.baseUrl}]: `);
      url = entered || ctx.auth.baseUrl;
    }
    url = url || ctx.auth.baseUrl;

    const cfg = { apiKey, url };
    // Verify the key works before persisting it. Note: the on-disk config
    // shape is {apiKey, url} (see resolveAuth), but apiRequest's auth param
    // needs {apiKey, baseUrl} — don't reuse `cfg` there directly.
    const res = await ctx.api("GET", "/api/v1/packs", {
      query: { limit: 1 },
      auth: { apiKey, baseUrl: url, insecure: ctx.flags.insecure },
    });
    const path = saveConfig(cfg, ctx.env);
    console.log(`Logged in as ${maskKey(apiKey)}. Found ${sanitizeText(res.total)} pack(s). Config saved to ${path}.`);
    return 0;
  },
};

// Re-exported for tests that want to assert the resolved config path without
// duplicating the homedir/env fallback logic.
export { configPath };
