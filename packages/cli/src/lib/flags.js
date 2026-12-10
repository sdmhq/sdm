import { UsageError } from "./http.js";
import { sanitizeText } from "./format.js";

/**
 * Minimal `--flag value` / `--flag` (boolean) / positional parser. No dependencies.
 *
 * @param {string[]} args
 * @param {{ allowed?: Iterable<string>, repeatable?: Iterable<string>, boolean?: Iterable<string> }} [options]
 *   `allowed`, when given, is the exact set of long-flag names (without the
 *   leading `--`) the calling command recognizes — any other `--flag` throws
 *   a `UsageError` naming it (ASOS-60/R-045: an unrecognized flag used to be
 *   silently dropped, so e.g. a mistyped `--channel` instead of `--channels`
 *   produced no signal at all). Declared per command by that command's own
 *   options, never as one global allowlist, since every command's flags
 *   differ. Omitted (the default) skips this check entirely, so existing
 *   callers that don't pass it keep today's permissive behavior.
 *   `repeatable` lists flag names that collect *every* occurrence into an
 *   array, in argument order (e.g. repeated `--variant a=1 --variant b=2`
 *   -> `{ variant: ["a=1", "b=2"] }`), instead of the default "last value
 *   wins" scalar behavior.
 *   `boolean` lists flag names that are pure switches and NEVER consume the
 *   following token as a value, regardless of what it looks like (ASOS-60
 *   review round 1, ux/medium: without this, a boolean flag placed *before*
 *   a positional — e.g. `--check item_1` — swallows that positional as the
 *   flag's own value, since the default rule only falls back to `true` when
 *   the next token is missing or itself starts with `--`). Declared per
 *   command for exactly the flags that are documented as switches (e.g.
 *   `--check`, `--wait`, `--yes`); every other flag keeps the default
 *   value-if-present-else-`true` behavior.
 */
export function parseFlags(args, { allowed, repeatable, boolean } = {}) {
  const allowedSet = allowed ? new Set(allowed) : undefined;
  const repeatableSet = new Set(repeatable ?? []);
  const booleanSet = new Set(boolean ?? []);
  const result = { _: [] };
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (allowedSet && !allowedSet.has(key)) {
        // ASOS-60 review round 1 (security, medium): `key` is the *entire*
        // token after `--`, so for the common `--flag=value` spelling (which
        // this parser doesn't otherwise support — see the module doc) it
        // includes the value verbatim. Echoing it back here used to leak
        // secrets straight into stderr — e.g. `--api-key=sk_live_...` or
        // `--url=https://user:pass@host` landing in CI logs, agent
        // transcripts, or terminal scrollback that never showed the command
        // line. Report only the flag *name* (everything before the first
        // `=`, if any), sanitized against control/ANSI bytes the same way
        // server-controlled output already is (see format.js), and hint at
        // the unsupported `=` form instead of printing its value.
        const name = key.split("=", 1)[0];
        const hint = key.includes("=") ? " (the --flag=value form isn't supported; use --flag value instead)" : "";
        throw new UsageError(`Unknown flag: --${sanitizeText(name)}${hint} (see --help for supported options).`);
      }
      let value;
      if (booleanSet.has(key)) {
        value = true;
        i++;
      } else {
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          value = next;
          i += 2;
        } else {
          value = true;
          i++;
        }
      }
      if (repeatableSet.has(key)) {
        (result[key] ??= []).push(value);
      } else {
        result[key] = value;
      }
    } else {
      result._.push(a);
      i++;
    }
  }
  return result;
}
