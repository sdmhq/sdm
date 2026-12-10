"""sdm — Typed Python client for the Social Digital Marketer API.

Types and coverage are audited against the hand-written OpenAPI 3.1 spec in
``app/src/app/api/v1/openapi.ts`` (served at ``GET /api/v1/openapi.json``) and
mirror the TypeScript SDK (``packages/sdk``) in Pythonic ``snake_case``. Keep
this file in sync with that spec; ``tests/test_coverage.py`` asserts full
core-loop coverage against an audited fixture of every ``/api/v1/*``
``operationId``.

Not covered by this client (intentional — see README "Known gaps"):

- ``GET /api/v1/packs/{id}/events`` — a ``text/event-stream`` (SSE) endpoint;
  poll :meth:`Sdm.get_pack` instead, or open the stream yourself. (The AI
  Studio run stream *is* wrapped: :meth:`Sdm.studio_run_events` and
  :meth:`Sdm.wait_for_studio_run`.)
- ``/api/v1/social/**`` — OAuth connection-management endpoints. These are
  authenticated with a browser session cookie, not a Bearer API key, and are
  for the Studio UI itself, not third-party API-key integrations.

Publishing and approval — read before you integrate an agent
--------------------------------------------------------------
:meth:`Sdm.publish_item` sends ``POST /api/v1/items/{id}/publish``. The
server enforces the product's approval gate on that call (ASOS-23.1): it
raises :class:`SdmError` with ``.status == 409`` unless an OWNER or ADMIN
has approved the item's *current* content in Studio first. Editing an
approved item's content clears its approval and moves it back to
``pending_approval`` (ASOS-23.2), so a fresh edit needs a fresh approval too.

**The review workflow (ASOS-23.2)** is fully available over the API, not
just Studio: :meth:`submit_item` moves a draft to ``pending_approval``
(OWNER/ADMIN/EDITOR; VIEWER refused), :meth:`approve_item` records the
approval (OWNER/ADMIN only — moves a ``pending_approval`` item back to
``draft``, now schedulable), :meth:`reject_item` sends it back to draft with
a required comment (OWNER/ADMIN only), :meth:`list_pending_approvals` is the
review queue, and :meth:`get_approval_history` reads the full submit/
approve/reject trail for an item. There is no way to read/set an account's
autopilot mode over the API today — that stays Studio-only.

This is also not the *only* way content reaches a publishable state: if the
account's autopilot mode (Studio -> Settings; not exposed by the v1 API or
this SDK today) is set to "auto", the server proposes (schedules) newly
generated items automatically after :meth:`Sdm.create_pack` finishes — but
it never publishes them itself, in any autopilot mode (the product never
auto-publishes). RSS watches created with ``auto_create`` other than
``"off"`` (see :meth:`Sdm.create_rss_watch`) generate packs from new feed
items on a server-side schedule, without any call from this SDK at all;
those items are equally subject to the Studio approval gate above before
they can publish.

**If your integration — especially an AI agent — must guarantee a human
reviews content before it goes out, catch the 409 from publish_item and
surface "needs approval in Studio" to whoever owns that workflow.** This
client adds no option to bypass that gate — it only reports the refusal.
"""

from __future__ import annotations

import contextlib
import ipaddress
import json
import os
import time
import uuid
from collections.abc import Iterator, Mapping
from types import TracebackType
from typing import Any, Literal, Optional, Union, cast
from urllib.parse import quote, urlsplit

import httpx

from .exceptions import SdmConfigError, SdmError
from .types import (
    ApprovalHistoryResponse,
    AssistantChatResponse,
    Capabilities,
    CapabilityCategory,
    ConnectionList,
    CreatePackResponse,
    CreditBalance,
    CreditHistoryPage,
    DeleteItemResponse,
    DeleteResult,
    DownloadedAsset,
    DuplicateItemResponse,
    Goal,
    GoalList,
    GoalMetric,
    GoalPeriod,
    InsightsResponse,
    ItemSummary,
    MediaAsset,
    MediaUploadAbort,
    MediaUploadChunkReceipt,
    MediaUploadParts,
    MediaUploadStart,
    MetricsResponse,
    NewsPage,
    NewsSeen,
    Pack,
    PackList,
    PendingApprovalItem,
    PendingApprovalList,
    RegenerateResponse,
    RssAutoCreate,
    RssWatch,
    RssWatchList,
    ScoreEnqueued,
    ScoreResponse,
    SearchResponse,
    SearchScope,
    SlotList,
    SourceType,
    StudioAgent,
    StudioAgentList,
    StudioAspectRatio,
    StudioAvatarList,
    StudioBrandList,
    StudioClipEdit,
    StudioDubList,
    StudioEditPlan,
    StudioEditQuote,
    StudioEstimate,
    StudioGateRequest,
    StudioGeneration,
    StudioGenerationInput,
    StudioGenerationList,
    StudioGenerationQuote,
    StudioGenerationRequest,
    StudioIntakeAsk,
    StudioIntakeAttachment,
    StudioIntakeBlueprint,
    StudioIntakePlan,
    StudioIntakeQuote,
    StudioIntakeStatus,
    StudioIntakeTurn,
    StudioOptions,
    StudioRetryQuote,
    StudioRun,
    StudioRunList,
    StudioRunStreamEvent,
    StudioSpendLimits,
    StudioTier,
    StudioTimeline,
    StudioWaitUntil,
    Surface,
    VoiceList,
    WebhookEndpoint,
    WebhookEvent,
    WebhookList,
    Workspace,
    WorkspaceList,
)

#: The product's primary domain. Point ``base_url`` at another SDM instance
#: (a test or local one) while testing instead.
DEFAULT_BASE_URL = "https://app.socialdigitalmarketer.com"

_LOCAL_HOSTNAMES = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}

#: Sent on every request as ``X-SDM-Client``, so the audit log shows which client made the call (RFC-0016).
_CLIENT_HEADER = "sdk-py"
#: AI Studio stream events this client knows; newer ones are skipped.
_STUDIO_STREAM_EVENTS = frozenset({"progress", "state", "gate", "done"})
_STUDIO_FINISHED = frozenset({"completed", "failed", "cancelled"})
#: Pause before reconnecting a closed run stream (the server closes it after 15 minutes).
_RECONNECT_DELAY_S = 1.0
#: The server pings an open stream every 15 s; a read that waits much longer than that has stalled.
_STREAM_READ_TIMEOUT_S = 60.0


#: The plan settings a ``setting:<key>`` person turn sets or changes (a plan's ``setting_origins`` keys).
StudioPlanSetting = Literal[
    "duration_s", "scene_count", "aspect_ratio", "tier", "language", "speech", "voice", "music", "video_model", "cast"
]


def studio_setting_turn(key: StudioPlanSetting, value: Union[str, int]) -> StudioIntakeTurn:
    """The one person turn that sets or changes a plan setting, as Studio sends it.

    ``studio_setting_turn("video_model", "fal/fal-ai/kling-video/o3/pro/image-to-video")`` picks the clips' model (a
    model id from the agent's ``video_models``); ``studio_setting_turn("scene_count", 8)``;
    ``studio_setting_turn("cast", "keep")``. Append it to ``turns`` and call :meth:`Sdm.create_studio_intake` again.
    """
    return {"role": "person", "answer_key": f"setting:{key}", "text": str(value)}


def _stopped(status: str) -> bool:
    """Has a run with ``status`` stopped: finished, or waiting at a gate?

    Every wait stops at a gate, because a run cannot finish before its gate is decided (it never approves
    itself); a wait for ``"done"`` there would only time out.
    """
    return status in _STUDIO_FINISHED or status == "awaiting_approval"


def _is_local_host(hostname: str) -> bool:
    if hostname in _LOCAL_HOSTNAMES or hostname.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def _validate_base_url(base_url: str) -> None:
    parts = urlsplit(base_url)
    if parts.scheme not in ("http", "https"):
        raise SdmConfigError(f"base_url must be http:// or https://, got: {base_url!r}")
    if parts.scheme == "http" and not _is_local_host(parts.hostname or ""):
        raise SdmConfigError(
            "refusing plain http:// for a non-localhost host "
            f"({parts.hostname!r}); use https:// (the default) instead. "
            "This check is not bypassable."
        )


def _encode_id(value: str) -> str:
    """URL-encode a path segment (an id) so it can't inject extra path parts.

    Percent-encoding does not change "." or "..", and URL normalization
    collapses those segments (and an empty one) onto a different route, so
    they are refused outright.
    """
    s = str(value)
    if s in ("", ".", ".."):
        raise SdmConfigError(f"refusing to build a request path from id {s!r}")
    return quote(s, safe="")


def _error_message(status: int, body: Any) -> str:
    if isinstance(body, dict) and isinstance(body.get("error"), str):
        detail = body["error"]
    else:
        detail = repr(body)
    return f"Social Digital Marketer API error {status}: {detail}"


class Sdm:
    """Typed client for the Social Digital Marketer API.

    Usage::

        from sdm import Sdm

        with Sdm(api_key="sdm_live_...") as dp:
            packs = dp.list_packs()

    The client can also be used without the context manager; call
    :meth:`close` when you're done, or just let the process exit (httpx
    doesn't require an explicit close for short-lived scripts).

    Never logs, prints, or includes ``api_key`` in exception messages or in
    ``repr(client)`` — only the base URL is shown.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        *,
        timeout: float = 30.0,
        transport: Optional[httpx.BaseTransport] = None,
        workspace_id: Optional[str] = None,
    ) -> None:
        """``workspace_id`` is sent as ``x-workspace-id`` on every request (the key owner must be a
        member); omit it to use the key's bound workspace or the owner's personal one."""
        if not api_key:
            raise SdmConfigError("api_key is required")
        base_url = base_url.rstrip("/")
        _validate_base_url(base_url)
        self._base_url = base_url
        self._timeout = timeout
        headers = {"Authorization": f"Bearer {api_key}", "X-SDM-Client": _CLIENT_HEADER}
        if workspace_id:
            headers["x-workspace-id"] = workspace_id
        self._client = httpx.Client(
            base_url=base_url,
            timeout=timeout,
            transport=transport,
            headers=headers,
        )

    def __repr__(self) -> str:
        return f"Sdm(base_url={self._base_url!r})"

    def __enter__(self) -> Sdm:
        return self

    def __exit__(
        self,
        exc_type: Optional[type[BaseException]],
        exc: Optional[BaseException],
        tb: Optional[TracebackType],
    ) -> None:
        self.close()

    def close(self) -> None:
        """Close the underlying HTTP connection pool."""
        self._client.close()

    # ------------------------------------------------------------------
    # Internal HTTP helper
    # ------------------------------------------------------------------

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: Optional[Mapping[str, Any]] = None,
        params: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
    ) -> Any:
        clean_params = {k: v for k, v in (params or {}).items() if v is not None} if params else None
        response = self._client.request(method, path, json=json_body, params=clean_params, headers=headers)
        try:
            data: Any = response.json() if response.content else None
        except ValueError:
            data = None
        if response.status_code >= 400:
            raise SdmError(response.status_code, data, _error_message(response.status_code, data))
        return data

    # ------------------------------------------------------------------
    # Packs / drafts
    # ------------------------------------------------------------------

    def list_packs(self, *, limit: Optional[int] = None, offset: Optional[int] = None) -> PackList:
        """Paginated list of packs, newest first.

        ``limit`` defaults to 20 and ``offset`` to 0 server-side if omitted.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/packs", params={"limit": limit, "offset": offset}
        )

    def create_pack(
        self,
        source_type: SourceType,
        *,
        url: Optional[str] = None,
        text: Optional[str] = None,
        title: Optional[str] = None,
        voice_id: Optional[str] = None,
        channels: Optional[list[str]] = None,
        variants: Optional[dict[str, str]] = None,
        media_asset_ids: Optional[list[str]] = None,
        media_overrides: Optional[dict[str, list[str]]] = None,
    ) -> CreatePackResponse:
        """Create a content pack from a source.

        ``source_type`` is one of ``"video" | "article" | "rss" | "text" |
        "manual"``; pass ``url`` for video/article/rss, or ``text`` for
        text/manual. Every source type other than ``"manual"`` calls the AI
        generation pipeline (async — returns ``{id, status, statusUrl}``;
        poll :meth:`get_pack` until ``status`` is ``"ready"`` or
        ``"failed"``) and raises :class:`SdmError` with ``.status == 400``
        and ``.body["code"] == "AI_DISABLED"`` in an environment that hasn't
        enabled the ``ai`` feature flag.

        ``source_type="manual"`` (ASOS-50/ASOS-57) is synchronous instead —
        no model call, no AI feature flag needed, always available — and
        returns 201 with ``status`` already ``"ready"``: one draft item is
        written per platform named in ``channels`` (required for this
        source type), immediately, from ``text`` (optionally overridden per
        platform by ``variants``) and optional media (``media_asset_ids``,
        overridable per platform by ``media_overrides``). Each entry in
        ``channels`` is a ``connectionId`` or a bare platform code (see
        :meth:`list_connections`) naming a channel already connected in the
        resolved workspace; two channels on the same platform collapse onto
        one shared draft (RFC-0008). Example::

            dp.create_pack(
                "manual",
                text="Ship day! Here's what shipped...",
                channels=["conn_x", "linkedin"],
            )

        **Autopilot note:** if the account's autopilot mode is "auto" (a
        Studio setting this SDK can't read or change today), the server
        proposes (drafts + schedule times for) the resulting items on its
        own, with no further call to :meth:`publish_item` — but it never
        publishes them itself; an OWNER/ADMIN still has to approve each one
        in Studio first. See the module docstring.
        """
        source: dict[str, Any] = {"type": source_type}
        if url is not None:
            source["url"] = url
        if text is not None:
            source["text"] = text
        body: dict[str, Any] = {"source": source}
        if title is not None:
            body["title"] = title
        if voice_id is not None:
            body["options"] = {"voiceId": voice_id}
        if channels is not None:
            body["channels"] = channels
        if variants is not None:
            body["variants"] = variants
        if media_asset_ids is not None:
            body["mediaAssetIds"] = media_asset_ids
        if media_overrides is not None:
            body["mediaOverrides"] = media_overrides
        return self._request("POST", "/api/v1/packs", json_body=body)  # type: ignore[no-any-return]

    def get_pack(self, pack_id: str) -> Pack:
        """Fetch a pack by id, including all generated items. Poll this after create_pack."""
        return self._request("GET", f"/api/v1/packs/{_encode_id(pack_id)}")  # type: ignore[no-any-return]

    def regenerate_item(self, item_id: str, *, instruction: Optional[str] = None) -> RegenerateResponse:
        """Regenerate a single draft item, optionally guided by an instruction.

        Only items in ``draft`` status can be regenerated. Async — poll
        :meth:`get_pack` until the item's content changes.
        """
        body = {"instruction": instruction} if instruction is not None else {}
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/items/{_encode_id(item_id)}/regenerate", json_body=body
        )

    # ------------------------------------------------------------------
    # Workspaces
    # ------------------------------------------------------------------

    def list_workspaces(self) -> WorkspaceList:
        """Every workspace the API key's owner is a member of, with their role in each.

        Pass a workspace's id as ``x-workspace-id`` (see the underlying
        endpoint's docs) to act within it instead of the key owner's personal
        workspace on packs/items/search/insights calls.
        """
        return self._request("GET", "/api/v1/workspaces")  # type: ignore[no-any-return]

    def create_workspace(self, name: str) -> Workspace:
        """Create a workspace (e.g. one per client). The key's owner becomes OWNER.

        Subject to the plan's ``ownedWorkspaces`` limit — exceeding it raises
        :class:`SdmError` with ``.status == 402`` and ``.code == "ENTITLEMENT_EXCEEDED"``.
        A 402 with ``.code == "WORKSPACE_LOCKED"`` means the workspace the request
        resolved to has no active plan and is read-only (``.is_workspace_locked``).
        """
        return self._request("POST", "/api/v1/workspaces", json_body={"name": name})  # type: ignore[no-any-return]

    def rename_workspace(self, workspace_id: str, name: str) -> Workspace:
        """Rename a workspace. The key's owner must be OWNER or ADMIN of it —
        otherwise this raises :class:`SdmError` with ``.status == 403``.
        """
        return self._request(  # type: ignore[no-any-return]
            "PATCH", f"/api/v1/workspaces/{_encode_id(workspace_id)}", json_body={"name": name}
        )

    # ------------------------------------------------------------------
    # Publish / schedule
    # ------------------------------------------------------------------

    def publish_item(
        self,
        item_id: str,
        *,
        connection_id: Optional[str] = None,
        scheduled_at: Optional[int] = None,
    ) -> ItemSummary:
        """Publish an item now, or schedule it by passing a future ``scheduled_at`` (epoch ms).

        This calls ``POST /api/v1/items/{id}/publish``. Omit ``connection_id``
        to let the platform adapter pick the destination.

        The server enforces the product's approval gate on this call
        (ASOS-23.1): it raises :class:`SdmError` with ``.status == 409``
        unless an OWNER or ADMIN has approved this item's *current* content —
        record that with :meth:`approve_item` (ASOS-23.2), or in Studio. Note
        also that this isn't the only path an item can reach a publishable
        state through — see the module docstring on account-level autopilot
        mode (which only ever proposes schedules, never publishes on its own).
        """
        body: dict[str, Any] = {}
        if connection_id is not None:
            body["connectionId"] = connection_id
        if scheduled_at is not None:
            body["scheduledAt"] = scheduled_at
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/items/{_encode_id(item_id)}/publish", json_body=body
        )

    def list_slots(self, *, count: Optional[int] = None) -> SlotList:
        """Suggested upcoming publish slots computed from the account's autopilot cadence."""
        return self._request("GET", "/api/v1/slots", params={"count": count})  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Item lifecycle (ASOS-168) — delete / duplicate
    # ------------------------------------------------------------------

    def delete_item(self, item_id: str) -> DeleteItemResponse:
        """Permanently delete an item that has never been published.

        Allowed for status ``draft``, ``pending_approval``, ``scheduled`` or
        ``failed`` with no publish receipts. Any queued job for the item (a
        scheduled publish first of all) is cancelled; ``cancelledJobs`` says
        how many.

        OWNER/ADMIN may delete any item; an EDITOR only items they authored
        (:class:`SdmError` ``.status == 403``, ``.body["code"] ==
        "not_author"``); VIEWER is refused (403). A published item, one being
        published, or one with publish attempts on record raises ``.status ==
        409`` with a ``.body["code"]`` of ``item_published``,
        ``item_publishing`` or ``item_has_receipts`` (see
        :data:`~sdm.types.DeleteItemRefusalCode`) — use :meth:`duplicate_item`
        to start a fresh draft instead.
        """
        return self._request("DELETE", f"/api/v1/items/{_encode_id(item_id)}")  # type: ignore[no-any-return]

    def duplicate_item(self, item_id: str) -> DuplicateItemResponse:
        """Copy an item into a NEW ``draft`` item in the same pack.

        Content (text and media references) and design are copied; status,
        schedule, approval, submission, publish result and recycling are
        reset — a duplicate of an approved item is NOT approved and must be
        approved before it can publish. Works from any status, including
        ``published``. OWNER, ADMIN or EDITOR; VIEWER raises
        :class:`SdmError` with ``.status == 403``.
        """
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/items/{_encode_id(item_id)}/duplicate"
        )

    # ------------------------------------------------------------------
    # Approvals (ASOS-23.2) — the review workflow
    # ------------------------------------------------------------------

    def submit_item(self, item_id: str) -> ItemSummary:
        """Submit a draft item for review — moves it to ``pending_approval``
        so it appears in :meth:`list_pending_approvals` for an OWNER/ADMIN.

        OWNER, ADMIN or EDITOR may submit; VIEWER raises :class:`SdmError`
        with ``.status == 403``. Only a ``draft`` item can be submitted —
        ``.status == 409`` for anything else (already pending, scheduled,
        published, ...).
        """
        return self._request("POST", f"/api/v1/items/{_encode_id(item_id)}/submit")  # type: ignore[no-any-return]

    def approve_item(
        self,
        item_id: str,
        *,
        expected_content_hash: str,
        comment: Optional[str] = None,
        connection_id: Optional[str] = None,
    ) -> ItemSummary:
        """Approve an item — records an approval (actor + timestamp, pinned
        to the item's current content). OWNER or ADMIN only
        (:class:`SdmError` with ``.status == 403`` otherwise). This is what
        clears the 409 :meth:`publish_item` raises for an unapproved item.

        If the item is currently ``pending_approval``, approving also moves
        it back to ``draft`` (now schedulable). Self-approval (your own
        submission) is allowed by default; if the workspace's "require a
        different approver" setting is on, approving your own submission
        raises ``.status == 403``. ``expected_content_hash`` is REQUIRED (take it
        from :meth:`list_pending_approvals` → ``contentFingerprint``): it binds
        the approval to the exact content you reviewed. The server answers 400
        without it, and 409 if the item changed since then.

        Needs the ``approve`` scope, which keys never get by default: without
        it this raises :class:`SdmError` with ``is_insufficient_scope``. A
        workspace OWNER grants it per key in Studio, for at most 90 days; the
        approval is then recorded as made via this key and granted by that
        OWNER, and publishing still re-checks it against the current content.

        ASOS-365: ``approve`` is exclusive with ``draft`` and ``schedule`` (a
        key that held both has lost ``approve``), and a key cannot approve an
        item it submitted itself (403). ``connection_id`` names the account
        the post may go to (default: the one the publisher would use now).
        """
        body: dict[str, Any] = {"expectedContentHash": expected_content_hash}
        if comment is not None:
            body["comment"] = comment
        if connection_id is not None:
            body["connectionId"] = connection_id
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/items/{_encode_id(item_id)}/approve", json_body=body
        )

    def reject_item(
        self,
        item_id: str,
        comment: str,
        *,
        expected_content_hash: Optional[str] = None,
    ) -> ItemSummary:
        """Reject a ``pending_approval`` item back to ``draft``. OWNER or
        ADMIN only. ``comment`` is REQUIRED and is shown to whoever submitted
        the item (see :meth:`get_approval_history`) and in a notification.
        Raises :class:`SdmError` with ``.status == 409`` if the item isn't
        currently ``pending_approval``.

        ASOS-74/75: pass ``expected_content_hash`` (the item's
        ``contentFingerprint``, e.g. from :meth:`list_pending_approvals`) to
        bind the rejection to the exact content you reviewed — a 409 means
        the content changed since then. Omitting it keeps today's behaviour
        (rejects whatever content is current, unconditionally).
        """
        body: dict[str, Any] = {"comment": comment}
        if expected_content_hash is not None:
            body["expectedContentHash"] = expected_content_hash
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/items/{_encode_id(item_id)}/reject", json_body=body
        )

    def list_pending_approvals(
        self,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        id: Optional[str] = None,
    ) -> PendingApprovalList:
        """The review queue: ``pending_approval`` items in the resolved
        workspace, oldest submission first. OWNER/ADMIN only.

        ASOS-74/75: keyset-paginated — pass ``limit`` (1-200, default 200)
        and follow ``cursor``/the response's ``nextCursor`` to page past the
        first 200 items; ``total`` gives the overall pending count. Pass
        ``id`` to look up a single item by id instead (not combinable with
        ``cursor``) — returns ``{"items": [item], "nextCursor": None,
        "total": ...}``, or ``items: []`` if it isn't ``pending_approval`` in
        this workspace. Calling with no arguments is unchanged from before
        ASOS-74: today's first page, plus the two new response fields. See
        :meth:`iter_pending_approvals` for a generator that follows every
        page automatically.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/items/pending", params={"limit": limit, "cursor": cursor, "id": id}
        )

    def iter_pending_approvals(self, *, limit: Optional[int] = None) -> Iterator[PendingApprovalItem]:
        """Yield every ``pending_approval`` item in the workspace, oldest
        submission first, following ``nextCursor`` page by page (ASOS-74/75)
        until it's exhausted. OWNER/ADMIN only — same as
        :meth:`list_pending_approvals`, which this wraps.

        ::

            for item in dp.iter_pending_approvals():
                print(item["id"], item["contentFingerprint"])
        """
        cursor: Optional[str] = None
        # Review round 3 (minor items list): guard against a server that
        # returns a `nextCursor` which never advances (a repeat, or a short
        # cycle) — without this, this generator loops forever. Same guard as
        # the TS SDK's `iteratePendingApprovals` (packages/sdk/src/index.ts,
        # added round 2) and `sdm pending --all`
        # (packages/cli/src/commands/pending.js, added round 1).
        seen_cursors: set[str] = set()
        while True:
            page = self.list_pending_approvals(limit=limit, cursor=cursor)
            yield from page["items"]
            next_cursor = page["nextCursor"]
            if not next_cursor:
                return
            if next_cursor in seen_cursors:
                raise RuntimeError(
                    f"sdm-sdk: iter_pending_approvals refusing to loop forever — the server returned a "
                    f"cursor ({next_cursor!r}) it had already returned on an earlier page (possible "
                    f"server-side paging bug). Page manually with list_pending_approvals(cursor=...) "
                    f"instead, or report this to whoever operates the server."
                )
            seen_cursors.add(next_cursor)
            cursor = next_cursor

    def get_approval_history(self, item_id: str) -> ApprovalHistoryResponse:
        """An item's full submit/approve/reject history, oldest first —
        actor, action, timestamp, and comment (present for reject, optional
        for approve, always ``None`` for submit).
        """
        return self._request("GET", f"/api/v1/items/{_encode_id(item_id)}/approval-history")  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Quality / performance
    # ------------------------------------------------------------------

    def score_item(self, item_id: str) -> ScoreEnqueued:
        """Enqueue an AI quality score for an item (async)."""
        return self._request("POST", f"/api/v1/items/{_encode_id(item_id)}/score")  # type: ignore[no-any-return]

    def get_item_score(self, item_id: str) -> ScoreResponse:
        """Get the latest score for an item. ``score`` is ``None`` if never scored."""
        return self._request("GET", f"/api/v1/items/{_encode_id(item_id)}/score")  # type: ignore[no-any-return]

    def get_item_metrics(self, item_id: str) -> MetricsResponse:
        """Get post-publish performance metrics for a published item."""
        return self._request("GET", f"/api/v1/items/{_encode_id(item_id)}/metrics")  # type: ignore[no-any-return]

    def get_insights(self) -> InsightsResponse:
        """Performance summary, goal progress, and learned memories in one snapshot."""
        return self._request("GET", "/api/v1/insights")  # type: ignore[no-any-return]

    def list_goals(self) -> GoalList:
        """List performance goals with computed progress."""
        return self._request("GET", "/api/v1/goals")  # type: ignore[no-any-return]

    def create_goal(
        self,
        name: str,
        metric: GoalMetric,
        target_value: int,
        period: GoalPeriod,
        *,
        platform: Optional[str] = None,
    ) -> Goal:
        """Create a performance goal (e.g. 10k views this week on X)."""
        body: dict[str, Any] = {
            "name": name,
            "metric": metric,
            "targetValue": target_value,
            "period": period,
        }
        if platform is not None:
            body["platform"] = platform
        return self._request("POST", "/api/v1/goals", json_body=body)  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Search / brand / connections
    # ------------------------------------------------------------------

    def search(
        self,
        q: str,
        *,
        result_type: Optional[SearchScope] = None,
        limit: Optional[int] = None,
    ) -> SearchResponse:
        """Full-text search across packs, transcripts, and generated items.

        ``result_type`` maps to the API's ``type`` query parameter (renamed
        here to avoid shadowing the ``type`` builtin). ``limit`` defaults to
        20 server-side if omitted.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/search", params={"q": q, "type": result_type, "limit": limit}
        )

    def get_capabilities(
        self, *, category: Optional[CapabilityCategory] = None, surface: Optional[Surface] = None
    ) -> Capabilities:
        """Which client-visible features the workspace can use right now.

        Each feature has ``enabled`` and a ``reason`` (scope ``read``). The
        server stays authoritative; use this as a hint for what to show.
        Also ``catalog``, everything SDM can do, and ``waysOfWorking``
        (ASOS-990.1); ``category`` and ``surface`` narrow them.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/capabilities", params={"category": category, "surface": surface}
        )

    # ------------------------------------------------------------------
    # Product news (ASOS-990.1)
    # ------------------------------------------------------------------

    def list_news(self, *, unseen: Optional[bool] = None, limit: Optional[int] = None) -> NewsPage:
        """SDM's product news, newest first, each with whether the key's owner has ``seen`` it.

        Reading marks nothing seen: call :meth:`mark_news_seen` with the newest id shown. Scope ``read``.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET",
            "/api/v1/news",
            params={"unseen": None if unseen is None else ("true" if unseen else "false"), "limit": limit},
        )

    def mark_news_seen(self, entry_id: str) -> NewsSeen:
        """Mark news seen up to and including ``entry_id``, everywhere the person reads it. Forward only."""
        return self._request(  # type: ignore[no-any-return]
            "POST", "/api/v1/news/seen", json_body={"id": entry_id}
        )

    def list_connections(self) -> ConnectionList:
        """List configured publish destinations (secrets stripped)."""
        return self._request("GET", "/api/v1/connections")  # type: ignore[no-any-return]

    def list_voices(self) -> VoiceList:
        """List brand voices usable as ``voice_id`` when creating a pack."""
        return self._request("GET", "/api/v1/voices")  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Billing
    # ------------------------------------------------------------------

    def list_credit_history(
        self, *, cursor: Optional[str] = None, limit: Optional[int] = None
    ) -> CreditHistoryPage:
        """The workspace's credit history, newest first, in credits only.

        Pass the previous page's ``nextCursor`` as ``cursor`` for the next
        (older) page. ``limit`` is 1..100 (default 25 server-side).

        Needs the opt-in ``billing:read`` scope, which keys do not get by
        default (tick it when creating the key in Studio). Without it this
        raises :class:`SdmError` with ``is_insufficient_scope`` true and
        ``required_scope == "billing:read"``.
        """
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/credits/history", params={"cursor": cursor, "limit": limit}
        )

    def get_credit_balance(self) -> CreditBalance:
        """The workspace's credits now (scope ``billing:read`` or ``studio``).

        ``remaining`` is what an AI Studio hold is checked against. Credits only; they are bought in the
        browser, never with a key.
        """
        return self._request("GET", "/api/v1/credits/balance")  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Webhooks
    # ------------------------------------------------------------------

    def list_webhooks(self) -> WebhookList:
        """List outbound webhook endpoints (secret stripped)."""
        return self._request("GET", "/api/v1/webhooks")  # type: ignore[no-any-return]

    def create_webhook(
        self,
        url: str,
        events: list[WebhookEvent],
        *,
        secret: Optional[str] = None,
    ) -> WebhookEndpoint:
        """Register a new webhook endpoint. The secret is only ever shown in this response."""
        body: dict[str, Any] = {"url": url, "events": events}
        if secret is not None:
            body["secret"] = secret
        return self._request("POST", "/api/v1/webhooks", json_body=body)  # type: ignore[no-any-return]

    def delete_webhook(self, webhook_id: str) -> DeleteResult:
        """Delete a webhook endpoint."""
        return self._request("DELETE", f"/api/v1/webhooks/{_encode_id(webhook_id)}")  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Automation (RSS watch mode)
    # ------------------------------------------------------------------

    def list_rss_watches(self) -> RssWatchList:
        """List RSS feed watches."""
        return self._request("GET", "/api/v1/rss-watches")  # type: ignore[no-any-return]

    def create_rss_watch(
        self,
        feed_url: str,
        *,
        label: Optional[str] = None,
        auto_create: Optional[RssAutoCreate] = None,
    ) -> RssWatch:
        """Register an RSS feed to watch for new items.

        ``auto_create="create"`` or ``"autopilot"`` makes the server create a
        pack automatically for every new feed item, on its own schedule, with
        no call from this SDK. Combined with an account-level autopilot mode
        of "auto" (see the module docstring), that pack's items get proposed
        (scheduled) automatically too — but still need an OWNER/ADMIN's
        Studio approval before any of them can publish. Use ``"off"`` (the
        default) if you want packs created only through explicit
        :meth:`create_pack` calls.
        """
        body: dict[str, Any] = {"feedUrl": feed_url}
        if label is not None:
            body["label"] = label
        if auto_create is not None:
            body["autoCreate"] = auto_create
        return self._request("POST", "/api/v1/rss-watches", json_body=body)  # type: ignore[no-any-return]

    def delete_rss_watch(self, watch_id: str) -> DeleteResult:
        """Delete an RSS feed watch."""
        return self._request("DELETE", f"/api/v1/rss-watches/{_encode_id(watch_id)}")  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # Assistant
    # ------------------------------------------------------------------

    def assistant_chat(
        self,
        message: str,
        *,
        thread_id: Optional[str] = None,
        item_id: Optional[str] = None,
        project_id: Optional[str] = None,
    ) -> AssistantChatResponse:
        """Chat with the content assistant.

        The reply is grounded in the account's performance data, goals and
        learned memories, and may include proposed actions
        (``propose_edit``, ``suggest_schedule``, ``create_goal``) — these are
        surfaced for you to review and act on; the assistant never applies
        them itself.
        """
        body: dict[str, Any] = {"message": message}
        if thread_id is not None:
            body["threadId"] = thread_id
        context: dict[str, Any] = {}
        if item_id is not None:
            context["itemId"] = item_id
        if project_id is not None:
            context["projectId"] = project_id
        if context:
            body["context"] = context
        return self._request("POST", "/api/v1/assistant/chat", json_body=body)  # type: ignore[no-any-return]

    # ------------------------------------------------------------------
    # AI Studio (beta, RFC-0016)
    #
    # Needs a key with the opt-in ``studio`` scope (create_studio_drafts:
    # ``draft``). Every call that holds or spends credits takes the price
    # the person agreed to; the server refuses a missing one
    # (``is_price_required``) and a higher one (``is_price_changed``,
    # nothing held). Show ``credits`` and ``hold_credits`` and wait for a yes.
    # ------------------------------------------------------------------

    @staticmethod
    def _purchase_headers(idempotency_key: Optional[str]) -> dict[str, str]:
        return {"Idempotency-Key": idempotency_key or str(uuid.uuid4())}

    @staticmethod
    def _run_path(run_id: str, rest: str = "") -> str:
        return f"/api/v1/ai-studio/runs/{_encode_id(run_id)}{rest}"

    @staticmethod
    def _raise_for_stream(response: httpx.Response) -> None:
        if response.status_code < 400:
            return
        response.read()
        try:
            data: Any = response.json() if response.content else None
        except ValueError:
            data = None
        raise SdmError(response.status_code, data, _error_message(response.status_code, data))

    def list_studio_agents(self) -> StudioAgentList:
        """The agents this workspace can run, grouped by use case (no ``input_schema``)."""
        return self._request("GET", "/api/v1/ai-studio/agents")  # type: ignore[no-any-return]

    def get_studio_agent(self, agent_id: str) -> StudioAgent:
        """One agent with the JSON Schema of its ``inputs`` (snake_case)."""
        return self._request("GET", f"/api/v1/ai-studio/agents/{_encode_id(agent_id)}")  # type: ignore[no-any-return]

    def estimate_studio_run(
        self,
        agent_id: str,
        *,
        tier: StudioTier,
        inputs: Optional[dict[str, Any]] = None,
        units: Optional[int] = None,
        duration_s: Optional[int] = None,
        scene_references: Optional[list[dict[str, Any]]] = None,
        source_run_id: Optional[str] = None,
        intake_id: Optional[str] = None,
    ) -> StudioEstimate:
        """The expected price (``credits``) and the most a run can cost (``hold_credits``). Holds nothing.

        ``inputs`` is required, except with ``intake_id`` (a ready plan's ``id``, :meth:`create_studio_intake`):
        then leave it out, and the server uses the plan's stored inputs.
        """
        body: dict[str, Any] = {"tier": tier}
        for key, value in (
            ("inputs", inputs),
            ("units", units),
            ("duration_s", duration_s),
            ("scene_references", scene_references),
            ("source_run_id", source_run_id),
            ("intake_id", intake_id),
        ):
            if value is not None:
                body[key] = value
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/ai-studio/agents/{_encode_id(agent_id)}/estimate", json_body=body
        )

    def get_studio_intake_status(self) -> StudioIntakeStatus:
        """Whether guided planning is on for this workspace, and the planning ``quote`` to send back. Free."""
        return self._request("GET", "/api/v1/ai-studio/intake")  # type: ignore[no-any-return]

    def create_studio_intake(
        self,
        *,
        idea: Optional[str] = None,
        quote: StudioIntakeQuote,
        platforms: Optional[list[str]] = None,
        language: Optional[str] = None,
        duration_s: Optional[int] = None,
        aspect_ratio: Optional[StudioAspectRatio] = None,
        prefer_agent: Optional[str] = None,
        brand: Optional[dict[str, Any]] = None,
        brief_details: Optional[dict[str, Any]] = None,
        turns: Optional[list[StudioIntakeTurn]] = None,
        avatar_id: Optional[str] = None,
        site_url: Optional[str] = None,
        attachments: Optional[list[StudioIntakeAttachment]] = None,
        inputs: Optional[StudioIntakeBlueprint] = None,
    ) -> Union[StudioIntakeAsk, StudioIntakePlan]:
        """Plan a brief (free, 0 credits; never starts or holds anything): a question back, or a plan.

        ``quote`` is :meth:`get_studio_intake_status`'s ``quote`` unchanged (409 ``INTAKE_QUOTE_CHANGED`` when it
        moved). Pass ``turns=[]`` on the first call to let the planner lead with its questions, as Studio does; answer
        a question by calling again with ``turns`` extended by the question and the answer. Start a ready plan with
        ``intake_id=plan["id"]`` and no ``inputs`` on :meth:`estimate_studio_run` and :meth:`create_studio_run`.

        As in Studio, plan with ``attachments`` (photos of the cast, a product, a place or a style; a video, sound,
        document or link; at most 6), ``avatar_id`` (a saved presenter, :meth:`list_studio_avatars`), ``site_url`` (a
        page to research) or ``inputs={"source_blueprint_asset": ...}`` (remake a saved blueprint; then ``idea`` may be
        left out). A file's permission must already be settled in Studio > Media (or it is an image made in Studio): a
        key never records consent. For each photo the planner asks how to use it (``ask["photo"]["asset_id"]`` names
        it); answer with the ``ask["key"]`` turn, e.g. value ``"character:Mike"``. Settings are one person turn each,
        :func:`studio_setting_turn`: the clips' model is ``studio_setting_turn("video_model", model_id)``.
        """
        if not idea and not inputs:
            raise ValueError(
                "create_studio_intake needs idea (at least 10 characters) or inputs['source_blueprint_asset']"
            )
        body: dict[str, Any] = {"quote": quote}
        if idea is not None:
            body["idea"] = idea
        for key, value in (
            ("platforms", platforms),
            ("language", language),
            ("duration_s", duration_s),
            ("aspect_ratio", aspect_ratio),
            ("prefer_agent", prefer_agent),
            ("brand", brand),
            ("brief_details", brief_details),
            ("turns", turns),
            ("avatar_id", avatar_id),
            ("site_url", site_url),
            ("attachments", attachments),
            ("inputs", inputs),
        ):
            if value is not None:
                body[key] = value
        return self._request("POST", "/api/v1/ai-studio/intake", json_body=body)  # type: ignore[no-any-return]

    def get_studio_intake(self, intake_id: str) -> StudioIntakePlan:
        """One plan by its id (``si_...``)."""
        return self._request(  # type: ignore[no-any-return]
            "GET", f"/api/v1/ai-studio/intake/{_encode_id(intake_id)}"
        )

    def get_studio_options(self) -> StudioOptions:
        """Image & Video models (with credit prices), voices, presenters and target networks."""
        return self._request("GET", "/api/v1/ai-studio/options")  # type: ignore[no-any-return]

    def list_studio_avatars(self) -> StudioAvatarList:
        """The presenters saved in Studio (custom avatars): an ``id`` is a plan's ``avatar_id`` or a generation's
        ``avatarId``; ``usable`` is False until the photo's permission is recorded in Studio."""
        return self._request("GET", "/api/v1/ai-studio/avatars")  # type: ignore[no-any-return]

    def list_studio_brands(self) -> StudioBrandList:
        """The brand profiles (the brand kit first, then each researched site), for
        ``brand={"kind": "profile", "id": ...}``."""
        return self._request("GET", "/api/v1/ai-studio/brands")  # type: ignore[no-any-return]

    def get_studio_spend_limits(self) -> StudioSpendLimits:
        """Today's (UTC) AI Studio cap for the workspace, what remains and what is held, in credits."""
        return self._request("GET", "/api/v1/ai-studio/spend-limits")  # type: ignore[no-any-return]

    def list_studio_runs(self, *, limit: Optional[int] = None, cursor: Optional[str] = None) -> StudioRunList:
        """The workspace's runs, newest first. Pass ``next_cursor`` back as ``cursor`` for the next page."""
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/ai-studio/runs", params={"limit": limit, "cursor": cursor}
        )

    def create_studio_run(
        self,
        agent_id: str,
        *,
        tier: StudioTier,
        quoted_credits: int,
        inputs: Optional[dict[str, Any]] = None,
        targets: Optional[list[dict[str, str]]] = None,
        brand: Optional[dict[str, Any]] = None,
        scene_references: Optional[list[dict[str, Any]]] = None,
        intake_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> StudioRun:
        """Start a run (spends credits, up to the estimate's ``hold_credits``).

        ``quoted_credits`` is the price the person agreed to: :meth:`estimate_studio_run`'s ``hold_credits``
        (the most the run can cost, which the server holds and compares), not its expected ``credits``.
        ``inputs`` is required, except with ``intake_id`` (a ready plan's ``id``): then leave it out, and the
        server uses the plan's stored inputs.
        Sends a new random ``Idempotency-Key`` unless you pass ``idempotency_key``; pass your own to retry
        safely after a network error (a replay returns the same run with ``idempotent_replay: True``).
        """
        body: dict[str, Any] = {"agent_id": agent_id, "tier": tier, "quoted_credits": quoted_credits}
        for key, value in (
            ("inputs", inputs),
            ("targets", targets),
            ("brand", brand),
            ("scene_references", scene_references),
            ("intake_id", intake_id),
        ):
            if value is not None:
                body[key] = value
        return self._request(  # type: ignore[no-any-return]
            "POST", "/api/v1/ai-studio/runs", json_body=body, headers=self._purchase_headers(idempotency_key)
        )

    def get_studio_run(self, run_id: str) -> StudioRun:
        """The run: status, credits, the open gate with its priced ``decisions``, outputs as asset ids."""
        return self._request("GET", self._run_path(run_id))  # type: ignore[no-any-return]

    def _studio_stream(self, run_id: str, after_seq: Optional[int]) -> Iterator[Optional[StudioRunStreamEvent]]:
        """The run's SSE events; ``None`` for each ping, so a waiting caller can check its deadline."""
        params = {"after_seq": after_seq} if after_seq is not None else None
        with self._client.stream(
            "GET",
            self._run_path(run_id, "/events"),
            params=params,
            headers={"Accept": "text/event-stream"},
            timeout=httpx.Timeout(self._timeout, read=_STREAM_READ_TIMEOUT_S),
        ) as response:
            self._raise_for_stream(response)
            event = ""
            data: list[str] = []
            for line in response.iter_lines():
                if line == "":
                    if data:
                        name, payload = event or "message", "\n".join(data)
                        if name == "error":
                            try:
                                body: Any = json.loads(payload)
                            except ValueError:
                                body = payload
                            # RFC-0016 A.4: the access the stream was opened on is gone: a 403, not a server fault.
                            revoked = isinstance(body, dict) and body.get("code") == "ACCESS_REVOKED"
                            status = 403 if revoked else 502
                            raise SdmError(status, body, f"Social Digital Marketer API stream error: {payload}")
                        if name in _STUDIO_STREAM_EVENTS:
                            yield cast(StudioRunStreamEvent, {"event": name, "data": json.loads(payload)})
                    event, data = "", []
                elif line.startswith(":"):
                    yield None
                else:
                    field, _, value = line.partition(":")
                    value = value[1:] if value.startswith(" ") else value
                    if field == "event":
                        event = value
                    elif field == "data":
                        data.append(value)

    def studio_run_events(self, run_id: str, *, after_seq: Optional[int] = None) -> Iterator[StudioRunStreamEvent]:
        """The run's server-sent events as a generator of ``{"event", "data"}``.

        Events: ``progress`` (a run event with ``seq``), ``state`` (``{status, stage, progress}``),
        ``gate`` (``{awaiting}``) and ``done`` (``{status}``). The server closes the stream after
        ``done``, or after 15 minutes: reconnect with ``after_seq`` set to the last ``progress`` event's
        ``seq`` (or use :meth:`wait_for_studio_run`).
        """
        for ev in self._studio_stream(run_id, after_seq):
            if ev is not None:
                yield ev

    def wait_for_studio_run(
        self, run_id: str, *, until: StudioWaitUntil = "done", timeout: float = 1800.0
    ) -> StudioRun:
        """Wait until the run stops, and return it: at its next gate, or finished. Check ``status``.

        At a gate (``"awaiting_approval"``) show ``awaiting``, decide with :meth:`decide_studio_gate`,
        then wait again. ``until="done"`` (the default) also returns at a gate, because a run cannot
        finish before its gate is decided; ``until="gate"`` is the same wait. Follows
        :meth:`studio_run_events`, reconnecting as needed. Raises :class:`TimeoutError` after
        ``timeout`` seconds (checked at least every 15 s, the server's ping).
        """
        deadline = time.monotonic() + timeout
        after_seq: Optional[int] = None
        while True:
            # The stream reports changes; read the run first so a run already there returns at once.
            run = self.get_studio_run(run_id)
            if _stopped(run["status"]):
                return run
            for e in run.get("events") or []:
                if isinstance(e.get("seq"), int) and (after_seq is None or e["seq"] > after_seq):
                    after_seq = e["seq"]
            try:
                for ev in self._studio_stream(run_id, after_seq):
                    if time.monotonic() >= deadline:
                        break
                    if ev is None:
                        continue
                    data = ev["data"]
                    if ev["event"] == "progress" and isinstance(data.get("seq"), int):
                        after_seq = data["seq"]
                    stopped = ev["event"] == "state" and _stopped(str(data.get("status")))
                    if ev["event"] in ("done", "gate") or stopped:
                        return self.get_studio_run(run_id)
            except httpx.ReadTimeout:
                pass  # a stalled stream: read the run again and reconnect
            if time.monotonic() >= deadline:
                raise TimeoutError(f"run {run_id} did not reach {until!r} within {timeout} s")
            time.sleep(_RECONNECT_DELAY_S)

    def decide_studio_gate(self, run_id: str, decision: StudioGateRequest) -> StudioRun:
        """Decide the open gate with one of ``awaiting["decisions"][i]["action"]``.

        A priced decision (``approve`` with a ``tier``, ``retry``) needs ``quoted_credits``.
        """
        return self._request("POST", self._run_path(run_id, "/gate"), json_body=decision)  # type: ignore[no-any-return]

    def cancel_studio_run(self, run_id: str) -> StudioRun:
        """Cancel the run. What was spent is kept, capped at the hold; the rest is released.

        An Image & Video generation's id cancels that generation; it then reads ``status: "cancelled"``.
        """
        return self._request("POST", self._run_path(run_id, "/cancel"), json_body={})  # type: ignore[no-any-return]

    def quote_studio_retry(self, run_id: str) -> StudioRetryQuote:
        """The most a retry of a failed run can cost, and its ``quote_id`` (valid within a 5-minute window)."""
        return self._request(  # type: ignore[no-any-return]
            "POST", self._run_path(run_id, "/retry/quote"), json_body={}
        )

    def retry_studio_run(self, run_id: str, *, quote_id: str, quoted_credits: int) -> StudioRun:
        """Retry a failed run (spends credits). ``quoted_credits`` must equal the quote's ``total_credits``."""
        body = {"quote_id": quote_id, "quoted_credits": quoted_credits}
        return self._request("POST", self._run_path(run_id, "/retry"), json_body=body)  # type: ignore[no-any-return]

    def plan_studio_edit(self, run_id: str, text: str, *, scene_id: Optional[str] = None) -> StudioEditPlan:
        """Turn a change request in words into proposed clip edits with prices (or a question back)."""
        body: dict[str, Any] = {"text": text}
        if scene_id is not None:
            body["scene_id"] = scene_id
        return self._request(  # type: ignore[no-any-return]
            "POST", self._run_path(run_id, "/edits/plan"), json_body=body
        )

    def quote_studio_edit(self, run_id: str, edit: StudioClipEdit) -> StudioEditQuote:
        """Price one clip edit: ``credits`` expected, ``hold_credits`` at most. Holds nothing."""
        return self._request(  # type: ignore[no-any-return]
            "POST", self._run_path(run_id, "/edits/quote"), json_body=edit
        )

    def edit_studio_run(self, run_id: str, edit: StudioClipEdit, *, quoted_credits: int) -> StudioRun:
        """Apply a clip edit to a finished video (spends credits).

        ``quoted_credits`` is :meth:`quote_studio_edit`'s ``hold_credits`` for this edit.
        """
        body: dict[str, Any] = {**edit, "quoted_credits": quoted_credits}
        return self._request("POST", self._run_path(run_id, "/edits"), json_body=body)  # type: ignore[no-any-return]

    def render_studio_run(self, run_id: str, *, output_format: Optional[dict[str, Any]] = None) -> StudioRun:
        """Render the run's timeline again (free). ``output_format`` is ``{width, height, aspect_ratio}``."""
        body: dict[str, Any] = {} if output_format is None else {"format": output_format}
        return self._request("POST", self._run_path(run_id, "/render"), json_body=body)  # type: ignore[no-any-return]

    def list_studio_dubs(self, run_id: str) -> StudioDubList:
        """The dub runs made from this run, with their delivered languages (asset ids)."""
        return self._request("GET", self._run_path(run_id, "/dubs"))  # type: ignore[no-any-return]

    def create_studio_dubs(
        self,
        run_id: str,
        *,
        languages: list[str],
        quoted_credits: int,
        voice: Optional[str] = None,
        steer: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> StudioRun:
        """Dub a finished video into other languages (spends credits).

        Price it with ``estimate_studio_run("localization_dub", tier=..., inputs={"languages": [...]})``
        first and send its ``hold_credits`` as ``quoted_credits``. Sends a new random ``Idempotency-Key`` unless
        you pass ``idempotency_key``.
        """
        body: dict[str, Any] = {"languages": languages, "quoted_credits": quoted_credits}
        if voice is not None:
            body["voice"] = voice
        if steer is not None:
            body["steer"] = steer
        return self._request(  # type: ignore[no-any-return]
            "POST",
            self._run_path(run_id, "/dubs"),
            json_body=body,
            headers=self._purchase_headers(idempotency_key),
        )

    def get_studio_timeline(self, run_id: str) -> StudioTimeline:
        """The run's timeline and the media it uses, as asset ids and kinds. Read only."""
        return self._request("GET", self._run_path(run_id, "/timeline"))  # type: ignore[no-any-return]

    def create_studio_drafts(
        self, run_id: str, *, text: str, channels: list[str], title: Optional[str] = None
    ) -> dict[str, Any]:
        """Make draft posts from a finished run (scope ``draft``).

        They start as ``draft`` and publish only after submit and approval; this never publishes.
        """
        body: dict[str, Any] = {"text": text, "channels": channels}
        if title is not None:
            body["title"] = title
        return self._request("POST", self._run_path(run_id, "/drafts"), json_body=body)  # type: ignore[no-any-return]

    def list_studio_generations(self, *, limit: Optional[int] = None) -> StudioGenerationList:
        """The workspace's Image & Video cards, newest first."""
        return self._request(  # type: ignore[no-any-return]
            "GET", "/api/v1/ai-studio/generations", params={"limit": limit}
        )

    def create_studio_generation(
        self, request: StudioGenerationRequest, *, idempotency_key: Optional[str] = None
    ) -> StudioGeneration:
        """Make one image or clip (spends credits; camelCase body, ``quotedCredits`` for one output).

        Sends a new random ``Idempotency-Key`` unless you pass ``idempotency_key``. Answers at once;
        poll :meth:`get_studio_generation`.
        """
        return self._request(  # type: ignore[no-any-return]
            "POST",
            "/api/v1/ai-studio/generations",
            json_body=request,
            headers=self._purchase_headers(idempotency_key),
        )

    def quote_studio_generation(
        self, request: StudioGenerationInput, *, count: Optional[int] = None
    ) -> StudioGenerationQuote:
        """The whole credits a generation would hold for this request times ``count`` (1-4). Holds nothing."""
        body: dict[str, Any] = dict(request)
        if count is not None:
            body["count"] = count
        return self._request(  # type: ignore[no-any-return]
            "POST", "/api/v1/ai-studio/generations/quote", json_body=body
        )

    def get_studio_generation(self, generation_id: str) -> StudioGeneration:
        """One Image & Video card: status, progress, the output's asset id once done."""
        return self._request(  # type: ignore[no-any-return]
            "GET", f"/api/v1/ai-studio/generations/{_encode_id(generation_id)}"
        )

    # ------------------------------------------------------------------
    # Uploads (scope ``studio``, ASOS-872)
    #
    # A file for AI Studio (a product photo, a presenter, a video or a sound): start, send the bytes the way
    # the start says, then complete with the person's rights statement. The asset id goes into a run's or a
    # card's inputs.
    # ------------------------------------------------------------------

    def start_media_upload(
        self,
        filename: str,
        size: int,
        mime: str,
        *,
        kind: Optional[Literal["media", "audio"]] = None,
        sha256: Optional[str] = None,
    ) -> MediaUploadStart:
        """Start an upload. Nothing is stored until :meth:`complete_media_upload`."""
        body: dict[str, Any] = {"filename": filename, "size": size, "mime": mime}
        if kind is not None:
            body["kind"] = kind
        if sha256 is not None:
            body["sha256"] = sha256
        return self._request("POST", "/api/v1/media/uploads", json_body=body)  # type: ignore[no-any-return]

    def put_media_upload_chunk(self, upload_id: str, n: int, data: bytes) -> MediaUploadChunkReceipt:
        """A ``chunked`` upload: send chunk ``n`` (from 0), exactly ``chunkSize`` bytes except the last."""
        response = self._client.put(
            f"/api/v1/media/uploads/{_encode_id(upload_id)}/chunks/{int(n)}",
            content=data,
            headers={"Content-Type": "application/octet-stream"},
        )
        self._raise_for_stream(response)
        return response.json()  # type: ignore[no-any-return]

    def sign_media_upload_parts(self, upload_id: str, part_numbers: list[int]) -> MediaUploadParts:
        """A ``multipart`` upload: the write URLs of these parts (1-based, up to 100 a call)."""
        return self._request(  # type: ignore[no-any-return]
            "POST",
            f"/api/v1/media/uploads/{_encode_id(upload_id)}/parts",
            json_body={"partNumbers": part_numbers},
        )

    def complete_media_upload(
        self,
        upload_id: str,
        *,
        contains_person: Optional[bool] = None,
        parts: Optional[list[dict[str, Any]]] = None,
    ) -> MediaAsset:
        """Finish an upload, stating that the person owns the file or is licensed to use it.

        ``contains_person`` is required for images and videos. A key never records consent: likeness and
        own-video permission are given in AI Studio. A repeat returns the same asset and records nothing again.
        ``parts``: multipart only, every part as ``{"n": ..., "etag": ...}``.
        """
        declaration: dict[str, Any] = {"rightsConfirmed": True}
        if contains_person is not None:
            declaration["containsPerson"] = contains_person
        body: dict[str, Any] = {"declaration": declaration}
        if parts is not None:
            body["parts"] = parts
        return self._request(  # type: ignore[no-any-return]
            "POST", f"/api/v1/media/uploads/{_encode_id(upload_id)}/complete", json_body=body
        )

    def abort_media_upload(self, upload_id: str) -> MediaUploadAbort:
        """Give an unfinished upload up and release its share of the quota. Safe to repeat."""
        return self._request(  # type: ignore[no-any-return]
            "DELETE", f"/api/v1/media/uploads/{_encode_id(upload_id)}"
        )

    def get_media_asset(self, asset_id: str) -> MediaAsset:
        """A library asset without its bytes: its status (``processing`` until ready) and what is left to confirm."""
        return self._request(  # type: ignore[no-any-return]
            "GET", f"/api/v1/media/assets/{_encode_id(asset_id)}"
        )

    def get_media_asset_content(self, asset_id: str) -> bytes:
        """A media asset's bytes, streamed through the app (scope ``studio``).

        Raises :class:`SdmError` on a refusal (409 while it is still processing). For large files use
        :meth:`download_asset`, which streams to disk.
        """
        response = self._client.get(f"/api/v1/media/assets/{_encode_id(asset_id)}/content")
        self._raise_for_stream(response)
        return response.content

    def download_asset(self, asset_id: str, path: Union[str, os.PathLike[str]]) -> DownloadedAsset:
        """Stream a media asset's bytes to ``path`` (overwritten; removed again if the download fails)."""
        target = os.fspath(path)
        with self._client.stream("GET", f"/api/v1/media/assets/{_encode_id(asset_id)}/content") as response:
            self._raise_for_stream(response)
            written = 0
            try:
                with open(target, "wb") as f:
                    for chunk in response.iter_bytes():
                        f.write(chunk)
                        written += len(chunk)
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(target)
                raise
            return {"path": target, "bytes": written, "content_type": response.headers.get("content-type")}

    # ------------------------------------------------------------------
    # Meta
    # ------------------------------------------------------------------

    def get_openapi_spec(self) -> Any:
        """The machine-readable OpenAPI 3.1 spec for this API (no auth required)."""
        return self._request("GET", "/api/v1/openapi.json")
