# SDM (Social Digital Marketer) Python SDK — `sdmhq`

[![PyPI](https://img.shields.io/pypi/v/sdmhq)](https://pypi.org/project/sdmhq/)

Typed Python client for the SDM — [Social Digital Marketer](https://socialdigitalmarketer.com) API.
Requires Python 3.9+. One runtime dependency: [`httpx`](https://www.python-httpx.org/).

## Install

```bash
pip install sdmhq
```

The distribution is `sdmhq`; the module you import is `sdm` (`from sdm import Sdm`).

## Get an API key

1. Sign up and verify your email (a verified email is required — see `/studio/settings`).
2. API access is on the Enterprise plan. Pay as you go doesn't include API access.
3. Studio → **Settings → API** (`/studio/api`) → Create key. It's shown **exactly once** — copy it
   immediately (`sdm_live_...`).

## Quick start

Install → authenticate → create and schedule a post:

```python
import time

from sdm import Sdm

# Create an API key in the Studio (/studio/api) — it's shown exactly once.
dp = Sdm(api_key="sdm_live_...")

pack = dp.create_pack("text", text="Ship day! Here's what shipped...")

while pack["status"] not in ("ready", "failed"):
    time.sleep(5)
    pack = dp.get_pack(pack["id"])

item = pack["items"][0]

# This call is the explicit action that schedules (or immediately publishes)
# the item. Make sure a human has reviewed the content before you call it —
# see "Approval status" below for what this call does and doesn't
# guarantee.
dp.publish_item(item["id"], scheduled_at=int(time.time() * 1000) + 3600_000)  # 1h from now
```

Prefer the client as a context manager so the underlying connection pool closes cleanly:

```python
with Sdm(api_key="sdm_live_...") as dp:
    ...
```

### Manual create (no AI needed)

`source_type="manual"` writes drafts directly from your own text — no model call, no AI feature
flag required, always available (even in an AI-off environment):

```python
pack = dp.create_pack(
    "manual",
    text="Ship day! Here's what shipped...",
    channels=["conn_x", "linkedin"],  # connectionId or platform code — see list_connections()
)
# status is already "ready" (201) — no polling needed.
```

## Auth

There is no login call. Create an API key in the Studio (`/studio/api`) — it's shown exactly
once — and pass it as `api_key`. Every request sends `Authorization: Bearer sdm_live_...`.
Each key has a per-hour rate limit (default 120 req/h); exceeding it raises `SdmError` with
`.status == 429` and `.body["retryAfterSeconds"]`.

`Sdm(...)` never logs, prints, or includes `api_key` in exception messages, `repr()`, or
`str()` — only the base URL is ever shown.

**Upgrading from `smdm` (ASOS-88, 2026-09-28):** the PyPI distribution was renamed `smdm` →
`sdm-sdk` (published as `sdmhq` since ASOS-936.1), the importable module `smdm` → `sdm`, and its exports `Smdm`/`SmdmError`/
`SmdmConfigError` → `Sdm`/`SdmError`/`SdmConfigError`. There is no compatibility alias for the
old names — nothing was published under them, so update your `import` and any
`isinstance(..., SmdmError)` usages. A legacy `smdm_live_...` API key still works — it's passed
through unchanged, like any other `api_key` string; only its *prefix* differs, and this client
never validates or rejects by prefix.

## Approval status — read this before you integrate an agent

The product's hard rule is that content approval is always required before anything
publishes — see the top-level `CLAUDE.md`/`gates.md` product rule; the platform **never
auto-publishes**. That gate is enforced server-side (ASOS-23.1), and the full multi-user
review workflow (ASOS-23.2) is available over the API, not just Studio.

Concretely, today:

- `publish_item()` calls `POST /api/v1/items/{id}/publish` and has no parameter — on this
  method or the underlying endpoint — that would downgrade or bypass what you send. Calling it
  is *an* explicit, authenticated action that publishes/schedules content, but it always
  requires a prior approval to already exist on the item.
- **Every** `publish_item()` call raises `SdmError` with `.status == 409` unless an OWNER or
  ADMIN has approved that item's *current* content. Editing an approved item's content clears
  its approval and moves it back to `pending_approval`, so a fresh edit needs a fresh approval
  too.
- The review workflow: `submit_item()` moves a `draft` item to `pending_approval` (OWNER,
  ADMIN or EDITOR — VIEWER raises `.status == 403`); `approve_item()` records the approval
  (OWNER/ADMIN only, moves a `pending_approval` item back to `draft`); `reject_item()` sends
  it back to `draft` with a required comment (OWNER/ADMIN only); `list_pending_approvals()` is
  the review queue; `get_approval_history()` reads the full trail for an item. These are the
  exact same role rules Studio enforces.
- It is **not** the only path content can reach `publish_item()`-ready state through. If the
  account's autopilot mode is set to `"auto"` (Studio → Settings), or an RSS watch is created
  with `auto_create="autopilot"` on an `"auto"`-autopilot account, the platform schedules the
  generated items as *proposals* on the owner's cadence itself, with **no** `publish_item()`
  call from this SDK or from anywhere else — but those proposals are exactly as unpublishable
  as any other draft until an OWNER/ADMIN approves them; the platform never auto-publishes, in
  any mode. `create_pack()` and `create_rss_watch()` carry notes about this in their
  docstrings.

Practically: catch the 409 from `publish_item()`, surface "needs approval" (call
`approve_item()`, or point whoever owns that workflow at Studio) and don't assume a successful
`create_pack()`/`create_rss_watch()` call means the resulting content will ever go out on its
own — an OWNER/ADMIN always has to approve it first.

## Review queue paging (ASOS-74/75)

`GET /api/v1/items/pending` (`list_pending_approvals()`) keyset-paginates: `limit` (1-200,
default 200) plus an opaque `cursor` from the previous page's `nextCursor`, ordered oldest
submission first. A plain `list_pending_approvals()` call with no arguments behaves exactly as
before — today's first page, plus the two new `nextCursor`/`total` fields.

```python
# Page manually:
cursor = None
while True:
    page = dp.list_pending_approvals(limit=50, cursor=cursor)
    for item in page["items"]:
        print(item["id"], item["contentFingerprint"])
    cursor = page["nextCursor"]
    if not cursor:
        break

# Or let iter_pending_approvals() do the paging for you:
for item in dp.iter_pending_approvals(limit=50):
    print(item["id"], item["contentFingerprint"])

# Look up one item directly by id (not combinable with cursor) — items is
# empty if it isn't pending_approval in your workspace:
result = dp.list_pending_approvals(id=item_id)
```

`reject_item()` takes the same `expected_content_hash` binding `approve_item()` requires (on
reject it is still optional) — pass the `contentFingerprint` you just read so a stale reject (content changed
since you reviewed it) raises `SdmError` with `.status == 409` instead of silently recording
against content you never saw.

## API

### `Sdm(api_key, base_url="https://app.socialdigitalmarketer.com", *, timeout=30.0, workspace_id=None)`

`base_url` defaults to the production HTTPS endpoint — the product's primary domain. Point it at
another SDM instance while testing, e.g. `Sdm(api_key=..., base_url="https://sdm.example.test")`
(get the exact hostname from whoever runs that instance). Plain `http://` is
refused unless the host is `localhost` / a loopback address — there is no override. Path
segments you pass as ids (pack, item, webhook, watch ids) are URL-encoded before being sent.
`workspace_id` is sent as `x-workspace-id` on every request (the key owner must be a member);
omit it to use the key's bound workspace or the owner's personal one. Every request also sends
`x-sdm-client: sdk-py`, which the server records in its audit log.

Returns a client object with these methods, grouped by the core loop:

| Method | Description |
|---|---|
| **Drafts** | |
| `list_packs(limit=None, offset=None)` | Paginated list of packs (server defaults: 20 / 0) |
| `create_pack(source_type, url=None, text=None, title=None, voice_id=None, channels=None, variants=None, media_asset_ids=None, media_overrides=None)` | Create pack from video/article/rss/text (AI, async) or manual (no AI, sync) → `{id, status, statusUrl}` |
| `get_pack(pack_id)` | Full pack with all items; poll after `create_pack` |
| `regenerate_item(item_id, instruction=None)` | Regenerate a draft item, optionally with an instruction |
| `duplicate_item(item_id)` | Copy an item into a NEW `draft` in the same pack — never approved or scheduled; works from any status (OWNER/ADMIN/EDITOR, ASOS-168) |
| `delete_item(item_id)` | Permanently delete a never-published item and cancel its queued jobs; 409 with `body["code"]` `item_published` / `item_publishing` / `item_has_receipts` otherwise (EDITOR: own items only, ASOS-168) |
| **Workspaces** | |
| `list_workspaces()` | The key owner's workspaces, with their role in each |
| `create_workspace(name)` | Create a workspace (e.g. one per client); subject to the `ownedWorkspaces` plan limit |
| `rename_workspace(workspace_id, name)` | Rename a workspace (OWNER/ADMIN of it only) |
| **Publish / schedule** | |
| `publish_item(item_id, connection_id=None, scheduled_at=None)` | Publish now or schedule (`scheduled_at` = epoch ms) — see "Approval status" above |
| `list_slots(count=None)` | Suggested upcoming publish slots from the account's autopilot cadence |
| **Approvals** | |
| `submit_item(item_id)` | Submit a draft item for review → `pending_approval` (OWNER/ADMIN/EDITOR) |
| `approve_item(item_id, *, expected_content_hash, comment=None)` | Approve an item (OWNER/ADMIN) — clears the `publish_item()` 409 |
| `reject_item(item_id, comment, expected_content_hash=None)` | Reject a `pending_approval` item back to `draft` (OWNER/ADMIN, comment required; optional content binding, ASOS-74/75) |
| `list_pending_approvals(limit=None, cursor=None, id=None)` | The review queue: paginated (`limit`, `cursor`) or by-id (`id`) lookup — each item has a `contentFingerprint` to pass to `approve_item()`/`reject_item()`; response includes `nextCursor`/`total` (ASOS-74/75) |
| `iter_pending_approvals(limit=None)` | Generator that follows `nextCursor` across every page (ASOS-75) |
| `get_approval_history(item_id)` | An item's full submit/approve/reject trail |
| **Quality / insights** | |
| `score_item(item_id)` | Enqueue AI quality score (async) |
| `get_item_score(item_id)` | Latest score (`None` if never scored) |
| `get_item_metrics(item_id)` | Post-publish metrics (views, likes, …) |
| `get_insights()` | Performance summary, goal progress, and learned memories |
| `list_goals()` / `create_goal(name, metric, target_value, period, platform=None)` | Performance goals with progress |
| **Search / brand / connections** | |
| `search(q, result_type=None, limit=None)` | Full-text search across packs and items |
| `get_capabilities(category=None, surface=None)` | The workspace's client-visible features, each with `enabled` and a `reason` (a hint; the server stays authoritative), plus `catalog` (everything SDM can do, with the tool, command and API call for each) and `waysOfWorking` |
| `list_news(unseen=None, limit=None)` / `mark_news_seen(entry_id)` | SDM product news, newest first, each with `seen`. Marking is forward only and shared with Studio, MCP and the CLI |
| `list_connections()` | List publish destinations |
| `list_voices()` | List brand voices for generation |
| **Webhooks** | |
| `list_webhooks()` / `create_webhook(url, events, secret=None)` / `delete_webhook(webhook_id)` | Outbound event notifications |
| **Automation** | |
| `list_rss_watches()` / `create_rss_watch(feed_url, label=None, auto_create=None)` / `delete_rss_watch(watch_id)` | RSS watch mode — see "Approval status" above |
| **Assistant** | |
| `assistant_chat(message, thread_id=None, item_id=None, project_id=None)` | Chat with the content assistant |
| **Meta** | |
| `get_openapi_spec()` | The machine-readable OpenAPI 3.1 spec (no auth required) |
| **AI Studio (beta)** | See "AI Studio (beta)" below |

Errors raise `SdmError` with `.status` (HTTP code) and `.body` (parsed JSON, or `None` if the
response wasn't valid JSON). Neither the exception's message nor its `repr()` include the API key.

### AI Studio (beta)

Make videos, images and clips with AI Studio from code (RFC-0016). **Beta:** these methods may
change without a version bump while AI Studio is in beta.

- **Scope `studio`**, opt-in: create a key with it ticked in Studio (/studio/api). It cannot be
  combined with `approve`. `create_studio_drafts` needs `draft` instead. `get_capabilities()`
  reports `features["ai_studio_access"]` when AI Studio works for the workspace (otherwise the
  calls 404).
- **Casing:** run, gate, edit and agent bodies are snake_case, as is every agent's
  `input_schema`; Image & Video (generation) request dicts are camelCase (`modelId`,
  `quotedCredits`).
- **Price, then confirm.** Every call that holds or spends credits carries the price the person
  agreed to: estimate or quote first, show both `credits` (expected) and `hold_credits` (the most
  it can cost), wait for a yes, then send the agreed maximum as `quoted_credits`: the estimate's or
  edit quote's `hold_credits`, a retry quote's `total_credits`, a priced gate decision's `credits`
  (generations: the `count: 1` quote's `credits` as `quotedCredits`). A missing price raises
  `SdmError` with `is_price_required`; a higher price now raises one with `is_price_changed` (new
  price in `price_credits`) and nothing is held. A key's daily credit cap:
  `is_api_key_daily_credit_cap`.
- **Purchases** (`create_studio_run`, `create_studio_dubs`, `create_studio_generation`) send a
  new random `Idempotency-Key` per call. Pass `idempotency_key=` yourself to retry a call safely
  after a network error; never reuse a key for a different purchase.
- **No URLs.** Outputs are asset ids; `get_media_asset_content(asset_id)` returns the bytes and
  `download_asset(asset_id, path)` streams them to a file.

```python
est = dp.estimate_studio_run("freeform_video", tier="animatic", inputs={"idea": "Our new app in 15 s"})
# show est["credits"] (expected) and est["hold_credits"] (the most it can cost), and wait for a yes
run = dp.create_studio_run(
    "freeform_video", tier="animatic", inputs={"idea": "Our new app in 15 s"}, quoted_credits=est["hold_credits"]
)
r = dp.wait_for_studio_run(run["id"], until="gate")
while r["status"] == "awaiting_approval":
    # show r["awaiting"] and its decisions (keyframes via get_media_asset_content); send their choice
    dp.decide_studio_gate(run["id"], {"action": "approve"})
    r = dp.wait_for_studio_run(run["id"], until="gate")  # the next gate, or the end
if r["status"] == "completed" and r.get("final"):
    dp.download_asset(r["final"]["asset_id"], "final.mp4")
```

**Planning the brief.** Some workspaces ("brief contract" workspaces) refuse every estimate and run with
422 `READINESS_REQUIRED` (`err.body["code"]`) until the brief is planned. Planning is free (0 credits) and
starts nothing. `get_studio_intake_status()` gives `{enabled, available, quote}`; send that `quote` back
unchanged with `create_studio_intake` (409 `INTAKE_QUOTE_CHANGED` when it moved). Pass `turns=[]` on the
first call to let the planner lead with its questions, as Studio does. The answer is a question (`{ask}`) or a
plan (`"brief" in answer`). Answer a question by calling again with `turns` extended by
`{"role": "assistant", "text": ask["text"], "answer_key": ask["key"]}` and
`{"role": "person", "text": answer, "answer_key": ask["key"], "value": option_value}`. A plan with
`readiness["state"]` other than `"ready"` cannot be priced yet. Start a ready plan with
`intake_id=plan["id"]` and **no** `inputs` on both `estimate_studio_run` and `create_studio_run`: the server
uses the plan's stored inputs (`plan["brief"]["inputs"]` is for showing; links in it may be removed).
A plan says who chose each setting (`setting_origins`, `"person"` or `"studio"`); change one with the person
turn `{"role": "person", "answer_key": "setting:<key>", "text": <the new value>}` and plan again. A story with
people carries `plan_cast` (`StudioPlanCast`): who is in it, its cast sheets and their share of the price in
`credits`. Keep it, leave it to the Studio or change it with `setting:cast` and `"text": "keep"`, `"decide"` or
the person's words ("add regulars at the stall"); when `plan_cast["ask"]` is true, ask the person before starting.

```python
status = dp.get_studio_intake_status()
turns: list[StudioIntakeTurn] = []
answer = dp.create_studio_intake(idea="Our new app in 15 s", platforms=["instagram"], turns=turns, quote=status["quote"])
while "brief" not in answer:
    reply = ask_the_person(answer["ask"])  # your UI: show ask["text"] and ask["options"]; returns {"text", "value"}
    turns += [{"role": "assistant", "text": answer["ask"]["text"], "answer_key": answer["ask"]["key"]},
              {"role": "person", "answer_key": answer["ask"]["key"], **reply}]
    answer = dp.create_studio_intake(idea="Our new app in 15 s", platforms=["instagram"], turns=turns, quote=status["quote"])
est = dp.estimate_studio_run(answer["agent_id"], tier="animatic", intake_id=answer["id"])
# show est["credits"] and est["hold_credits"], wait for a yes, then:
dp.create_studio_run(answer["agent_id"], tier="animatic", intake_id=answer["id"], quoted_credits=est["hold_credits"])
```

Plan with the same files and choices as Studio: `attachments` (photos of the cast, a product, a place or a style; a
video or sound; a document; a link; at most 6), `avatar_id` (a saved presenter from `list_studio_avatars()`),
`site_url` (a page to research), `inputs={"source_blueprint_asset": ...}` (remake a saved blueprint; no `idea`
needed) and `brand={"kind": "profile", "id": ...}` (from `list_studio_brands()`). A file must already have its
permission settled in Studio > Media (or be an image made in Studio); a key never records consent. For each photo the
planner asks how to use it: `ask["photo"]["asset_id"]` says which one, and you answer with the `ask["key"]` turn
(e.g. value `"character:Mike"`). Settings are one person turn each, built with `studio_setting_turn`:

```python
from sdm import studio_setting_turn

dp.create_studio_intake(
    idea="Mike keeps bumping into strangers who smile too much",
    attachments=[{"kind": "image", "asset_id": mike_sheet, "name": "Mike"}],
    turns=[studio_setting_turn("video_model", "fal/fal-ai/kling-video/o3/pro/image-to-video"),
           studio_setting_turn("cast", "keep")],
    quote=status["quote"],
)
```

| Method | Description |
|---|---|
| `list_studio_agents()` / `get_studio_agent(agent_id)` | The agents by use case; one agent with its `input_schema` |
| `get_studio_options()` / `get_studio_spend_limits()` | Models, voices, voice languages, presenter looks, targets; today's credit cap |
| `list_studio_avatars()` / `list_studio_brands()` | The saved presenters (`id` = a plan's `avatar_id`); the brand profiles (`id` for `brand={"kind": "profile", "id": ...}`) |
| `get_studio_intake_status()` / `create_studio_intake(*, idea=None, quote, ..., attachments=None, avatar_id=None, site_url=None, inputs=None)` / `get_studio_intake(intake_id)` | Plan the brief (free; see "Planning the brief" above) |
| `estimate_studio_run(agent_id, *, tier, inputs=None, units=None, duration_s=None, ..., intake_id=None)` | `{credits, hold_credits}` for a brief and tier (or a plan's `intake_id` instead of `inputs`); holds nothing |
| `create_studio_run(agent_id, *, tier, quoted_credits, inputs=None, ..., intake_id=None, idempotency_key=None)` | Start a run (spends credits; a plan's `intake_id` instead of `inputs`) |
| `list_studio_runs(limit=None, cursor=None)` / `get_studio_run(run_id)` | Runs; one run with its open gate and priced `awaiting["decisions"]` |
| `studio_run_events(run_id, after_seq=None)` | Generator over the run's SSE events: `progress`, `state`, `gate`, `done` |
| `wait_for_studio_run(run_id, until="done", timeout=1800.0)` | Returns when the run waits at its next gate or finishes (`"done"` also stops at a gate, since a run cannot finish before its gate is decided); `TimeoutError` after `timeout` s |
| `decide_studio_gate(run_id, decision)` | Decide the open gate; priced decisions need `quoted_credits` |
| `cancel_studio_run(run_id)` | Cancel; the unspent hold is released |
| `quote_studio_retry(run_id)` / `retry_studio_run(run_id, *, quote_id, quoted_credits)` | Price and retry a failed run |
| `plan_studio_edit(run_id, text)` / `quote_studio_edit(run_id, edit)` / `edit_studio_run(run_id, edit, *, quoted_credits)` | Plan, price and apply a clip edit to a finished video |
| `render_studio_run(run_id, output_format=None)` | Render the timeline again (free) |
| `list_studio_dubs(run_id)` / `create_studio_dubs(run_id, *, languages, quoted_credits, ...)` | Dubs (price with `estimate_studio_run("localization_dub", ...)`) |
| `get_studio_timeline(run_id)` | The timeline, media as asset ids |
| `create_studio_drafts(run_id, *, text, channels, title=None)` | Draft posts from a finished run (scope `draft`); never publishes |
| `list_studio_generations` / `quote_studio_generation` / `create_studio_generation` / `get_studio_generation` | Image & Video |
| `get_media_asset_content(asset_id)` / `download_asset(asset_id, path)` | An asset's bytes |
| `start_media_upload(filename, size, mime)` → `put_media_upload_chunk` (mode `chunked`) or `sign_media_upload_parts` (mode `multipart`) or a PUT to `put["url"]` (mode `single`) → `complete_media_upload(upload_id, contains_person=...)` | Upload a photo, video or sound for AI Studio; `abort_media_upload(upload_id)` gives one up. A key never records likeness or own-video consent: the person gives it in AI Studio |
| `get_media_asset(asset_id)` | An asset's status and what the person still confirms in AI Studio (`confirmInStudio`) |
| `get_credit_balance()` | Credits that can be spent now (`remaining`); scope `billing:read` or `studio` |

### 402 responses: plan limits and read-only workspaces

A 402 has one of two bodies, told apart by `.code` (the body's `code`):

| `code` | Meaning | Body |
|---|---|---|
| `ENTITLEMENT_EXCEEDED` | A plan limit was hit, e.g. the `ownedWorkspaces` cap on `create_workspace()`. | `{error, code, entitlement, upgradeUrl, used, limit}` |
| `WORKSPACE_LOCKED` | The workspace has no active plan, so it is read-only. Reads and exports still work; every create, schedule, publish or other write is refused until an OWNER/ADMIN chooses a plan. | `{error, code, lockReason, workspaceId, billingUrl}` |

`lockReason` is `never_subscribed`, `trial_expired`, `cancelled` or `payment_failed`. While a
workspace is locked, its scheduled posts get the item status `paused`. When a plan returns, a
paused post whose time is still ahead is rescheduled; one whose time has passed stays `paused` and
is never published automatically. Pick a new time for it with `publish_item()`.

```python
from sdm import SdmError

try:
    dp.publish_item(item_id)
except SdmError as err:
    if err.is_workspace_locked:
        print(f"Workspace {err.body['workspaceId']} is read-only ({err.body['lockReason']}).")
    else:
        raise
```

## Manual test walkthrough (against stage)

Copy-paste this against a stage instance to exercise create → submit → approve → publish
end-to-end, with AI off (manual create needs none):

```python
from sdm import Sdm

dp = Sdm(api_key="sdm_live_...", base_url="https://app-stage.<your-stage-host>")

# 0. Connect at least one channel first, in Studio (Settings -> Connections) — this SDK/API
#    can't do that step (see "Known gaps": /api/v1/social/** is session-cookie only). The
#    fastest to connect needs no OAuth approval: "Buffer/Publer CSV export" (buffer_csv) — it
#    writes a local CSV instead of posting to a real network, so it's safe to test with. The
#    always-listed "Demo channel" row from list_connections() is a publish-time simulator for
#    items whose platform is literally "mock"; neither create_pack() nor manual create currently
#    produces one, so use your newly-connected channel's platform code below instead.
channel = next(c for c in dp.list_connections()["connections"] if c["platform"] != "mock")

# 1. Create (manual, no AI)
pack_ref = dp.create_pack(
    "manual",
    text="Testing the review workflow end to end.",
    channels=[channel["id"]],
)
pack = dp.get_pack(pack_ref["id"])  # already "ready" — manual create is synchronous
item_id = pack["items"][0]["id"]

# 2. Submit for review
dp.submit_item(item_id)

# 3. Approve (bind to the exact content you're about to approve)
pending = next(i for i in dp.list_pending_approvals()["items"] if i["id"] == item_id)
dp.approve_item(item_id, expected_content_hash=pending["contentFingerprint"])

# 4. Publish
published = dp.publish_item(item_id, connection_id=channel["id"])
print(published["status"], published["externalUrl"])
```

### Known gaps

- `GET /api/v1/packs/{id}/events` (server-sent events stream of pipeline progress) is **not**
  wrapped (the AI Studio run stream is: `studio_run_events`). Poll
  `get_pack(id)` instead, or open the stream yourself, e.g. with `httpx.stream()` against
  `f"{base_url}/api/v1/packs/{pack_id}/events"`.
- `/api/v1/social/**` (connecting/reconnecting social accounts) is intentionally out of scope:
  those endpoints use a browser session cookie, not a Bearer API key, and are for the Studio
  UI itself rather than third-party integrations.
- There is no v1 endpoint to read or set an account's autopilot mode — that stays a
  Studio-only setting.

Both SDK-level gaps are audited and asserted in `tests/test_coverage.py`.

## Pack status lifecycle

`created → ingesting → transcribing → generating → ready | failed`

## Development

```bash
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/python -m pytest      # mocked HTTP via httpx.MockTransport, no network
.venv/bin/mypy                  # --strict, configured in pyproject.toml
.venv/bin/ruff check .
.venv/bin/ruff format --check .
.venv/bin/python -m build       # wheel + sdist -> dist/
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
