"""Typed shapes for the Social Digital Marketer v1 API.

These mirror the schemas in ``app/src/app/api/v1/openapi.ts`` (the source of
truth; served without auth from ``GET /api/v1/openapi.json``) and the
TypeScript SDK (``packages/sdk``). They are ``TypedDict``\\ s, not validated
models — the client does no runtime validation of server responses, it just
tells your type checker what to expect.

Every response is JSON, so all "epoch ms" / "epoch seconds" timestamps come
through as plain ``int``.
"""

from __future__ import annotations

from typing import Any, Literal, Optional, TypedDict, Union

PackStatus = Literal["created", "ingesting", "transcribing", "generating", "ready", "failed"]
# "paused" (ASOS-171): a publish held, not failed, while the workspace has no active plan. When a
# plan returns it is rescheduled if its time is still ahead; otherwise it stays paused and is never
# published automatically.
# "waiting_for_credits" (ASOS-278): due, but the workspace is out of credits; it publishes
# automatically once credits are added (nothing is charged for a post that did not go out).
ItemStatus = Literal[
    "draft", "pending_approval", "scheduled", "publishing", "published", "failed", "paused", "waiting_for_credits"
]
# Why a workspace is read-only (402 WORKSPACE_LOCKED).
LockReason = Literal["never_subscribed", "trial_expired", "cancelled", "payment_failed"]
ApprovalAction = Literal["submit", "approve", "reject"]  # ASOS-23.2 approval_history.action
SourceType = Literal["video", "article", "rss", "text", "manual"]
SearchHitType = Literal["pack", "item"]
SearchScope = Literal["packs", "items"]
ConnectionStatus = Literal["live", "sandbox", "pending_review"]
WebhookEvent = Literal["pack.ready", "pack.failed", "item.published", "item.failed", "product.news"]
RssAutoCreate = Literal["off", "create", "autopilot"]
GoalMetric = Literal[
    "views",
    "likes",
    "reposts",
    "replies",
    "engagement",
    "engagement_rate",
    "posts_published",
]
GoalPeriod = Literal["week", "month"]
AssistantActionType = Literal["propose_edit", "suggest_schedule", "create_goal"]
MemoryKind = Literal["insight", "preference", "outcome"]
MemorySource = Literal["reflection", "user"]
WorkspaceRole = Literal["OWNER", "ADMIN", "EDITOR", "VIEWER"]

# --------------------------------------------------------------------------
# 402 error bodies (told apart by ``code``)
# --------------------------------------------------------------------------


class EntitlementExceededErrorBody(TypedDict):
    """402 ``ENTITLEMENT_EXCEEDED``: a plan limit was hit (e.g. the ownedWorkspaces cap)."""

    error: str
    code: Literal["ENTITLEMENT_EXCEEDED"]
    entitlement: str
    upgradeUrl: str
    used: int
    limit: int


#: API key scopes (ASOS-243). Each operation needs one (OpenAPI ``x-required-scope``). New keys get
#: every scope except ``billing:read``, ``studio`` and ``approve``. ``billing:read`` (the credit history) is
#: opt-in: tick it when creating the key in Studio. ``studio`` (the AI Studio methods, beta) is opt-in
#: too and cannot be combined with ``approve``. ``approve`` only a workspace OWNER can grant in
#: Studio, to one key bound to that workspace, for at most 90 days.
ApiKeyScope = Literal["read", "publish-status", "draft", "schedule", "settings", "billing:read", "studio", "approve"]


class InsufficientScopeErrorBody(TypedDict):
    """403 ``insufficient_scope``: the API key lacks ``requiredScope``."""

    error: str
    code: Literal["insufficient_scope"]
    requiredScope: ApiKeyScope


class WorkspaceLockedErrorBody(TypedDict):
    """402 ``WORKSPACE_LOCKED``: the workspace has no active plan, so it is read-only.

    Reads and exports still work; every create/schedule/publish/write is refused until an
    OWNER/ADMIN chooses a plan at ``billingUrl``.
    """

    error: str
    code: Literal["WORKSPACE_LOCKED"]
    lockReason: LockReason
    workspaceId: str
    billingUrl: str


# --------------------------------------------------------------------------
# Packs / drafts
# --------------------------------------------------------------------------


class CreatePackResponse(TypedDict):
    id: str
    status: PackStatus
    statusUrl: str


class PackItem(TypedDict):
    id: str
    platform: str
    kind: str
    content: Any
    status: ItemStatus
    scheduledAt: Optional[int]
    publishedAt: Optional[int]
    externalUrl: Optional[str]


class Pack(TypedDict):
    id: str
    title: str
    status: PackStatus
    statusDetail: Optional[str]
    createdAt: int
    items: list[PackItem]
    transcriptAvailable: bool


class PackListItem(TypedDict):
    id: str
    title: str
    status: PackStatus
    createdAt: int
    itemCount: int


class PackList(TypedDict):
    packs: list[PackListItem]
    total: int


class RegenerateResponse(TypedDict):
    jobId: str


# --------------------------------------------------------------------------
# Workspaces
# --------------------------------------------------------------------------


class Workspace(TypedDict):
    id: str
    name: str
    role: WorkspaceRole


class WorkspaceList(TypedDict):
    workspaces: list[Workspace]


# --------------------------------------------------------------------------
# Publish / schedule
# --------------------------------------------------------------------------


class ItemSummary(TypedDict):
    id: str
    projectId: str
    platform: str
    kind: str
    status: ItemStatus
    scheduledAt: Optional[int]
    publishedAt: Optional[int]
    externalUrl: Optional[str]


# --------------------------------------------------------------------------
# Item lifecycle: delete / duplicate (ASOS-168)
# --------------------------------------------------------------------------

#: The machine-readable ``code`` on a refused :meth:`Sdm.delete_item`
#: (``SdmError.body["code"]``): ``item_published``, ``item_publishing`` and
#: ``item_has_receipts`` come with a 409; ``not_author`` with a 403 (an EDITOR
#: deleting an item they didn't author).
DeleteItemRefusalCode = Literal["item_published", "item_publishing", "item_has_receipts", "not_author"]


class DeleteItemResponse(TypedDict):
    deleted: Literal[True]
    id: str
    projectId: str
    cancelledJobs: int  # queued jobs for the item that were cancelled (e.g. a scheduled publish)


class DuplicateItemResponse(ItemSummary):
    """The NEW draft item; ``sourceItemId`` is the id of the item copied."""

    sourceItemId: str


class PendingApprovalItem(TypedDict):
    id: str
    projectId: str
    platform: str
    kind: str
    # Raw (unparsed) JSON string -- the exact bytes contentFingerprint was computed over.
    content: str
    # sha256 fingerprint of `content`; pass back as `expected_content_hash` to
    # `Sdm.approve_item` to bind the approval to the exact content you reviewed here.
    contentFingerprint: str
    submittedBy: Optional[str]
    submittedAt: Optional[int]


class PendingApprovalList(TypedDict):
    items: list[PendingApprovalItem]
    # ASOS-74/75: opaque cursor for the next page (pass back as `cursor` to
    # `list_pending_approvals`), or None on the last page / when `id` was given.
    # Raw JSON key (camelCase), same convention as contentFingerprint/submittedBy
    # above -- this TypedDict mirrors the server's response verbatim.
    nextCursor: Optional[str]
    # Total `pending_approval` items in the workspace, independent of `limit`/`cursor`.
    total: int


class _ApprovalHistoryEntryBase(TypedDict):
    id: str
    actorId: str
    action: ApprovalAction
    comment: Optional[str]
    createdAt: int


class ApprovalHistoryEntry(_ApprovalHistoryEntryBase, total=False):
    # ASOS-243: set when the decision was made through an ``approve``-scoped API key — that key's
    # id, and the workspace OWNER who granted it the scope.
    apiKeyId: Optional[str]
    apiKeyGrantedBy: Optional[str]


class ApprovalHistoryResponse(TypedDict):
    history: list[ApprovalHistoryEntry]


class SlotSuggestion(TypedDict):
    iso: str  # ISO 8601 UTC datetime.
    label: str  # Human-readable label, e.g. "Mon 09:30".


class SlotList(TypedDict):
    slots: list[SlotSuggestion]


# --------------------------------------------------------------------------
# Quality / performance
# --------------------------------------------------------------------------


class ScoreEnqueued(TypedDict):
    jobId: str


class ScoreBreakdownItem(TypedDict):
    criterion: str
    score: int
    comment: str


class Score(TypedDict):
    overall: int
    breakdown: list[ScoreBreakdownItem]
    suggestions: list[str]
    createdAt: int
    stale: bool


class ScoreResponse(TypedDict):
    score: Optional[Score]


class MetricsSnapshot(TypedDict):
    metrics: dict[str, float]
    fetchedAt: int


class MetricsResponse(TypedDict):
    support: Any
    latest: Optional[MetricsSnapshot]
    history: list[MetricsSnapshot]


class GoalProgress(TypedDict):
    current: float
    target: float
    pct: int
    periodEndsIso: str


class Goal(TypedDict):
    id: int
    name: str
    metric: GoalMetric
    platform: Optional[str]
    targetValue: int
    period: GoalPeriod
    active: int
    createdAt: Optional[str]
    progress: Optional[GoalProgress]


class GoalList(TypedDict):
    goals: list[Goal]


class Memory(TypedDict):
    id: int
    kind: MemoryKind
    content: str
    confidence: int
    source: MemorySource
    pinned: int


class InsightsResponse(TypedDict):
    performance: Any  # Per-platform performance and best publish hours over the last 14 days.
    goals: list[Any]  # Goal progress rows.
    memories: list[Memory]
    generatedAt: str


# --------------------------------------------------------------------------
# Search / brand / connections
# --------------------------------------------------------------------------


class SearchResult(TypedDict, total=False):
    type: SearchHitType
    id: str
    projectId: str
    title: str
    snippetHtml: str
    platform: str
    kind: str
    status: str
    sourceType: str


class SearchResponse(TypedDict):
    results: list[SearchResult]


class ConfigKey(TypedDict):
    key: str
    set: bool


class Connection(TypedDict):
    id: str
    platform: str
    label: str
    status: ConnectionStatus
    createdAt: int
    note: Optional[str]
    configKeys: list[ConfigKey]


class ConnectionList(TypedDict):
    connections: list[Connection]


class CreditHistoryEntry(TypedDict):
    """One credit history entry (ASOS-282). Credits only, never money; at most one decimal.

    ``change`` is the signed change to the credits the workspace can spend: a hold
    sets credits aside (negative), the capture after it changes nothing more, a
    release returns them. ``amount`` is the size of the entry, never negative.
    """

    id: str
    createdAt: int
    label: str
    kind: str
    feature: Optional[str]
    amount: float
    change: float
    postId: Optional[str]
    channel: Optional[str]
    legacy: bool


#: ASOS-990.1: a catalog category.
CapabilityCategory = Literal[
    "create", "video", "review", "schedule", "channels", "brand", "insights", "automation", "team", "account"
]
#: ASOS-990.1: a way to use SDM. ``web`` is Studio in the browser.
Surface = Literal["web", "mcp", "cli", "api", "sdk", "python", "webhooks"]


class CatalogWebLink(TypedDict):
    path: str
    label: str
    url: str


class _CatalogCapabilityRequired(TypedDict):
    id: str
    title: str
    summary: str
    category: CapabilityCategory
    #: YYYY-MM-DD it first worked in production.
    since: str
    #: Who it suits, as "you ..." phrases.
    fitsWhen: list[str]


class CatalogCapability(_CatalogCapabilityRequired, total=False):
    """One thing SDM can do, and every way to reach it (ASOS-990.1)."""

    web: CatalogWebLink
    mcp: list[str]
    cli: list[str]
    api: list[str]
    webhooks: list[str]


class WayOfWorkingStart(TypedDict):
    label: str
    href: str
    url: str


class WayOfWorking(TypedDict):
    """A way to use SDM, and who it suits (ASOS-990.1)."""

    surface: Surface
    title: str
    summary: str
    bestFor: list[str]
    start: WayOfWorkingStart


class NewsEntry(TypedDict):
    """One product news entry (ASOS-990.1)."""

    id: str
    date: str
    title: str
    body: str
    capabilities: list[str]
    major: bool
    #: Whether the key's owner has seen it (in Studio, MCP, the CLI or the API).
    seen: bool


class NewsPage(TypedDict):
    entries: list[NewsEntry]
    unseenCount: int
    lastSeenId: Optional[str]


class NewsSeen(TypedDict):
    lastSeenId: str
    unseenCount: int


#: Why a capability is on or off (GET /api/v1/capabilities). ``plan``: an upgrade would enable it.
CapabilityReason = Literal["ok", "plan", "not_released", "killed", "override", "store_unavailable_default"]


class Capability(TypedDict):
    enabled: bool
    reason: CapabilityReason


class Capabilities(TypedDict):
    """The workspace's evaluated capabilities (client-visible features only, never rollout rules).

    The server stays authoritative; treat this as a hint for what to show.
    """

    #: Version of the feature-flag state the decisions were made with (0 when none).
    version: int
    #: By feature key. ``ai_studio_access`` (RFC-0016): AI Studio is on for this workspace and it is in
    #: the beta, so the AI Studio methods work.
    features: dict[str, Capability]
    #: ASOS-990.1: everything SDM can do here, in catalog order.
    catalog: list[CatalogCapability]
    #: ASOS-990.1: the ways to use SDM and who each suits.
    waysOfWorking: list[WayOfWorking]


class CreditHistoryPage(TypedDict):
    source: Literal["ledger", "legacy"]
    entries: list[CreditHistoryEntry]
    # Pass back as ``cursor`` for the next (older) page; None on the last page.
    nextCursor: Optional[str]


class Voice(TypedDict):
    id: str
    name: str
    isDefault: bool


class VoiceList(TypedDict):
    voices: list[Voice]


# --------------------------------------------------------------------------
# Webhooks
# --------------------------------------------------------------------------


class WebhookEndpoint(TypedDict, total=False):
    id: str
    url: str
    events: list[WebhookEvent]
    enabled: bool
    secret: str  # Shown once, only in the create_webhook response; never returned by list_webhooks.
    lastStatus: Optional[int]
    lastDeliveryAt: Optional[int]
    createdAt: int


class WebhookList(TypedDict):
    endpoints: list[WebhookEndpoint]


class DeleteResult(TypedDict):
    ok: Literal[True]


# --------------------------------------------------------------------------
# Automation (RSS watch mode)
# --------------------------------------------------------------------------


class RssWatch(TypedDict):
    id: str
    feedUrl: str
    label: str
    active: bool
    autoCreate: RssAutoCreate
    lastItemGuid: Optional[str]
    lastCheckedAt: Optional[int]
    createdAt: int


class RssWatchList(TypedDict):
    watches: list[RssWatch]


# --------------------------------------------------------------------------
# Assistant
# --------------------------------------------------------------------------


class AssistantAction(TypedDict, total=False):
    # A proposed action the assistant surfaces for the caller to accept. Shape beyond
    # `type` depends on it: propose_edit {itemId, newContent}; suggest_schedule
    # {itemId, atIso}; create_goal {name, metric, platform?, targetValue, period}.
    # These extra keys aren't modeled individually — read them from the raw dict.
    type: AssistantActionType


class AssistantMessage(TypedDict):
    content: str
    actions: list[AssistantAction]


class AssistantChatResponse(TypedDict):
    threadId: str
    message: AssistantMessage


# --------------------------------------------------------------------------
# AI Studio (beta, RFC-0016)
#
# Needs a key with the opt-in ``studio`` scope. Bodies keep the Studio's shapes: run, gate, edit and
# agent bodies are snake_case; Image & Video (generation) bodies are camelCase. Credits only, and no
# URL is ever returned: outputs are asset ids, and their bytes come from ``get_media_asset_content`` /
# ``download_asset``. Server objects may carry more keys than listed here.
# --------------------------------------------------------------------------

StudioTier = Literal["draft", "standard", "premium", "animatic"]
StudioUpgradeTier = Literal["standard", "premium"]
StudioRunStatus = Literal["queued", "running", "awaiting_approval", "completed", "failed", "cancelled"]
StudioWaitUntil = Literal["gate", "done"]
StudioGateAction = Literal[
    "approve",
    "redo",
    "deliver_animatic",
    "rewrite",
    "retry",
    "retry_with_model",
    "deliver_with_stills",
    "raise",
    "stop",
    "continue",
    "edit_scene",
    "accept_shorter",
    "edit",
]
StudioClipEditAction = Literal[
    "regenerate_clip",
    "regenerate_keyframe",
    "re_voice",
    "retime",
    "reorder",
    "replace_clip",
    "drop_scene",
    "add_scene",
    "re_export",
    "change_language",
    "change_character",
    "rewrite_narration",
    "rewrite_scene",
    "change_levers",
    "change_music",
    "set_scene_text",
    "set_final_length",
    "set_final_aspect",
]


class StudioPriceRange(TypedDict):
    min: int
    max: int
    unit: Literal["run", "language"]


class _StudioAgentSummaryRequired(TypedDict):
    id: str
    version: str
    name: str
    summary: str
    use_case: str
    status: str
    tiers: list[StudioTier]
    gates: list[str]


class StudioAgentSummary(_StudioAgentSummaryRequired, total=False):
    """An agent as ``list_studio_agents`` shows it (no ``input_schema``)."""

    price_range: StudioPriceRange


class StudioAgentGroup(TypedDict):
    agents: list[StudioAgentSummary]


class StudioAgentList(TypedDict):
    groups: list[StudioAgentGroup]


class StudioAgent(StudioAgentSummary, total=False):
    """One agent with the JSON Schema of its ``inputs`` (snake_case)."""

    input_schema: dict[str, Any]
    formats: list[dict[str, Any]]
    video_models: list[dict[str, Any]]


class _StudioOptionsRequired(TypedDict):
    models: list[dict[str, Any]]
    voices: list[dict[str, Any]]
    #: Stock presenter looks. The workspace's saved presenters are ``list_studio_avatars``.
    presenters: list[dict[str, Any]]
    targets: list[dict[str, Any]]


class StudioOptions(_StudioOptionsRequired, total=False):
    #: The languages a voice speaks: ``code`` for a plan's or a presenter's language; ``preview`` where the voice model
    #: is still in preview. ``{"code", "label", "native", "script", "preview"}`` each.
    voiceLanguages: list[dict[str, Any]]


class _StudioAvatarRequired(TypedDict):
    #: A plan's ``avatar_id``, a generation's ``avatarId``.
    id: str
    name: str
    #: False until the photo's permission is recorded in Studio (a key never records it) and its voice is available.
    usable: bool


class StudioAvatar(_StudioAvatarRequired, total=False):
    """One presenter saved in Studio (a custom avatar)."""

    #: The photo (``get_media_asset_content``).
    photoAssetId: str
    voice: str
    language: str
    unavailableReason: Optional[Literal["photo_unavailable", "permission_required", "voice_unavailable"]]


class StudioAvatarList(TypedDict):
    avatars: list[StudioAvatar]


class _StudioBrandRequired(TypedDict):
    #: What ``brand={"kind": "profile", "id": ...}`` takes.
    id: str
    name: str
    source: Literal["kit", "site"]


class StudioBrand(_StudioBrandRequired, total=False):
    """One brand profile: the brand kit, or a researched site."""

    logoAssetId: Optional[str]
    colors: list[str]
    tagline: str
    voice: str


class StudioBrandList(TypedDict):
    #: The brand kit first, then each researched site.
    brands: list[StudioBrand]


class StudioSpendLimits(TypedDict):
    """A display snapshot of today's (UTC) AI Studio cap, in credits. Never purchase approval."""

    daily_cap: int
    remaining: int
    held: int


class StudioEstimate(TypedDict):
    """``credits`` is the expected price; ``hold_credits`` the most it can cost: send it as ``quoted_credits``."""

    credits: int
    hold_credits: int
    spend_readiness: dict[str, Any]


# Guided intake (RFC-0016 Amendment 1). Some workspaces refuse every estimate and run with 422
# ``READINESS_REQUIRED`` until the brief is planned: plan it (free), then send the plan's ``id`` as
# ``intake_id`` and no ``inputs`` (the server uses the plan's stored inputs).

StudioAspectRatio = Literal["9:16", "16:9", "1:1", "4:5"]


class StudioIntakeQuote(TypedDict):
    """The planning quote: send it back unchanged with ``create_studio_intake`` (else 409 ``INTAKE_QUOTE_CHANGED``)."""

    mode: Literal["off", "shadow", "on"]
    estimatedCredits: int


class _StudioIntakeStatusRequired(TypedDict):
    enabled: bool


class StudioIntakeStatus(_StudioIntakeStatusRequired, total=False):
    """Whether guided planning is on; when ``enabled``, also ``free_readiness``, ``available`` and ``quote``."""

    free_readiness: bool
    available: bool
    quote: StudioIntakeQuote


class _StudioIntakeTurnRequired(TypedDict):
    role: Literal["assistant", "person"]
    text: str


class StudioIntakeTurn(_StudioIntakeTurnRequired, total=False):
    """One step of the planning conversation. An answered question is two turns: the assistant's, then the person's,
    both with ``answer_key`` = the question's ``key``; the person's ``value`` is the chosen option's value."""

    id: str
    resolves: str
    answer_key: str
    value: Union[str, int, float]


class _StudioIntakeAttachmentRequired(TypedDict):
    kind: Literal["image", "video", "audio", "document", "url"]


class StudioIntakeAttachment(_StudioIntakeAttachmentRequired, total=False):
    """A file or link to plan with. A file is this workspace's ready upload whose permission is already settled."""

    #: What it is, in the person's words (e.g. ``"Mike"``).
    name: str
    #: The asset, for every kind but ``url``.
    asset_id: str
    #: A public HTTPS link, for kind ``url`` only.
    url: str


class _StudioIntakeBlueprintRequired(TypedDict):
    source_blueprint_asset: str


class StudioIntakeBlueprint(_StudioIntakeBlueprintRequired, total=False):
    """Remake a saved blueprint ("Make one like this"), optionally with a cast to use."""

    cast_ref: str


class _StudioIntakePhotoRequired(TypedDict):
    asset_id: str


class StudioIntakePhoto(_StudioIntakePhotoRequired, total=False):
    """The attached photo a question is about, and the key of its permission question."""

    name: str
    consent_key: str


class _StudioIntakeQuestionRequired(TypedDict):
    key: str
    text: str


class StudioIntakeQuestion(_StudioIntakeQuestionRequired, total=False):
    why: str
    #: ``{"value": str | number, "label": str}`` each.
    options: list[dict[str, Any]]
    default: Union[str, int, float]
    #: Whether a free-text answer is accepted.
    other: bool
    #: Present when the question is about an attached photo.
    photo: StudioIntakePhoto


class _StudioIntakeAskRequired(TypedDict):
    ask: StudioIntakeQuestion
    charged_credits: int


class StudioIntakeAsk(_StudioIntakeAskRequired, total=False):
    """A question back: ask the person, then call ``create_studio_intake`` again with ``turns`` extended."""

    asked: int


class StudioIntakeBrief(TypedDict):
    agent_id: str
    tier: str
    #: For showing (links in it may be removed); never sent back: ``intake_id`` stands for it.
    inputs: dict[str, Any]
    targets: list[dict[str, str]]


class StudioIntakeReadiness(TypedDict, total=False):
    #: Only ``"ready"`` can be priced and run; ``None`` is not ready either.
    state: Optional[Literal["needs_detail", "needs_edit", "ready"]]


class StudioPlanCastMember(TypedDict):
    """One person in a plan's cast."""

    id: str
    #: Their name, else their role.
    label: str
    role: str
    #: What they do in the story, one short sentence ("" when none).
    part: str
    #: ``named``, ``supporting`` (a part in the script) or ``extra`` (a background group).
    presence: str
    age_band: Optional[str]
    #: Says lines on camera.
    speaks: bool
    #: Gets a cast sheet, so their face stays the same in every scene.
    sheet: bool


class StudioPlanCast(TypedDict):
    """A story's cast, before its scenes are fixed. Keep it, leave it to the Studio or change it with one person turn
    ``{"role": "person", "answer_key": "setting:cast", "text": "keep" | "decide" | <words>}`` and plan again. When
    ``ask`` is true, ask the person who should be in it before starting the run."""

    members: list[StudioPlanCastMember]
    #: ``you``: the person set or changed it; ``studio``: the Studio's cast.
    origin: Literal["you", "studio"]
    confirmed: bool
    ask: bool
    #: The question in words when ``ask``, else "".
    question: str
    #: Cast sheets in the price.
    sheets: int
    #: The cast sheets' share of the expected price, in credits; None while it can't be priced.
    credits: Optional[int]


class _StudioIntakePlanRequired(TypedDict):
    id: str
    agent_id: str
    agent_reason: str
    brief: StudioIntakeBrief
    notes: dict[str, str]
    facts: list[dict[str, Any]]
    references: list[dict[str, Any]]
    missing: list[str]
    warnings: list[str]
    charged_credits: int
    created_at: int


class StudioIntakePlan(_StudioIntakePlanRequired, total=False):
    """A plan (tell it from a question by ``"brief" in answer``). Start it with ``intake_id=plan["id"]`` and no
    ``inputs``."""

    plan_summary: str
    confidence: float
    alternatives: list[dict[str, Any]]
    decisions: list[dict[str, Any]]
    #: Present in a brief-contract workspace.
    readiness: StudioIntakeReadiness
    #: A question the planner still has about the brief (answer it like a ``StudioIntakeAsk``), or None.
    ask: Optional[StudioIntakeQuestion]
    brief_contract: dict[str, Any]
    #: In a brief-contract workspace: who chose each setting (``duration_s`` ... ``video_model``, ``cast``), "person" or
    #: "studio". Change one with a ``setting:<key>`` person turn.
    setting_origins: dict[str, Literal["person", "studio"]]
    #: A story with people: who is in it (absent: no cast to show).
    plan_cast: StudioPlanCast
    presenter: Optional[dict[str, Any]]
    site: Optional[dict[str, Any]]


class _StudioCreditsRequired(TypedDict):
    held: int
    #: What the run has been charged in the end, with every attempt, retry, edit
    #: and watermark removal, less refunds. It is 0 until the run settles; until
    #: then, see cancel_charge.
    spent: int
    #: At a gate: what the next step costs; otherwise None.
    next_step: Optional[int]


class StudioCredits(_StudioCreditsRequired, total=False):
    #: What a cancel would charge now for the work done so far; None once the
    #: run has ended. It can grow while the run works.
    cancel_charge: Optional[int]
    #: Credits refunded on this run. spent already leaves them out.
    refunded: int
    #: The most this run could ever be charged, as approved: every hold so far,
    #: plus watermark removal.
    reserved: int


class _StudioGateDecisionRequired(TypedDict):
    action: str
    priced: bool


class StudioGateDecision(_StudioGateDecisionRequired, total=False):
    """One choice at an open gate. A ``priced`` decision costs ``credits``: send them as ``quoted_credits``
    (for the spend gate's ``raise``, ``credits`` is the suggested new total hold, sent back as ``credits``)."""

    tier: StudioUpgradeTier
    credits: int


class StudioAwaiting(TypedDict):
    gate: str
    decisions: list[StudioGateDecision]


class StudioRunErrorInfo(TypedDict):
    code: str
    message: str


class _StudioRunEventRequired(TypedDict):
    seq: int
    type: str


class StudioRunEvent(_StudioRunEventRequired, total=False):
    step: Optional[str]
    ts: Any
    data: Optional[dict[str, Any]]


class StudioRunSummary(TypedDict):
    id: str
    agent_id: str
    tier: StudioTier
    status: StudioRunStatus
    stage: Optional[str]
    progress: int
    credits: StudioCredits
    error: Optional[StudioRunErrorInfo]


class StudioRunList(TypedDict):
    runs: list[StudioRunSummary]
    #: Pass back as ``cursor`` for the next (older) page; None on the last page.
    next_cursor: Optional[str]


class StudioFinal(TypedDict):
    asset_id: str
    width: Optional[int]
    height: Optional[int]
    bytes: Optional[int]
    duration_s: Optional[float]


class StudioRun(StudioRunSummary, total=False):
    """The run as the Studio shows it, with every ``url`` and ``thumb_url`` removed."""

    #: None unless ``status`` is ``awaiting_approval``.
    awaiting: Optional[StudioAwaiting]
    final: Optional[StudioFinal]
    outputs: Optional[dict[str, Any]]
    versions: list[dict[str, Any]]
    #: The latest events (at most 50), oldest first.
    events: list[StudioRunEvent]
    inputs: dict[str, Any]
    #: Create and dubs only: true when this answered a repeated Idempotency-Key.
    idempotent_replay: bool


class _StudioGateRequestRequired(TypedDict):
    action: StudioGateAction


class StudioGateRequest(_StudioGateRequestRequired, total=False):
    """A gate decision: ``action`` is one of the open gate's ``awaiting["decisions"][i]["action"]``."""

    #: Required on a priced decision (``approve`` with a ``tier``, ``retry``): the decision's ``credits``.
    quoted_credits: int
    tier: StudioUpgradeTier
    #: Spend gate ``raise`` only: the new total hold, in credits.
    credits: int
    redo: list[str]
    #: Frames gate ``redo`` only: a changed visual description per scene being redone (ASOS-943),
    #: e.g. ``{"scene_2": {"keyframe_prompt": "..."}}``.
    prompts: dict[str, dict[str, str]]
    scenes: list[str]
    scene_id: str
    model: str
    prompt: str
    notes: str
    edits: dict[str, dict[str, str]]
    line_ids: list[str]
    end_vo: str
    tagline: str
    cta: str
    language: str


class StudioRetryQuote(TypedDict):
    #: Changes every 5-minute window and with any change to the run or the price.
    quote_id: str
    #: The most the retry can cost; send it back as ``quoted_credits``.
    total_credits: int
    #: epoch ms
    expires_at: int
    payment_notice: str


class StudioEditPlan(TypedDict, total=False):
    """A question back (``kind: "ask"``) or the proposed clip edits with their prices (``kind: "plan"``)."""

    kind: Literal["ask", "plan"]
    question: str
    options: list[Any]
    steps: list[dict[str, Any]]
    credits_total: int
    hold_credits: int
    warnings: list[Any]


class _StudioClipEditRequired(TypedDict):
    action: StudioClipEditAction


class StudioClipEdit(_StudioClipEditRequired, total=False):
    scene_id: Optional[str]
    payload: dict[str, Any]


class _StudioEditQuoteRequired(TypedDict):
    credits: int
    #: The most it can cost; send it as ``quoted_credits`` on ``edit_studio_run``.
    hold_credits: int


class StudioEditQuote(_StudioEditQuoteRequired, total=False):
    impact: Optional[dict[str, Any]]
    model_change: dict[str, Any]
    warnings: list[Any]


class StudioDubList(TypedDict):
    dubs: list[dict[str, Any]]


class StudioTimelineMedia(TypedDict):
    asset_id: str
    kind: str


class StudioTimeline(TypedDict):
    timeline: dict[str, Any]
    #: Asset id -> its id and kind. No URLs.
    media: dict[str, StudioTimelineMedia]
    version: int
    can_edit: bool


class _StudioGenerationInputRequired(TypedDict):
    modelId: str


class StudioGenerationInput(_StudioGenerationInputRequired, total=False):
    """An Image & Video request (camelCase, as in the Studio). Lip sync is not available over the API."""

    prompt: str
    params: dict[str, Any]
    refAssetIds: list[str]
    endFrameId: str
    imageRefIds: list[str]
    videoRefIds: list[str]
    audioRefIds: list[str]
    enhance: bool
    brandId: Optional[str]
    templateId: str
    avatarId: str
    speechText: str
    speechAssetId: str
    voice: str
    pronunciations: list[dict[str, Any]]


class _StudioQuotedCredits(TypedDict):
    #: The credits ``quote_studio_generation`` gave for one output.
    quotedCredits: int


class StudioGenerationRequest(StudioGenerationInput, _StudioQuotedCredits):
    """An Image & Video purchase: the request plus the agreed price for one output."""


class StudioGenerationQuote(TypedDict):
    credits: int


class StudioGenerationAsset(TypedDict):
    id: str
    width: Optional[int]
    height: Optional[int]
    mime: Optional[str]


class _StudioGenerationRequired(TypedDict):
    id: str
    status: str


class StudioGeneration(_StudioGenerationRequired, total=False):
    modelId: str
    kind: str
    prompt: str
    progress: float
    estCredits: Optional[int]
    asset: Optional[StudioGenerationAsset]
    error: Optional[str]
    createdAt: int
    finishedAt: Optional[int]


class StudioGenerationList(TypedDict):
    generations: list[StudioGeneration]


class StudioRunStreamEvent(TypedDict):
    """One event of ``studio_run_events``: ``progress`` (a run event with ``seq``), ``state``
    (``{status, stage, progress}``), ``gate`` (``{awaiting}``) or ``done`` (``{status}``)."""

    event: Literal["progress", "state", "gate", "done"]
    data: dict[str, Any]


class DownloadedAsset(TypedDict):
    path: str
    bytes: int
    content_type: Optional[str]


# --------------------------------------------------------------------------
# Uploads and the credit balance (ASOS-872)
# --------------------------------------------------------------------------


class _CreditBalanceRequired(TypedDict):
    #: Credits that can be spent now (0 while the workspace is locked).
    remaining: int
    allowanceRemaining: int
    addOnBalance: int
    limit: int
    used: int
    #: No active plan: nothing can be spent.
    locked: bool


class CreditBalance(_CreditBalanceRequired, total=False):
    """``get_credit_balance``: the workspace's credits now. Credits only, never money."""

    periodStart: int
    nextPackExpiresAt: Optional[int]
    #: Where a person buys credits. No key can buy them.
    buyCredits: str


class MediaUploadPut(TypedDict, total=False):
    url: str
    method: Literal["PUT"]
    headers: dict[str, str]
    expiresIn: int


class _MediaUploadStartRequired(TypedDict):
    uploadId: str
    mode: Literal["single", "multipart", "chunked"]


class MediaUploadStart(_MediaUploadStartRequired, total=False):
    """Where the bytes go. ``single``: PUT the whole file to ``put["url"]`` with ``put["headers"]`` and no
    Authorization header. ``multipart``: sign parts with ``sign_media_upload_parts``, PUT each ``partSize`` bytes and
    keep each ETag. ``chunked``: send each ``chunkSize`` bytes with ``put_media_upload_chunk``. The upload URLs are
    write-only for this one file and expire; never log them."""

    expiresAt: int
    put: MediaUploadPut
    partSize: int
    partCount: int
    chunkSize: int
    totalChunks: int


class MediaUploadPart(TypedDict):
    n: int
    url: str


class _MediaUploadPartsRequired(TypedDict):
    parts: list[MediaUploadPart]


class MediaUploadParts(_MediaUploadPartsRequired, total=False):
    expiresIn: int


class MediaUploadChunkReceipt(TypedDict):
    received: int
    totalChunks: int


class MediaUploadAbort(TypedDict):
    ok: bool
    status: str


class MediaAssetConfirm(TypedDict):
    code: str
    text: str


class _MediaAssetRequired(TypedDict):
    id: str
    status: Literal["processing", "ready", "failed"]
    kind: str


class MediaAsset(_MediaAssetRequired, total=False):
    """A library asset without its bytes (no path, key or URL)."""

    mimeType: Optional[str]
    sizeBytes: Optional[int]
    originalName: Optional[str]
    createdAt: int
    role: Optional[str]
    width: int
    height: int
    seconds: float
    hasAudio: bool
    uploadRightsConfirmed: bool
    containsPerson: Optional[bool]
    likenessConsent: Optional[bool]
    sourceOwnership: Optional[bool]
    #: What the person still confirms in AI Studio before a use that needs it.
    confirmInStudio: list[MediaAssetConfirm]
