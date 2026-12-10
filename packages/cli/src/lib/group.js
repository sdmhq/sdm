import { parseFlags } from "./flags.js";
import { UsageError } from "./http.js";
import { sanitizeText } from "./format.js";

/**
 * A command with subcommands, such as `sdm webhooks list`, the way `sdm studio` works (ASOS-873). With no subcommand,
 * or only flags, the first subcommand runs (each group lists first). Each subcommand is
 * `{ name, usage, summary, help, allowed?, repeatable?, boolean?, run(flags, ctx) }`.
 */
export function group({ name, summary, intro, subcommands }) {
  const COL = 52;
  const help = `Usage: sdm ${name} <command> [options]

${intro}

Commands:
${subcommands.map((s) => {
  const left = `  ${s.usage}`;
  return left.length + 2 > COL ? `${left}\n${" ".repeat(COL)}${s.summary}` : left.padEnd(COL) + s.summary;
}).join("\n")}

"sdm ${name} <command> --help" shows one command's options.`;
  const find = (sub) => subcommands.find((s) => s.name === sub);
  return {
    name,
    summary,
    usage: `sdm ${name} <command> [options]`,
    /** ASOS-990.1: listed so the capability catalog's completeness test can see every subcommand. */
    subcommands,
    help,
    helpFor(args) {
      const sub = find(args[0]);
      return sub ? `Usage: ${sub.usage}\n\n${sub.help}` : help;
    },
    async run(args, ctx) {
      const [first, ...rest] = args;
      const implicit = first === undefined || first.startsWith("--");
      const sub = implicit ? subcommands[0] : find(first);
      // Never echo a `--flag=value` token whole: it may carry a secret (see lib/flags.js). A flag goes to the default.
      if (!sub) throw new UsageError(`Unknown ${name} command: ${sanitizeText(first)} (see sdm ${name} --help).`);
      const flags = parseFlags(implicit ? args : rest, {
        allowed: [...(sub.allowed ?? []), ...(sub.boolean ?? [])],
        repeatable: sub.repeatable ?? [],
        boolean: sub.boolean ?? [],
      });
      return (await sub.run(flags, ctx)) ?? 0;
    },
  };
}

/** The positional arguments a subcommand needs, in order, or a usage error that names the first one missing. */
export function positionals(flags, names, usage) {
  return names.map((what, i) => {
    const v = flags._[i];
    if (typeof v !== "string" || v.trim() === "") throw new UsageError(`Missing <${what}>. Usage: ${usage}`);
    return v;
  });
}

/** A flag's text value; `undefined` when it is absent, a usage error when it was given with no value. */
export function textFlag(flags, key) {
  const v = flags[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.trim() === "") throw new UsageError(`--${key} needs a value.`);
  return v;
}
