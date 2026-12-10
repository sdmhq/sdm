/**
 * Auth + config resolution.
 *
 * Priority (highest wins), per command: --api-key / --url flag > SDM_API_KEY /
 * SDM_API_URL env > ~/.sdm.json (written by `sdm login`).
 *
 * ASOS-88 (smdm -> sdm rename) compatibility: existing tester setups must keep
 * working, so every env var above — including SDM_CONFIG_PATH itself — falls
 * back to its pre-rename `SMDM_*` name (one-line deprecation notice on
 * stderr, `SDM_*` wins when both are set — see envWithLegacyFallback()), and
 * a pre-rename `~/.smdm.json` is read and migrated to `~/.sdm.json` on the
 * next save (see legacyConfigPath()/loadConfig()) rather than silently
 * ignored or deleted. An explicit SDM_CONFIG_PATH on its own (no SMDM_*
 * involved) is a deliberate isolation/sandboxing override and must never
 * fall through to a real ~/.smdm.json on the machine running it.
 */

import { readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The product's primary domain. Point --url / SDM_API_URL at another SDM
// instance (a test or local one) instead when you were given one.
const DEFAULT_URL = "https://app.socialdigitalmarketer.com";

/**
 * Tracks which (env object, legacyName) pairs have already printed a
 * deprecation notice, so resolving the same env twice within one CLI
 * invocation — e.g. `resolveAuth()` in cli.js's `run()` dispatch, followed by
 * `login.js` re-deriving the same env value, or `configPath()` being read
 * once via `loadConfig()` and again via `saveConfig()` — prints the notice
 * once, not once per call. Keyed by the `env` object's identity (a WeakMap
 * needs an object key), which naturally scopes the guard to "one env object,
 * one set of notices": a real CLI invocation reuses the same `process.env`
 * throughout, while each test that wants its own fresh notices uses its own
 * literal `env` object, which is unaffected by any other test's state.
 */
const legacyNoticeSeen = new WeakMap();

/**
 * Reads `env[primaryName]`, falling back to `env[legacyName]` (the pre-ASOS-88
 * `SMDM_*` name) with a one-line deprecation notice on stderr — printed once
 * per (env, legacyName) pair, see legacyNoticeSeen above. `undefined` if
 * neither is set. An empty-string value counts as "set" (matches how the rest
 * of this module treats env vars — same as the pre-rename code did).
 */
function envWithLegacyFallback(env, primaryName, legacyName) {
  if (env[primaryName] !== undefined) return env[primaryName];
  if (env[legacyName] !== undefined) {
    let seen = legacyNoticeSeen.get(env);
    if (!seen) {
      seen = new Set();
      legacyNoticeSeen.set(env, seen);
    }
    if (!seen.has(legacyName)) {
      seen.add(legacyName);
      // console.error (not process.stderr.write) so the note is stderr-only —
      // never fed into --json output — and mockable by tests via console.error,
      // same as every other CLI error path (see lib/http.js's UsageError/ApiError
      // handling in cli.js).
      console.error(`Warning: ${legacyName} is deprecated — use ${primaryName} instead.`);
    }
    return env[legacyName];
  }
  return undefined;
}

/** SDM_API_KEY, falling back to the legacy SMDM_API_KEY (deprecation notice
 * on stderr). Exported so callers that need the env value directly — not
 * folded together with the saved config file, unlike resolveAuth() — such as
 * `sdm login`'s "skip the interactive prompt" check, still honor the legacy
 * name (ASOS-88). */
export function apiKeyFromEnv(env = process.env) {
  return envWithLegacyFallback(env, "SDM_API_KEY", "SMDM_API_KEY");
}

/** SDM_API_URL, falling back to the legacy SMDM_API_URL. Same rationale as
 * apiKeyFromEnv(). */
export function urlFromEnv(env = process.env) {
  return envWithLegacyFallback(env, "SDM_API_URL", "SMDM_API_URL");
}

/** Config file (write/primary) path: SDM_CONFIG_PATH, falling back to the
 * legacy SMDM_CONFIG_PATH (one-line deprecation notice, ASOS-88, same
 * envWithLegacyFallback() treatment as the API key/URL env vars), falling
 * back to ~/.sdm.json. Used by tests, and to point the CLI at a non-default
 * location. */
export function configPath(env = process.env) {
  return envWithLegacyFallback(env, "SDM_CONFIG_PATH", "SMDM_CONFIG_PATH") || join(homedir(), ".sdm.json");
}

/**
 * The pre-ASOS-88 config file path, used only as a fallback *file* to read
 * when configPath()'s file doesn't exist yet (loadConfig(); see below) -
 * distinct from configPath() itself falling back to the SMDM_CONFIG_PATH
 * *env var name*.
 *
 * Resolution: an explicit SMDM_CONFIG_PATH always wins (used as the legacy
 * read path regardless of SDM_CONFIG_PATH - this is what keeps a test/tester
 * setup that pins both variables working). Otherwise, if SDM_CONFIG_PATH was
 * explicitly set, there is no legacy path to fall back to (undefined): an
 * explicit SDM_CONFIG_PATH is a deliberate override - e.g. sandboxing a run,
 * or starting a fresh per-environment profile - and must not silently read a
 * real ~/.smdm.json on the machine running it. Only when neither is set does
 * this default to ~/.smdm.json.
 *
 * loadConfig() reads this file - without deleting it - when configPath()'s
 * file doesn't exist yet; saveConfig() always writes to the new
 * configPath(), so the next `sdm login` migrates a reader off the legacy
 * file, per the fixed rule.
 */
export function legacyConfigPath(env = process.env) {
  if (env.SMDM_CONFIG_PATH !== undefined) return env.SMDM_CONFIG_PATH;
  if (env.SDM_CONFIG_PATH !== undefined) return undefined;
  return join(homedir(), ".smdm.json");
}

export function loadConfig(env = process.env) {
  const path = configPath(env);
  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return {};
    }
  }

  // legacyConfigPath() returns undefined when SDM_CONFIG_PATH was set
  // explicitly with no SMDM_CONFIG_PATH override (an isolation/sandboxing
  // override must not fall through to a real ~/.smdm.json) - existsSync()
  // would throw on undefined, so skip the fallback read entirely.
  const legacyPath = legacyConfigPath(env);
  if (legacyPath !== undefined && existsSync(legacyPath)) {
    try {
      const cfg = JSON.parse(readFileSync(legacyPath, "utf8"));
      console.error(
        `Note: reading credentials from the legacy ${legacyPath} (pre-rename config file). ` +
          `Run \`sdm login\` again to write ${path} and migrate off the old file. ` +
          `The old file is left in place, not deleted.`,
      );
      return cfg;
    } catch {
      return {};
    }
  }

  return {};
}

/**
 * Persists {apiKey, url}. The API key is a secret, so the file is written
 * with mode 0600 from the start (`writeFileSync`'s `mode` option only
 * applies when the file doesn't already exist) and then `chmodSync` to
 * 0600 again as a best-effort fixup for a pre-existing file that may have
 * been created with looser permissions (e.g. by an older CLI version, or
 * outside a POSIX umask). Both are best-effort — a no-op on platforms
 * without POSIX permissions.
 *
 * Always writes to the new `configPath()` — never the legacy path — which is
 * how a reader still on `~/.smdm.json` migrates to `~/.sdm.json` (ASOS-88).
 */
export function saveConfig(cfg, env = process.env) {
  const path = configPath(env);
  writeFileSync(path, JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // best-effort
  }
  return path;
}

/**
 * Resolve {apiKey, baseUrl, source, workspaceId} from, in priority order:
 * explicit flags, environment variables (SDM_* over legacy SMDM_*), then the
 * saved config file. `source` is one of "flag" | "env" | "config" | "none"
 * and is for diagnostics only (`whoami`). `workspaceId` (RFC-0016 §5, sent as
 * `x-workspace-id`) comes from `--workspace`, then `SDM_WORKSPACE_ID`; the
 * config file does not store one, and without either the key's bound
 * workspace (or the owner's personal one) applies server-side.
 */
export function resolveAuth(globalFlags = {}, env = process.env) {
  const fileCfg = loadConfig(env);

  const apiKeyFlag = globalFlags.apiKey;
  const apiKeyEnv = apiKeyFromEnv(env);
  const apiKey = apiKeyFlag || apiKeyEnv || fileCfg.apiKey || "";
  const source = apiKeyFlag ? "flag" : apiKeyEnv ? "env" : fileCfg.apiKey ? "config" : "none";

  const urlFlag = globalFlags.url;
  const urlEnv = urlFromEnv(env);
  const baseUrl = (urlFlag || urlEnv || fileCfg.url || DEFAULT_URL).replace(/\/$/, "");

  const workspaceId = globalFlags.workspace || env.SDM_WORKSPACE_ID || undefined;

  return { apiKey, baseUrl, source, workspaceId };
}

/** Never print a full API key — only a short, unambiguous, non-secret prefix.
 * Prefix-agnostic: works identically for a new `sdm_live_...` key or a
 * legacy `smdm_live_...` one (ASOS-88) — neither is validated or rejected
 * here, only truncated for display. */
export function maskKey(key) {
  if (!key) return "(none)";
  if (key.length <= 12) return "*".repeat(key.length);
  return `${key.slice(0, 12)}…`;
}
