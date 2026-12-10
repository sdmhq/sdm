"""Unit tests for the sdm client. HTTP is mocked via httpx.MockTransport — no network."""

from __future__ import annotations

from typing import Callable

import pytest

from sdm import DEFAULT_BASE_URL, Sdm, SdmConfigError, SdmError
from tests.conftest import ScriptedTransport

# ---------------------------------------------------------------------------
# Transport behavior
# ---------------------------------------------------------------------------


def test_sends_bearer_auth_header_on_every_request(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    client.list_packs()
    assert scripted.calls[0].headers["authorization"] == "Bearer sdm_live_test"


def test_strips_trailing_slash_from_base_url(make_client: Callable[..., Sdm], scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    dp = make_client(base_url="https://api.example.com/")
    dp.list_packs()
    assert str(scripted.calls[0].url).startswith("https://api.example.com/api/v1/packs")


def test_default_base_url_is_https_production() -> None:
    assert DEFAULT_BASE_URL == "https://app.socialdigitalmarketer.com"


# ASOS-88 (smdm -> sdm rename) AC#4: the client never validates or rejects an
# api_key by its prefix — both a new sdm_live_ key and a legacy smdm_live_
# one must be sent through unchanged.
@pytest.mark.parametrize("api_key", ["sdm_live_test", "smdm_live_test"])
def test_sends_both_new_and_legacy_key_prefixes_unchanged(
    api_key: str, make_client: Callable[..., Sdm], scripted: ScriptedTransport
) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    dp = make_client(api_key=api_key)
    dp.list_packs()
    assert scripted.calls[0].headers["authorization"] == f"Bearer {api_key}"


def test_omits_none_query_params_instead_of_sending_them_empty(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    client.list_packs(limit=10)
    assert scripted.calls[0].url.params.get("limit") == "10"
    assert "offset" not in scripted.calls[0].url.params


def test_sends_json_body_on_post_requests(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(202, {"id": "p1", "status": "created", "statusUrl": "/api/v1/packs/p1"})
    client.create_pack("text", text="hello")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].json == {"source": {"type": "text", "text": "hello"}}


def test_raises_sdm_error_with_status_and_parsed_body_on_non_2xx(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(404, {"error": "pack not found"})
    with pytest.raises(SdmError) as exc_info:
        client.get_pack("missing")
    err = exc_info.value
    assert err.status == 404
    assert err.body == {"error": "pack not found"}
    assert "404" in str(err)


def test_surfaces_429_rate_limit_errors(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(429, {"error": "rate limited", "retryAfterSeconds": 30})
    with pytest.raises(SdmError) as exc_info:
        client.list_packs()
    assert exc_info.value.status == 429
    assert exc_info.value.body["retryAfterSeconds"] == 30


# ---------------------------------------------------------------------------
# Security basics
# ---------------------------------------------------------------------------


def test_refuses_plain_http_for_non_localhost_host() -> None:
    with pytest.raises(SdmConfigError):
        Sdm(api_key="k", base_url="http://app.socialdigitalmarketer.com")


def test_allows_plain_http_for_localhost(scripted: ScriptedTransport) -> None:
    dp = Sdm(api_key="k", base_url="http://localhost:3400", transport=scripted.transport())
    scripted.queue(200, {"packs": [], "total": 0})
    dp.list_packs()  # does not raise


def test_allows_plain_http_for_loopback_ip(scripted: ScriptedTransport) -> None:
    dp = Sdm(api_key="k", base_url="http://127.0.0.1:3400", transport=scripted.transport())
    scripted.queue(200, {"packs": [], "total": 0})
    dp.list_packs()  # does not raise


def test_allows_plain_http_for_ipv6_loopback(scripted: ScriptedTransport) -> None:
    dp = Sdm(api_key="k", base_url="http://[::1]:3400", transport=scripted.transport())
    scripted.queue(200, {"packs": [], "total": 0})
    dp.list_packs()  # does not raise


@pytest.mark.parametrize(
    "url", ["http://localhost@evil.com", "http://localhost.", "HTTP://evil.com", "http://127.0.0.1.evil.com"]
)
def test_refuses_plain_http_host_confusion(url: str) -> None:
    with pytest.raises(SdmConfigError):
        Sdm(api_key="k", base_url=url)


def test_rejects_non_http_scheme() -> None:
    with pytest.raises(SdmConfigError):
        Sdm(api_key="k", base_url="ftp://example.com")


def test_requires_api_key() -> None:
    with pytest.raises(SdmConfigError):
        Sdm(api_key="")


def test_url_encodes_id_path_segments(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        200,
        {"id": "x", "title": "t", "status": "ready", "createdAt": 0, "items": [], "transcriptAvailable": False},
    )
    client.get_pack("a/b?c=d")
    assert scripted.calls[0].url.raw_path == b"/api/v1/packs/a%2Fb%3Fc%3Dd"


@pytest.mark.parametrize("bad_id", ["", ".", ".."])
def test_refuses_dot_segment_and_empty_ids(client: Sdm, scripted: ScriptedTransport, bad_id: str) -> None:
    for call in (
        lambda: client.get_pack(bad_id),
        lambda: client.publish_item(bad_id),
        lambda: client.delete_webhook(bad_id),
        lambda: client.get_item_metrics(bad_id),
        lambda: client.rename_workspace(bad_id, "x"),
        lambda: client.submit_item(bad_id),
        lambda: client.delete_item(bad_id),
        lambda: client.duplicate_item(bad_id),
        lambda: client.approve_item(bad_id, expected_content_hash="h"),
        lambda: client.reject_item(bad_id, "no"),
        lambda: client.get_approval_history(bad_id),
    ):
        with pytest.raises(SdmConfigError):
            call()
    assert scripted.calls == []


def test_repr_never_includes_api_key() -> None:
    dp = Sdm(api_key="sdm_live_super_secret_value", base_url="https://api.example.com")
    assert "sdm_live_super_secret_value" not in repr(dp)


def test_error_repr_never_includes_api_key(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(401, {"error": "invalid or missing API key"})
    with pytest.raises(SdmError) as exc_info:
        client.list_packs()
    assert "sdm_live_test" not in repr(exc_info.value)
    assert "sdm_live_test" not in str(exc_info.value)


# ---------------------------------------------------------------------------
# Packs / drafts
# ---------------------------------------------------------------------------


def test_create_pack_posts_to_packs(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(202, {"id": "p1", "status": "created", "statusUrl": "/api/v1/packs/p1"})
    res = client.create_pack("video", url="https://youtube.com/watch?v=x")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/packs"
    assert res["status"] == "created"


def test_create_pack_with_title_and_voice(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(202, {"id": "p1", "status": "created", "statusUrl": "/api/v1/packs/p1"})
    client.create_pack("text", text="hi", title="My title", voice_id="v1")
    assert scripted.calls[0].json == {
        "source": {"type": "text", "text": "hi"},
        "title": "My title",
        "options": {"voiceId": "v1"},
    }


def test_create_pack_manual_sends_source_type_manual_text_and_channels(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    """AC#1: exactly the v1 route's field names — source.type=manual, source.text, channels."""
    scripted.queue(201, {"id": "p1", "status": "ready", "statusUrl": "/api/v1/packs/p1"})
    res = client.create_pack("manual", text="Ship day! Here's what shipped...", channels=["conn_x", "linkedin"])
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/packs"
    assert scripted.calls[0].json == {
        "source": {"type": "manual", "text": "Ship day! Here's what shipped..."},
        "channels": ["conn_x", "linkedin"],
    }
    assert res["status"] == "ready"


def test_create_pack_manual_forwards_variants_and_media_asset_ids(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(201, {"id": "p2", "status": "ready", "statusUrl": "/api/v1/packs/p2"})
    client.create_pack(
        "manual",
        text="shared text",
        title="Launch day",
        channels=["x", "linkedin"],
        variants={"linkedin": "a longer LinkedIn-specific version"},
        media_asset_ids=["asset_1"],
        media_overrides={"x": ["asset_1", "asset_2"]},
    )
    assert scripted.calls[0].json == {
        "source": {"type": "manual", "text": "shared text"},
        "title": "Launch day",
        "channels": ["x", "linkedin"],
        "variants": {"linkedin": "a longer LinkedIn-specific version"},
        "mediaAssetIds": ["asset_1"],
        "mediaOverrides": {"x": ["asset_1", "asset_2"]},
    }


def test_list_packs_gets_with_pagination(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    client.list_packs(limit=5, offset=10)
    assert scripted.calls[0].method == "GET"
    assert scripted.calls[0].url.path == "/api/v1/packs"
    assert scripted.calls[0].url.params["limit"] == "5"
    assert scripted.calls[0].url.params["offset"] == "10"


def test_get_pack_gets_by_id(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        200,
        {
            "id": "p1",
            "title": "t",
            "status": "ready",
            "statusDetail": None,
            "createdAt": 1,
            "items": [],
            "transcriptAvailable": True,
        },
    )
    pack = client.get_pack("p1")
    assert scripted.calls[0].url.path == "/api/v1/packs/p1"
    assert pack["transcriptAvailable"] is True


def test_regenerate_item_posts_optional_instruction(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"jobId": "j1"})
    client.regenerate_item("i1", instruction="make it more concise")
    assert scripted.calls[0].url.path == "/api/v1/items/i1/regenerate"
    assert scripted.calls[0].json == {"instruction": "make it more concise"}


def test_regenerate_item_without_instruction_sends_empty_body(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"jobId": "j1"})
    client.regenerate_item("i1")
    assert scripted.calls[0].json == {}


# ---------------------------------------------------------------------------
# Workspaces
# ---------------------------------------------------------------------------


def test_list_workspaces_gets_workspaces(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"workspaces": [{"id": "w1", "name": "Acme", "role": "OWNER"}]})
    res = client.list_workspaces()
    assert scripted.calls[0].method == "GET"
    assert scripted.calls[0].url.path == "/api/v1/workspaces"
    assert res["workspaces"] == [{"id": "w1", "name": "Acme", "role": "OWNER"}]


def test_create_workspace_posts_to_workspaces(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(201, {"id": "w1", "name": "Acme", "role": "OWNER"})
    res = client.create_workspace("Acme")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/workspaces"
    assert scripted.calls[0].json == {"name": "Acme"}
    assert res["role"] == "OWNER"


def test_create_workspace_surfaces_402_when_owned_workspaces_limit_exceeded(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    scripted.queue(
        402,
        {
            "error": "limit exceeded",
            "code": "ENTITLEMENT_EXCEEDED",
            "entitlement": "ownedWorkspaces",
            "upgradeUrl": "/upgrade",
            "used": 3,
            "limit": 3,
        },
    )
    with pytest.raises(SdmError) as exc_info:
        client.create_workspace("Acme")
    assert exc_info.value.status == 402
    assert exc_info.value.code == "ENTITLEMENT_EXCEEDED"
    assert exc_info.value.is_entitlement_exceeded
    assert not exc_info.value.is_workspace_locked


# ASOS-174 (paid plans only): a write on a workspace with no active plan is a 402 WORKSPACE_LOCKED.
WORKSPACE_LOCKED_BODY = {
    "error": (
        "This workspace is read-only because it has no active plan. Choose a plan to create, schedule and publish."
    ),
    "code": "WORKSPACE_LOCKED",
    "lockReason": "trial_expired",
    "workspaceId": "ws_1",
    "billingUrl": "/studio/billing",
}


def test_write_on_locked_workspace_raises_402_workspace_locked(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(402, WORKSPACE_LOCKED_BODY)
    with pytest.raises(SdmError) as exc_info:
        client.publish_item("item1")
    err = exc_info.value
    assert err.status == 402
    assert err.body == WORKSPACE_LOCKED_BODY
    assert err.code == "WORKSPACE_LOCKED"
    assert err.is_workspace_locked
    assert not err.is_entitlement_exceeded
    assert err.body["lockReason"] == "trial_expired"
    assert err.body["billingUrl"] == "/studio/billing"


def test_approve_without_scope_raises_insufficient_scope(client: Sdm, scripted: ScriptedTransport) -> None:
    body = {"error": 'this API key lacks the "approve" scope', "code": "insufficient_scope", "requiredScope": "approve"}
    scripted.queue(403, body)
    with pytest.raises(SdmError) as exc_info:
        client.approve_item("item1", expected_content_hash="h")
    err = exc_info.value
    assert err.status == 403
    assert err.is_insufficient_scope
    assert err.required_scope == "approve"
    assert not err.is_workspace_locked


def test_insufficient_scope_flags_are_false_for_other_errors() -> None:
    assert not SdmError(403, {"error": "only an OWNER or ADMIN can approve content"}, "x").is_insufficient_scope
    assert SdmError(403, None, "x").required_scope is None
    assert not SdmError(401, {"code": "insufficient_scope"}, "x").is_insufficient_scope


def test_workspace_locked_flags_are_false_for_other_errors() -> None:
    assert not SdmError(409, {"code": "WORKSPACE_LOCKED"}, "x").is_workspace_locked
    assert not SdmError(402, None, "x").is_workspace_locked
    assert SdmError(402, None, "x").code is None
    assert SdmError(402, ["not", "a", "dict"], "x").code is None


def test_rename_workspace_patches_workspace_by_id(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"id": "w1", "name": "New name", "role": "ADMIN"})
    res = client.rename_workspace("w1", "New name")
    assert scripted.calls[0].method == "PATCH"
    assert scripted.calls[0].url.path == "/api/v1/workspaces/w1"
    assert scripted.calls[0].json == {"name": "New name"}
    assert res["name"] == "New name"


# ---------------------------------------------------------------------------
# Publish / schedule
# ---------------------------------------------------------------------------


def test_publish_item_posts_with_no_body_by_default(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        200,
        {
            "id": "i1",
            "projectId": "p1",
            "platform": "x",
            "kind": "thread",
            "status": "publishing",
            "scheduledAt": None,
            "publishedAt": None,
            "externalUrl": None,
        },
    )
    client.publish_item("i1")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/items/i1/publish"
    assert scripted.calls[0].json == {}


def test_publish_item_with_scheduled_at_and_connection_id(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        200,
        {
            "id": "i1",
            "projectId": "p1",
            "platform": "x",
            "kind": "thread",
            "status": "scheduled",
            "scheduledAt": 123,
            "publishedAt": None,
            "externalUrl": None,
        },
    )
    client.publish_item("i1", connection_id="c1", scheduled_at=123)
    assert scripted.calls[0].json == {"connectionId": "c1", "scheduledAt": 123}


def test_list_slots_gets_with_count(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"slots": []})
    client.list_slots(count=3)
    assert scripted.calls[0].url.path == "/api/v1/slots"
    assert scripted.calls[0].url.params["count"] == "3"


# ---------------------------------------------------------------------------
# Approvals — the review workflow (ASOS-23.2)
# ---------------------------------------------------------------------------

_ITEM_SUMMARY = {
    "id": "i1",
    "projectId": "p1",
    "platform": "x",
    "kind": "thread",
    "status": "draft",
    "scheduledAt": None,
    "publishedAt": None,
    "externalUrl": None,
}


def test_submit_item_posts_with_no_body(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {**_ITEM_SUMMARY, "status": "pending_approval"})
    res = client.submit_item("i1")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/items/i1/submit"
    assert res["status"] == "pending_approval"


def test_approve_item_always_posts_expected_content_hash(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, _ITEM_SUMMARY)
    client.approve_item("i1", expected_content_hash="abc123")
    assert scripted.calls[0].url.path == "/api/v1/items/i1/approve"
    assert scripted.calls[0].json == {"expectedContentHash": "abc123"}


def test_approve_item_requires_expected_content_hash(client: Sdm, scripted: ScriptedTransport) -> None:
    with pytest.raises(TypeError):
        client.approve_item("i1")  # type: ignore[call-arg]
    assert scripted.calls == []


def test_approve_item_forwards_expected_content_hash_and_comment(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, _ITEM_SUMMARY)
    client.approve_item("i1", expected_content_hash="abc123", comment="looks good")
    assert scripted.calls[0].json == {"expectedContentHash": "abc123", "comment": "looks good"}


def test_reject_item_posts_the_required_comment(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, _ITEM_SUMMARY)
    client.reject_item("i1", "needs a stronger hook")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/items/i1/reject"
    assert scripted.calls[0].json == {"comment": "needs a stronger hook"}


def test_reject_item_forwards_expected_content_hash_when_given(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, _ITEM_SUMMARY)
    client.reject_item("i1", "needs a stronger hook", expected_content_hash="fp_abc")
    assert scripted.calls[0].json == {"comment": "needs a stronger hook", "expectedContentHash": "fp_abc"}


def test_reject_item_surfaces_409_on_stale_expected_content_hash(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(409, {"error": "the item's content has changed since you reviewed it"})
    with pytest.raises(SdmError) as exc_info:
        client.reject_item("i1", "x", expected_content_hash="stale")
    assert exc_info.value.status == 409


_PENDING_ITEM_1 = {
    "id": "i1",
    "projectId": "p1",
    "platform": "x",
    "kind": "post",
    "content": '{"text":"hi"}',
    "contentFingerprint": "abc123",
    "submittedBy": "u1",
    "submittedAt": 123,
}


def test_list_pending_approvals_gets_the_queue_and_surfaces_content_fingerprint_no_args_unchanged(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    scripted.queue(200, {"items": [_PENDING_ITEM_1], "nextCursor": None, "total": 1})
    res = client.list_pending_approvals()
    assert scripted.calls[0].method == "GET"
    assert scripted.calls[0].url.path == "/api/v1/items/pending"
    # No-argument call sends no query params at all — matches pre-ASOS-74 behavior.
    assert dict(scripted.calls[0].url.params) == {}
    assert len(res["items"]) == 1
    assert res["nextCursor"] is None
    assert res["total"] == 1
    # The fingerprint round-trips into approve_item()'s expected_content_hash — see
    # test_approve_item_forwards_expected_content_hash_and_comment above.
    assert res["items"][0]["contentFingerprint"] == "abc123"


def test_list_pending_approvals_sends_limit_cursor_id_as_query_params(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"items": [], "nextCursor": "cur_2", "total": 5})
    res = client.list_pending_approvals(limit=50, cursor="cur_1")
    assert scripted.calls[0].url.params.get("limit") == "50"
    assert scripted.calls[0].url.params.get("cursor") == "cur_1"
    assert "id" not in scripted.calls[0].url.params
    assert res["nextCursor"] == "cur_2"
    assert res["total"] == 5

    scripted.queue(200, {"items": [], "nextCursor": None, "total": 5})
    client.list_pending_approvals(id="item_9")
    assert scripted.calls[1].url.params.get("id") == "item_9"
    assert "limit" not in scripted.calls[1].url.params
    assert "cursor" not in scripted.calls[1].url.params


def test_iter_pending_approvals_follows_next_cursor_across_a_3_page_fake_to_the_end(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    scripted.queue(
        200,
        {
            "items": [{**_PENDING_ITEM_1, "id": "i1", "contentFingerprint": "f1"}],
            "nextCursor": "cur_2",
            "total": 3,
        },
    )
    scripted.queue(
        200,
        {
            "items": [{**_PENDING_ITEM_1, "id": "i2", "contentFingerprint": "f2"}],
            "nextCursor": "cur_3",
            "total": 3,
        },
    )
    scripted.queue(
        200,
        {
            "items": [{**_PENDING_ITEM_1, "id": "i3", "contentFingerprint": "f3"}],
            "nextCursor": None,
            "total": 3,
        },
    )
    seen = [item["id"] for item in client.iter_pending_approvals(limit=1)]
    assert seen == ["i1", "i2", "i3"]
    assert len(scripted.calls) == 3
    assert scripted.calls[0].url.params.get("limit") == "1"
    assert "cursor" not in scripted.calls[0].url.params
    assert scripted.calls[1].url.params.get("cursor") == "cur_2"
    assert scripted.calls[2].url.params.get("cursor") == "cur_3"


# Review round 3 (minor items list): iter_pending_approvals had no guard
# against a server that returns a `nextCursor` which never advances — same
# class of bug already fixed for the TS SDK's `iteratePendingApprovals`
# (packages/sdk/src/index.ts, round 2) and `sdm pending --all`
# (packages/cli/src/commands/pending.js, round 1). Without a guard, this
# generator would loop forever. The scripted transport here can't simulate a
# literal infinite server response (it's a finite, popped queue), so this
# queues several identical repeating pages: the guarded generator must raise
# on the *second* call (as soon as the repeat is detected), well before the
# queue — and any real hang — would come into play. Mutation-checked:
# removing the `seen_cursors` guard makes this test fail (the repeat is
# silently accepted, then a `KeyError` comes from the unscripted `200 {}`
# default response once the queue drains, instead of the expected
# `RuntimeError` with "refusing to loop forever" — confirmed, then restored).
def test_iter_pending_approvals_refuses_instead_of_looping_forever_on_a_repeated_cursor(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    looping_page = {
        "items": [{**_PENDING_ITEM_1, "id": "i1", "contentFingerprint": "f1"}],
        "nextCursor": "cur_loop",
        "total": 99,
    }
    for _ in range(5):
        scripted.queue(200, looping_page)

    with pytest.raises(RuntimeError, match="refusing to loop forever"):
        list(client.iter_pending_approvals())

    assert len(scripted.calls) == 2


def test_get_approval_history_gets_the_trail(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        200, {"history": [{"id": "h1", "actorId": "u1", "action": "submit", "comment": None, "createdAt": 123}]}
    )
    res = client.get_approval_history("i1")
    assert scripted.calls[0].url.path == "/api/v1/items/i1/approval-history"
    assert res["history"][0]["action"] == "submit"


def test_approve_item_raises_sdm_error_with_status_on_forbidden(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(403, {"error": "only an OWNER or ADMIN can approve content"})
    with pytest.raises(SdmError) as exc_info:
        client.approve_item("i1", expected_content_hash="h")
    assert exc_info.value.status == 403


# ---------------------------------------------------------------------------
# Item lifecycle — delete / duplicate (ASOS-168)
# ---------------------------------------------------------------------------


def test_delete_item_sends_delete_with_no_body(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"deleted": True, "id": "i1", "projectId": "p1", "cancelledJobs": 1})
    res = client.delete_item("i1")
    assert scripted.calls[0].method == "DELETE"
    assert scripted.calls[0].url.path == "/api/v1/items/i1"
    assert scripted.calls[0].json is None
    assert res == {"deleted": True, "id": "i1", "projectId": "p1", "cancelledJobs": 1}


@pytest.mark.parametrize("code", ["item_published", "item_publishing", "item_has_receipts"])
def test_delete_item_surfaces_409_refusal_code(client: Sdm, scripted: ScriptedTransport, code: str) -> None:
    scripted.queue(409, {"error": "refused", "code": code})
    with pytest.raises(SdmError) as exc_info:
        client.delete_item("i1")
    assert exc_info.value.status == 409
    assert exc_info.value.body["code"] == code


def test_delete_item_surfaces_403_not_author(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(403, {"error": "not yours", "code": "not_author"})
    with pytest.raises(SdmError) as exc_info:
        client.delete_item("i1")
    assert exc_info.value.status == 403
    assert exc_info.value.body["code"] == "not_author"


def test_duplicate_item_posts_and_returns_the_new_draft(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(201, {**_ITEM_SUMMARY, "id": "i2", "status": "draft", "sourceItemId": "i1"})
    res = client.duplicate_item("i1")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/items/i1/duplicate"
    assert scripted.calls[0].json is None
    assert res["id"] == "i2"
    assert res["status"] == "draft"
    assert res["sourceItemId"] == "i1"


def test_submit_item_raises_sdm_error_with_status_on_conflict(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(409, {"error": "a scheduled item can't be submitted for review — only a draft can"})
    with pytest.raises(SdmError) as exc_info:
        client.submit_item("i1")
    assert exc_info.value.status == 409


# ---------------------------------------------------------------------------
# Quality / performance
# ---------------------------------------------------------------------------


def test_score_item_posts_to_score(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"jobId": "j1"})
    client.score_item("i1")
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].url.path == "/api/v1/items/i1/score"


def test_get_item_score_gets_score(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"score": None})
    res = client.get_item_score("i1")
    assert scripted.calls[0].url.path == "/api/v1/items/i1/score"
    assert res["score"] is None


def test_get_item_metrics(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"support": {}, "latest": None, "history": []})
    client.get_item_metrics("i1")
    assert scripted.calls[0].url.path == "/api/v1/items/i1/metrics"


def test_get_insights(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"performance": {}, "goals": [], "memories": [], "generatedAt": "2026-01-01T00:00:00Z"})
    client.get_insights()
    assert scripted.calls[0].url.path == "/api/v1/insights"


def test_list_goals(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"goals": []})
    client.list_goals()
    assert scripted.calls[0].url.path == "/api/v1/goals"


def test_create_goal(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        201,
        {
            "id": 1,
            "name": "10k views",
            "metric": "views",
            "platform": "x",
            "targetValue": 10000,
            "period": "week",
            "active": 1,
            "createdAt": None,
            "progress": None,
        },
    )
    client.create_goal("10k views", "views", 10000, "week", platform="x")
    assert scripted.calls[0].json == {
        "name": "10k views",
        "metric": "views",
        "targetValue": 10000,
        "period": "week",
        "platform": "x",
    }


# ---------------------------------------------------------------------------
# Search / connections / voices
# ---------------------------------------------------------------------------


def test_search_gets_with_query_params(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"results": []})
    client.search("async programming", result_type="items", limit=5)
    assert scripted.calls[0].url.path == "/api/v1/search"
    assert scripted.calls[0].url.params["q"] == "async programming"
    assert scripted.calls[0].url.params["type"] == "items"
    assert scripted.calls[0].url.params["limit"] == "5"


def test_get_capabilities(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"version": 3, "features": {"api_access": {"enabled": False, "reason": "plan"}}})
    caps = client.get_capabilities()
    assert scripted.calls[0].method == "GET"
    assert scripted.calls[0].url.path == "/api/v1/capabilities"
    assert caps["features"]["api_access"] == {"enabled": False, "reason": "plan"}


def test_get_capabilities_filters(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"version": 1, "features": {}, "catalog": [{"id": "approvals"}], "waysOfWorking": []})
    caps = client.get_capabilities(category="review", surface="mcp")
    assert scripted.calls[0].url.params["category"] == "review"
    assert scripted.calls[0].url.params["surface"] == "mcp"
    assert caps["catalog"][0]["id"] == "approvals"


def test_list_news_and_mark_seen(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"entries": [], "unseenCount": 0, "lastSeenId": None})
    client.list_news(unseen=True, limit=5)
    assert scripted.calls[0].method == "GET"
    assert scripted.calls[0].url.path == "/api/v1/news"
    assert scripted.calls[0].url.params["unseen"] == "true"
    assert scripted.calls[0].url.params["limit"] == "5"
    scripted.queue(200, {"lastSeenId": "2026-12-09-a", "unseenCount": 0})
    seen = client.mark_news_seen("2026-12-09-a")
    assert scripted.calls[1].method == "POST"
    assert scripted.calls[1].url.path == "/api/v1/news/seen"
    assert scripted.calls[1].json == {"id": "2026-12-09-a"}
    assert seen["lastSeenId"] == "2026-12-09-a"


def test_list_connections(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"connections": []})
    client.list_connections()
    assert scripted.calls[0].url.path == "/api/v1/connections"


def test_list_voices(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"voices": []})
    client.list_voices()
    assert scripted.calls[0].url.path == "/api/v1/voices"


def test_list_credit_history(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"source": "ledger", "entries": [], "nextCursor": None})
    page = client.list_credit_history(cursor="j42", limit=10)
    assert scripted.calls[0].url.path == "/api/v1/credits/history"
    assert scripted.calls[0].url.params["cursor"] == "j42"
    assert scripted.calls[0].url.params["limit"] == "10"
    assert page["nextCursor"] is None


def test_list_credit_history_without_billing_read_scope(client: Sdm, scripted: ScriptedTransport) -> None:
    body = {
        "error": 'this API key lacks the "billing:read" scope',
        "code": "insufficient_scope",
        "requiredScope": "billing:read",
    }
    scripted.queue(403, body)
    with pytest.raises(SdmError) as exc_info:
        client.list_credit_history()
    assert exc_info.value.is_insufficient_scope
    assert exc_info.value.required_scope == "billing:read"


# ---------------------------------------------------------------------------
# Webhooks
# ---------------------------------------------------------------------------


def test_list_webhooks(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"endpoints": []})
    client.list_webhooks()
    assert scripted.calls[0].url.path == "/api/v1/webhooks"


def test_create_webhook(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        201,
        {
            "id": "w1",
            "url": "https://example.com/hook",
            "events": ["pack.ready"],
            "enabled": True,
            "secret": "s3cr3t",
            "lastStatus": None,
            "lastDeliveryAt": None,
            "createdAt": 1,
        },
    )
    client.create_webhook("https://example.com/hook", ["pack.ready"])
    assert scripted.calls[0].method == "POST"
    assert scripted.calls[0].json == {"url": "https://example.com/hook", "events": ["pack.ready"]}


def test_delete_webhook(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"ok": True})
    res = client.delete_webhook("w1")
    assert scripted.calls[0].method == "DELETE"
    assert scripted.calls[0].url.path == "/api/v1/webhooks/w1"
    assert res == {"ok": True}


# ---------------------------------------------------------------------------
# Automation (RSS watch mode)
# ---------------------------------------------------------------------------


def test_list_rss_watches(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"watches": []})
    client.list_rss_watches()
    assert scripted.calls[0].url.path == "/api/v1/rss-watches"


def test_create_rss_watch(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(
        201,
        {
            "id": "rw1",
            "feedUrl": "https://example.com/feed.xml",
            "label": "Blog",
            "active": True,
            "autoCreate": "create",
            "lastItemGuid": None,
            "lastCheckedAt": None,
            "createdAt": 1,
        },
    )
    client.create_rss_watch("https://example.com/feed.xml", label="Blog", auto_create="create")
    assert scripted.calls[0].json == {
        "feedUrl": "https://example.com/feed.xml",
        "label": "Blog",
        "autoCreate": "create",
    }


def test_delete_rss_watch(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"ok": True})
    client.delete_rss_watch("rw1")
    assert scripted.calls[0].method == "DELETE"
    assert scripted.calls[0].url.path == "/api/v1/rss-watches/rw1"


# ---------------------------------------------------------------------------
# Assistant
# ---------------------------------------------------------------------------


def test_assistant_chat_sends_message_and_context(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"threadId": "t1", "message": {"content": "hi", "actions": []}})
    client.assistant_chat("hello", thread_id="t1", item_id="i1", project_id="p1")
    assert scripted.calls[0].url.path == "/api/v1/assistant/chat"
    assert scripted.calls[0].json == {
        "message": "hello",
        "threadId": "t1",
        "context": {"itemId": "i1", "projectId": "p1"},
    }


def test_assistant_chat_without_context_omits_it(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"threadId": "t1", "message": {"content": "hi", "actions": []}})
    client.assistant_chat("hello")
    assert scripted.calls[0].json == {"message": "hello"}


# ---------------------------------------------------------------------------
# Meta
# ---------------------------------------------------------------------------


def test_get_openapi_spec(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"openapi": "3.1.0"})
    client.get_openapi_spec()
    assert scripted.calls[0].url.path == "/api/v1/openapi.json"


# ---------------------------------------------------------------------------
# Context manager
# ---------------------------------------------------------------------------


def test_context_manager_closes_client(scripted: ScriptedTransport) -> None:
    with Sdm(api_key="k", base_url="https://api.example.com", transport=scripted.transport()) as dp:
        scripted.queue(200, {"packs": [], "total": 0})
        dp.list_packs()
    assert dp._client.is_closed
