import { login } from "./login.js";
import { whoami } from "./whoami.js";
import { brand } from "./brand.js";
import { draft } from "./draft.js";
import { schedule } from "./schedule.js";
import { publish } from "./publish.js";
import { status } from "./status.js";
import { insights } from "./insights.js";
import { list } from "./list.js";
import { score } from "./score.js";
import { metrics } from "./metrics.js";
import { search } from "./search.js";
import { connections } from "./connections.js";
import { submit } from "./submit.js";
import { approve } from "./approve.js";
import { reject } from "./reject.js";
import { pending } from "./pending.js";
import { history } from "./history.js";
import { credits } from "./credits.js";
import { capabilities } from "./capabilities.js";
import { whatsNew } from "./whatsNew.js";
import { studio } from "./studio.js";
import { deleteItem, duplicate, regenerate } from "./items.js";
import { slots } from "./slots.js";
import { workspaces } from "./workspaces.js";
import { webhooks } from "./webhooks.js";
import { rss } from "./rss.js";
import { goals } from "./goals.js";
import { assistant } from "./assistant.js";

/**
 * The core loop, in order, plus supporting commands. `aliases` are older/
 * alternate names kept for muscle memory and backwards compatibility;
 * `sdm <alias> --help` shows the canonical command's help.
 *
 * `approve` (ASOS-57): there used to be a separate `approve` command that
 * was only ever a plain alias of `publish` (a prior review called that
 * misleading — `approve` implied a server-side approval it never recorded).
 * `approve` is now a real command that calls
 * `POST /api/v1/items/{id}/approve` (ASOS-23.2) and genuinely records an
 * approval, alongside `submit`/`reject`/`pending`/`history` for the rest of
 * the review workflow — so it is a top-level command here, not an alias.
 */
export const commands = [
  login,
  whoami,
  brand,
  draft,
  submit,
  approve,
  reject,
  pending,
  history,
  regenerate,
  duplicate,
  deleteItem,
  slots,
  schedule,
  publish,
  status,
  insights,
  goals,
  assistant,
  list,
  score,
  metrics,
  search,
  connections,
  workspaces,
  webhooks,
  rss,
  credits,
  capabilities,
  whatsNew,
  studio,
];

const aliases = {
  create: "draft",
  voices: "brand",
  get: "status",
};

export function findCommand(name) {
  const canonical = aliases[name] ?? name;
  return commands.find((c) => c.name === canonical);
}

export { aliases };
