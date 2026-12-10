# SDM (Social Digital Marketer) TypeScript SDK — `@sdmhq/sdk`

[![npm](https://img.shields.io/npm/v/@sdmhq/sdk)](https://www.npmjs.com/package/@sdmhq/sdk)

Typed TypeScript client for the SDM — [Social Digital Marketer](https://socialdigitalmarketer.com) API. Zero runtime dependencies; plain ESM.

## Install

```bash
npm install @sdmhq/sdk
```

## Get an API key

1. Sign up and verify your email (a verified email is required — see `/studio/settings`).
2. API access is on the Enterprise plan. Pay as you go doesn't include API access.
3. Studio → **Settings → API** (`/studio/api`) → Create key. It's shown **exactly once** — copy it
   immediately (`sdm_live_...`).

## Quick start

Install → authenticate → create and schedule a post:

```ts
import { Sdm } from "@sdmhq/sdk";

const dp = Sdm({ apiKey: process.env.SDM_API_KEY! }); // create one in Studio → /studio/api

const { id } = await dp.createPack({ source: { type: "text", text: "Ship day! Here's what shipped..." } });

let pack = await dp.getPack(id);
while (pack.status !== "ready" && pack.status !== "failed") {
  await new Promise((r) => setTimeout(r, 5000));
  pack = await dp.getPack(id);
}

// publishItem() is how *your integration* schedules/publishes a post. It is not
// currently the *only* path content can reach a platform through — see "Approval
// status" below before you rely on it as an approval gate.
await dp.publishItem(pack.items[0].id, { scheduledAt: Date.now() + 3600_000 }); // 1h from now
```

### Manual create (no AI needed)

`source.type: "manual"` writes drafts directly from your own text — no model call, no AI feature
flag required, always available (even in an AI-off environment):

```ts
const { id } = await dp.createPack({
  source: { type: "manual", text: "Ship day! Here's what shipped..." },
  channels: ["conn_x", "linkedin"], // connectionId or platform code — see listConnections()
});
// 201, status "ready" already — no polling needed.
```

## Auth

There is no login call. Create an API key in the Studio (`/studio/api`) — it's shown exactly
once — and pass it as `apiKey`. Every request sends `Authorization: Bearer sdm_live_...`.
Each key has a per-hour rate limit (default 120 req/h); exceeding it throws `SdmError` with
`.status === 429` and `.body.retryAfterSeconds`.

**Upgrading from `smdm-sdk` (ASOS-88, 2026-09-28):** the package was renamed `smdm-sdk` →
`sdm-sdk` (published as `@sdmhq/sdk` since ASOS-936.1), and its exports `Smdm`/`SmdmError` → `Sdm`/`SdmError`. There is no compatibility
alias for the old names — nothing was published under them, so update your `import` and any
`Smdm(...)`/`instanceof SmdmError` usages. A legacy `smdm_live_...` API key still works — it's
passed through unchanged, like any other `apiKey` string; only its *prefix* differs, and this
client never validates or rejects by prefix.

## Approval status

The product's hard rule is that content approval is always required before anything
publishes — see the top-level `CLAUDE.md`/`gates.md` product rule; the platform **never
auto-publishes**. That gate is enforced server-side (ASOS-23.1), and the full multi-user
review workflow (ASOS-23.2) is available over the API, not just Studio.

Concretely, today:

- `publishItem()` (immediate or scheduled) has no parameter — on this method or the
  underlying endpoint — that would downgrade or bypass what you send. Calling it is *a*
  explicit, authenticated action that publishes/schedules content, but it always requires a
  prior approval to already exist on the item.
- **Every** `publishItem()` call is refused with `SdmError` (`.status === 409`) unless an
  OWNER or ADMIN has approved that item's *current* content. Editing an approved item's
  content clears its approval and moves it back to `pending_approval`, so a fresh edit needs
  a fresh approval too.
- The review workflow: `submitItem()` moves a `draft` item to `pending_approval` (OWNER,
  ADMIN or EDITOR — VIEWER throws `.status === 403`); `approveItem()` records the approval
  (OWNER/ADMIN only, moves a `pending_approval` item back to `draft`); `rejectItem()` sends
  it back to `draft` with a required comment (OWNER/ADMIN only); `listPendingApprovals()` is
  the review queue; `getApprovalHistory()` reads the full trail for an item. These are the
  exact same role rules Studio enforces.
- It is **not** the only path content can reach `publishItem()`-ready state through. If the
  account's autopilot mode is set to `"auto"` (Studio → Settings), or an RSS watch is created
  with `autoCreate: "autopilot"` on an `"auto"`-autopilot account, the platform schedules the
  generated items as *proposals* on the owner's cadence itself, with **no** `publishItem()`
  call from this SDK or from anywhere else — but those proposals are exactly as unpublishable
  as any other draft until an OWNER/ADMIN approves them. `createPack()` and `createRssWatch()`
  carry notes about this in their JSDoc.

Practically: catch the 409 from `publishItem()`, surface "needs approval" (call
`approveItem()`, or point whoever owns that workflow at Studio) and don't assume a successful
`createPack()`/`createRssWatch()` call means the resulting content will ever go out on its
own — an OWNER/ADMIN always has to approve it first.

## Review queue paging (ASOS-74/75)

`GET /api/v1/items/pending` (`listPendingApprovals()`) keyset-paginates: `limit` (1-200,
default 200) plus an opaque `cursor` from the previous page's `nextCursor`, ordered oldest
submission first. A plain `listPendingApprovals()` call with no options behaves exactly as
before — today's first page, plus the two new `nextCursor`/`total` fields.

```ts
// Page manually:
let cursor: string | undefined;
do {
  const page = await dp.listPendingApprovals({ limit: 50, cursor });
  for (const item of page.items) console.log(item.id, item.contentFingerprint);
  cursor = page.nextCursor ?? undefined;
} while (cursor);

// Or let iteratePendingApprovals() do the paging for you:
for await (const item of dp.iteratePendingApprovals({ limit: 50 })) {
  console.log(item.id, item.contentFingerprint);
}

// Look up one item directly by id (not combinable with cursor) — returns
// items: [] if it isn't pending_approval in your workspace:
const { items } = await dp.listPendingApprovals({ id: itemId });
```

`rejectItem()` takes the same `expectedContentHash` binding `approveItem()` requires (on reject
it is still optional) — pass the `contentFingerprint` you just read so a stale reject (content changed since
you reviewed it) is refused with a 409 instead of silently recorded against content you never saw.

## API

### `Sdm({ apiKey, baseUrl?, allowInsecure?, workspaceId? })`

`baseUrl` defaults to `https://app.socialdigitalmarketer.com` (the product's primary domain).
Point it at another SDM instance while testing, e.g. `Sdm({ apiKey, baseUrl: "https://sdm.example.test" })`
(get the exact hostname from whoever runs that instance). An `http:` `baseUrl` against
anything other than a loopback host (`localhost`, `127.0.0.1`, `[::1]`) throws unless you pass
`allowInsecure: true` — your API key goes out as a Bearer token on every request, and plaintext
HTTP to a non-local host would leak it. `workspaceId` is sent as `x-workspace-id` on every request
(the key owner must be a member); omit it to use the key's bound workspace or the owner's personal
one. Every request also sends `x-sdm-client: sdk-ts`, which the server records in its audit log.

Returns a client object with these methods, grouped by the core loop:

| Method | Description |
|---|---|
| **Drafts** | |
| `listPacks(params?)` | Paginated list of packs (`limit`, `offset`) |
| `createPack(body)` | Create pack from video/article/rss/text (AI, async) or manual (no AI, sync) → `{id, statusUrl}` |
| `getPack(id)` | Full pack with all items; poll after `createPack` |
| `regenerateItem(itemId, body?)` | Regenerate a draft item, optionally with an instruction |
| `duplicateItem(itemId)` | Copy an item into a NEW `draft` in the same pack — never approved or scheduled; works from any status (OWNER/ADMIN/EDITOR, ASOS-168) |
| `deleteItem(itemId)` | Permanently delete a never-published item and cancel its queued jobs; 409 with `body.code` `item_published` / `item_publishing` / `item_has_receipts` otherwise (EDITOR: own items only, ASOS-168) |
| **Workspaces** | |
| `listWorkspaces()` | The key owner's workspaces, with their role in each |
| `createWorkspace(body)` | Create a workspace (e.g. one per client); subject to the `ownedWorkspaces` plan limit |
| `renameWorkspace(id, body)` | Rename a workspace (OWNER/ADMIN of it only) |
| **Publish / schedule** | |
| `publishItem(itemId, body?)` | Publish now or schedule (`scheduledAt` = epoch ms); see "Approval status" |
| `listSlots(params?)` | Suggested upcoming publish slots from your autopilot cadence |
| **Approvals** | |
| `submitItem(itemId)` | Submit a draft item for review → `pending_approval` (OWNER/ADMIN/EDITOR) |
| `approveItem(itemId, body)` | Approve an item (OWNER/ADMIN; `body.expectedContentHash` is required, 400 without it; optional `body.connectionId` names the account it may post to) — clears the `publishItem()` 409. Needs an approve-only key (ASOS-365) |
| `rejectItem(itemId, body)` | Reject a `pending_approval` item back to `draft` (OWNER/ADMIN, comment required; optional `expectedContentHash` binding, ASOS-74/75) |
| `listPendingApprovals(opts?)` | The review queue: paginated (`limit`, `cursor`) or by-id (`id`) lookup — each item has a `contentFingerprint` to pass to `approveItem()`/`rejectItem()`; response includes `nextCursor`/`total` (ASOS-74/75) |
| `iteratePendingApprovals(opts?)` | Async iterator that follows `nextCursor` across every page (ASOS-75) |
| `getApprovalHistory(itemId)` | An item's full submit/approve/reject trail |
| **Quality / insights** | |
| `scoreItem(itemId)` | Enqueue AI quality score (async) |
| `getItemScore(itemId)` | Latest score (null if never scored) |
| `getItemMetrics(itemId)` | Post-publish metrics (views, likes, …) |
| `getInsights()` | Performance summary, goal progress, and learned memories |
| `listGoals()` / `createGoal(body)` | Performance goals with progress |
| **Search / brand / connections** | |
| `search(q, params?)` | Full-text search across packs and items |
| `getCapabilities(params?)` | The workspace's client-visible features, each with `enabled` and a `reason` (a hint; the server stays authoritative), plus `catalog` (everything SDM can do, with the tool, command and API call for each) and `waysOfWorking`; filter with `category` or `surface` |
| `listNews(params?)` / `markNewsSeen(id)` | SDM product news, newest first, each with `seen`; `unseen: true` for only the new ones. Marking is forward only and shared with Studio, MCP and the CLI |
| `listConnections()` | List publish destinations |
| `listVoices()` | List brand voices for generation |
| **Webhooks** | |
| `listWebhooks()` / `createWebhook(body)` / `deleteWebhook(id)` | Outbound event notifications |
| **Automation** | |
| `listRssWatches()` / `createRssWatch(body)` / `deleteRssWatch(id)` | RSS watch mode; see "Approval status" for the `autoCreate: "autopilot"` caveat |
| **Assistant** | |
| `assistantChat(body)` | Chat with the content assistant |
| **Meta** | |
| `getOpenApiSpec()` | The machine-readable OpenAPI 3.1 spec (no auth required) |
| **AI Studio (beta)** | See "AI Studio (beta)" below |

Errors throw `SdmError` with `.status` (HTTP) and `.body` (parsed JSON).

### AI Studio (beta)

Make videos, images and clips with AI Studio from code (RFC-0016). **Beta:** these methods may
change without a version bump while AI Studio is in beta.

- **Scope `studio`**, opt-in: create a key with it ticked in Studio (/studio/api). It cannot be
  combined with `approve`. `createStudioDrafts` needs `draft` instead. `getCapabilities()` reports
  `features.ai_studio_access` when AI Studio works for the workspace (otherwise the calls 404).
- **Casing:** run, gate, edit and agent bodies are snake_case (`agent_id`, `quoted_credits`), as is
  every agent's `input_schema`; Image & Video (generation) bodies are camelCase (`modelId`,
  `quotedCredits`).
- **Price, then confirm.** Every call that holds or spends credits carries the price the person
  agreed to: estimate or quote first, show both `credits` (expected) and `hold_credits` (the most it
  can cost), wait for a yes, then send the agreed maximum as `quoted_credits`: the estimate's or
  edit quote's `hold_credits`, a retry quote's `total_credits`, a priced gate decision's `credits`
  (generations: the `count: 1` quote's `credits` as `quotedCredits`). A missing price is a 400
  (`isPriceRequired(err)`); a higher price now is a 409
  (`isPriceChanged(err)`, new price in `err.body.price_credits`) and nothing is held. A key's daily
  credit cap gives a 402 (`isApiKeyDailyCreditCap(err)`).
- **Purchases** (`createStudioRun`, `createStudioDubs`, `createStudioGeneration`) send a new random
  `Idempotency-Key` per call. Pass `{ idempotencyKey }` yourself to retry a call safely after a
  network error; never reuse a key for a different purchase.
- **No URLs.** Outputs are asset ids; `getMediaAssetContent(id)` returns the bytes' `Response` and
  `downloadAsset(id, path)` (Node) streams them to a file.

```ts
const est = await dp.estimateStudioRun("freeform_video", { tier: "animatic", inputs: { idea: "Our new app in 15 s" } });
// show est.credits (expected) and est.hold_credits (the most it can cost) to the person, and wait for a yes
const run = await dp.createStudioRun({ agent_id: "freeform_video", tier: "animatic", inputs: { idea: "Our new app in 15 s" }, quoted_credits: est.hold_credits });
let r = await dp.waitForStudioRun(run.id, { until: "gate" });
while (r.status === "awaiting_approval") {
  // show r.awaiting and its decisions (keyframes via getMediaAssetContent) to the person; send their choice
  await dp.decideStudioGate(run.id, { action: "approve" });
  r = await dp.waitForStudioRun(run.id, { until: "gate" }); // the next gate, or the end
}
if (r.status === "completed" && r.final) await dp.downloadAsset(r.final.asset_id, "./final.mp4");
```

**Planning the brief.** Some workspaces ("brief contract" workspaces) refuse every estimate and run with
422 `READINESS_REQUIRED` (`err.body.code`) until the brief is planned. Planning is free (0 credits) and starts
nothing. `getStudioIntakeStatus()` gives `{enabled, available, quote}`; send that `quote` back unchanged with
`createStudioIntake` (409 `INTAKE_QUOTE_CHANGED` when it moved). Send `turns: []` on the first call to let the
planner lead with its questions, as Studio does. The answer is a question (`{ask}`) or a plan (`"brief" in
answer`). Answer a question by calling again with `turns` extended by
`{role: "assistant", text: ask.text, answer_key: ask.key}` and
`{role: "person", text: answer, answer_key: ask.key, value: option.value}`. A plan with `readiness.state`
other than `"ready"` cannot be priced yet. Start a ready plan with `intake_id: plan.id` and **no** `inputs` on
both `estimateStudioRun` and `createStudioRun`: the server uses the plan's stored inputs (`plan.brief.inputs` is
for showing; links in it may be removed). `inputs` is required without an `intake_id`.
A plan says who chose each setting (`setting_origins`, `person` or `studio`); change one with the person turn
`{role: "person", answer_key: "setting:<key>", text: <the new value>}` and plan again. A story with people
carries `plan_cast` (`StudioPlanCast`): who is in it, its cast sheets and their share of the price in
`credits`. Keep it, leave it to the Studio or change it with `setting:cast` and `text: "keep"`, `"decide"` or
the person's words ("add regulars at the stall"); when `plan_cast.ask` is true, ask the person before starting.

```ts
const status = await dp.getStudioIntakeStatus();
if (!status.enabled) throw new Error("planning is off for this workspace");
const turns: StudioIntakeTurn[] = [];
let answer = await dp.createStudioIntake({ idea: "Our new app in 15 s", platforms: ["instagram"], turns, quote: status.quote });
while (!("brief" in answer)) {
  const reply = await askThePerson(answer.ask); // your UI: show ask.text and ask.options; returns { text, value }
  turns.push({ role: "assistant", text: answer.ask.text, answer_key: answer.ask.key }, { role: "person", answer_key: answer.ask.key, ...reply });
  answer = await dp.createStudioIntake({ idea: "Our new app in 15 s", platforms: ["instagram"], turns, quote: status.quote });
}
const plan = answer; // check plan.readiness?.state === "ready" where readiness is present
const est = await dp.estimateStudioRun(plan.agent_id, { tier: "animatic", intake_id: plan.id });
// show est.credits and est.hold_credits, wait for a yes, then:
await dp.createStudioRun({ agent_id: plan.agent_id, tier: "animatic", intake_id: plan.id, targets: plan.brief.targets, quoted_credits: est.hold_credits });
```

Plan with the same files and choices as Studio: `attachments` (photos of the cast, a product, a place or a style;
a video or sound; a document; a link; at most 6), `avatar_id` (a saved presenter from `listStudioAvatars()`),
`site_url` (a page to research), `inputs: { source_blueprint_asset }` (remake a saved blueprint; no `idea` needed)
and `brand: { kind: "profile", id }` (from `listStudioBrands()`). A file must already have its permission settled in
Studio > Media (or be an image made in Studio); a key never records consent. For each photo the planner asks how to
use it: `ask.photo.asset_id` says which one, and you answer with the `ask.key` turn (e.g. `value: "character:Mike"`).
Settings are one person turn each, built with `studioSettingTurn`:

```ts
import { studioSettingTurn } from "@sdmhq/sdk";
await dp.createStudioIntake({
  idea: "Mike keeps bumping into strangers who smile too much",
  attachments: [{ kind: "image", asset_id: mikeSheet, name: "Mike" }],
  turns: [studioSettingTurn("video_model", "fal/fal-ai/kling-video/o3/pro/image-to-video"), studioSettingTurn("cast", "keep")],
  quote: status.quote,
});
```

| Method | Description |
|---|---|
| `listStudioAgents()` / `getStudioAgent(agentId)` | The agents by use case; one agent with its `input_schema` |
| `getStudioOptions()` / `getStudioSpendLimits()` | Models, voices, voice languages, presenter looks, targets; today's credit cap |
| `listStudioAvatars()` / `listStudioBrands()` | The saved presenters (`id` = a plan's `avatar_id`); the brand profiles (`id` for `brand: { kind: "profile", id }`) |
| `getStudioIntakeStatus()` / `createStudioIntake(body)` / `getStudioIntake(intakeId)` | Plan the brief (free; see "Planning the brief" above) |
| `estimateStudioRun(agentId, body)` | `{credits, hold_credits}` for a brief and tier (or a plan's `intake_id` instead of `inputs`); holds nothing |
| `createStudioRun(body, {idempotencyKey?})` | Start a run (spends credits; a plan's `intake_id` instead of `inputs`) |
| `listStudioRuns(params?)` / `getStudioRun(runId)` | Runs (`limit`, `cursor`); one run with its open gate and priced `awaiting.decisions` |
| `studioRunEvents(runId, {afterSeq?, signal?})` | Async iterator over the run's SSE events: `progress`, `state`, `gate`, `done` |
| `waitForStudioRun(runId, {until?, timeoutMs?, signal?})` | Resolves when the run waits at its next gate or finishes; `until: "done"` (default) also stops at a gate, since a run cannot finish before its gate is decided |
| `decideStudioGate(runId, body)` | Decide the open gate; priced decisions need `quoted_credits` |
| `cancelStudioRun(runId)` | Cancel; the unspent hold is released |
| `quoteStudioRetry(runId)` / `retryStudioRun(runId, body)` | Price and retry a failed run |
| `planStudioEdit` / `quoteStudioEdit` / `editStudioRun(runId, body)` | Plan, price and apply a clip edit to a finished video |
| `renderStudioRun(runId, body?)` | Render the timeline again (free) |
| `listStudioDubs(runId)` / `createStudioDubs(runId, body, {idempotencyKey?})` | Dubs into other languages (price with `estimateStudioRun("localization_dub", …)`) |
| `getStudioTimeline(runId)` | The timeline, media as asset ids |
| `createStudioDrafts(runId, body)` | Draft posts from a finished run (scope `draft`); never publishes |
| `listStudioGenerations` / `quoteStudioGeneration` / `createStudioGeneration` / `getStudioGeneration` | Image & Video |
| `getMediaAssetContent(id)` / `downloadAsset(id, path)` | An asset's bytes |
| `startMediaUpload(body)` → `putMediaUploadChunk` (mode `chunked`) or `signMediaUploadParts` (mode `multipart`) or a PUT to `put.url` (mode `single`) → `completeMediaUpload(uploadId, {declaration: {rightsConfirmed: true, containsPerson}})` | Upload a photo, video or sound for AI Studio; `abortMediaUpload(uploadId)` gives one up. A key never records likeness or own-video consent: the person gives it in AI Studio |
| `getMediaAsset(id)` | An asset's status and what the person still confirms in AI Studio (`confirmInStudio`) |
| `getCreditBalance()` | Credits that can be spent now (`remaining`); scope `billing:read` or `studio` |

### 402 responses: plan limits and read-only workspaces

A 402 has one of two bodies, told apart by `.body.code`:

| `code` | Meaning | Body |
|---|---|---|
| `ENTITLEMENT_EXCEEDED` | A plan limit was hit, e.g. the `ownedWorkspaces` cap on `createWorkspace()`. | `{ error, code, entitlement, upgradeUrl, used, limit }` |
| `WORKSPACE_LOCKED` | The workspace has no active plan, so it is read-only. Reads and exports still work; every create, schedule, publish or other write is refused until an OWNER/ADMIN chooses a plan. | `{ error, code, lockReason, workspaceId, billingUrl }` |

`lockReason` is `never_subscribed`, `trial_expired`, `cancelled` or `payment_failed`. While a
workspace is locked, its scheduled posts get the item status `paused`. When a plan returns, a
paused post whose time is still ahead is rescheduled; one whose time has passed stays `paused` and
is never published automatically. Pick a new time for it with `publishItem()`.

```ts
import { isWorkspaceLocked } from "@sdmhq/sdk";

try {
  await dp.publishItem(itemId, {});
} catch (err) {
  if (isWorkspaceLocked(err)) {
    console.error(`Workspace ${err.body.workspaceId} is read-only (${err.body.lockReason}).`);
  } else throw err;
}
```

## Manual test walkthrough (against stage)

Copy-paste this against a stage instance to exercise create → submit → approve → publish
end-to-end, with AI off (manual create needs none):

```ts
import { Sdm } from "@sdmhq/sdk";

const dp = Sdm({ apiKey: process.env.SDM_API_KEY!, baseUrl: "https://app-stage.<your-stage-host>" });

// 0. Connect at least one channel first, in Studio (Settings -> Connections) — this SDK/API
//    can't do that step (see "Known gaps": /api/v1/social/** is session-cookie only). The
//    fastest to connect needs no OAuth approval: "Buffer/Publer CSV export" (buffer_csv) — it
//    writes a local CSV instead of posting to a real network, so it's safe to test with. The
//    always-listed "Demo channel" row from listConnections() is a publish-time simulator for
//    items whose platform is literally "mock"; neither createPack() nor manual create currently
//    produces one, so use your newly-connected channel's platform code below instead.
const { connections } = await dp.listConnections();
const channel = connections.find((c) => c.platform !== "mock")!; // the one you just connected

// 1. Create (manual, no AI)
const { id: packId } = await dp.createPack({
  source: { type: "manual", text: "Testing the review workflow end to end." },
  channels: [channel.id],
});
const pack = await dp.getPack(packId); // already "ready" — manual create is synchronous
const itemId = pack.items[0]!.id;

// 2. Submit for review
await dp.submitItem(itemId);

// 3. Approve (bind to the exact content you're about to approve)
const { items: pending } = await dp.listPendingApprovals();
const pendingItem = pending.find((i) => i.id === itemId)!;
await dp.approveItem(itemId, { expectedContentHash: pendingItem.contentFingerprint });

// 4. Publish
const published = await dp.publishItem(itemId, { connectionId: channel.id });
console.log(published.status, published.externalUrl);
```

### Known gaps

- `GET /api/v1/packs/{id}/events` (server-sent events stream of pipeline progress) is **not**
  wrapped (the AI Studio run stream is: `studioRunEvents`). Poll `getPack(id)` instead, or open the stream yourself with `fetch`/`EventSource` against
  `${baseUrl}/api/v1/packs/${id}/events`.
- `/api/v1/social/**` (connecting/reconnecting social accounts) is intentionally out of scope:
  those endpoints use a browser session cookie, not a Bearer API key, and are for the Studio
  UI itself rather than third-party integrations.

Both are audited and asserted in `src/index.test.ts` — see the "core-loop coverage vs. the v1
OpenAPI spec" suite.

## Pack status lifecycle

`created → ingesting → transcribing → generating → ready | failed`

## Development

```bash
npm install
npm run build   # tsc -> dist/
npm test        # node --test (mocked HTTP, no network)
npm pack --dry-run
```

`npm test` runs `src/index.test.ts` directly (it imports `./index.ts`, unbuilt), relying on
Node's native TypeScript type-stripping — that needs **Node ≥ 22.18** (or ≥ 23.6). The
package's `engines.node` (`>=18`) describes the *built* `dist/` output consumers `npm install`,
which is plain JS and has no such requirement; it's only running the test suite from source
that needs the newer runtime.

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
