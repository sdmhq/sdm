# SDM (Social Digital Marketer) CLI — `@sdmhq/cli`

[![npm](https://img.shields.io/npm/v/@sdmhq/cli)](https://www.npmjs.com/package/@sdmhq/cli)

The `sdm` command: a zero-dependency CLI for the SDM — [Social Digital Marketer](https://socialdigitalmarketer.com) API — the
whole core loop (login, brand, draft, submit, approve, schedule, publish, status, insights) from a
terminal or CI job. Requires Node 18+.

**A note on "approval is always required."** That's a hard product rule (see `CLAUDE.md` /
`gates.md`), and the server enforces it: every `POST /api/v1/items/:id/publish` call —
including from `publish`/`schedule` below — is refused with a `409` unless an OWNER/ADMIN has
approved that item's *current* content first (`approvedBy`/`approvedAt`, pinned to a content
hash; editing an approved item's content clears its approval). `sdm approve` (a real command,
not an alias — see below) performs that approval (`POST /api/v1/items/:id/approve`, ASOS-23.2).
On top of that server-side gate, this CLI *also* asks for a **local confirmation** on
`publish`/`schedule`: both refuse to call the API without either an interactive `y/N`
confirmation on a TTY, or an explicit `--confirm`/`--yes` flag in non-interactive use. That
local confirmation is a separate, additional check on top of the server-side approval, not a
substitute for it.

## Get an API key

1. Sign up and verify your email (a verified email is required — see `/studio/settings`).
2. API access is on the Enterprise plan. Pay as you go doesn't include API access.
   If the workspace has no active plan it is read-only: read commands still work, but every write
   command fails with HTTP 402 `code: "WORKSPACE_LOCKED"` (with `lockReason` and `billingUrl`) until
   an OWNER/ADMIN chooses a plan.
3. Studio → **Settings → API** (`/studio/api`) → Create key. It's shown **exactly once** — copy it
   immediately (`sdm_live_...`), then `sdm login` with it.

## Install

```bash
npm install -g @sdmhq/cli   # installs the `sdm` command
sdm --version
# or run without installing:
npx @sdmhq/cli <command>
```

## Quickstart: install -> login -> create, review, and publish a post

```bash
npm install -g @sdmhq/cli

# 1. Authenticate with an API key from /studio/api in the Studio.
sdm login
# Social Digital Marketer API key (sdm_live_...): ******************
# API URL [https://app.socialdigitalmarketer.com]:
# Logged in as sdm_live_ab…. Found 0 pack(s). Config saved to ~/.sdm.json.

# 2. See what channels you can post to (connect one in Studio first if this is empty).
sdm connections

# 3. Create a draft post manually — no AI needed, always works.
sdm draft "Ship day! Here's what shipped..." --type manual --channels <connectionId>
# Or generate one from a URL instead (needs the AI feature enabled server-side):
# sdm draft https://example.com/my-long-form-post --title "Launch day" --wait

# 4. Inspect the pack's items (each one is a platform-ready draft) and read
#    the content before confirming anything.
sdm status <packId>

# 5. Submit it for review, then approve it (OWNER/ADMIN — self-approval is
#    allowed by default). This is the server-side approval gates.md requires —
#    without it, step 7 below is refused with a 409.
sdm submit <itemId>
sdm approve <itemId>   # needs an approve-only key (ASOS-365); optional --connection <id>

# 6. (Optional) See what's still waiting on someone else's review, and an
#    item's full submit/approve/reject trail.
sdm pending
sdm history <itemId>

# 7. Schedule it to go out tomorrow morning. This asks for an interactive
#    y/N confirmation on a TTY (local only — see the note above).
sdm schedule <itemId> --at 2026-09-24T09:00:00Z

# Or publish right now instead (same local y/N confirmation):
sdm publish <itemId>
# In CI/scripts (no TTY), pass --confirm (or --yes) explicitly instead:
sdm publish <itemId> --yes

# 8. Check how it did once it's live.
sdm metrics <itemId>
sdm insights
```

## Commands (core loop, in order)

```
sdm login    [--api-key <key>] [--url <apiUrl>] [--insecure]      Authenticate and save credentials (~/.sdm.json)
sdm brand                                                         List brand voices
sdm draft    <url|text|-> [options]                                Create a content pack from a URL, text, or manually (--type manual)
sdm submit   <itemId>                                              Submit a draft item for review
sdm approve  <itemId> [--comment <text>] [--fingerprint <hash>] [--yes]  Approve an item so it can publish (OWNER/ADMIN)
sdm reject   <itemId> --comment <text> [--fingerprint <hash>] [--yes]  Reject a pending item back to draft (OWNER/ADMIN)
sdm pending  [--limit <n>] [--cursor <cursor>] [--all]             List items awaiting review
sdm history  <itemId>                                              Show an item's submit/approve/reject history
sdm schedule <itemId> --at <ISO> [--connection <id>] [--yes]      Schedule a draft item for a future time (local confirmation)
sdm publish  <itemId> [--connection <id>] [--yes]                 Publish an item immediately (local confirmation)
sdm status   <packId> [--follow]                                  Get pack status and its items (--follow: until it is ready)
sdm insights                                                      Performance summary, goal progress, assistant memories
```

Every command supports `--help` (or `-h`) for full usage, e.g. `sdm draft --help`.

## Supporting commands

```
sdm whoami                             Show current auth info (masked key, source, API URL)
sdm list [--limit N]                   List packs
sdm score <itemId> [--check]           Enqueue an AI quality score, or check the latest one
sdm metrics <itemId>                   Get post-publish metrics
sdm search <query> [options]           Full-text search across packs and items
sdm connections                        List publish destinations
sdm credits [--limit N] [--cursor C]   Show the workspace's credit history (credits only; key needs the opt-in billing:read scope)
sdm credits --balance                  The credits you can spend now (billing:read or studio scope)
sdm capabilities [--category <c>]      Everything SDM can do (and the command, tool and API call for each), then
                                       which features this workspace can use now (e.g. ai_studio_access)
sdm whats-new [--all] [--limit N]      SDM product news you haven't seen; marks it seen everywhere you read it
sdm studio <command> [options]         AI Studio (beta), see "AI Studio (beta)" below
sdm duplicate <itemId>                 Copy an item into a new draft (the copy needs its own approval)
sdm delete <itemId> [--yes]            Delete an item that was never published (asks first)
sdm regenerate <itemId> [--instruction <text>] [--yes]
                                       Rewrite a draft with AI: replaces its text, charged in credits (asks first)
sdm slots [--count N]                  Suggested publish times from your posting cadence
sdm goals list | create <name> --metric <m> --target <N> --period week|month [--platform <code>]
                                       Performance goals and their progress
sdm assistant <message> [--thread <id>] [--item <id>] [--pack <id>]
                                       Ask the content assistant (charged); its proposals are listed, never done
sdm workspaces list | create <name> | rename <id> <name>
                                       Your workspaces; act in one with --workspace <id>
sdm webhooks list | create <https-url> --event <e>... | delete <id> [--yes]
                                       Webhook endpoints; the signing secret is printed once, at create
sdm rss list | create <feed-url> [--label <t>] [--auto off|create|autopilot] | delete <id> [--yes]
                                       RSS feed watches
```

The CLI, the MCP server and both SDKs reach the same v1 operations: `packages/connectors.json` lists each one and the
command, tool and method for it (ASOS-872/873). The assistant is the one the Studio has; an MCP client is its own.

Aliases kept for muscle memory: `sdm create` = `sdm draft`, `sdm voices` = `sdm brand`,
`sdm get` = `sdm status`. `sdm approve` is a real, standalone command now (ASOS-57) — it used
to be a plain alias of `sdm publish` that a prior review called misleading (it implied a
server-side approval it never actually recorded); it isn't an alias any more.

### draft options
```
--type video|article|rss|text|manual   Source type (default: article; text if reading from stdin)
--title "My title"                     Optional pack title
--voice <id>                           Brand voice id (see `sdm brand`); ignored for --type manual
--channels <c1,c2,...>                 Required for --type manual — comma-separated connectionIds
                                        or platform codes (see `sdm connections`)
--variant <channel>=<text>             --type manual only. Per-channel text override (v1 `variants`
                                        field). Repeatable. <channel> must match one of --channels —
                                        either the exact token you typed there, or the platform it
                                        resolves to (case-insensitively either way) — a channel
                                        matching neither is a usage error (exit 2), never silently
                                        dropped. --channels may be a connectionId or a platform code;
                                        either way, the CLI resolves it to its connected platform
                                        (`GET /api/v1/connections`) and sends `variants` keyed by that
                                        platform code — the raw --channels token you typed is never
                                        sent as the key, since that's what the v1 route expects.
--wait                                  Poll until the pack is ready, print the final pack
                                        (manual create is already synchronous — no need for this)
```

Any `--flag` a command doesn't recognize (e.g. a typo like `--channel` instead of `--channels`) is a
usage error (exit 2) naming the flag, not a silent no-op — see `sdm <command> --help` for the exact
set each command accepts.

### submit / approve / reject / pending / history

`submit`/`approve`/`reject`/`pending`/`history` are the review workflow (ASOS-23.2) —
`gates.md`'s "approval is ALWAYS required" rule, from the CLI. `approve` and `reject` are
OWNER/ADMIN only (403 otherwise); `pending` is OWNER/ADMIN only too (it's the review queue,
and shows a content preview and fingerprint per item in table mode too).

`approve` and `reject` never send an unbound decision (ASOS-74/75): pass `--fingerprint`
explicitly (for scripted/agent use that already knows the exact hash), or let the command look
the item up **by id** (`GET /api/v1/items/pending?id=<itemId>` — finds the item at any position
in the queue, not just the first ≤200-item page), print that item's exact content and
fingerprint, and ask you to confirm (interactive `y/N` on a TTY; `--confirm`/`--yes`
non-interactively) before sending exactly that fingerprint as `expectedContentHash`. If the item
isn't currently pending review, or the lookup itself fails, the command refuses rather than
acting unbound — the server itself also refuses (409) if the content changed between your lookup
and the request. `reject`'s `--comment` is required (shown to whoever submitted the item);
`approve`'s is optional. See `sdm approve --help` / `sdm reject --help` for the full behavior.

`pending` keyset-paginates the queue (ASOS-74/75): the default call shows one page (server
default up to 200 items) plus "showing N of TOTAL"; `--limit`/`--cursor` control paging
manually, and `--all` follows every page and prints the complete queue in one call. `--json`
output always includes `nextCursor`/`total`. See `sdm pending --help`.

### schedule / publish options
```
--connection <id>     Destination connection id (see `sdm connections`)
--at <ISO>            schedule only, required: future ISO 8601 datetime, e.g. 2026-12-01T09:00:00Z
--confirm, --yes      Skip the interactive y/N prompt (required when stdin isn't a TTY — this only
                       skips the LOCAL confirmation, it doesn't affect server-side approval)
```

Read an item's content with `sdm status <packId>` before confirming, and expect a `409` (exit
code `1`) from `publish`/`schedule` until the item has been approved (`sdm approve <itemId>`).

## AI Studio (beta)

`sdm studio <command>` runs AI Studio from a terminal: choose an agent, see the price, start a run, follow
it, answer its gates, fix it with edits, render, dub, download the result and turn it into draft posts.
It uses `/api/v1/ai-studio/*` (RFC-0016) with the same credits, holds, daily caps, consent and approval
rules as the Studio screens.

- **Opt-in scope.** The key needs the `studio` scope, which no key has by default. Scopes are fixed when a
  key is created, so create a new key with **AI Studio** ticked in Studio → API. A key with `studio` can
  never also approve posts. `sdm studio draft` also needs `draft` (on by default).
- **Beta.** The workspace must be in the AI Studio beta; otherwise the routes answer 404. The commands may
  change while AI Studio is in beta.
- **Per-key daily cap.** Each `studio` key has its own daily credit cap, set when it is created (an OWNER
  can only lower it), on top of the workspace's daily AI Studio cap. Both reset at 00:00 UTC. A run's whole
  hold must fit what the key has left today: a 15 s Standard video can hold more than 300 credits, so a
  key capped at 300 cannot start one. The price's spend check says so before anything is bought.
- **It never publishes.** `sdm studio draft` makes DRAFT posts; they still go through `sdm submit` and
  an approval with a separate approve-only key (`sdm approve`). Gate decisions are creative checkpoints,
  not publish approvals.

```
sdm studio agents | agent <id> | options | limits
sdm studio plan "<idea>" [--platform p]... [--language l] [--duration s] [--aspect r] [--agent id] [--answer key=value]...
    [--attach [kind:]asset[=name]]... [--link url]... [--presenter id] [--site url] [--blueprint asset] [--brand none|profile:id]
    [--video-model id] [--scene-count n] [--voice v] [--tier t] [--cast keep|decide|words] [--resolve id=words]...
sdm studio avatars | sdm studio brands      # the ids --presenter and --brand take
sdm studio estimate <agent> [--inputs-file f.json] [--input k=v]... [--intake id] [--tier t]
sdm studio run <agent> [brief options | --intake id] [--target net:aspect]... [--brand none|profile:<id>] [--watch]
sdm studio runs | status <run> | watch <run>
sdm studio gate <run> [<action>] [--tier t] [--scenes s1,s2]
sdm studio cancel <run> | retry <run>
sdm studio edit <run> "<what to change>"    (or --action <clip action> [--scene id] [--payload-file f.json])
sdm studio render <run> | dub <run> --lang es,fr
sdm studio download <run|asset> [--out dir] [--all]
sdm studio upload <file> [--person yes|no] [--rights-confirmed] [--wait S] | asset <id> [--wait S]
sdm studio timeline <run> | dubs <run>
sdm studio draft <run> --text … --channel <id> [--channel <id>]... [--title …]
sdm studio generate <image|video|voice|music> --prompt … [--model id] | generations | generation <id>
```

**Uploading a file.** `sdm studio upload <file>` puts a photo, video or sound in the workspace library and
prints its asset id, to pass where an agent's inputs ask for a file. It is free. The type is read from the
file's bytes (images up to 20 MB, videos 300 MB, sounds 40 MB), so nothing else can be sent. You state that
you own the file or are licensed to use it (asked on a terminal, `--rights-confirmed` without one), and for an
image or a video whether it shows a real person (`--person yes|no`). A key never records a person's consent
to use their likeness or their own video: the result says when to give it in AI Studio. The bytes go the
way the server says (through the API, or straight to storage with no API key), and an upload that fails is
given up so it holds no quota.

**Planning the brief.** Some workspaces ("brief contract" workspaces, such as the stage test workspaces)
refuse every price and run with 422 `READINESS_REQUIRED` until the brief is planned. `sdm studio plan` is
free (0 credits) and never starts or buys anything. It reads the planning quote (`GET /intake`), sends it
back with your idea (`POST /intake`), and prints either a question or a plan:

- **A question** shows its answer key and each option as an `--answer key=value` flag. Run the same command
  again with the answers added, in the order asked, until it prints a plan. Each `--answer` is sent as the
  two turns Studio sends: the question (`role: "assistant"`, with that `answer_key`) and your answer
  (`role: "person"`, `text` and `value`; a whole or decimal number is sent as a number). The question's own
  text is not kept between runs, so it is sent empty.
- **A plan** shows its id (`si_…`), the agent, its readiness state, the brief, what is missing, and the
  command to start it: `sdm studio run <agent> --intake <id>` (plus the plan's `--target` flags). A plan
  whose readiness is not `ready` prints no command: answer the question it still has (printed like any
  question), or add the missing details to the idea, and plan again.
- **A story's cast** (who is in it, before the scenes are fixed) is printed with the plan: each person, who
  speaks, who gets a face sheet, and the sheets' share of the price in credits. Keep it, leave it to the
  Studio or change it with `--cast keep`, `--cast decide` or `--cast "add regulars at the stall"` (sent as
  one `setting:cast` person turn after the answers; the plan is planned and priced again). When the plan
  asks who should be in it, it prints no run command until you answer with `--cast`.

`run --intake <id>` (and `estimate --intake <id>`) reads the plan (`GET /intake/{id}`) to show it, then sends
`intake_id` and no inputs with the price and the run: the server uses the plan's stored inputs. `--input` or
`--inputs-file` together with `--intake` is a usage error (exit 2). A plan made for another agent is refused
before any price. The usual spending rules below apply.

**Spending credits.** `run`, `retry`, `edit`, `dub`, `generate` and priced gate decisions first get the
price, print the expected credits and the maximum (the hold: you pay for the work done, including failed attempts, at most this), and
ask `y/N`. Without a terminal (scripts, CI, agents) they refuse unless you pass **both** `--yes` and
`--max-credits N`, and they refuse whenever the maximum is above N, so a script always states its
ceiling. The agreed maximum is sent with the request, so a price that rose in between is refused by the
server (409 `PRICE_CHANGED`) and nothing is bought. Each new purchase sends a fresh random
`Idempotency-Key`. `cancel` and unpriced gate decisions ask too (`--yes` without a terminal). `cancel` first
says what cancelling charges now: the work done so far, at most the hold. The rest of the hold is released.
On pay as you go an account makes one video at a time: a `run` or `retry` of a video while another is queued,
running or waiting at a gate is refused (409 `VIDEO_IN_PROGRESS`, with the `run_id` in progress) and nothing is
bought. Finish or `cancel` that run first. Enterprise has no limit.

**Following a run.** `watch` (and `run --watch`) follows the run's event stream until it waits at a gate
(exit 0) or ends (completed: exit 0; failed or cancelled: exit 1), reconnecting where it left off when a
stream closes. A stream that sends nothing for 60 s (the server pings every 15 s) stops with an error
(exit 1). With `--json` each event is one JSON line.

**Downloads** stream through the app to `<out>/<assetId>.<ext>` (default: the current directory), through
a new temporary file that is removed when the download fails or no bytes arrive for 60 s. No storage URL
is fetched or printed.

```bash
# A key with AI Studio ticked, then a priced run, followed to its first gate
sdm studio agents
sdm studio plan "a 20 s teaser for our launch" --platform instagram   # free; only where READINESS_REQUIRED
sdm studio plan "a 20 s teaser for our launch" --platform instagram --answer tone=playful
sdm studio plan "a 2-minute thriller about bots" --attach img_mike=Mike --video-model fal/fal-ai/kling-video/o3/pro/image-to-video
sdm studio run freeform_video --intake si_… --target instagram:9:16 --watch
sdm studio estimate freeform_video --input idea="a 20 s teaser for our launch"
sdm studio run freeform_video --input idea="a 20 s teaser for our launch" --watch
sdm studio gate sr_… approve            # shows the price first when the decision is priced
sdm studio watch sr_…
sdm studio download sr_… --out ./out
sdm studio draft sr_… --text "We launched!" --channel <connectionId>
sdm submit <itemId>                      # then approve with an approve-only key: sdm approve <itemId>

# In a script: both flags, or it refuses
sdm studio run freeform_video --inputs-file brief.json --yes --max-credits 400 --json
```

## Authentication

The API key resolves in this priority order, per command:

1. `--api-key <key>` / `--url <apiUrl>` flags (also accepted by `sdm login`) — recognized anywhere in
   the argument list (not just before the subcommand)
2. `SDM_API_KEY` / `SDM_API_URL` environment variables
3. `~/.sdm.json`, written by `sdm login` (mode `0600`)

**Prefer `SDM_API_KEY` or the interactive `sdm login` prompt over `--api-key`.** A key passed on the
command line can end up in your shell history and is visible to other local processes via `ps`.

The key is never printed back to the terminal by any command — `sdm whoami` and `sdm login` only ever show
a short, non-secret prefix (e.g. `sdm_live_ab…`).

**Upgrading from `smdm-cli` (ASOS-88, 2026-09-28):** the package, bin and env vars were renamed
`smdm` → `sdm`. Nothing breaks: `SMDM_API_KEY`/`SMDM_API_URL`/`SMDM_CONFIG_PATH` still work as a
fallback for `SDM_API_KEY`/`SDM_API_URL`/`SDM_CONFIG_PATH` (a one-line deprecation notice prints to
stderr when they're used; the `SDM_*` name wins if both are set), a pre-rename `~/.smdm.json` is
read automatically if `~/.sdm.json` doesn't exist yet (and migrated to `~/.sdm.json` on your next
`sdm login` — the old file is left in place, never deleted silently), and both a `sdm_live_...`
and a legacy `smdm_live_...` API key work.

By default, `--url` must be `https://` unless the host is a loopback address (`localhost`, `127.0.0.1`,
`::1`, `*.localhost`) — plain `http://` to a non-loopback host would send your API key in cleartext. Pass
`--insecure` to override this (not recommended).

## Global flags

```
--json               Output raw JSON (CI/agent-friendly)
--api-key <key>      Overrides SDM_API_KEY and the saved config for this invocation (see the
                      shell-history/`ps` warning above; prefer SDM_API_KEY or the login prompt)
--url <apiUrl>        Overrides SDM_API_URL and the saved config for this invocation
--workspace <id>      Workspace to act in (sent as x-workspace-id); overrides SDM_WORKSPACE_ID. Without
                      either, the key's bound workspace (or your personal one) is used
--insecure            Allow a plain http:// --url against a non-loopback host (not recommended)
--help, -h            Top-level help, or "sdm <command> --help" for one command
```

Exit codes: `0`=ok `1`=API error `2`=usage error.

**News line (ASOS-990.1).** After a command succeeds, `sdm` checks at most once a day (1.5 s timeout) whether you have
SDM news you haven't seen, and if so prints one line on stderr pointing at `sdm whats-new`. It never prints with
`--json` or when output is not a terminal (pipes, scripts, CI), and `SDM_NO_NEWS=1` turns it off. The time of the last check is kept in
`.sdm-news-check.json` next to the config file.

## Manual test walkthrough (against stage)

Copy-paste this against a stage instance to exercise create → submit → approve → publish
end-to-end, with AI off (manual create needs none):

```bash
sdm login --url https://app-stage.<your-stage-host>
# (or: SDM_API_URL=https://app-stage.<your-stage-host> sdm login)

# 0. Connect at least one channel first, in Studio (Settings -> Connections) — this CLI can't
#    do that step itself (session-cookie only, see docs/mcp-core-loop-audit.md). The fastest to
#    connect needs no OAuth approval: "Buffer/Publer CSV export" (buffer_csv) — it writes a
#    local CSV instead of posting to a real network, so it's safe to test with. The always-listed
#    "Demo channel" row from `sdm connections` is a publish-time simulator for items whose
#    platform is literally "mock"; manual create doesn't currently produce one, so use your
#    newly-connected channel below instead.
sdm connections
# id          platform     label                    status
# conn_abc123 buffer_csv   Buffer/Publer CSV export  live
# mock        mock         Demo channel              live

# 1. Create (manual, no AI)
sdm draft "Testing the review workflow end to end." --type manual --channels conn_abc123 --json
# {"id": "pack_xyz", "status": "ready", "statusUrl": "/api/v1/packs/pack_xyz"}
sdm status pack_xyz
# ... shows one draft item; note its id ...

# 2. Submit for review
sdm submit item_xyz

# 3. Approve — looks up the item in the review queue, prints its exact content
#    and fingerprint, and binds the approval to exactly that (never an unbound
#    approval). --yes skips the interactive y/N re-confirmation of what's printed
#    above (needed here since this whole block is meant to be pasted non-interactively);
#    read the printed content before running it for real. `--fingerprint <hash>` is
#    also available to bind explicitly, skipping the lookup/prompt entirely.
sdm approve item_xyz --yes

# 4. Publish
sdm publish item_xyz --connection conn_abc123 --yes
```

## Examples

```bash
# Create from YouTube URL and wait for completion
sdm draft https://youtube.com/watch?v=xyz --type video --wait

# Pipe text content
echo "Long blog post..." | sdm draft - --type text --title "My Post"

# Compose a post manually (no AI) and target two channels
sdm draft "Ship day! Here's what shipped..." --type manual --channels conn_x,conn_linkedin

# Same, with a longer LinkedIn-specific override (repeatable --variant, one per channel)
sdm draft "Ship day! Here's what shipped..." --type manual --channels linkedin,bluesky \
  --variant linkedin="Ship day! Here's the longer write-up, with context bluesky doesn't need..."

# List packs as JSON (CI)
sdm list --json

# Search
sdm search "async programming" --json

# Schedule a post for a future date (interactive y/N on a TTY)
sdm schedule item_abc123 --at 2026-12-01T09:00:00Z

# Publish immediately from a non-interactive script — --yes is required
# because there's no TTY to prompt on
sdm publish item_abc123 --yes
```

## CI example

```yaml
- name: Check Social Digital Marketer packs
  run: |
    RESULT=$(npx @sdmhq/cli list --json)
    TOTAL=$(echo $RESULT | node -e "const d=require('fs').readFileSync('/dev/stdin','utf8'); console.log(JSON.parse(d).total)")
    echo "Total packs: $TOTAL"
  env:
    SDM_API_KEY: ${{ secrets.SDM_API_KEY }}
    SDM_API_URL: https://your-sdm-instance.com
```

## Development

```bash
cd packages/cli
npm install
npm test          # node --test — unit + mocked-API integration tests
npm pack --dry-run # verify the publish tarball
```

## License

MIT

## Approving needs its own key (ASOS-365, behaviour change)

The `approve` scope is **exclusive** with `draft` and `schedule`: a key can never approve content it
drafted. A workspace OWNER grants `approve` only to a key without those scopes (409
`APPROVE_SCOPE_EXCLUSIVE` otherwise), and a key cannot approve an item it submitted itself (403).
**A key that already held `approve` together with `draft` or `schedule` loses `approve`** (403
`insufficient_scope` on approve and reject): create a separate approve-only key. An approval also
names the account the post goes to (`connectionId` on approve; default: the account the publisher
would use now); publishing to a different account is refused (409) until the item is approved again.
