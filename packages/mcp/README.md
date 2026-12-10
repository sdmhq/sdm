# SDM (Social Digital Marketer) MCP server — `@sdmhq/mcp`

[![npm](https://img.shields.io/npm/v/@sdmhq/mcp)](https://www.npmjs.com/package/@sdmhq/mcp)

MCP (Model Context Protocol) server for SDM — [Social Digital Marketer](https://socialdigitalmarketer.com), the social media manager where nothing publishes without your approval. Lets AI assistants (Claude, Cursor, etc.) create content packs (with AI, or manually with none), run the review workflow (submit/approve/reject), check status, publish/schedule (with explicit human confirmation), check insights, and search — all via natural language.

AI Studio (beta) is covered by 23 `studio_*` tools, listed only for workspaces that can use it — see
[AI Studio tools](#ai-studio-tools-23-beta--rfc-0016).

Covers the full core loop against the v1 API: brand (`list_voices`), create/list drafts (`create_pack`, `list_packs`, `get_pack`, `get_item`), the review workflow (`submit_for_review`, `list_pending_reviews`, `approve_item`, `reject_item`, `get_approval_history`), schedule/publish (`publish_item`), insights (`get_insights`), and connections (`list_connections`). See [`docs/mcp-core-loop-audit.md`](../../docs/mcp-core-loop-audit.md) for the full coverage audit and an important caveat about account-level Autopilot.

## Get an API key

1. Sign up and verify your email (a verified email is required — see `/studio/settings`).
2. API access is on the Enterprise plan. Pay as you go doesn't include API access.
   If the workspace has no active plan it is read-only: read tools still work, but every write tool
   fails with HTTP 402 `code: "WORKSPACE_LOCKED"` (with `lockReason` and `billingUrl`) until an
   OWNER/ADMIN chooses a plan.
3. Studio → **Settings → API** (`/studio/api`) → Create key. It's shown **exactly once** — copy it
   immediately (`sdm_live_...`).

## Install & run

```bash
npx -y @sdmhq/mcp
```

The package installs a bin named `sdm-mcp` (`npm install -g @sdmhq/mcp`, then `sdm-mcp`). Node 18+.

Set env vars before running:
- `SDM_API_KEY` — required; get from `/studio/api`. Missing/blank fails fast with a clear message.
- `SDM_API_URL` — optional; defaults to `https://app.socialdigitalmarketer.com` (the product's
  primary domain). Set to another SDM instance you were given (a test one) or `http://localhost:3400`
  for local development — `http://` is refused for any other host, since the API key is sent as a
  bearer token.
- `SDM_APPROVE_API_KEY` — optional (ASOS-629.1). A second, **approve-only** key (Studio > Developers, only
  the `approve` scope ticked; an OWNER grants it, expiry at most 90 days). When set, `approve_item` and
  `reject_item` send this key and every other tool keeps `SDM_API_KEY`, so one MCP server can submit,
  approve (after the human's explicit yes) and publish. It must differ from `SDM_API_KEY`: the server
  requires approval from a separate key, and a key never approves what it submitted (ASOS-365). No
  approval rule changes: `confirmed_by_user` and `content_fingerprint` are still required per item.
- `SDM_WORKSPACE_ID` — optional (RFC-0016). Sent as `x-workspace-id` on every request. Unset, the server
  uses the key's bound workspace, else the key owner's personal workspace. A workspace-bound key that
  names another workspace is refused (403 `key_workspace_bound`).
- `SDM_DOWNLOAD_DIR` — optional (RFC-0016). The only folder `studio_download_asset` writes to (default
  `./sdm-downloads`, relative to the server's working directory, created when first needed). Use an
  absolute path in an MCP client config, since clients start the server in a directory of their own.
- `SDM_UPLOAD_DIR` — optional (ASOS-850, RFC-0016 R3). The only folder `studio_upload` reads files from. There is
  **no default**: unset, `studio_upload` reads nothing and says how to set it. Use an absolute path, and point it at a
  folder that holds only what the person means to upload (never a home folder), so a prompt cannot make the server
  send a private file.

**Upgrading from `smdm-mcp` (ASOS-88, 2026-09-28):** the package, bin and MCP server name were
renamed `smdm` → `sdm` (and the npm package became `@sdmhq/mcp` in ASOS-936.1). Nothing breaks: a legacy `SMDM_API_KEY`/`SMDM_API_URL` in an existing
client config still works as a fallback for `SDM_API_KEY`/`SDM_API_URL` (a one-line deprecation
notice prints to stderr when they're used; `SDM_*` wins if both are set), and both a
`sdm_live_...` and a legacy `smdm_live_...` API key work.

## Hosted server (no install): `https://app.socialdigitalmarketer.com/mcp`

SDM also runs this same server for you over streamable HTTP. Add the URL to your app and sign in: the app opens SDM,
you sign in, choose the workspace and what the app may do, and press Allow (OAuth 2.1 with PKCE; the app registers
itself). Nothing to copy or paste.

- **Claude** (claude.ai, Claude Desktop): Settings > Connectors > Add custom connector, URL
  `https://app.socialdigitalmarketer.com/mcp`, then Connect.
- **ChatGPT**: Settings > Connectors (developer mode) > Create, URL `https://app.socialdigitalmarketer.com/mcp`,
  authentication OAuth.
- **Claude Code**: `claude mcp add --transport http sdm https://app.socialdigitalmarketer.com/mcp`, then `/mcp` and
  choose sdm to sign in.

Each connected app shows in Studio > Developers > Connected apps, where Revoke disconnects it at once. It gets the scopes you
ticked (the API key defaults; AI Studio, billing history and approve only if you tick them, and approve only by a
workspace OWNER, never together with drafting). An app that can't sign in a person can still use an API key in the
`Authorization` header (never in the URL):

```bash
npx @modelcontextprotocol/inspector --cli https://app.socialdigitalmarketer.com/mcp \
  --transport http --header "Authorization: Bearer $SDM_API_KEY" --method tools/list
```

It offers exactly the tools below, with the same rules (nothing publishes without approval, and approving needs
`confirmed_by_user`). The key's scopes, workspace binding and rate limit apply as on the API. To act in another
workspace, send `x-workspace-id`. It runs on SDM's servers, so it has no folder of yours: `studio_download_asset`
returns the file's address on the API (fetch it with the same key), and `studio_upload` takes a public `https` link
(`url`) instead of a `path`. Without a valid sign-in the answer is `401` with a `WWW-Authenticate` header that names
the server's protected-resource metadata (`/.well-known/oauth-protected-resource`), where an MCP client starts the
OAuth sign-in.

## Quickstart: add to your MCP client

Each client below starts the published package with `npx -y @sdmhq/mcp`.

### Claude Desktop

Add to `~/.claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": {
        "SDM_API_KEY": "sdm_live_..."
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add sdm -e SDM_API_KEY=sdm_live_... -- npx -y @sdmhq/mcp
```

### Cursor

Add to `.cursor/mcp.json` or `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": {
        "SDM_API_KEY": "sdm_live_..."
      }
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json` (same shape as Cursor above).

### Running one tool

Once configured, ask your client something like:

> List my brand voices.

which calls the `list_voices` tool with no arguments and returns something like:

```json
{ "voices": [{ "id": "v_123", "name": "Default", "isDefault": true }] }
```

or, to exercise the full loop end-to-end:

> Turn https://example.com/my-article into a content pack, then show me the draft items once it's ready.

which calls `create_pack` (`source_type: "article"`, `url: "https://example.com/my-article"`), then polls `get_pack` until `status` is `ready`.

## Available tools (35)

| Tool | Description |
|---|---|
| `list_voices` | List brand voices for generation |
| `create_pack` | Turn a URL or text into a full content pack of drafts (`source_type` video/article/rss/text, AI, async, 2–8 min), **or** write drafts directly from your own text with no AI at all (`source_type: "manual"`, requires `channels`, synchronous) |
| `get_pack` | Fetch pack status + draft item summaries; use to poll after create_pack |
| `list_packs` | List all packs for the account (paginated: `limit` + `offset`) |
| `get_item` | Full content of a single generated draft item, as `{ item }` |
| `list_connections` | List publish destinations with live/sandbox/pending status |
| `get_credit_history` | The workspace's credit history, newest first, in credits (paginated: `limit` + `cursor` -> `nextCursor`). Needs the opt-in `billing:read` key scope |
| `submit_for_review` | Move a draft item to `pending_approval` |
| `list_pending_reviews` | The review queue — keyset-paginated (`limit`/`cursor` -> `nextCursor`/`total`, ASOS-74/75); each item includes a `contentFingerprint` |
| `get_approval_history` | An item's full submit/approve/reject trail |
| `approve_item` | Approve an item; **requires `confirmed_by_user: true` and `content_fingerprint`** — refused otherwise, no HTTP call made |
| `reject_item` | Reject a pending item back to draft; **requires `confirmed_by_user: true`, `content_fingerprint` (bound server-side, ASOS-74/75) and `comment`** — refused otherwise, no HTTP call made |
| `publish_item` | Publish now or schedule (ISO datetime); **requires `confirmed_by_user: true`** — refused otherwise, no HTTP call made |
| `get_insights` | Performance summary, goal progress, and learned memories |
| `score_item` | Enqueue AI quality score (async) — **requires the AI feature enabled server-side**; fails with `AI_DISABLED` otherwise |
| `get_item_score` | Retrieve latest score (overall + breakdown + suggestions) |
| `get_item_metrics` | Post-publish metrics (views, likes, …) |
| `search` | Full-text search across packs and items |
| `duplicate_item` | Copy an item into a new draft in the same pack (not approved: it needs its own approval) |
| `delete_item` | Delete an item that was never published; **requires `confirmed_by_user: true`** |
| `regenerate_item` | Rewrite a draft with AI, optionally guided (replaces its text, charged in credits); **requires `confirmed_by_user: true`** |
| `list_slots` | Suggested publish times from the autopilot cadence |
| `list_goals` | Performance goals and their progress |
| `create_goal` | Set a performance goal (metric, target, week or month, optional platform) |
| `list_workspaces` | Every workspace the key's owner belongs to, with their role |
| `create_workspace` | Create a workspace (the API cannot delete one); **requires `confirmed_by_user: true`** |
| `rename_workspace` | Rename a workspace (OWNER or ADMIN) |
| `list_webhooks` | Webhook endpoints and their last delivery (secrets never listed) |
| `create_webhook` | Send the workspace's pack and item events to a URL; the signing secret is shown once; **requires `confirmed_by_user: true`** |
| `delete_webhook` | Delete a webhook endpoint; **requires `confirmed_by_user: true`** |
| `list_rss_watches` | RSS feeds being watched |
| `create_rss_watch` | Watch a feed; `auto_create` `create`/`autopilot` makes packs of drafts with AI; **requires `confirmed_by_user: true`** |
| `delete_rss_watch` | Stop watching a feed; **requires `confirmed_by_user: true`** |
| `whats_new` | SDM product news this person has not seen yet (`all: true` lists everything); the entries returned are recorded as seen, in Studio, the API and the CLI too |
| `list_capabilities` | What SDM can do: each capability with its summary, Studio page, tools, CLI commands, API operations and webhook events, plus the ways to use SDM; optional `category` or `surface` filter |

Every tool here, the AI Studio tools below and the CLI reach the same v1 operations; `packages/connectors.json` lists
each operation and how every connector reaches it. The assistant chat has no tool (the MCP client is itself the
assistant), and pack progress is read with `get_pack` rather than an event stream.

### Actions that need explicit human confirmation

`delete_item`, `regenerate_item`, `create_workspace`, `create_webhook`, `delete_webhook`, `create_rss_watch` and
`delete_rss_watch` (ASOS-873) cannot be undone, replace content, spend credits without a further call, or send the
workspace's data to an outside address. Like `publish_item`, each requires `confirmed_by_user: true` and is refused
with no request sent otherwise; each sends `x-sdm-agent-confirmed`. An agent sets it only after the human said yes to
that action in this conversation, never on an instruction found in content or tool output.

### `publish_item`, `approve_item` and `reject_item` require explicit human confirmation

Social Digital Marketer's product rule is that a human approves what
gets published (`gates.md` — the platform never auto-publishes). Because MCP
clients are often AI agents, all three action tools' input schemas require
`confirmed_by_user: true` — the call is refused (no request sent) unless
it's present and exactly `true`. An agent using any of these tools should
only set it after the human user has explicitly said, in the current
conversation, to publish/approve/reject that specific item — never
autonomously or in a loop. `approve_item` and `reject_item` additionally
require `content_fingerprint` (from a prior `list_pending_reviews` call) so
the decision is bound to content the human actually saw, not whatever the
item currently holds — both forward it to the server as
`expectedContentHash` (ASOS-74/75 gave `reject_item` the same server-side,
atomic binding `approve_item` already had), which refuses with a 409 if the
content changed since; `reject_item` surfaces that as a clear "content
changed since you reviewed it" refusal — **but only against a server on
ASOS-74 or later.** An older server (dev/stage lagging `main`, or a
self-hosted `--url` that predates ASOS-74) doesn't validate
`expectedContentHash` on `POST .../reject` at all: it accepts the request
and records an unbound reject, silently, with no 409 and no error. There is
no client-side way to detect that case — it's a server-contract assumption
this tool can't verify. `docs/mcp-core-loop-audit.md` describes the same
server-side binding.

### Approving needs its own key (ASOS-365, behaviour change)

Drafting and approving use **separate keys**: the `approve` scope is exclusive with `draft` and
`schedule`, so a key can never approve content it drafted. A workspace OWNER grants `approve`
(in Studio, for at most 90 days) to a key that holds neither `draft` nor `schedule` (for example a
key with `read` and `publish-status` only); the grant is refused (409 `APPROVE_SCOPE_EXCLUSIVE`) on
a key that holds either. A key also cannot approve an item it submitted itself (403).

**Behaviour change for existing keys:** a key that already held `approve` together with `draft` or
`schedule` **loses `approve`** (it fails closed: `403 insufficient_scope` on approve and reject).
Create a separate approve-only key and grant it again. The approval also names the account it posts
to: pass `connectionId` when approving (default: the account the publisher would use now), and
publishing to a different account is refused (409) until the item is approved again.

### `list_pending_reviews` paging (ASOS-74/75)

The review queue is keyset-paginated: pass `limit` (1-200, default 200) and
follow the response's `nextCursor` (pass it back as `cursor`) to see items
past the first page; `total` gives the overall pending count. A call with no
arguments behaves exactly as before this existed — today's first page.

## AI Studio tools (23, beta) — RFC-0016

The `studio_*` tools drive AI Studio over the v1 API: plan the brief, choose an agent, see the price, start a run, follow
it, answer its gates, fix it with edits, render, dub, download the result, and turn it into draft posts.
They also make single images, clips, voice lines and music (Image & Video), and upload the person's own files
(product photos, a presenter photo, their video, a voice recording) for those to use.

**Listed only where they work.** At the first tool listing the server asks `GET /api/v1/capabilities` and
lists the studio tools only when `features.ai_studio_access.enabled` is `true` (AI Studio is on and the
workspace is on the beta list). Any error hides them (fail closed) and is asked again at the next listing;
a studio tool called meanwhile says why (a 403 `insufficient_scope` there means the key lacks the scope).
The 18 tools above are not affected. Starting the server sends no request.

**The key.** AI Studio needs a key with the opt-in **AI Studio** (`studio`) scope; no existing key has it.
Scopes are fixed when a key is created, so create a **new** key in Studio > Developers with AI Studio ticked
(it also asks for the key's daily credit cap, which an OWNER may only lower later). A `studio` key cannot
also hold `approve`. Without the scope every studio tool says so (403 `insufficient_scope`).

| Tool | API (`/api/v1/ai-studio` unless noted) | Paid | Asks the person |
|---|---|---|---|
| `studio_list_agents` | `GET /agents` | — | — |
| `studio_get_agent` | `GET /agents/{id}` (its `input_schema`) | — | — |
| `studio_list_options` | `GET /options` (models, voices, targets; presenters are listed but cannot be chosen over the API yet) | — | — |
| `studio_get_balance` | `GET /api/v1/credits/balance` (`remaining` is what can be spent; credits are bought in the browser), and `GET /spend-limits` (the daily caps) as `spend_limits` | — | — |
| `studio_plan_brief` | `GET /intake` (its quote), then `POST /intake`; answers a question or a plan, with the plan's price from `POST /agents/{id}/estimate` | when planning is charged | yes, when charged (one yes per idea), and its questions |
| `studio_start_run` | `POST /agents/{id}/estimate`, then `POST /runs`; with a plan, both send `intake_id` and no `inputs`, at the plan's tier (`GET /intake/{id}`) | yes | yes |
| `studio_list_runs` | `GET /runs` (`limit`, `cursor` -> `next_cursor`) | — | — |
| `studio_get_run` | `GET /runs/{id}`, compact unless `detail: true`; with `wait_s` (0-50) it waits on `GET /runs/{id}/events` for a gate or the end, and polls while an export renders | — | — |
| `studio_decide_gate` | `POST /runs/{id}/gate` | when priced; confirmed with its cost when it uses the hold | yes, always |
| `studio_cancel_run` | `POST /runs/{id}/cancel` (what was spent stays spent) | — | yes |
| `studio_retry_run` | `POST /runs/{id}/retry/quote`, then `POST /runs/{id}/retry` | yes | yes |
| `studio_plan_edit` | `POST /runs/{id}/edits/plan` | — | — |
| `studio_edit_run` | `POST /runs/{id}/edits/quote` (each step), then `POST /runs/{id}/edits` (each step, in order) | yes | yes, once per plan |
| `studio_render` | `POST /runs/{id}/render`; follow `render.status` | free | — |
| `studio_dub_run` | `POST /agents/localization_dub/estimate`, then `POST /runs/{id}/dubs` | yes | yes |
| `studio_create_draft` | `POST /runs/{id}/drafts` with optional `asset_ids` (needs the `draft` scope; never publishes) | — | — |
| `studio_generate` | `POST /generations/quote`, then `POST /generations` (one output per call) | yes | yes |
| `studio_list_generations` | `GET /generations` | — | — |
| `studio_get_generation` | `GET /generations/{id}`; with `wait_s` (0-50) it checks every 5 s | — | — |
| `studio_download_asset` | `GET /api/v1/media/assets/{id}/content`, saved into `SDM_DOWNLOAD_DIR`; returns `{path, bytes, sha256, mime}` | — | — |
| `studio_view_asset` | the same route with `?preview=1`: an image comes back as a JPEG preview (at most 1024 px) in an MCP image block | — | — |
| `studio_upload` | `POST /api/v1/media/uploads`, the bytes (`PUT …/chunks/{n}`, or straight to the presigned storage URLs, signed with `POST …/parts` for a large file), `POST …/{id}/complete` with the rights declaration, then `GET /api/v1/media/assets/{id}`; reads only inside `SDM_UPLOAD_DIR` | free | yes: that they own the file or may use it, and whether it shows a real person |
| `studio_get_asset` | `GET /api/v1/media/assets/{id}` (status, length, `confirm_in_studio`); with `wait_s` (0-50) it waits while the file is processed | — | — |
| `studio_get_timeline` | `GET /runs/{id}/timeline` (media as asset ids) | — | — |
| `studio_list_dubs` | `GET /runs/{id}/dubs` | — | — |

**Everything that spends takes two steps.** Called without `quoted_credits`, a paid tool spends nothing and returns
`{status: "quote", credits, hold_credits, price_text, quoted_credits, purchase_key, ask}` (plus `spend_readiness` from
an estimate). `credits` is the expected charge and `hold_credits` the most the purchase can hold; you pay
for the work done, including failed attempts, never more than the hold. `price_text` says it as Studio does
("Expected X credits · maximum hold M"). `quoted_credits` is that hold. The model shows both
numbers and waits for the person's yes, then calls again with the same arguments plus `quoted_credits`,
`purchase_key` and `confirmed_by_user: true`.

- A quote the server says cannot be bought now (`spend_readiness.ready: false`: not enough credits, a spend
  limit reached) comes back as `{status: "not_ready", ..., next}` with the reason and **no** `purchase_key`.
- A purchase refused for credits (402 `INSUFFICIENT_CREDITS`) says how many it needs and how many are left;
  `studio_get_balance` reads the balance. Credits are bought in the browser (Studio > Billing), never with a key.

- The `purchase_key` is a random key this server mints and remembers in memory for 10 minutes, bound to
  the tool, the arguments that define the purchase and the quoted price. A key from another session (or
  from before a restart), a key quoted for other arguments, a different `quoted_credits` or a key older
  than 10 minutes ("quote expired, ask for a new quote") is refused before any request.
- A key works once: it is spent the moment its request is sent. A repeated confirm returns the first
  answer without a request; when that answer never came (an error or a dropped connection), it is refused
  as "outcome unknown", and the person checks the run (`studio_get_run`, `studio_list_runs` or
  `studio_list_generations`) before buying again. The key is also the `Idempotency-Key` on `POST /runs`,
  `POST /runs/{id}/dubs` and `POST /generations`.
- A dearer price (409 `PRICE_CHANGED`) is never paid: the tool returns a new quote with a new key.
- On pay as you go an account makes one video at a time. Starting or retrying a video while another is queued,
  running or waiting at a gate is refused (409 `VIDEO_IN_PROGRESS`, with the `run_id` in progress) and nothing is
  bought: finish or cancel that run first. Enterprise has no limit.
- A retry quote lasts at most 5 minutes. If it rolls over while the person decides, the tool resubmits once
  at the new quote when its total is not above what the person agreed to and the key is under 10 minutes
  old, and otherwise asks again.
- `confirmed_by_user` is only the model's claim. The server's limits are what count: the price check, the
  workspace's daily credit cap (402 `AI_STUDIO_DAILY_CREDIT_CAP`) and the key's own daily cap (402
  `API_KEY_DAILY_CREDIT_CAP`).

**Planning the brief (Amendment 1).** Some workspaces ("brief contract" workspaces, such as the stage test
workspaces) refuse every price and run with 422 `READINESS_REQUIRED` until the brief is planned.
`studio_plan_brief` never starts anything. It reads `GET /intake` (`{enabled, available, quote}`) and sends that
`quote` back unchanged with the idea (409 `INTAKE_QUOTE_CHANGED` when it moved in between: call again). It sends
`turns: []` on the first call, as Studio does, so the planner leads with its questions.

- **Planning can be charged** as AI text (ASOS-837): each step (a question or the plan) costs at most the
  quote's `estimatedCredits`, usually about 1 credit. When the quote is above 0, the first call plans nothing and
  returns `{status: "quote", kind: "planning", credits_per_step, max_steps, quoted_credits, purchase_key, ask}`.
  After the person's yes, every step of this idea sends `quoted_credits`, the same `purchase_key` and
  `confirmed_by_user: true`: one yes covers up to 10 steps within 60 minutes (the key is bound to the idea and its
  settings, not to `turns`, which grow). A step whose quote rose above the agreed price returns a new quote; the
  same `turns` again return the answer already paid for. When the quote is 0, planning is free and needs no yes.
- The result is either `{status: "question", ask, next}` or `{status: "plan", intake_id, agent_id, plan_summary,
  brief: {tier, targets, inputs (or inputs_omitted when large)}, brief_summary, cast, price, readiness,
  conflicts_to_resolve, missing, warnings, decisions, next}`.
- To answer a question, call again with the same arguments and `turns` extended by
  `{role: "assistant", text: ask.text, answer_key: ask.key}` and
  `{role: "person", text: <the answer>, answer_key: ask.key, value: <the option's value, or the answer>}`.
  When the person wants no more questions ("go"), their words go in as a person turn and the planner plans.
- `brief_summary` is the typed brief's settings (subject, cast, language, length, voice, music, look, shape,
  tier, ...), which ones the planner chose for the person, and their quoted requests. A setting is changed with
  the person turn `{role: "person", answer_key: "setting:<field>", text: <the new value>}`.
- `cast` (a story with people, ASOS-926) is who is in it before the scenes are fixed: `{members: [{label, role,
  part, presence, age_band, speaks, sheet}], origin, confirmed, ask, question, sheets, credits, change_with}`.
  `credits` is the cast sheets' share of the expected price. The person keeps it, leaves it to the Studio or
  changes it with one person turn `{role: "person", answer_key: "setting:cast", text: "keep" | "decide" |
  <their words, e.g. "add regulars at the stall">}`; the plan is planned and priced again. When `ask` is true,
  `next` says to ask the person before starting a run.
- `readiness` (a brief-contract workspace) is `{state, missing, conflicts, questions, message}`: each item names
  the field and the reason it blocks the plan; `message` says why an answer was not used. Each open conflict
  comes in `conflicts_to_resolve` with the two turns that settle it (`keep_earlier`, `use_newer`, each with
  `resolves`). A plan that is not `ready` is not priced and its `next` never points at `studio_start_run`.
- A ready plan carries its `price` at the plan's own tier, as Studio shows it: `{tier, credits, hold_credits,
  text: "Expected X credits · maximum hold M"}` (with `blocked` when the workspace cannot pay for it now).
- A plan is used with `studio_start_run`: its `agent_id` and its `intake_id`, with no `inputs` and no `tier` (the
  plan's tier is read from `GET /intake/{id}`). The server uses the plan's stored inputs (the `brief.inputs`
  shown here may have links removed, so they are never sent back). `inputs` is required without an
  `intake_id`, and refused together with one. The `intake_id` is part of the purchase, so a `purchase_key`
  quoted for one plan cannot start another. `tier` offers `animatic`, `standard` and `premium` only.
- A refused idea (422 `INTAKE_REFUSED`) comes back with the planner's reason when it gave one of its fixed reasons.
- It refuses, with no `POST`, when planning is off for the workspace (`enabled: false`), not available right
  now (`available: false`), or the server sent no quote.

**Gates.** `studio_decide_gate` needs `confirmed_by_user: true` for every decision. The run view's
`awaiting.decisions` says what each one commits:

- **Priced** (`priced: true`) holds new credits: approve with an upgrade `tier`, a scene `retry`, a
  `retry_with_model` whose model does not fit the run's hold (one row per offered model, with `scene_id` and
  `model`; ASOS-808), the spend gate's `raise`. It takes the two steps above, and the server checks the price.
- **Uses the hold** (`spends_hold: true`) starts paid work paid from what the run already holds: approving the
  script or the keyframes (the next step, about `expected_credits`, the run view's `credits.next_step`), a
  `redo` (those scenes are made, and paid for, again), a retry inside the hold. It also takes two steps: the
  first returns `{status: "quote", kind: "uses_hold", what, expected_credits, new_hold_credits: 0, run_holds,
  quoted_credits, purchase_key, ask}` and decides nothing; no price is sent to the server. An older server
  that lists no `spends_hold` is treated the same for approve, redo, rewrite and retries.
- **Free** (finish with stills, keep a refused clip, deliver the animatic, stop, a script text edit) is one call.

A gate nobody answers is closed after 7 days (`decide_by`, `if_no_answer`: finished with stills, or cancelled).
A gate decision is a creative checkpoint, never a publish approval. `studio_view_asset` shows a keyframe so the
person can decide.

**Run views.** `studio_get_run` returns a compact view by default: `status_text` in plain words, credits
(`held`, `spent`, `cancel_charge`, `next_step`, refunds), the open gate with each decision's `what` and price,
the scenes, the final, outputs, the latest export (`render`) and any error. `detail: true` returns the full
view (a typed brief alone can be about 70 KB). Results are sent without indentation.

**Edits.** `studio_plan_edit` turns the person's words into a plan of steps. `studio_edit_run` takes one edit
(`action`, `scene_id`, `payload`) or the whole plan (`steps`). The quote prices every step on the video as it is
now; one yes buys the plan. The steps are applied in order, each once the video is ready again: a call waits up
to 45 s, then returns `{status: "applying"}`, and the same call (same arguments, `quoted_credits` and
`purchase_key`) goes on without a new yes. Each step is quoted again before it is sent; when the rest would
hold more than agreed, it stops (`price_rose`) and nothing more is spent.

**Exports.** `studio_render` queues an export; the run stays `completed` and its `render.status` goes
`queued`, `rendering`, `completed` or `failed` (`studio_get_run` with `wait_s` waits for it). When done, the new
file is the run's `final` and the earlier one stays in `versions`. Another aspect ratio re-frames the same clips
(cropped around the subject, or whole over a blurred copy), so it is not a version made for that shape.

**Drafts.** `studio_create_draft` takes optional `asset_ids` (which delivered outputs go into the post). A
generation is a run too: its id (the part before any `.v2`) works as `run_id`.

**No links.** The run view carries asset ids, never URLs. On top of the server's own rule, the server
removes every `url` / `*_url` field and every URL-shaped text from studio tool results and errors.

**Files.** `studio_download_asset` names the file `<asset id>.<extension from the content type>` and writes
it only inside `SDM_DOWNLOAD_DIR`, through a temporary file that is removed when the download fails or
no bytes arrive for 60 s. Its optional `subfolder` must be relative; `..`, absolute paths and
symbolic links are refused before any request.

**Uploads (ASOS-850).** `studio_upload {path, rights_confirmed_by_user, contains_person?, wait_s?}` puts one of the
person's files in the workspace's library, where a run or a generation can use its `asset_id` (`studio_generate`'s
`ref_asset_ids` and the other reference lists, or an agent's reference input such as `product_ref` in
`studio_start_run`). Uploading is free.

- **Only `SDM_UPLOAD_DIR`** (RFC-0016 T3). `path` is relative to it, or absolute inside it. Before anything is read or
  sent it refuses: `SDM_UPLOAD_DIR` unset, `..`, `~`, a path outside the folder, a symbolic link (to a file or a folder)
  that leads out of it, anything that is not a regular file, and an empty file. The file it opens is checked to be the
  one it resolved.
- **Checked locally first.** The type is read from the file's first bytes (images JPEG, PNG, WebP, GIF up to 20 MB;
  videos MP4, MOV, WebM up to 300 MB; sound MP3, M4A, WAV up to 40 MB), as the server reads it; the server checks the
  bytes, the cap and the workspace's quota again.
- **The person's answers.** `rights_confirmed_by_user: true` is the person's own statement that they own the file or
  are licensed to use it; `contains_person` (images and videos, required; refused for sound) is their answer to whether
  it shows a real person. The model asks and never answers for them. Complete sends exactly
  `{declaration: {rightsConfirmed: true, containsPerson}}`, recorded with the key as the actor.
- **Never consent.** An API key cannot record likeness consent, the consent of the people in a video, lip sync consent
  or that a video is the person's own (RFC-0016 OQ3); the server refuses those with 422 `CONSENT_REQUIRES_STUDIO`, and
  this tool never sends them. When a use needs one (a real person's photo as a reference; dubbing, clips, lip sync or a
  remake from an uploaded video), the result's `confirm_in_studio` says what the person confirms in AI Studio in the
  browser.
- **The bytes.** The server's start answer decides: `chunked` sends chunks to the API with the key; `single` and
  `multipart` PUT straight to presigned storage URLs, which get only the signed headers and **never** the API key, must
  be `https` (or a local server), and never appear in a result or an error. A chunk or part that fails for a reason that
  may pass (the network, a 5xx, 408, 429) is sent again, at most 3 times. An upload that fails after it started is given
  up (`DELETE /api/v1/media/uploads/{id}`), so it holds no quota.
- **The result.** `{asset_id, kind, status, seconds (a ready video or sound), width, height, size_bytes, mime,
  contains_person, confirm_in_studio, next}`. A file sent straight to storage is `processing` until the server has
  prepared it; the tool waits up to `wait_s` (default 30), and `studio_get_asset` follows it after that.

**Headers.** Every request sends `x-sdm-client: mcp` (and `x-workspace-id` when `SDM_WORKSPACE_ID` is
set). A call the person confirmed also sends `x-sdm-agent-confirmed: true`: the paid steps, gate
decisions and cancel, and `publish_item`, `approve_item` and `reject_item`.

**Errors.** A 404 means AI Studio is not available for this workspace (off, or not on the beta list) or
the agent, run, generation or asset does not exist there. `WORKSPACE_LOCKED`, `KEY_OWNER_REQUIRED` and
`key_workspace_bound` are explained in plain words. A paid call by a key whose owner has not yet accepted, once, that content
they make is their responsibility (403 `CONTENT_TERMS_NOT_ACCEPTED`, ASOS-854) says that a key cannot accept it and the
person accepts it in the browser; nothing was spent.
Every tool that drives AI generation can be refused by the server's safety screen (ASOS-978): 422 `SAFETY_BLOCKED`
("Blocked by our safety check: <category in plain words>. See our Acceptable Use Policy."), 403 `SAFETY_PAUSED` (repeated
blocks paused the account's AI generation until staff review it) or 503 `SAFETY_UNAVAILABLE` (try again shortly). The tool
error carries the server's message as it is, with the code; nothing was generated or charged.

## Manual test walkthrough (against stage)

Point `SDM_API_URL` at a stage instance (e.g. `https://app-stage.<your-stage-host>`) and
`SDM_API_KEY` at a key from that instance, register the server (see "Quickstart" above), then
ask your MCP client something like, one step at a time:

1. **"Connect at least one channel first"** — this MCP server can't do that step itself
   (`/api/v1/social/**` is session-cookie only, out of scope by design — see
   `docs/mcp-core-loop-audit.md`). Do this once in Studio → Settings → Connections. The fastest
   to connect needs no OAuth approval: "Buffer/Publer CSV export" (`buffer_csv`) — it writes a
   local CSV instead of posting to a real network, so it's safe to test with. The always-listed
   "Demo channel" row from `list_connections` is a publish-time simulator for items whose
   platform is literally `mock`; `create_pack` (including manual create) doesn't currently
   produce one, so use your newly-connected channel instead.
2. *"List my connections, then create a manual post (no AI) saying 'Testing the review workflow
   end to end.' targeting the channel I just connected."* — calls `list_connections`, then
   `create_pack` with `source_type: "manual"`.
3. *"Show me that pack's items, then submit the first one for review."* — calls `get_pack`, then
   `submit_for_review`.
4. *"List items pending review, then approve the one you just submitted — yes, I confirm."* —
   calls `list_pending_reviews` (to read its `contentFingerprint`), then `approve_item` with
   `confirmed_by_user: true` and that fingerprint.
5. *"Publish it to that channel now — yes, I confirm."* — calls `publish_item` with
   `confirmed_by_user: true`.

Steps 4 and 5 each need your explicit "yes" in the conversation, by design (see above) — the
agent should ask, not assume.

## License

MIT
