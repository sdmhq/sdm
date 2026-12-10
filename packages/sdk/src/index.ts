/**
 * sdm-sdk — Typed TypeScript client for the Social Digital Marketer API.
 * Zero runtime dependencies; plain ESM.
 *
 * Types and coverage are audited against the hand-written OpenAPI 3.1 spec in
 * app/src/app/api/v1/openapi.ts (served at GET /api/v1/openapi.json). Keep this
 * file in sync with that spec; src/index.test.ts asserts full core-loop coverage
 * against a manually-audited fixture of every /api/v1/* operationId.
 *
 * Not covered by this client (intentional, see README "Known gaps"):
 *  - GET /api/v1/packs/{id}/events — a text/event-stream (SSE) endpoint; poll
 *    getPack(id) instead, or open the stream yourself. (The AI Studio run
 *    stream IS wrapped: studioRunEvents() and waitForStudioRun().)
 *  - /api/v1/social/** — OAuth connection-management endpoints. These are
 *    authenticated with a browser session cookie, not a Bearer API key, and
 *    are for the Studio UI itself, not third-party API-key integrations.
 */

// ---------------------------------------------------------------------------
// Types (derived from openapi.ts schemas)
// ---------------------------------------------------------------------------

export type PackStatus = "created" | "ingesting" | "transcribing" | "generating" | "ready" | "failed";
/**
 * `paused` (ASOS-171): a publish held, not failed, while the workspace has no active plan. When a
 * plan returns it is rescheduled if its time is still ahead; otherwise it stays paused and is never
 * published automatically.
 */
/** "waiting_for_credits" (ASOS-278): due, but the workspace is out of credits; it publishes
 *  automatically once credits are added (nothing is charged for a post that did not go out). */
export type ItemStatus = "draft" | "pending_approval" | "scheduled" | "publishing" | "published" | "failed" | "paused" | "waiting_for_credits";
/** ASOS-23.2 approval_history.action. */
export type ApprovalAction = "submit" | "approve" | "reject";
/**
 * `"manual"` (ASOS-50/ASOS-57) writes drafts directly from your own text —
 * no model call, no AI feature flag required, always available. The other
 * four source types call the AI generation pipeline and are refused with
 * `SdmError` (`.status === 400`, `.body.code === "AI_DISABLED"`) in an
 * environment that hasn't enabled the `ai` feature flag.
 */
export type SourceType = "video" | "article" | "rss" | "text" | "manual";
export type SearchHitType = "pack" | "item";
export type ConnectionStatus = "live" | "sandbox" | "pending_review";
export type WebhookEvent = "pack.ready" | "pack.failed" | "item.published" | "item.failed" | "product.news";
export type WorkspaceRole = "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";
/**
 * `"off"` never auto-generates a pack from a new feed item. `"create"` and
 * `"autopilot"` both do — see the caveat on `createRssWatch` about how the
 * account-level autopilot setting, not this value alone, determines whether
 * the resulting items are then published without a `publishItem()` call.
 */
export type RssAutoCreate = "off" | "create" | "autopilot";
export type GoalMetric =
  | "views"
  | "likes"
  | "reposts"
  | "replies"
  | "engagement"
  | "engagement_rate"
  | "posts_published";
export type GoalPeriod = "week" | "month";
export type AssistantActionType = "propose_edit" | "suggest_schedule" | "create_goal";

export interface PackSource {
  type: SourceType;
  /** Required for type video | article | rss. */
  url?: string;
  /**
   * Required for type text | manual. For manual, this is the shared post
   * text used for any targeted channel that has no entry in `variants`.
   */
  text?: string;
}

export interface CreatePackRequest {
  source: PackSource;
  title?: string;
  options?: { voiceId?: string };
  /**
   * Required when `source.type` is `"manual"`. Each entry is a
   * `connectionId` or a bare platform code (see `listConnections()`) naming
   * a channel already connected in the resolved workspace. Two channels on
   * the same platform collapse onto one shared draft (RFC-0008). Ignored
   * for every other source type.
   */
  channels?: string[];
  /**
   * Manual create only: per-platform text overrides, keyed by platform
   * code, applied instead of `source.text` for that platform's draft. Every
   * key must name a platform among the resolved `channels`.
   */
  variants?: Record<string, string>;
  /**
   * Manual create only: media asset ids (from the workspace media library)
   * attached to every targeted platform's draft, unless overridden per
   * platform by `mediaOverrides`.
   */
  mediaAssetIds?: string[];
  /**
   * Manual create only: per-platform media asset id overrides, keyed by
   * platform code — overrides the shared `mediaAssetIds` for that platform
   * (an empty array explicitly means "no media for this platform"). Every
   * key must name a platform among the resolved `channels`.
   */
  mediaOverrides?: Record<string, string[]>;
}

export interface CreatePackResponse {
  id: string;
  status: PackStatus;
  statusUrl: string;
}

export interface PackItem {
  id: string;
  platform: string;
  kind: string;
  content: unknown;
  status: ItemStatus;
  scheduledAt: number | null;
  publishedAt: number | null;
  externalUrl: string | null;
}

export interface Pack {
  id: string;
  title: string;
  status: PackStatus;
  statusDetail: string | null;
  createdAt: number;
  items: PackItem[];
  transcriptAvailable: boolean;
}

export interface PackListItem {
  id: string;
  title: string;
  status: PackStatus;
  createdAt: number;
  itemCount: number;
}

export interface PackList {
  packs: PackListItem[];
  total: number;
}

export interface Workspace {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface WorkspaceList {
  workspaces: Workspace[];
}

export interface CreateWorkspaceRequest {
  name: string;
}

export interface RenameWorkspaceRequest {
  name: string;
}

export interface PublishRequest {
  connectionId?: string;
  /** epoch ms in the future; omit to publish immediately */
  scheduledAt?: number;
}

export interface ItemSummary {
  id: string;
  projectId: string;
  platform: string;
  kind: string;
  status: ItemStatus;
  scheduledAt: number | null;
  publishedAt: number | null;
  externalUrl: string | null;
}

// -- Item lifecycle: delete / duplicate (ASOS-168) ---------------------------

/** Returned by `deleteItem()`. */
export interface DeleteItemResponse {
  deleted: true;
  id: string;
  projectId: string;
  /** Queued jobs for the item that were cancelled (e.g. a scheduled publish). */
  cancelledJobs: number;
}

/**
 * The machine-readable `code` on a refused `deleteItem()` (`SdmError.body.code`):
 * `item_published`, `item_publishing` and `item_has_receipts` come with a 409;
 * `not_author` with a 403 (an EDITOR deleting an item they didn't author).
 */
export type DeleteItemRefusalCode = "item_published" | "item_publishing" | "item_has_receipts" | "not_author";

/** Returned by `duplicateItem()` — the NEW draft item. */
export interface DuplicateItemResponse extends ItemSummary {
  /** The id of the item that was copied. */
  sourceItemId: string;
}

// -- Approvals (ASOS-23.2) ---------------------------------------------------

export interface ApproveItemRequest {
  /** The sha256 content fingerprint you last reviewed. If the item's CURRENT
   *  content no longer matches, the approve is refused (`.status === 409`)
   *  instead of silently recording your approval against content you never
   *  actually saw. REQUIRED: the server answers 400 without it. Get it from
   *  `listPendingApprovals()` → `contentFingerprint`. */
  expectedContentHash: string;
  /** Optional note attached to the approval. */
  comment?: string;
  /** ASOS-365: the connected account this approval allows the post to go to (see
   *  `listConnections()`). Default: the account the publisher would use now. Publishing to a
   *  different account is refused (409) until the item is approved again. */
  connectionId?: string;
}

export interface RejectItemRequest {
  /** Required — shown to whoever submitted the item. */
  comment: string;
  /** ASOS-74/75: the sha256 content fingerprint you last reviewed (the item's
   *  `contentFingerprint`). If the item's CURRENT content no longer matches, the
   *  reject is refused (`.status === 409`) instead of silently recording a
   *  decision against content you never actually saw — the same binding
   *  `approveItem()`'s `expectedContentHash` provides. Omit to reject
   *  unconditionally, unchanged from before ASOS-74. */
  expectedContentHash?: string;
}

export interface PendingApprovalItem {
  id: string;
  projectId: string;
  platform: string;
  kind: string;
  /** Raw (unparsed) JSON string — the exact bytes `contentFingerprint` was computed over. */
  content: string;
  /**
   * sha256 fingerprint of `content`. Pass this back as `expectedContentHash`
   * on `approveItem()` to bind the approval to the exact content you
   * reviewed here.
   */
  contentFingerprint: string;
  submittedBy: string | null;
  submittedAt: number | null;
}

export interface PendingApprovalList {
  items: PendingApprovalItem[];
  /**
   * ASOS-74/75: opaque cursor for the next page (pass back as `cursor` to
   * `listPendingApprovals()`), or `null` on the last page / when `id` was
   * given. Never decode this — its shape may change.
   */
  nextCursor: string | null;
  /** Total `pending_approval` items in the workspace, independent of `limit`/`cursor`. */
  total: number;
}

export interface ApprovalHistoryEntry {
  id: string;
  actorId: string;
  action: ApprovalAction;
  comment: string | null;
  createdAt: number;
  /** Set when the decision was made through an `approve`-scoped API key: that key's id. */
  apiKeyId?: string | null;
  /** The workspace OWNER who granted that key the `approve` scope (with `apiKeyId`). */
  apiKeyGrantedBy?: string | null;
}

export interface ApprovalHistoryResponse {
  history: ApprovalHistoryEntry[];
}

export interface ScoreEnqueued {
  jobId: string;
}

export interface ScoreBreakdownItem {
  criterion: string;
  score: number;
  comment: string;
}

export interface Score {
  overall: number;
  breakdown: ScoreBreakdownItem[];
  suggestions: string[];
  createdAt: number;
  stale: boolean;
}

export interface ScoreResponse {
  score: Score | null;
}

export interface MetricsSnapshot {
  metrics: Record<string, number>;
  fetchedAt: number;
}

export interface MetricsResponse {
  support: unknown;
  latest: MetricsSnapshot | null;
  history: MetricsSnapshot[];
}

export interface ConfigKey {
  key: string;
  set: boolean;
}

export interface Connection {
  id: string;
  platform: string;
  label: string;
  status: ConnectionStatus;
  createdAt: number;
  note: string | null;
  configKeys: ConfigKey[];
}

export interface ConnectionList {
  connections: Connection[];
}

/** One credit history entry (ASOS-282). Credits only, never money; at most one decimal place. */
export interface CreditHistoryEntry {
  /** Opaque, stable entry id. */
  id: string;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Human label, e.g. "Published to LinkedIn: 1 credit". */
  label: string;
  /** capture, hold, release, debit, refund, topup, grant_allowance, rollover_expire, pack_expire, clawback, ... */
  kind: string;
  feature: string | null;
  /** Size of the entry in credits, never negative. */
  amount: number;
  /** Change to the credits the workspace can spend (signed). A hold sets credits aside (negative),
   *  the capture after it changes nothing more, a release returns them. */
  change: number;
  /** The post (pack item) a publish entry is for. */
  postId: string | null;
  /** Destination of a publish entry, e.g. "LinkedIn". */
  channel: string | null;
  /** True for an entry from the credit system before ledger v2. */
  legacy: boolean;
}

/** Why a capability is on or off (GET /api/v1/capabilities, ASOS-236). `plan`: an upgrade would enable it. */
export type CapabilityReason = "ok" | "plan" | "not_released" | "killed" | "override" | "store_unavailable_default";

/**
 * The workspace's evaluated capabilities: client-visible features only, with their outcome, never
 * rollout rules. The server stays authoritative; treat this as a hint for what to show.
 */
export interface Capabilities {
  /** Version of the feature-flag state the decisions were made with (0 when none). */
  version: number;
  features: Record<string, Capability> & {
    /** RFC-0016: AI Studio is on for this workspace and it is in the beta (the AI Studio methods work). */
    ai_studio_access?: Capability;
  };
  /** ASOS-990.1: everything SDM can do here, in catalog order. */
  catalog: CatalogCapability[];
  /** ASOS-990.1: the ways to use SDM and who each suits. */
  waysOfWorking: WayOfWorking[];
}

/** ASOS-990.1: a catalog category. */
export type CapabilityCategory = "create" | "video" | "review" | "schedule" | "channels" | "brand" | "insights" | "automation" | "team" | "account";
/** ASOS-990.1: a way to use SDM. `web` is Studio in the browser. */
export type Surface = "web" | "mcp" | "cli" | "api" | "sdk" | "python" | "webhooks";

/** ASOS-990.1: one thing SDM can do, and every way to reach it (GET /api/v1/capabilities `catalog`). */
export interface CatalogCapability {
  /** Stable kebab-case id; news entries name it. */
  id: string;
  title: string;
  /** One plain sentence. */
  summary: string;
  category: CapabilityCategory;
  /** YYYY-MM-DD it first worked in production. */
  since: string;
  /** Where it is in Studio. */
  web?: { path: string; label: string; url: string };
  /** MCP tool names. */
  mcp?: string[];
  /** CLI commands, as typed after `sdm`. */
  cli?: string[];
  /** v1 operationIds. */
  api?: string[];
  /** Webhook events it sends. */
  webhooks?: string[];
  /** Who it suits, as "you ..." phrases. */
  fitsWhen: string[];
}

/** ASOS-990.1: a way to use SDM, and who it suits. */
export interface WayOfWorking {
  surface: Surface;
  title: string;
  summary: string;
  bestFor: string[];
  start: { label: string; href: string; url: string };
}

/** ASOS-990.1: one product news entry. */
export interface NewsEntry {
  /** Stable id, `YYYY-MM-DD-slug`. */
  id: string;
  /** YYYY-MM-DD it reached production. */
  date: string;
  title: string;
  body: string;
  /** Ids of the capabilities it is about. */
  capabilities: string[];
  /** A big launch. */
  major: boolean;
  /** Whether the key's owner has seen it (in Studio, MCP, the CLI or the API). */
  seen: boolean;
}

/** GET /api/v1/news (ASOS-990.1). */
export interface NewsPage {
  entries: NewsEntry[];
  unseenCount: number;
  lastSeenId: string | null;
}

/** POST /api/v1/news/seen (ASOS-990.1). */
export interface NewsSeen {
  lastSeenId: string;
  unseenCount: number;
}

export interface Capability {
  enabled: boolean;
  reason: CapabilityReason;
}

export interface CreditHistoryPage {
  source: "ledger" | "legacy";
  entries: CreditHistoryEntry[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export interface Voice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface VoiceList {
  voices: Voice[];
}

export interface SearchResult {
  type: SearchHitType;
  id: string;
  projectId: string;
  title: string;
  snippetHtml: string;
  platform?: string;
  kind?: string;
  status?: string;
  sourceType?: string;
}

export interface SearchResponse {
  results: SearchResult[];
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** Shown once, only in the createWebhook response; never returned by listWebhooks. */
  secret?: string;
  lastStatus: number | null;
  lastDeliveryAt: number | null;
  createdAt: number;
}

export interface WebhookList {
  endpoints: WebhookEndpoint[];
}

export interface CreateWebhookRequest {
  url: string;
  events: WebhookEvent[];
  /** HMAC secret; auto-generated if omitted. */
  secret?: string;
}

export interface DeleteResult {
  ok: true;
}

export interface SlotSuggestion {
  /** ISO 8601 UTC datetime. */
  iso: string;
  /** Human-readable label, e.g. "Mon 09:30". */
  label: string;
}

export interface SlotList {
  slots: SlotSuggestion[];
}

export interface RssWatch {
  id: string;
  feedUrl: string;
  label: string;
  active: boolean;
  autoCreate: RssAutoCreate;
  lastItemGuid: string | null;
  lastCheckedAt: number | null;
  createdAt: number;
}

export interface RssWatchList {
  watches: RssWatch[];
}

export interface CreateRssWatchRequest {
  feedUrl: string;
  label?: string;
  autoCreate?: RssAutoCreate;
}

export interface RegenerateRequest {
  /** Optional instruction to guide the regeneration (e.g. "make it more concise"). */
  instruction?: string;
}

export interface RegenerateResponse {
  jobId: string;
}

export interface AssistantAction {
  type: AssistantActionType;
  /** Shape depends on `type`: propose_edit {itemId, newContent}; suggest_schedule {itemId, atIso}; create_goal {name, metric, platform?, targetValue, period}. */
  [key: string]: unknown;
}

export interface AssistantChatRequest {
  /** Continue an existing thread; omit to start a new one. */
  threadId?: string;
  message: string;
  context?: { itemId?: string; projectId?: string };
}

export interface AssistantChatResponse {
  threadId: string;
  message: {
    content: string;
    actions: AssistantAction[];
  };
}

export interface GoalProgress {
  current: number;
  target: number;
  pct: number;
  periodEndsIso: string;
}

export interface Goal {
  id: number;
  name: string;
  metric: GoalMetric;
  platform: string | null;
  targetValue: number;
  period: GoalPeriod;
  active: 0 | 1;
  createdAt: string | null;
  progress: GoalProgress | null;
}

export interface GoalList {
  goals: Goal[];
}

export interface CreateGoalRequest {
  name: string;
  metric: GoalMetric;
  platform?: string;
  targetValue: number;
  period: GoalPeriod;
}

export interface Memory {
  id: number;
  kind: "insight" | "preference" | "outcome";
  content: string;
  confidence: number;
  source: "reflection" | "user";
  pinned: 0 | 1;
}

export interface InsightsResponse {
  /** Per-platform performance and best publish hours over the last 14 days. */
  performance: unknown;
  /** Goal progress rows. */
  goals: unknown[];
  memories: Memory[];
  generatedAt: string;
}

// -- AI Studio (beta, RFC-0016) ------------------------------------------------
//
// Needs a key with the opt-in `studio` scope. Bodies keep the Studio's shapes: run, gate, edit and agent
// bodies are snake_case; Image & Video (generation) bodies are camelCase. Credits only; no URL is ever
// returned: outputs are asset ids, and their bytes come from `getMediaAssetContent` / `downloadAsset`.

export type StudioTier = "draft" | "standard" | "premium" | "animatic";
export type StudioUpgradeTier = "standard" | "premium";
export type StudioRunStatus = "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";

/** An agent as `listStudioAgents` shows it (no `input_schema`). */
export interface StudioAgentSummary {
  id: string;
  version: string;
  name: string;
  summary: string;
  use_case: string;
  status: string;
  tiers: StudioTier[];
  gates: string[];
  price_range?: { min: number; max: number; unit: "run" | "language" };
  [key: string]: unknown;
}

export interface StudioAgentList {
  groups: Array<{ agents: StudioAgentSummary[]; [key: string]: unknown }>;
}

/** One agent with the JSON Schema of its `inputs` (snake_case). */
export interface StudioAgent extends StudioAgentSummary {
  input_schema: Record<string, unknown>;
  formats?: Array<{ aspect_ratio: string; duration_s: number; min_s?: number; max_s?: number }>;
  video_models?: Array<{ id: string; label: string; credits_per_s: number; [key: string]: unknown }>;
}

export interface StudioOptions {
  models: Array<Record<string, unknown>>;
  voices: Array<Record<string, unknown>>;
  /** The languages a voice speaks: `code` for a plan's or a presenter's language; `preview` where the voice model is still in preview. */
  voiceLanguages?: Array<{ code: string; label: string; native?: string; script?: string; preview?: boolean }>;
  /** Stock presenter looks. The workspace's saved presenters are `listStudioAvatars()`. */
  presenters: Array<Record<string, unknown>>;
  targets: Array<Record<string, unknown>>;
}

/** One presenter saved in Studio (a custom avatar). */
export interface StudioAvatar {
  /** A plan's `avatar_id`, a generation's `avatarId`. */
  id: string;
  name: string;
  /** The photo (`getMediaAssetContent`). */
  photoAssetId?: string;
  voice?: string;
  language?: string;
  /** False until the photo's permission is recorded in Studio (a key never records it) and its voice is available. */
  usable: boolean;
  unavailableReason?: "photo_unavailable" | "permission_required" | "voice_unavailable" | null;
  [key: string]: unknown;
}

export interface StudioAvatarList {
  avatars: StudioAvatar[];
}

/** One brand profile: the brand kit, or a researched site. Send it as `brand: { kind: "profile", id }`. */
export interface StudioBrand {
  id: string;
  name: string;
  source: "kit" | "site";
  logoAssetId?: string | null;
  colors?: string[];
  tagline?: string;
  voice?: string;
  [key: string]: unknown;
}

export interface StudioBrandList {
  /** The brand kit first, then each researched site. */
  brands: StudioBrand[];
}

/** A display snapshot of today's (UTC) AI Studio cap, in credits. Never purchase approval. */
export interface StudioSpendLimits {
  daily_cap: number;
  remaining: number;
  held: number;
}

export interface StudioEstimateRequest {
  tier: StudioTier;
  /** The brief per the agent's `input_schema`. Required, except with `intake_id`: then leave it out. */
  inputs?: Record<string, unknown>;
  units?: number;
  duration_s?: number;
  scene_references?: Array<Record<string, unknown>>;
  source_run_id?: string;
  /** A ready plan's `id` (`createStudioIntake`), instead of `inputs`: the server uses the plan's stored inputs. */
  intake_id?: string;
}

/**
 * `credits` is the expected price; `hold_credits` the most the run can cost. Show both; the agreed price to send as
 * `quoted_credits` is `hold_credits` (the server holds it and compares it with its own).
 */
export interface StudioEstimate {
  credits: number;
  hold_credits: number;
  spend_readiness: Record<string, unknown>;
}

export interface StudioCreateRunRequest {
  agent_id: string;
  tier: StudioTier;
  /** The brief per the agent's `input_schema`. Required, except with `intake_id`: then leave it out. */
  inputs?: Record<string, unknown>;
  /** The price the person agreed to: `estimateStudioRun().hold_credits`. Required: missing is 400 `PRICE_REQUIRED`. */
  quoted_credits: number;
  targets?: Array<{ network: string; aspect_ratio: string }>;
  brand?: Record<string, unknown>;
  scene_references?: Array<Record<string, unknown>>;
  /** A ready plan's `id` (`createStudioIntake`), instead of `inputs`: the server uses the plan's stored inputs. */
  intake_id?: string;
}

// Guided intake (RFC-0016 Amendment 1). Some workspaces refuse every estimate and run with 422 `READINESS_REQUIRED`
// until the brief is planned: plan it (free), then send the plan's `id` as `intake_id` and no `inputs`.

/** The planning quote: `createStudioIntake` must send it back unchanged (else 409 `INTAKE_QUOTE_CHANGED`). */
export interface StudioIntakeQuote {
  mode: "off" | "shadow" | "on";
  estimatedCredits: number;
}

export type StudioIntakeStatus =
  | { enabled: false }
  | { enabled: true; free_readiness: true; available: boolean; quote: StudioIntakeQuote };

/** One step of the planning conversation. An answered question is two turns: the assistant's, then the person's. */
export interface StudioIntakeTurn {
  id?: string;
  resolves?: string;
  role: "assistant" | "person";
  text: string;
  /** The question's `ask.key`, on both turns. */
  answer_key?: string;
  /** The person's turn: the chosen option's `value`, or the answer. */
  value?: string | number;
}

/** A file or link to plan with (at most 6). A file is this workspace's ready upload whose permission is already settled. */
export interface StudioIntakeAttachment {
  kind: "image" | "video" | "audio" | "document" | "url";
  /** What it is, in the person's words (e.g. "Mike"). */
  name?: string;
  /** The asset, for every kind but `url`. */
  asset_id?: string;
  /** A public HTTPS link, for kind `url` only. */
  url?: string;
}

export interface StudioIntakeRequest {
  /** At least 10 characters. Optional only when `inputs` names a saved blueprint. */
  idea?: string;
  /** A presenter saved in Studio (`listStudioAvatars()` id) whose photo permission is recorded. */
  avatar_id?: string;
  /** A public HTTPS page the planner researches for the brief. */
  site_url?: string;
  /**
   * Photos, videos, sounds, documents or links to plan with (at most 6). For each photo the planner asks how to use
   * it (`ask.photo.asset_id` names it): answer with the `ask.key` turn, e.g. `value: "character:Mike"`.
   */
  attachments?: StudioIntakeAttachment[];
  /** Remake a saved blueprint ("Make one like this"): its asset id, and optionally a cast to use. */
  inputs?: { source_blueprint_asset: string; cast_ref?: string };
  /** At most 10 networks. */
  platforms?: string[];
  language?: string;
  duration_s?: number;
  aspect_ratio?: "9:16" | "16:9" | "1:1" | "4:5";
  prefer_agent?: string;
  brand?: Record<string, unknown>;
  brief_details?: Record<string, unknown>;
  /** The conversation so far (at most 80). Send `[]` on the first call to let the planner lead with questions, as Studio does. */
  turns?: StudioIntakeTurn[];
  /** `getStudioIntakeStatus().quote`, unchanged. */
  quote: StudioIntakeQuote;
}

/** A question back: ask the person, then call `createStudioIntake` again with `turns` extended by it and the answer. */
export interface StudioIntakeAsk {
  ask: {
    key: string;
    text: string;
    why?: string;
    options?: Array<{ value: string | number; label: string; [key: string]: unknown }>;
    default?: string | number;
    other?: boolean;
    /** Present when the question is about an attached photo: which one, and the key of its permission question. */
    photo?: { asset_id: string; name?: string; consent_key?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  asked?: number;
  charged_credits: number;
}

/** The settings a plan says who chose (`setting_origins`), each changed with a `setting:<key>` person turn. */
export type StudioPlanSetting = "duration_s" | "scene_count" | "aspect_ratio" | "tier" | "language" | "speech" | "voice" | "music" | "video_model" | "cast";

/**
 * The one person turn that sets or changes a plan setting, as Studio sends it: e.g. `studioSettingTurn("video_model",
 * "fal/fal-ai/kling-video/o3/pro/image-to-video")` picks the clips' model (a model id from the agent's `video_models`),
 * `studioSettingTurn("scene_count", 8)`, `studioSettingTurn("cast", "keep")`. Append it to `turns` and plan again.
 */
export function studioSettingTurn(key: StudioPlanSetting, value: string | number): StudioIntakeTurn {
  return { role: "person", answer_key: `setting:${key}`, text: String(value) };
}

/** One person in a plan's cast. */
export interface StudioPlanCastMember {
  id: string;
  /** Their name, else their role. */
  label: string;
  role: string;
  /** What they do in the story, one short sentence ("" when none). */
  part: string;
  /** `named`, `supporting` (a part in the script) or `extra` (a background group). */
  presence: "named" | "supporting" | "extra" | (string & {});
  age_band: string | null;
  /** Says lines on camera. */
  speaks: boolean;
  /** Gets a cast sheet, so their face stays the same in every scene. */
  sheet: boolean;
}

/**
 * A story's cast, before its scenes are fixed. Keep it, leave it to the Studio or change it with one person turn
 * `{role: "person", answer_key: "setting:cast", text: "keep" | "decide" | <words, e.g. "add regulars at the stall">}` and plan
 * again. When `ask` is true, ask the person who should be in it before starting the run.
 */
export interface StudioPlanCast {
  members: StudioPlanCastMember[];
  /** `you`: the person set or changed it; `studio`: the Studio's cast. */
  origin: "you" | "studio";
  confirmed: boolean;
  ask: boolean;
  /** The question in words when `ask`, else "". */
  question: string;
  /** Cast sheets in the price. */
  sheets: number;
  /** The cast sheets' share of the expected price, in credits; null while it can't be priced. */
  credits: number | null;
}

/** A plan: start it with `intake_id: id` and no `inputs` (`brief.inputs` is for showing). Tell one from a question with `"brief" in answer`. */
export interface StudioIntakePlan {
  id: string;
  agent_id: string;
  agent_reason: string;
  plan_summary?: string;
  confidence?: number;
  alternatives?: Array<{ agent_id: string; name: string; why: string }>;
  decisions?: Array<{ key: string; label: string; options: Array<{ value: string | number; label: string }>; default: string | number; why: string }>;
  brief: { agent_id: string; tier: string; inputs: Record<string, unknown>; targets: Array<{ network: string; aspect_ratio: string }>; [key: string]: unknown };
  notes: Record<string, string>;
  facts: Array<{ text: string; kind: string; source: string }>;
  references: Array<{ role: string; caption: string }>;
  missing: string[];
  warnings: string[];
  /** Present in a brief-contract workspace: only a `ready` plan can be priced and run. */
  readiness?: { state: "needs_detail" | "needs_edit" | "ready" | null; [key: string]: unknown };
  /** A question the planner still has about the brief (answer it like a `StudioIntakeAsk`), or null. */
  ask?: StudioIntakeAsk["ask"] | null;
  brief_contract?: Record<string, unknown>;
  /** In a brief-contract workspace: who chose each setting, `person` or `studio`. */
  setting_origins?: Partial<Record<StudioPlanSetting, "person" | "studio">>;
  /** A story with people: who is in it (absent: no cast to show). */
  plan_cast?: StudioPlanCast;
  /** Null for a plan made over the API (no presenter in phase 1). */
  presenter: { name: string } | null;
  site: Record<string, unknown> | null;
  charged_credits: number;
  created_at: number;
  [key: string]: unknown;
}

export interface StudioCredits {
  held: number;
  /** What the run has been charged in the end, with every attempt, retry, edit and watermark removal, less refunds. It is 0 until the run settles; until then, see cancel_charge. */
  spent: number;
  /** At a gate: what the next step costs; otherwise null. */
  next_step: number | null;
  /** What a cancel would charge now for the work done so far; null once the run has ended. It can grow while the run works. */
  cancel_charge?: number | null;
  /** Credits refunded on this run. `spent` already leaves them out. */
  refunded?: number;
  /** The most this run could ever be charged, as approved: every hold so far, plus watermark removal. */
  reserved?: number;
}

/**
 * One choice at an open gate. `priced` decisions cost credits: send `credits` back as `quoted_credits` (for the
 * spend gate's `raise`, `credits` is the suggested new total hold and goes back in `credits`).
 */
export interface StudioGateDecision {
  action: string;
  tier?: StudioUpgradeTier;
  priced: boolean;
  credits?: number;
}

export interface StudioAwaiting {
  gate: string;
  decisions: StudioGateDecision[];
  [key: string]: unknown;
}

export interface StudioRunEvent {
  seq: number;
  type: string;
  step?: string | null;
  ts?: number | string | null;
  data?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface StudioRunSummary {
  id: string;
  agent_id: string;
  tier: StudioTier;
  status: StudioRunStatus;
  stage: string | null;
  progress: number;
  credits: StudioCredits;
  error: { code: string; message: string } | null;
  created_at?: number;
  updated_at?: number;
  finished_at?: number | null;
  [key: string]: unknown;
}

export interface StudioRunList {
  runs: StudioRunSummary[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  next_cursor: string | null;
}

/** The run as the Studio shows it, with every `url` and `thumb_url` removed. */
export interface StudioRun extends StudioRunSummary {
  /** Null unless `status` is `awaiting_approval`. */
  awaiting: StudioAwaiting | null;
  final: { asset_id: string; width: number | null; height: number | null; bytes: number | null; duration_s: number | null } | null;
  outputs: { items: Array<{ asset_ref: string; role?: string; media_type?: string; [key: string]: unknown }>; [key: string]: unknown } | null;
  versions?: Array<Record<string, unknown>>;
  /** The latest events (at most 50), oldest first. */
  events: StudioRunEvent[];
  inputs: Record<string, unknown>;
  /** Create and dubs only: true when this answered a repeated Idempotency-Key. */
  idempotent_replay?: boolean;
}

/** A gate decision: `action` is one of the open gate's `awaiting.decisions[].action`. */
export interface StudioGateRequest {
  action:
    | "approve" | "redo" | "deliver_animatic" | "rewrite" | "retry" | "retry_with_model" | "deliver_with_stills"
    | "raise" | "stop" | "continue" | "edit_scene" | "accept_shorter" | "edit";
  /** Required on a priced decision (`approve` with a `tier`, `retry`): the decision's `credits`. */
  quoted_credits?: number;
  tier?: StudioUpgradeTier;
  /** Spend gate `raise` only: the new total hold, in credits. */
  credits?: number;
  redo?: string[];
  /** Frames gate `redo` only: a changed visual description per scene being redone (ASOS-943). */
  prompts?: Record<string, { keyframe_prompt?: string; video_prompt?: string }>;
  scenes?: string[];
  scene_id?: string;
  model?: string;
  prompt?: string;
  notes?: string;
  edits?: Record<string, Record<string, string>>;
  line_ids?: string[];
  end_vo?: string;
  tagline?: string;
  cta?: string;
  language?: string;
}

export interface StudioRetryQuote {
  /** Changes every 5-minute window and with any change to the run or the price. */
  quote_id: string;
  /** The most the retry can cost; send it back as `quoted_credits`. */
  total_credits: number;
  /** epoch ms */
  expires_at: number;
  payment_notice: string;
}

export interface StudioRetryRequest {
  quote_id: string;
  quoted_credits: number;
}

export interface StudioEditPlanRequest {
  text: string;
  scene_id?: string | null;
}

/** A question back (`kind: "ask"`) or the proposed clip edits with their prices (`kind: "plan"`). */
export interface StudioEditPlan {
  kind: "ask" | "plan";
  question?: string;
  options?: unknown[];
  steps?: Array<StudioClipEdit & { credits: number; hold_credits: number; [key: string]: unknown }>;
  credits_total?: number;
  hold_credits?: number;
  warnings?: unknown[];
}

export type StudioClipEditAction =
  | "regenerate_clip" | "regenerate_keyframe" | "re_voice" | "retime" | "reorder" | "replace_clip" | "drop_scene"
  | "add_scene" | "re_export" | "change_language" | "change_character" | "rewrite_narration" | "rewrite_scene"
  | "change_levers" | "change_music" | "set_scene_text" | "set_final_length" | "set_final_aspect";

export interface StudioClipEdit {
  scene_id?: string | null;
  action: StudioClipEditAction;
  payload?: Record<string, unknown>;
}

export interface StudioEditQuote {
  credits: number;
  /** The most it can cost; send it as `quoted_credits` on `editStudioRun`. */
  hold_credits: number;
  impact?: Record<string, unknown> | null;
  model_change?: Record<string, unknown>;
  warnings?: unknown[];
}

export interface StudioRenderRequest {
  format?: { width: number; height: number; aspect_ratio: "9:16" | "16:9" | "1:1" | "4:5" };
}

export interface StudioDubRequest {
  languages: string[];
  voice?: string;
  steer?: string;
  /** From `estimateStudioRun("localization_dub", { tier, inputs: { languages } })`. Required. */
  quoted_credits: number;
}

export interface StudioDubList {
  dubs: Array<Record<string, unknown>>;
}

export interface StudioTimeline {
  timeline: Record<string, unknown>;
  /** Asset id → its id and kind. No URLs. */
  media: Record<string, { asset_id: string; kind: string }>;
  version: number;
  can_edit: boolean;
}

export interface StudioDraftsRequest {
  title?: string;
  text: string;
  channels: string[];
}

/** An Image & Video request (camelCase). Lip sync is not available over the API. */
export interface StudioGenerationInput {
  modelId: string;
  prompt?: string;
  params?: { aspect?: string; durationSec?: number; resolution?: string; audio?: boolean; music?: Record<string, unknown> };
  refAssetIds?: string[];
  endFrameId?: string;
  imageRefIds?: string[];
  videoRefIds?: string[];
  audioRefIds?: string[];
  enhance?: boolean;
  brandId?: string | null;
  templateId?: string;
  avatarId?: string;
  speechText?: string;
  speechAssetId?: string;
  voice?: string;
  pronunciations?: Array<Record<string, unknown>>;
}

export interface StudioGenerationRequest extends StudioGenerationInput {
  /** The credits `quoteStudioGeneration` gave for one output. Required. */
  quotedCredits: number;
}

export interface StudioGenerationQuoteRequest extends StudioGenerationInput {
  /** 1-4 outputs (default 1). */
  count?: number;
}

export interface StudioGeneration {
  id: string;
  modelId?: string;
  kind?: string;
  prompt?: string;
  status: string;
  progress?: number;
  estCredits?: number | null;
  asset?: { id: string; width: number | null; height: number | null; mime: string | null } | null;
  error?: string | null;
  createdAt?: number;
  finishedAt?: number | null;
  [key: string]: unknown;
}

export interface StudioGenerationList {
  generations: StudioGeneration[];
}

/** `getCreditBalance`: the workspace's credits now, as the billing page shows them. Credits only, never money. */
export interface CreditBalance {
  /** Credits that can be spent now (0 while the workspace is locked). */
  remaining: number;
  allowanceRemaining: number;
  addOnBalance: number;
  limit: number;
  used: number;
  /** No active plan: nothing can be spent. */
  locked: boolean;
  periodStart?: number;
  nextPackExpiresAt?: number | null;
  /** Where a person buys credits. No key can buy them. */
  buyCredits?: string;
}

/** `startMediaUpload` (scope `studio`). The type is checked again against the bytes when the upload completes. */
export interface MediaUploadStartRequest {
  filename: string;
  /** Exact size in bytes. Images up to 20 MB, videos 300 MB, audio 40 MB. */
  size: number;
  mime: string;
  /** `media` (default) for an image or a video, `audio` for sound. */
  kind?: "media" | "audio";
  sha256?: string;
}

/**
 * Where the bytes go. `single`: PUT the whole file to `put.url` with `put.headers` and no Authorization header.
 * `multipart`: sign parts with `signMediaUploadParts`, PUT each `partSize` bytes and keep each ETag. `chunked`: PUT each
 * `chunkSize` bytes with `putMediaUploadChunk`. The upload URLs are write-only for this one file and expire; never log them.
 */
export interface MediaUploadStart {
  uploadId: string;
  mode: "single" | "multipart" | "chunked";
  expiresAt?: number;
  put?: { url: string; method?: "PUT"; headers?: Record<string, string>; expiresIn?: number };
  partSize?: number;
  partCount?: number;
  chunkSize?: number;
  totalChunks?: number;
  [key: string]: unknown;
}

export interface MediaUploadParts {
  parts: Array<{ n: number; url: string }>;
  expiresIn?: number;
}

/**
 * `completeMediaUpload`: the person's own statement, recorded with this key as the actor. A key never records consent:
 * `likenessPermission` or any consent field is 422 `CONSENT_REQUIRES_STUDIO`.
 */
export interface MediaUploadCompleteRequest {
  declaration: { rightsConfirmed: true; containsPerson?: boolean };
  /** Multipart only: every part with the ETag the storage answered. */
  parts?: Array<{ n: number; etag: string }>;
}

/** A library asset without its bytes (no path, key or URL). */
export interface MediaAsset {
  id: string;
  status: "processing" | "ready" | "failed";
  kind: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  originalName?: string | null;
  createdAt?: number;
  role?: string | null;
  width?: number;
  height?: number;
  seconds?: number;
  hasAudio?: boolean;
  uploadRightsConfirmed?: boolean;
  containsPerson?: boolean | null;
  likenessConsent?: boolean | null;
  sourceOwnership?: boolean | null;
  /** What the person still confirms in AI Studio before a use that needs it (`LIKENESS_CONSENT`, `SOURCE_OWNERSHIP`). */
  confirmInStudio?: Array<{ code: string; text: string }>;
  [key: string]: unknown;
}

/** One event of `studioRunEvents` (the SSE stream of a run). */
export type StudioRunStreamEvent =
  | { event: "progress"; data: StudioRunEvent }
  | { event: "state"; data: { status: StudioRunStatus; stage: string | null; progress: number } }
  | { event: "gate"; data: { awaiting: StudioAwaiting } }
  | { event: "done"; data: { status: StudioRunStatus } };

/** Purchases take an `Idempotency-Key`. Pass your own to retry a call safely after a network error. */
export interface StudioPurchaseOptions {
  /** Default: a new random UUID per call. Never reuse a key for a different purchase. */
  idempotencyKey?: string;
}

export interface DownloadedAsset {
  path: string;
  bytes: number;
  contentType: string | null;
}

export interface SdmOptions {
  apiKey: string;
  /**
   * Defaults to https://app.socialdigitalmarketer.com (the product's
   * primary domain). Point this at another SDM instance while testing
   * (ask whoever runs it for its exact hostname).
   */
  baseUrl?: string;
  /**
   * Allow an insecure `http:` baseUrl against a non-loopback host. Every
   * request carries your API key as a Bearer token; over plaintext HTTP to
   * anything but localhost, that key is readable by any network observer.
   * Off by default — loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) are
   * always permitted over `http:` for local development regardless of this
   * flag. Set `true` only if you understand the risk (e.g. a private
   * network you control).
   */
  allowInsecure?: boolean;
  /**
   * Act in this workspace (sent as `x-workspace-id` on every request). The key owner must be a member (403
   * otherwise). Omit to use the key's bound workspace, or else the owner's personal workspace.
   */
  workspaceId?: string;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * A 402 has one of two bodies, told apart by `code`:
 *
 *  - `ENTITLEMENT_EXCEEDED`: a plan limit was hit (e.g. the `ownedWorkspaces` cap).
 *  - `WORKSPACE_LOCKED`: the workspace has no active plan, so it is read-only (paid plans only).
 *    Reads and exports still work; every create/schedule/publish/write is refused until an
 *    OWNER/ADMIN chooses a plan at `billingUrl`.
 */
export interface EntitlementExceededErrorBody {
  error: string;
  code: "ENTITLEMENT_EXCEEDED";
  entitlement: string;
  upgradeUrl: string;
  used: number;
  limit: number;
}

/** Why a workspace is read-only. */
export type LockReason = "never_subscribed" | "trial_expired" | "cancelled" | "payment_failed";

export interface WorkspaceLockedErrorBody {
  error: string;
  code: "WORKSPACE_LOCKED";
  lockReason: LockReason;
  workspaceId: string;
  /** Where an OWNER/ADMIN chooses a plan (a Studio path, e.g. `/studio/billing`). */
  billingUrl: string;
}

/**
 * Every non-2xx response. `.status` is the HTTP status and `.body` the parsed JSON body. For a 402,
 * `.body.code` is `"ENTITLEMENT_EXCEEDED"` or `"WORKSPACE_LOCKED"`; see `isWorkspaceLocked()` and
 * `isEntitlementExceeded()`.
 */
export class SdmError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "SdmError";
    this.status = status;
    this.body = body;
  }
}

function has402Code(err: unknown, code: string): boolean {
  if (!(err instanceof SdmError) || err.status !== 402) return false;
  const body = err.body as { code?: unknown } | null;
  return typeof body === "object" && body !== null && body.code === code;
}

/** True for a 402 `WORKSPACE_LOCKED`: the workspace has no active plan and is read-only. */
export function isWorkspaceLocked(err: unknown): err is SdmError & { body: WorkspaceLockedErrorBody } {
  return has402Code(err, "WORKSPACE_LOCKED");
}

/** True for a 402 `ENTITLEMENT_EXCEEDED`: a plan limit was hit. */
export function isEntitlementExceeded(err: unknown): err is SdmError & { body: EntitlementExceededErrorBody } {
  return has402Code(err, "ENTITLEMENT_EXCEEDED");
}

/**
 * API key scopes. Each operation needs one (OpenAPI `x-required-scope`). New keys get every scope
 * except `billing:read`, `studio` and `approve`. `billing:read` (the credit history, `listCreditHistory`) is
 * opt-in: tick it when creating the key in Studio. `studio` (the AI Studio methods, beta) is opt-in too and
 * cannot be combined with `approve`. `approve` only a workspace OWNER can grant in
 * Studio, to one key bound to that workspace, for at most 90 days. Keys are created and scoped in
 * Studio only, never through the API.
 */
export type ApiKeyScope = "read" | "publish-status" | "draft" | "schedule" | "settings" | "billing:read" | "studio" | "approve";

/** 403 body when the key lacks the operation's scope (also sent as `WWW-Authenticate: Bearer error="insufficient_scope"`). */
export interface InsufficientScopeErrorBody {
  error: string;
  code: "insufficient_scope";
  requiredScope: ApiKeyScope;
}

/**
 * True for a 403 `insufficient_scope`: this API key does not hold `err.body.requiredScope`. For
 * `approve`, ask a workspace OWNER to grant it to this key in Studio (it expires within 90 days);
 * nothing in the request (and no "the user confirmed" flag) can substitute for the scope.
 */
export function isInsufficientScope(err: unknown): err is SdmError & { body: InsufficientScopeErrorBody } {
  if (!(err instanceof SdmError) || err.status !== 403) return false;
  const body = err.body as { code?: unknown } | null;
  return typeof body === "object" && body !== null && body.code === "insufficient_scope";
}

function hasCode(err: unknown, status: number, code: string): boolean {
  if (!(err instanceof SdmError) || err.status !== status) return false;
  const body = err.body as { code?: unknown } | null;
  return typeof body === "object" && body !== null && body.code === code;
}

/** 409 `PRICE_CHANGED`: the AI Studio price is now higher than the quoted credits sent. Nothing was held. */
export interface PriceChangedErrorBody {
  error: string;
  code: "PRICE_CHANGED";
  /** The current price, in credits. Show it to the person and ask again before retrying with it. */
  price_credits: number;
}

/** True for a 409 `PRICE_CHANGED` (AI Studio): nothing was bought; `err.body.price_credits` is the new price. */
export function isPriceChanged(err: unknown): err is SdmError & { body: PriceChangedErrorBody } {
  return hasCode(err, 409, "PRICE_CHANGED");
}

/** True for a 400 `PRICE_REQUIRED` (AI Studio): a purchase was sent without the price the person agreed to. */
export function isPriceRequired(err: unknown): err is SdmError & { body: { error: string; code: "PRICE_REQUIRED" } } {
  return hasCode(err, 400, "PRICE_REQUIRED");
}

/** 402 `API_KEY_DAILY_CREDIT_CAP`: this key's own daily AI Studio credit cap (UTC day) would be exceeded. */
export interface ApiKeyDailyCreditCapErrorBody {
  error: string;
  code: "API_KEY_DAILY_CREDIT_CAP";
  cap_credits: number;
  used_credits: number;
  /** The hold that was refused (newer servers). Above `cap_credits`, this key can never buy it: it needs a key with a higher cap. */
  requested_credits?: number;
}

/** True for a 402 `API_KEY_DAILY_CREDIT_CAP`: this purchase would take the key past its daily cap. Nothing was held. */
export function isApiKeyDailyCreditCap(err: unknown): err is SdmError & { body: ApiKeyDailyCreditCapErrorBody } {
  return hasCode(err, 402, "API_KEY_DAILY_CREDIT_CAP");
}

/**
 * The AI safety screen's refusal (ASOS-978). Every input that drives AI generation (a pack's text, a regenerate
 * instruction, a Studio brief or chat message, an uploaded image or video frame) is checked before anything is generated
 * or charged. `err.body.error` is the message to show the person as it is; nothing was generated or charged.
 */
export interface SafetyErrorBody {
  error: string;
  code: "SAFETY_BLOCKED" | "SAFETY_PAUSED" | "SAFETY_UNAVAILABLE";
  /** The Acceptable Use Policy. */
  acceptable_use_url: string;
  /** SAFETY_BLOCKED only: the blocked categories hit, most severe first (e.g. `"violent_crimes"`). */
  categories?: string[];
}

/** True for a 422 `SAFETY_BLOCKED`: "Blocked by our safety check: <category in plain words>. See our Acceptable Use Policy." Do not retry the same input. */
export function isSafetyBlocked(err: unknown): err is SdmError & { body: SafetyErrorBody & { code: "SAFETY_BLOCKED"; categories: string[] } } {
  return hasCode(err, 422, "SAFETY_BLOCKED");
}

/** True for a 403 `SAFETY_PAUSED`: repeated blocks paused this account's AI generation until staff review it. */
export function isSafetyPaused(err: unknown): err is SdmError & { body: SafetyErrorBody & { code: "SAFETY_PAUSED" } } {
  return hasCode(err, 403, "SAFETY_PAUSED");
}

/** True for a 503 `SAFETY_UNAVAILABLE`: "Safety check unavailable, please try again shortly". Retry after a short wait. */
export function isSafetyUnavailable(err: unknown): err is SdmError & { body: SafetyErrorBody & { code: "SAFETY_UNAVAILABLE" } } {
  return hasCode(err, 503, "SAFETY_UNAVAILABLE");
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function assertSecureBaseUrl(baseUrl: string, allowInsecure: boolean): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`sdm-sdk: invalid baseUrl "${baseUrl}"`);
  }
  if (parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(parsed.hostname) && !allowInsecure) {
    throw new Error(
      `sdm-sdk: refusing an insecure "http:" baseUrl ("${baseUrl}") against a non-loopback host. ` +
        `Your API key is sent as a Bearer token on every request and would be readable in plaintext. ` +
        `Use "https:", or pass { allowInsecure: true } to Sdm() if you understand the risk.`,
    );
  }
}

/**
 * Percent-encode a single URL path segment (an id), for use inside a
 * request path template. Plain encodeURIComponent() escaping of "/", "?",
 * "#", etc. is required so an id can never redirect a request onto a
 * different route or a different HTTP method's path (confused-deputy
 * hardening, see ASOS-40 review) — but it is not sufficient on its own: an
 * id of exactly "." or ".." passes through encodeURIComponent() unchanged
 * (dots are "unreserved" characters), and per the WHATWG URL Standard's
 * path-state parsing (https://url.spec.whatwg.org/#path-state), a "."/".."
 * segment is removed/collapsed from the path *even when percent-encoded*
 * (e.g. "%2e%2e" is explicitly treated the same as ".." for this check) —
 * so there is no encoding that keeps a literal "." or ".." as an isolated,
 * inert path segment. Rather than send a request to a different,
 * unintended route, we reject those ids (and the empty string, which
 * collapses to an empty segment and has the same problem) outright.
 */
function encodePathId(id: string): string {
  // Coerce first: plain-JS callers may pass non-strings (e.g. [".."]) that stringify to a dot segment.
  id = String(id);
  if (id === "" || id === "." || id === "..") {
    throw new TypeError(
      `sdm-sdk: refusing to build a request path from id ${JSON.stringify(id)} — an empty, ` +
        `".", or ".." path segment gets normalized away by the URL parser and would silently ` +
        `redirect the request onto a different route.`,
    );
  }
  return encodeURIComponent(id);
}

/** Sent on every request as `X-SDM-Client`, so the audit log shows which client made the call (RFC-0016 A.2). */
const CLIENT_HEADER = "sdk-ts";

/** A random Idempotency-Key for one purchase. */
async function newIdempotencyKey(): Promise<string> {
  const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (webCrypto?.randomUUID) return webCrypto.randomUUID();
  // Node 18 without the global: a non-literal specifier keeps bundlers and the DOM-only type check away from it.
  const nodeCrypto = "node:crypto";
  return ((await import(nodeCrypto)) as { randomUUID: () => string }).randomUUID();
}

/** One server-sent event: its name and its `data` lines, joined. */
interface RawSseEvent {
  event: string;
  data: string;
}

/**
 * Parse a `text/event-stream` body (https://html.spec.whatwg.org/multipage/server-sent-events.html): events end at
 * a blank line, `:` lines are comments (the server's pings), and multi-line `data` is joined with "\n".
 */
async function* parseSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<RawSseEvent> {
  const reader = body.getReader();
  // Abort ends a pending read even where a fetch implementation does not tie the body to the signal.
  const onAbort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", onAbort);
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal?.aborted) throw signal.reason ?? new Error("sdm-sdk: aborted");
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.search(/\r\n|\r|\n/)) !== -1) {
        // A "\r" at the end of what has arrived may be the first half of a "\r\n": wait for the next read to tell.
        if (!done && nl === buffer.length - 1 && buffer[nl] === "\r") break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + (buffer.startsWith("\r\n", nl) ? 2 : 1));
        if (line === "") {
          if (data.length) yield { event: event || "message", data: data.join("\n") };
          event = "";
          data = [];
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (done) break;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

const STUDIO_STREAM_EVENTS = new Set(["progress", "state", "gate", "done"]);
const STUDIO_FINISHED: readonly StudioRunStatus[] = ["completed", "failed", "cancelled"];

/** The part of `node:fs/promises` that `downloadAsset` loads lazily (the SDK has no @types/node and runs in browsers too). */
interface NodeFsPromisesLike {
  open(path: string, flags: string): Promise<{ write(data: Uint8Array): Promise<unknown>; close(): Promise<void> }>;
  unlink(path: string): Promise<void>;
}

export function Sdm(options: SdmOptions) {
  const { apiKey } = options;
  const baseUrl = (options.baseUrl ?? "https://app.socialdigitalmarketer.com").replace(/\/$/, "");
  assertSecureBaseUrl(baseUrl, options.allowInsecure ?? false);
  const workspaceId = options.workspaceId;

  /** Send one request; a non-2xx response throws `SdmError` with the parsed JSON body. */
  async function send(
    method: string,
    path: string,
    opts: { body?: unknown; bytes?: Uint8Array; query?: Record<string, string | number | null | undefined>; headers?: Record<string, string>; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      // Review round 2 (minor items list): every query-param field this
      // helper is called with is typed `?:` (optional, so `undefined`),
      // but that's only enforced at compile time — a caller using this
      // from plain JS, or passing through a value read from JSON (which
      // can be an explicit `null`), can still reach here with `v ===
      // null`. Without this check, `String(null)` would serialize into
      // the literal query string `?limit=null`, silently changing the
      // request instead of omitting the param as intended (same class of
      // bug already fixed once in packages/mcp/src/client.ts).
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const res = await fetch(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "X-SDM-Client": CLIENT_HEADER,
        ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
        ...(opts.bytes ? { "Content-Type": "application/octet-stream" } : opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...opts.headers,
      },
      // A Uint8Array is a valid fetch body; newer lib typings only accept one over a plain ArrayBuffer.
      ...(opts.bytes ? { body: opts.bytes as Uint8Array<ArrayBuffer> } : opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new SdmError(res.status, json, `Social Digital Marketer API error ${res.status}: ${JSON.stringify(json)}`);
    }
    return res;
  }

  /** A purchase: its Idempotency-Key (the caller's, or a new random one). */
  async function purchaseHeaders(opts?: StudioPurchaseOptions): Promise<Record<string, string>> {
    return { "Idempotency-Key": opts?.idempotencyKey ?? (await newIdempotencyKey()) };
  }

  async function* studioRunEvents(runId: string, opts: { afterSeq?: number; signal?: AbortSignal } = {}): AsyncGenerator<StudioRunStreamEvent> {
    const res = await send("GET", `/api/v1/ai-studio/runs/${encodePathId(runId)}/events`, {
      query: { after_seq: opts.afterSeq },
      headers: { Accept: "text/event-stream" },
      signal: opts.signal,
    });
    if (!res.body) return;
    for await (const raw of parseSse(res.body, opts.signal)) {
      if (raw.event === "error") {
        let body: unknown = raw.data;
        try { body = JSON.parse(raw.data); } catch { /* keep the text */ }
        // RFC-0016 A.4: the access the stream was opened on is gone (key revoked, flag off, …): a 403, not a server fault.
        const revoked = typeof body === "object" && body !== null && (body as { code?: unknown }).code === "ACCESS_REVOKED";
        throw new SdmError(revoked ? 403 : 502, body, `Social Digital Marketer API stream error: ${raw.data}`);
      }
      if (!STUDIO_STREAM_EVENTS.has(raw.event)) continue; // an event this SDK version does not know yet
      yield { event: raw.event, data: JSON.parse(raw.data) } as StudioRunStreamEvent;
    }
  }

  /** A JSON call: the parsed body of a 2xx response (or null when it has none). */
  async function request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | null | undefined>, headers?: Record<string, string>): Promise<T> {
    const res = await send(method, path, { body, query, headers });
    return (await res.json().catch(() => null)) as T;
  }

  const runPath = (runId: string, rest = "") => `/api/v1/ai-studio/runs/${encodePathId(runId)}${rest}`;

  function getStudioRun(runId: string): Promise<StudioRun> {
    return request("GET", runPath(runId));
  }

  function getMediaAssetContent(id: string, opts: { signal?: AbortSignal } = {}): Promise<Response> {
    return send("GET", `/api/v1/media/assets/${encodePathId(id)}/content`, { signal: opts.signal });
  }

  /**
   * Has `run` stopped: finished, or waiting at a gate? Both `until` values stop at a gate, because a run cannot finish
   * before its gate is decided (S6: it never approves itself); a wait for "done" there would only time out.
   */
  const stopped = (run: Pick<StudioRun, "status">) => STUDIO_FINISHED.includes(run.status) || run.status === "awaiting_approval";

  async function waitForStudioRun(runId: string, opts: { until?: "gate" | "done"; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<StudioRun> {
    const until = opts.until ?? "done";
    const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
    const deadline = Date.now() + timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    if (opts.signal?.aborted) controller.abort();
    opts.signal?.addEventListener("abort", onAbort);
    const timedOut = () => new Error(`sdm-sdk: run ${runId} did not reach "${until}" within ${timeoutMs} ms`);
    let afterSeq: number | undefined;
    try {
      for (;;) {
        // The stream reports changes; read the run first so a run already at the gate (or finished) returns at once.
        const run = await getStudioRun(runId);
        if (stopped(run)) return run;
        for (const e of run.events ?? []) if (typeof e.seq === "number" && (afterSeq === undefined || e.seq > afterSeq)) afterSeq = e.seq;
        try {
          for await (const ev of studioRunEvents(runId, { afterSeq, signal: controller.signal })) {
            if (ev.event === "progress" && typeof ev.data.seq === "number") afterSeq = ev.data.seq;
            if (ev.event === "done" || ev.event === "gate" || (ev.event === "state" && stopped(ev.data))) {
              return await getStudioRun(runId);
            }
          }
        } catch (err) {
          if (!controller.signal.aborted) throw err;
        }
        if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("sdm-sdk: aborted");
        if (controller.signal.aborted || Date.now() >= deadline) throw timedOut();
        // The server closes a stream after 15 minutes: read the run again and reconnect after the last event seen.
        await new Promise((r) => setTimeout(r, 1_000));
      }
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  async function downloadAsset(id: string, path: string, opts: { signal?: AbortSignal } = {}): Promise<DownloadedAsset> {
    // Node only. A non-literal specifier keeps bundlers (and the DOM-only type check) away from node:fs.
    const fsModule = "node:fs/promises";
    const fs = (await import(fsModule)) as NodeFsPromisesLike;
    const res = await getMediaAssetContent(id, opts);
    const file = await fs.open(path, "w");
    let bytes = 0;
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          await file.write(value);
          bytes += value.byteLength;
        }
      }
      await file.close();
    } catch (err) {
      await file.close().catch(() => {});
      await fs.unlink(path).catch(() => {});
      throw err;
    }
    return { path, bytes, contentType: res.headers.get("content-type") };
  }

  return {
    // -- Packs / drafts ------------------------------------------------------

    /** List packs, newest first. */
    listPacks(params?: { limit?: number; offset?: number }): Promise<PackList> {
      return request("GET", "/api/v1/packs", undefined, { limit: params?.limit, offset: params?.offset });
    },

    /**
     * Create a content pack from a URL or text (async — returns 202 +
     * statusUrl). By default the generated items land as `draft`s that
     * require an explicit `publishItem()` call.
     *
     * **`source.type: "manual"`** (ASOS-50) is synchronous instead — no
     * model call, no AI feature flag needed, always available — and returns
     * 201 with `status: "ready"` already set: one draft item is written per
     * platform named in `channels` (required for this source type),
     * immediately, from `source.text` (optionally overridden per platform
     * by `variants`) and optional `mediaAssetIds`/`mediaOverrides`. Every
     * other source type calls the AI generation pipeline and is refused
     * (`SdmError`, `.status === 400`, `.body.code === "AI_DISABLED"`) when
     * the `ai` feature flag is off server-side.
     *
     * **Autopilot note:** if the pack owner's account has autopilot mode set
     * to `"auto"` (Studio → Settings), the platform proposes (drafts +
     * schedules) the resulting items on the owner's cadence once generation
     * finishes — it still never publishes anything itself (ASOS-23.1: the
     * product never auto-publishes, in any mode). An OWNER/ADMIN still has
     * to approve each item, in Studio, before it can publish; see README
     * "Approval status".
     */
    createPack(body: CreatePackRequest): Promise<CreatePackResponse> {
      return request("POST", "/api/v1/packs", body);
    },

    /** Get a pack by id, including all generated (draft) items. */
    getPack(id: string): Promise<Pack> {
      return request("GET", `/api/v1/packs/${encodePathId(id)}`);
    },

    /**
     * Regenerate a single draft item, optionally guided by an instruction
     * (e.g. "make it more concise"). Only items in `draft` status can be
     * regenerated. Async — poll getPack(projectId) until the item's content
     * changes.
     */
    regenerateItem(itemId: string, body?: RegenerateRequest): Promise<RegenerateResponse> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/regenerate`, body ?? {});
    },

    // -- Workspaces -------------------------------------------------------------

    /**
     * Every workspace the API key's owner is a member of, with their role in
     * each. Pass a workspace's id as `x-workspace-id` (see the underlying
     * endpoint's docs) to act within it instead of the key owner's personal
     * workspace on packs/items/search/insights calls.
     */
    listWorkspaces(): Promise<WorkspaceList> {
      return request("GET", "/api/v1/workspaces");
    },

    /**
     * Create a workspace (e.g. one per client). The key's owner becomes
     * OWNER. Subject to the plan's `ownedWorkspaces` limit — exceeding it
     * throws `SdmError` with `.status === 402` and `code: "ENTITLEMENT_EXCEEDED"`.
     * A 402 with `code: "WORKSPACE_LOCKED"` means the workspace the request
     * resolved to has no active plan and is read-only (`isWorkspaceLocked()`).
     */
    createWorkspace(body: CreateWorkspaceRequest): Promise<Workspace> {
      return request("POST", "/api/v1/workspaces", body);
    },

    /**
     * Rename a workspace. The key's owner must be OWNER or ADMIN of it —
     * otherwise this throws `SdmError` with `.status === 403`.
     */
    renameWorkspace(id: string, body: RenameWorkspaceRequest): Promise<Workspace> {
      return request("PATCH", `/api/v1/workspaces/${encodePathId(id)}`, body);
    },

    // -- Publish / schedule ---------------------------------------------------

    /**
     * Publish an item immediately, or schedule it by passing a future
     * `scheduledAt` (epoch ms).
     *
     * This method has no parameter (and the underlying endpoint has no
     * request field) that would let a call to it be silently downgraded —
     * whatever you send is what gets published or scheduled.
     *
     * **This method does not itself record an "approval", and there is no
     * API action that does (yet — see ASOS-23).** The platform enforces a
     * mandatory approval gate before anything publishes (ASOS-23.1: an
     * OWNER/ADMIN must approve the item in Studio first — gates.md, "the
     * product never auto-publishes"), so this call is refused with a `409`
     * (`error.status === 409`) until that Studio approval exists for the
     * item's current content, or if the content was edited after it was
     * approved. This is true in every autopilot mode: `"auto"` only
     * schedules a *proposal* on the owner's cadence, it never publishes one
     * on its own. See README "Approval status" for the full picture,
     * including how to catch and handle the 409.
     */
    publishItem(itemId: string, body?: PublishRequest): Promise<ItemSummary> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/publish`, body ?? {});
    },

    // -- Item lifecycle (ASOS-168) -------------------------------------------

    /**
     * Permanently delete an item that has never been published — status
     * `draft`, `pending_approval`, `scheduled` or `failed`, with no publish
     * receipts. Any queued job for the item (a scheduled publish first of all)
     * is cancelled; `cancelledJobs` says how many.
     *
     * OWNER/ADMIN may delete any item; an EDITOR only items they authored
     * (`SdmError` `.status === 403`, `.body.code === "not_author"`); VIEWER
     * is refused (403). A published item, one being published, or one with
     * publish attempts on record is refused with `.status === 409` and a
     * `.body.code` of `item_published`, `item_publishing` or
     * `item_has_receipts` (see `DeleteItemRefusalCode`) — use
     * `duplicateItem()` to start a fresh draft instead.
     */
    deleteItem(itemId: string): Promise<DeleteItemResponse> {
      return request("DELETE", `/api/v1/items/${encodePathId(itemId)}`);
    },

    /**
     * Copy an item's content (text and media references) and design into a
     * NEW `draft` item in the same pack. Status, schedule, approval,
     * submission, publish result and recycling are reset — a duplicate of an
     * approved item is NOT approved and must be approved before it can
     * publish. Works from any status, including `published`. OWNER, ADMIN or
     * EDITOR; VIEWER throws `SdmError` with `.status === 403`.
     */
    duplicateItem(itemId: string): Promise<DuplicateItemResponse> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/duplicate`);
    },

    // -- Approvals (ASOS-23.2) -----------------------------------------------

    /**
     * Submit a draft item for review — moves it to `pending_approval` so it
     * appears in `listPendingApprovals()` for an OWNER/ADMIN. OWNER, ADMIN or
     * EDITOR may submit; VIEWER throws `SdmError` with `.status === 403`.
     * Only a `draft` item can be submitted — `.status === 409` for anything
     * else (already pending, scheduled, published, …).
     */
    submitItem(itemId: string): Promise<ItemSummary> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/submit`);
    },

    /**
     * Approve an item — records an approval (actor + timestamp, pinned to
     * the item's current content). OWNER or ADMIN only (`.status === 403`
     * otherwise). This is what clears the 409 `publishItem()` throws for an
     * unapproved item. `body.expectedContentHash` is REQUIRED (take it from
     * `listPendingApprovals()` → `contentFingerprint`): the server answers 400
     * without it, and 409 if the item's content no longer matches it. If the item is currently `pending_approval`, approving
     * also moves it back to `draft` (now schedulable). Self-approval (your
     * own submission) is allowed by default; if the workspace's "require a
     * different approver" setting is on, approving your own submission
     * throws `.status === 403`.
     *
     * **Scope:** needs the `approve` scope, which keys never get by default. Without it this throws
     * a 403 that `isInsufficientScope()` recognises; a workspace OWNER grants it per key, in Studio,
     * with an expiry of at most 90 days. The approval is recorded as made via this key and granted
     * by that OWNER, and publishing still re-checks it against the item's current content.
     *
     * **Separate keys (ASOS-365):** `approve` is exclusive with `draft` and `schedule`, and a key
     * can never approve an item it submitted itself (403). A key that held `approve` together with
     * `draft` or `schedule` before this change has lost `approve` (403 `insufficient_scope`).
     * `body.connectionId` names the account the post may go to.
     */
    approveItem(itemId: string, body: ApproveItemRequest): Promise<ItemSummary> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/approve`, body);
    },

    /**
     * Reject a `pending_approval` item back to `draft`. OWNER or ADMIN only.
     * `body.comment` is REQUIRED and is shown to whoever submitted the item
     * (see `getApprovalHistory()`) and in a notification. `.status === 409`
     * if the item isn't currently `pending_approval` **or** (ASOS-74/75) if
     * `body.expectedContentHash` is given and no longer matches the item's
     * current content.
     *
     * **Scope:** a review decision, so it needs the `approve` scope too (see `approveItem()`).
     */
    rejectItem(itemId: string, body: RejectItemRequest): Promise<ItemSummary> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/reject`, body);
    },

    /**
     * The review queue: `pending_approval` items in the resolved workspace,
     * oldest submission first. OWNER/ADMIN only.
     *
     * ASOS-74/75: keyset-paginated — pass `opts.limit` (1-200, default 200)
     * and follow `opts.cursor`/the response's `nextCursor` to page past the
     * first 200 items; `total` gives the overall pending count. Pass
     * `opts.id` to look up a single item by id instead (not combinable with
     * `cursor`) — returns `{ items: [item], nextCursor: null, total }`, or
     * `items: []` if it isn't `pending_approval` in this workspace. Calling
     * with no options is unchanged from before ASOS-74: today's first page,
     * plus the two new response fields. See `iteratePendingApprovals()` for
     * a convenience wrapper that follows every page automatically.
     */
    listPendingApprovals(opts?: { limit?: number; cursor?: string; id?: string }): Promise<PendingApprovalList> {
      return request("GET", "/api/v1/items/pending", undefined, {
        limit: opts?.limit,
        cursor: opts?.cursor,
        id: opts?.id,
      });
    },

    /**
     * Async iterator over every `pending_approval` item in the workspace,
     * oldest submission first, following `nextCursor` page by page
     * (ASOS-74/75) until it's exhausted. OWNER/ADMIN only — same as
     * `listPendingApprovals()`, which this wraps.
     *
     * ```ts
     * for await (const item of dp.iteratePendingApprovals()) {
     *   console.log(item.id, item.contentFingerprint);
     * }
     * ```
     */
    async *iteratePendingApprovals(opts?: { limit?: number }): AsyncGenerator<PendingApprovalItem> {
      let cursor: string | undefined;
      // Review round 2 (minor items list): guard against a server that
      // returns a `nextCursor` which never advances (a repeat, or a short
      // cycle) — without this, a server-side paging bug turns this
      // generator into an infinite loop that never returns. Same guard as
      // `sdm pending --all` (packages/cli/src/commands/pending.js).
      const seenCursors = new Set<string>();
      for (;;) {
        const page: PendingApprovalList = await request("GET", "/api/v1/items/pending", undefined, {
          limit: opts?.limit,
          cursor,
        });
        for (const item of page.items) yield item;
        if (!page.nextCursor) return;
        if (seenCursors.has(page.nextCursor)) {
          throw new Error(
            `sdm-sdk: iteratePendingApprovals refusing to loop forever — the server returned a cursor ` +
              `("${page.nextCursor}") it had already returned on an earlier page (possible server-side ` +
              `paging bug). Page manually with listPendingApprovals({ cursor }) instead, or report this to ` +
              `whoever operates the server.`,
          );
        }
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
    },

    /**
     * An item's full submit/approve/reject history, oldest first — actor,
     * action, timestamp, and comment (present for reject, optional for
     * approve, always null for submit).
     */
    getApprovalHistory(itemId: string): Promise<ApprovalHistoryResponse> {
      return request("GET", `/api/v1/items/${encodePathId(itemId)}/approval-history`);
    },

    /** Suggested upcoming publish slots computed from your autopilot cadence. */
    listSlots(params?: { count?: number }): Promise<SlotList> {
      return request("GET", "/api/v1/slots", undefined, { count: params?.count });
    },

    // -- Quality / performance -----------------------------------------------

    /** Enqueue an AI quality score for an item (async). */
    scoreItem(itemId: string): Promise<ScoreEnqueued> {
      return request("POST", `/api/v1/items/${encodePathId(itemId)}/score`);
    },

    /** Get the latest score for an item (null if never scored). */
    getItemScore(itemId: string): Promise<ScoreResponse> {
      return request("GET", `/api/v1/items/${encodePathId(itemId)}/score`);
    },

    /** Get post-publish performance metrics for an item. */
    getItemMetrics(itemId: string): Promise<MetricsResponse> {
      return request("GET", `/api/v1/items/${encodePathId(itemId)}/metrics`);
    },

    /** Performance summary, goal progress, and learned memories in one snapshot. */
    getInsights(): Promise<InsightsResponse> {
      return request("GET", "/api/v1/insights");
    },

    /** List performance goals with computed progress. */
    listGoals(): Promise<GoalList> {
      return request("GET", "/api/v1/goals");
    },

    /** Create a performance goal (e.g. 10k views this week on X). */
    createGoal(body: CreateGoalRequest): Promise<Goal> {
      return request("POST", "/api/v1/goals", body);
    },

    // -- Search ----------------------------------------------------------------

    /** Full-text search across packs, transcripts, and generated items. */
    search(q: string, params?: { type?: "packs" | "items"; limit?: number }): Promise<SearchResponse> {
      return request("GET", "/api/v1/search", undefined, { q, type: params?.type, limit: params?.limit });
    },

    // -- Connections / brand voices --------------------------------------------

    /**
     * Which client-visible features the workspace can use right now, each with `enabled` and a
     * `reason` (scope `read`). The server stays authoritative; use this as a hint for what to show.
     * Also `catalog`, everything SDM can do, and `waysOfWorking` (ASOS-990.1); `category` and `surface` narrow them.
     */
    getCapabilities(params?: { category?: CapabilityCategory; surface?: Surface }): Promise<Capabilities> {
      return request("GET", "/api/v1/capabilities", undefined, { category: params?.category, surface: params?.surface });
    },

    // -- Product news (ASOS-990.1) ----------------------------------------------

    /**
     * SDM's product news, newest first, each with whether the key's owner has `seen` it (scope `read`). Reading marks
     * nothing seen: call markNewsSeen with the newest id shown.
     */
    listNews(params?: { unseen?: boolean; limit?: number }): Promise<NewsPage> {
      return request("GET", "/api/v1/news", undefined, {
        unseen: params?.unseen === undefined ? undefined : String(params.unseen),
        limit: params?.limit,
      });
    },

    /** Mark news seen up to and including entry `id`, everywhere the person reads it. Forward only. */
    markNewsSeen(id: string): Promise<NewsSeen> {
      return request("POST", "/api/v1/news/seen", { id });
    },

    /** List configured publish destinations (secrets stripped). */
    listConnections(): Promise<ConnectionList> {
      return request("GET", "/api/v1/connections");
    },

    /** List brand voices usable as options.voiceId when creating a pack. */
    listVoices(): Promise<VoiceList> {
      return request("GET", "/api/v1/voices");
    },

    // -- Billing ----------------------------------------------------------------

    /**
     * The workspace's credit history, newest first (credits only). Page with `nextCursor`.
     * Needs the opt-in `billing:read` scope (not on keys by default; tick it when creating the key in
     * Studio). Without it this rejects with an error for which `isInsufficientScope(err)` is true and
     * `err.body.requiredScope` is `"billing:read"`.
     */
    listCreditHistory(params?: { cursor?: string; limit?: number }): Promise<CreditHistoryPage> {
      return request("GET", "/api/v1/credits/history", undefined, { cursor: params?.cursor, limit: params?.limit });
    },

    /**
     * The workspace's credits now (scope `billing:read` or `studio`): `remaining` is what an AI Studio hold is checked
     * against. Credits only; they are bought in the browser, never with a key.
     */
    getCreditBalance(): Promise<CreditBalance> {
      return request("GET", "/api/v1/credits/balance");
    },

    // -- Webhooks ---------------------------------------------------------------

    /** List outbound webhook endpoints (secret stripped). */
    listWebhooks(): Promise<WebhookList> {
      return request("GET", "/api/v1/webhooks");
    },

    /** Register a new webhook endpoint. The secret is only ever shown in this response. */
    createWebhook(body: CreateWebhookRequest): Promise<WebhookEndpoint> {
      return request("POST", "/api/v1/webhooks", body);
    },

    /** Delete a webhook endpoint. */
    deleteWebhook(id: string): Promise<DeleteResult> {
      return request("DELETE", `/api/v1/webhooks/${encodePathId(id)}`);
    },

    // -- Automation (RSS watch mode) --------------------------------------------

    /** List RSS feed watches. */
    listRssWatches(): Promise<RssWatchList> {
      return request("GET", "/api/v1/rss-watches");
    },

    /**
     * Register an RSS feed to watch for new items. `body.autoCreate`
     * (default `"off"`) controls what happens when a new feed item is
     * found: `"off"` only records it; `"create"` and `"autopilot"` both
     * auto-generate a content pack. **Autopilot note:** if the watch owner's
     * account also has autopilot mode set to `"auto"` (Studio → Settings),
     * items from packs auto-generated by *either* `"create"` or
     * `"autopilot"` are scheduled as proposals automatically, with no
     * `publishItem()` call — but still require an OWNER/ADMIN's Studio
     * approval before any of them can publish (ASOS-23.1). See README
     * "Approval status".
     */
    createRssWatch(body: CreateRssWatchRequest): Promise<RssWatch> {
      return request("POST", "/api/v1/rss-watches", body);
    },

    /** Delete an RSS feed watch. */
    deleteRssWatch(id: string): Promise<DeleteResult> {
      return request("DELETE", `/api/v1/rss-watches/${encodePathId(id)}`);
    },

    // -- Assistant ----------------------------------------------------------------

    /**
     * Chat with the content assistant. The reply is grounded in your
     * performance data, goals and learned memories, and may include proposed
     * actions (propose_edit, suggest_schedule, create_goal) — these are
     * surfaced for you to review and accept; the assistant never applies
     * them for you.
     */
    assistantChat(body: AssistantChatRequest): Promise<AssistantChatResponse> {
      return request("POST", "/api/v1/assistant/chat", body);
    },

    // -- AI Studio (beta, RFC-0016) ---------------------------------------------
    //
    // Needs a key with the opt-in `studio` scope (createStudioDrafts: `draft`). Every call that holds or spends
    // credits takes the price the person agreed to; the server refuses a missing one (`isPriceRequired`) and a
    // higher one (`isPriceChanged`, nothing held). Show both `credits` and `hold_credits` and wait for a yes.

    /** The agents this workspace can run, grouped by use case (no `input_schema`; see `getStudioAgent`). */
    listStudioAgents(): Promise<StudioAgentList> {
      return request("GET", "/api/v1/ai-studio/agents");
    },

    /** One agent with the JSON Schema of its `inputs` (snake_case). */
    getStudioAgent(agentId: string): Promise<StudioAgent> {
      return request("GET", `/api/v1/ai-studio/agents/${encodePathId(agentId)}`);
    },

    /** The expected price (`credits`) and the most a run can cost (`hold_credits`). Nothing is held. */
    estimateStudioRun(agentId: string, body: StudioEstimateRequest): Promise<StudioEstimate> {
      return request("POST", `/api/v1/ai-studio/agents/${encodePathId(agentId)}/estimate`, body);
    },

    /** Whether guided planning is on for this workspace, and the planning quote to send back. Free. */
    getStudioIntakeStatus(): Promise<StudioIntakeStatus> {
      return request("GET", "/api/v1/ai-studio/intake");
    },

    /**
     * Plan a brief (free, 0 credits; never starts or holds anything): a question back, or a plan. `body.quote` is
     * `getStudioIntakeStatus().quote` unchanged (409 `INTAKE_QUOTE_CHANGED` when it moved). Start the plan with
     * `estimateStudioRun` / `createStudioRun` and `intake_id: plan.id`, without `inputs`. Photos, a presenter, a site
     * and a saved blueprint go in `attachments`, `avatar_id`, `site_url` and `inputs`, as in Studio; settings such as
     * the clips' model are person turns (`studioSettingTurn("video_model", id)`, i.e. `setting:video_model`).
     */
    createStudioIntake(body: StudioIntakeRequest): Promise<StudioIntakeAsk | StudioIntakePlan> {
      if (!body.idea && !body.inputs) throw new TypeError("createStudioIntake needs an idea (at least 10 characters) or inputs.source_blueprint_asset");
      return request("POST", "/api/v1/ai-studio/intake", body);
    },

    /** One plan by its id (`si_…`). */
    getStudioIntake(intakeId: string): Promise<StudioIntakePlan> {
      return request("GET", `/api/v1/ai-studio/intake/${encodePathId(intakeId)}`);
    },

    /** Image & Video models (with credit prices), voices, presenters and target networks. */
    getStudioOptions(): Promise<StudioOptions> {
      return request("GET", "/api/v1/ai-studio/options");
    },

    /** The presenters saved in Studio (custom avatars): an `id` is a plan's `avatar_id` or a generation's `avatarId`. */
    listStudioAvatars(): Promise<StudioAvatarList> {
      return request("GET", "/api/v1/ai-studio/avatars");
    },

    /** The brand profiles (the brand kit first, then each researched site), for `brand: { kind: "profile", id }`. */
    listStudioBrands(): Promise<StudioBrandList> {
      return request("GET", "/api/v1/ai-studio/brands");
    },

    /** Today's (UTC) AI Studio cap for the workspace, what remains and what is held, in credits. */
    getStudioSpendLimits(): Promise<StudioSpendLimits> {
      return request("GET", "/api/v1/ai-studio/spend-limits");
    },

    /** The workspace's runs, newest first. Page with `next_cursor`. */
    listStudioRuns(params?: { limit?: number; cursor?: string }): Promise<StudioRunList> {
      return request("GET", "/api/v1/ai-studio/runs", undefined, { limit: params?.limit, cursor: params?.cursor });
    },

    /**
     * Start a run (spends credits, up to the estimate's `hold_credits`). `body.quoted_credits` is the price the
     * person agreed to. Sends a new random `Idempotency-Key` unless you pass one; pass your own to retry safely after
     * a network error (a replay returns the same run with `idempotent_replay: true`).
     */
    async createStudioRun(body: StudioCreateRunRequest, opts?: StudioPurchaseOptions): Promise<StudioRun> {
      return request("POST", "/api/v1/ai-studio/runs", body, undefined, await purchaseHeaders(opts));
    },

    /** The run: status, credits, the open gate and its priced `decisions`, outputs as asset ids. */
    getStudioRun,

    /**
     * The run's server-sent events (`progress`, `state`, `gate`, `done`) as an async iterator. The server closes the
     * stream after `done`, or after 15 minutes: reconnect with `afterSeq` set to the last `progress` event's `seq`
     * (or use `waitForStudioRun`). Abort with `signal`.
     */
    studioRunEvents,

    /**
     * Wait until the run stops, following `studioRunEvents` and reconnecting as needed, and return the run. It stops
     * at the next gate (`status: "awaiting_approval"`: show `awaiting`, decide with `decideStudioGate`, then wait
     * again) or when it finishes. `until: "done"` (the default) also returns at a gate, because a run cannot finish
     * before its gate is decided; `until: "gate"` is the same wait. Check `status`. Rejects after `timeoutMs`
     * (default 30 minutes).
     */
    waitForStudioRun,

    /** Decide the open gate with one of `awaiting.decisions[].action`. A priced decision needs `quoted_credits`. */
    decideStudioGate(runId: string, body: StudioGateRequest): Promise<StudioRun> {
      return request("POST", runPath(runId, "/gate"), body);
    },

    /**
     * Cancel the run. What was spent is kept, capped at the hold; the rest is released. ENG-653: an Image & Video
     * generation's id cancels that generation; it then reads `status: "cancelled"`.
     */
    cancelStudioRun(runId: string): Promise<StudioRun> {
      return request("POST", runPath(runId, "/cancel"), {});
    },

    /** The most a retry of a failed run can cost, and its `quote_id` (valid within a 5-minute window). */
    quoteStudioRetry(runId: string): Promise<StudioRetryQuote> {
      return request("POST", runPath(runId, "/retry/quote"), {});
    },

    /** Retry a failed run at the quoted maximum (spends credits). `quoted_credits` must equal the quote's `total_credits`. */
    retryStudioRun(runId: string, body: StudioRetryRequest): Promise<StudioRun> {
      return request("POST", runPath(runId, "/retry"), body);
    },

    /** Turn a change request in words into proposed clip edits with prices (or a question back). Nothing is held. */
    planStudioEdit(runId: string, body: StudioEditPlanRequest): Promise<StudioEditPlan> {
      return request("POST", runPath(runId, "/edits/plan"), body);
    },

    /** Price one clip edit: `credits` expected, `hold_credits` at most. Nothing is held. */
    quoteStudioEdit(runId: string, body: StudioClipEdit): Promise<StudioEditQuote> {
      return request("POST", runPath(runId, "/edits/quote"), body);
    },

    /** Apply a clip edit to a finished video (spends credits). `quoted_credits` is the quote's `hold_credits`. */
    editStudioRun(runId: string, body: StudioClipEdit & { quoted_credits: number }): Promise<StudioRun> {
      return request("POST", runPath(runId, "/edits"), body);
    },

    /** Render the run's timeline again, optionally at another format. Free. */
    renderStudioRun(runId: string, body: StudioRenderRequest = {}): Promise<StudioRun> {
      return request("POST", runPath(runId, "/render"), body);
    },

    /** The dub runs made from this run, with their delivered languages (asset ids). */
    listStudioDubs(runId: string): Promise<StudioDubList> {
      return request("GET", runPath(runId, "/dubs"));
    },

    /**
     * Dub a finished video into other languages (spends credits). Price it with
     * `estimateStudioRun("localization_dub", …)` first and send its `hold_credits` as `quoted_credits`. Sends a new random
     * `Idempotency-Key` unless you pass one.
     */
    async createStudioDubs(runId: string, body: StudioDubRequest, opts?: StudioPurchaseOptions): Promise<StudioRun> {
      return request("POST", runPath(runId, "/dubs"), body, undefined, await purchaseHeaders(opts));
    },

    /** The run's timeline and the media it uses, as asset ids and kinds. Read only. */
    getStudioTimeline(runId: string): Promise<StudioTimeline> {
      return request("GET", runPath(runId, "/timeline"));
    },

    /**
     * Make draft posts from a finished run (scope `draft`). They start as `draft` and publish only after submit and
     * approval; this never publishes.
     */
    createStudioDrafts(runId: string, body: StudioDraftsRequest): Promise<Record<string, unknown>> {
      return request("POST", runPath(runId, "/drafts"), body);
    },

    /** The workspace's Image & Video cards, newest first. */
    listStudioGenerations(params?: { limit?: number }): Promise<StudioGenerationList> {
      return request("GET", "/api/v1/ai-studio/generations", undefined, { limit: params?.limit });
    },

    /**
     * Make one image or clip (spends credits; camelCase body). `quotedCredits` is the quote for one output. Sends a
     * new random `Idempotency-Key` unless you pass one. Answers at once; poll `getStudioGeneration`.
     */
    async createStudioGeneration(body: StudioGenerationRequest, opts?: StudioPurchaseOptions): Promise<StudioGeneration> {
      return request("POST", "/api/v1/ai-studio/generations", body, undefined, await purchaseHeaders(opts));
    },

    /** The whole credits a generation would hold for this body times `count` (1-4). Nothing is held. */
    quoteStudioGeneration(body: StudioGenerationQuoteRequest): Promise<{ credits: number }> {
      return request("POST", "/api/v1/ai-studio/generations/quote", body);
    },

    /** One Image & Video card: status, progress, the output's asset id once done. */
    getStudioGeneration(id: string): Promise<StudioGeneration> {
      return request("GET", `/api/v1/ai-studio/generations/${encodePathId(id)}`);
    },

    // -- Uploads (scope `studio`) ------------------------------------------------
    // A file for AI Studio (a product photo, a presenter, a video or a sound): start, send the bytes the way the start
    // says, then complete with the person's rights statement. The asset id goes into a run's or a card's inputs.

    /** Start an upload. Nothing is stored until `completeMediaUpload`; `abortMediaUpload` gives it up. */
    startMediaUpload(body: MediaUploadStartRequest): Promise<MediaUploadStart> {
      return request("POST", "/api/v1/media/uploads", body);
    },

    /** A `chunked` upload: send chunk `n` (from 0), exactly `chunkSize` bytes except the last. */
    async putMediaUploadChunk(uploadId: string, n: number, bytes: Uint8Array): Promise<{ received: number; totalChunks: number }> {
      const res = await send("PUT", `/api/v1/media/uploads/${encodePathId(uploadId)}/chunks/${n}`, { bytes });
      return (await res.json()) as { received: number; totalChunks: number };
    },

    /** A `multipart` upload: the write URLs of these parts (1-based, up to 100 a call). */
    signMediaUploadParts(uploadId: string, partNumbers: number[]): Promise<MediaUploadParts> {
      return request("POST", `/api/v1/media/uploads/${encodePathId(uploadId)}/parts`, { partNumbers });
    },

    /** Finish an upload with the person's rights statement. A repeat returns the same asset and records nothing again. */
    completeMediaUpload(uploadId: string, body: MediaUploadCompleteRequest): Promise<MediaAsset> {
      return request("POST", `/api/v1/media/uploads/${encodePathId(uploadId)}/complete`, body);
    },

    /** Give an unfinished upload up and release its share of the quota. Safe to repeat. */
    abortMediaUpload(uploadId: string): Promise<{ ok: boolean; status: string }> {
      return request("DELETE", `/api/v1/media/uploads/${encodePathId(uploadId)}`);
    },

    /** A library asset without its bytes: its status (`processing` until ready) and what the person still confirms. */
    getMediaAsset(id: string): Promise<MediaAsset> {
      return request("GET", `/api/v1/media/assets/${encodePathId(id)}`);
    },

    /**
     * A media asset's bytes, streamed through the app (scope `studio`): the successful `Response`, to read with
     * `.arrayBuffer()` or stream from `.body`. A non-2xx answer throws `SdmError` (409 while still processing).
     */
    getMediaAssetContent,

    /** Node only: stream a media asset's bytes to `path` (overwritten; removed again if the download fails). */
    downloadAsset,

    // -- Meta -----------------------------------------------------------------

    /** The machine-readable OpenAPI 3.1 spec for this API (no auth required). */
    getOpenApiSpec(): Promise<unknown> {
      return request("GET", "/api/v1/openapi.json");
    },
  };
}
