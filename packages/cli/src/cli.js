/**
 * @sdmhq/cli (command `sdm`) argv parsing + dispatch. Exports `run(argv)` returning an exit
 * code instead of calling process.exit(), so it's directly unit-testable.
 */

import { resolveAuth } from "./lib/config.js";
import { apiRequest, apiStream, ApiError, UsageError } from "./lib/http.js";
import { printOut, printTable, sanitizeText } from "./lib/format.js";
import { safetyErrorHint } from "./lib/safety.js";
import { commands, findCommand } from "./commands/index.js";
import { newsNoticeLine, newsNoticeWanted } from "./lib/newsNotice.js";
import { createRequire } from "node:module";

/** ASOS-936.1: the installed package's own name and version (package.json ships in every npm tarball). */
const PKG = createRequire(import.meta.url)("../package.json");
export const PACKAGE_NAME = PKG.name;
export const PACKAGE_VERSION = PKG.version;
export const VERSION_LINE = `${PKG.name} ${PKG.version} — SDM (Social Digital Marketer) CLI`;

/**
 * Scans the *entire* argv for global flags — not just a leading prefix — so
 * `sdm draft <url> --api-key K --url U` works exactly like putting the
 * flags first (docs elsewhere must not claim an ordering requirement that
 * doesn't exist; see README "Authentication").
 *
 * Known edge case: because this runs before any per-command flag parsing,
 * a command-specific flag whose *value* happens to be the literal string
 * "--json"/"--api-key"/"--url"/"--workspace"/"--insecure" (e.g. `--title "--json"`) would
 * be misread as a global flag rather than that value. None of the current
 * commands have a plausible reason to pass those literals as a value, so
 * this is left as a documented limitation rather than a per-command guard.
 */
function extractGlobalFlags(argv) {
  const remaining = [];
  const flags = { json: false, apiKey: undefined, url: undefined, workspace: undefined, insecure: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      flags.json = true;
    } else if (a === "--api-key" || a === "--url" || a === "--workspace") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} requires a value`);
      i++;
      if (a === "--api-key") flags.apiKey = v;
      else if (a === "--url") flags.url = v;
      else flags.workspace = v;
    } else if (a === "--insecure") {
      flags.insecure = true;
    } else {
      remaining.push(a);
    }
  }
  return { flags, remaining };
}

function buildMainHelp() {
  const COL = 58;
  const lines = commands.map((c) => {
    const left = `  ${c.usage}`;
    return left.length + 2 > COL ? `${left}\n${" ".repeat(COL)}${c.summary}` : left.padEnd(COL) + c.summary;
  });
  return `
sdm — the SDM (Social Digital Marketer) CLI, ${PKG.name} ${PKG.version}
https://socialdigitalmarketer.com/developers/

Core loop: login -> brand -> draft -> submit -> approve -> schedule/publish -> status -> insights

Usage:
${lines.join("\n")}

Global flags:
  --json               Output raw JSON (CI/agent-friendly)
  --api-key <key>      API key, overrides SDM_API_KEY and the saved config.
                        Prefer SDM_API_KEY or the \`sdm login\` prompt — a
                        key on the command line can land in shell history
                        and be visible to other processes via \`ps\`.
  --url <apiUrl>       API base URL, overrides SDM_API_URL and the saved config
  --workspace <id>     Workspace to act in (sent as x-workspace-id), overrides
                        SDM_WORKSPACE_ID. Without either, the key's bound
                        workspace (or your personal one) is used.
  --insecure           Allow a plain http:// --url against a non-loopback host
                        (refused by default — the API key would be sent in
                        cleartext). Not recommended.
  --help, -h           Show this help, or "sdm <command> --help" for a command
  --version, -v        Show the installed version

Aliases: create=draft, voices=brand, get=status

Product rule (CLAUDE.md / gates.md): approval is ALWAYS required; the
product never auto-publishes. The server enforces this: every publish/
schedule call gets refused with a 409 unless an OWNER/ADMIN has approved
the item's current content first. Run the review workflow from here with
\`sdm submit\`/\`sdm approve\`/\`sdm reject\`/\`sdm pending\`/\`sdm history\`
(POST/GET /api/v1/items/..., ASOS-23.2) — approve/reject/pending are
OWNER/ADMIN only. \`publish\`/\`schedule\` separately add a LOCAL confirmation
(interactive y/N, or --confirm/--yes) on top of that server-side gate —
that confirmation is not itself an approval. See "sdm approve --help" and
"sdm publish --help".

News: at most once a day, after a command, one line on stderr says when SDM has
news you haven't read ("sdm whats-new" shows it). Never with --json or when
output is not a terminal; SDM_NO_NEWS=1 turns it off.

Exit codes: 0=ok  1=API error  2=usage error
`.trim();
}

export const MAIN_HELP = buildMainHelp();

export async function run(argv, { env = process.env } = {}) {
  let globalFlags, remaining;
  try {
    ({ flags: globalFlags, remaining } = extractGlobalFlags(argv));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      return err.code ?? 2;
    }
    throw err;
  }

  if (remaining.length === 0) {
    console.log(MAIN_HELP);
    return 0;
  }
  if (remaining[0] === "--help" || remaining[0] === "-h") {
    console.log(MAIN_HELP);
    return 0;
  }
  if (remaining[0] === "--version" || remaining[0] === "-v" || remaining[0] === "version") {
    if (globalFlags.json) console.log(JSON.stringify({ name: PKG.name, version: PKG.version }));
    else console.log(VERSION_LINE);
    return 0;
  }

  const [name, ...cmdArgs] = remaining;
  const cmd = findCommand(name);
  if (!cmd) {
    console.error(`Unknown command: ${name}\n`);
    console.log(MAIN_HELP);
    return 2;
  }
  if (cmdArgs.includes("--help") || cmdArgs.includes("-h")) {
    // A command group (`sdm studio`) shows the help of the subcommand named in cmdArgs.
    console.log(typeof cmd.helpFor === "function" ? cmd.helpFor(cmdArgs) : cmd.help);
    return 0;
  }

  // `insecure` is a per-invocation opt-in (not persisted in resolveAuth's
  // flag/env/config-file resolution) — apiRequest reads it to decide whether
  // to allow a plain http:// baseUrl against a non-loopback host.
  const auth = { ...resolveAuth(globalFlags, env), insecure: !!globalFlags.insecure };
  const ctx = {
    auth,
    // Raw --api-key/--url globals, distinct from `auth` (which already folds
    // in env + the saved config file) — `login` needs to know whether *this
    // invocation* explicitly passed a key, vs. one merely being on file.
    flags: globalFlags,
    jsonMode: globalFlags.json,
    env,
    api: (method, path, opts = {}) => apiRequest(method, path, { ...opts, auth: opts.auth ?? auth }),
    stream: (method, path, opts = {}) => apiStream(method, path, { ...opts, auth: opts.auth ?? auth }),
    print: (data) => printOut(data, globalFlags.json),
    table: (rows) => printTable(rows, globalFlags.json),
  };

  try {
    const code = (await cmd.run(cmdArgs, ctx)) ?? 0;
    // ASOS-990.1: at most once a day, one line on stderr when there is SDM news this person hasn't seen (never fails).
    if (code === 0 && newsNoticeWanted({ env, jsonMode: globalFlags.json, command: cmd.name, isTTY: Boolean(process.stdout.isTTY), auth })) {
      const line = await newsNoticeLine({ env, auth });
      if (line) console.error(line);
    }
    return code;
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      return err.code ?? 2;
    }
    if (err instanceof ApiError) {
      const safety = safetyErrorHint(err); // ASOS-978: the safety screen's refusal, with its code
      if (safety) {
        console.error(safety);
        return 1;
      }
      console.error(`API error ${err.status}: ${sanitizeText(err.message)}`);
      return 1;
    }
    console.error(`Error: ${sanitizeText(err?.message ?? err)}`);
    return 1;
  }
}
