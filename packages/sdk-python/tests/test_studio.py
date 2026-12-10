"""AI Studio (beta, RFC-0016) methods. HTTP is mocked via httpx.MockTransport — no network."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable

import httpx
import pytest

import sdm.client as client_module
from sdm import Sdm, SdmError, StudioIntakeAttachment, StudioIntakeQuote, StudioIntakeTurn, studio_setting_turn
from tests.conftest import ScriptedTransport

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
SSE = "text/event-stream"


def run(status: str, **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "id": "sr_1",
        "agent_id": "freeform_video",
        "tier": "animatic",
        "status": status,
        "stage": None,
        "progress": 0,
        "credits": {"held": 0, "spent": 0, "next_step": None},
        "error": None,
        "awaiting": None,
        "final": None,
        "outputs": None,
        "events": [],
        "inputs": {},
    }
    body.update(extra)
    return body


def paths(scripted: ScriptedTransport) -> list[str]:
    return [f"{c.method} {c.url.path}" for c in scripted.calls]


# ---------------------------------------------------------------------------
# Headers
# ---------------------------------------------------------------------------


def test_sends_x_sdm_client_on_every_request_old_methods_included(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"packs": [], "total": 0})
    client.list_packs()
    scripted.queue(200, {"groups": []})
    client.list_studio_agents()
    assert [c.headers["x-sdm-client"] for c in scripted.calls] == ["sdk-py", "sdk-py"]


def test_sends_x_workspace_id_only_when_set(make_client: Callable[..., Sdm], scripted: ScriptedTransport) -> None:
    make_client().get_studio_spend_limits()
    make_client(workspace_id="ws_9").get_studio_spend_limits()
    assert "x-workspace-id" not in scripted.calls[0].headers
    assert scripted.calls[1].headers["x-workspace-id"] == "ws_9"
    assert scripted.calls[1].url.path == "/api/v1/ai-studio/spend-limits"


# ---------------------------------------------------------------------------
# Discover and runs
# ---------------------------------------------------------------------------


def test_reads_agents_options_and_runs_at_their_v1_paths(client: Sdm, scripted: ScriptedTransport) -> None:
    client.list_studio_agents()
    client.get_studio_agent("freeform video/x")
    client.get_studio_options()
    client.list_studio_runs(limit=5, cursor="123:sr_1")
    client.get_studio_run("sr_1")
    assert [f"{c.method} {c.url.raw_path.decode().split('?')[0]}" for c in scripted.calls] == [
        "GET /api/v1/ai-studio/agents",
        "GET /api/v1/ai-studio/agents/freeform%20video%2Fx",
        "GET /api/v1/ai-studio/options",
        "GET /api/v1/ai-studio/runs",
        "GET /api/v1/ai-studio/runs/sr_1",
    ]
    assert scripted.calls[3].url.params["limit"] == "5"
    assert scripted.calls[3].url.params["cursor"] == "123:sr_1"


def test_refuses_a_dot_segment_run_id(client: Sdm) -> None:
    with pytest.raises(Exception, match="refusing"):
        client.get_studio_run("..")


def test_estimate_sends_the_snake_case_body(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"credits": 40, "hold_credits": 60, "spend_readiness": {}})
    est = client.estimate_studio_run("freeform_video", tier="animatic", inputs={"idea": "a cat"}, duration_s=15)
    assert paths(scripted) == ["POST /api/v1/ai-studio/agents/freeform_video/estimate"]
    assert scripted.calls[0].json == {"tier": "animatic", "inputs": {"idea": "a cat"}, "duration_s": 15}
    assert est["hold_credits"] == 60


def test_purchases_send_a_new_random_idempotency_key_per_call(client: Sdm, scripted: ScriptedTransport) -> None:
    client.create_studio_run("freeform_video", tier="animatic", inputs={}, quoted_credits=40)
    client.create_studio_run("freeform_video", tier="animatic", inputs={}, quoted_credits=40)
    client.create_studio_dubs("sr_1", languages=["mr-IN"], quoted_credits=12)
    client.create_studio_generation({"modelId": "img-1", "prompt": "a cat", "quotedCredits": 3})
    keys = [c.headers["idempotency-key"] for c in scripted.calls]
    assert all(UUID.match(k) for k in keys)
    assert len(set(keys)) == 4
    assert paths(scripted) == [
        "POST /api/v1/ai-studio/runs",
        "POST /api/v1/ai-studio/runs",
        "POST /api/v1/ai-studio/runs/sr_1/dubs",
        "POST /api/v1/ai-studio/generations",
    ]
    assert scripted.calls[0].json == {
        "agent_id": "freeform_video",
        "tier": "animatic",
        "inputs": {},
        "quoted_credits": 40,
    }
    assert scripted.calls[2].json == {"languages": ["mr-IN"], "quoted_credits": 12}
    assert scripted.calls[3].json == {"modelId": "img-1", "prompt": "a cat", "quotedCredits": 3}


def test_purchases_use_the_callers_idempotency_key(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, run("queued", idempotent_replay=True))
    r = client.create_studio_run("a", tier="animatic", inputs={}, quoted_credits=1, idempotency_key="k-1")
    client.create_studio_dubs("sr_1", languages=["fr"], quoted_credits=2, idempotency_key="k-2")
    client.create_studio_generation({"modelId": "m", "quotedCredits": 3}, idempotency_key="k-3")
    assert [c.headers["idempotency-key"] for c in scripted.calls] == ["k-1", "k-2", "k-3"]
    assert r.get("idempotent_replay") is True


def test_gate_sends_the_decision_and_no_idempotency_key(client: Sdm, scripted: ScriptedTransport) -> None:
    client.decide_studio_gate("sr_1", {"action": "approve", "tier": "standard", "quoted_credits": 30})
    assert paths(scripted) == ["POST /api/v1/ai-studio/runs/sr_1/gate"]
    assert scripted.calls[0].json == {"action": "approve", "tier": "standard", "quoted_credits": 30}
    assert "idempotency-key" not in scripted.calls[0].headers


def test_run_sub_paths(client: Sdm, scripted: ScriptedTransport) -> None:
    client.cancel_studio_run("sr_1")
    client.quote_studio_retry("sr_1")
    client.retry_studio_run("sr_1", quote_id="q1", quoted_credits=9)
    client.plan_studio_edit("sr_1", "make it shorter")
    client.quote_studio_edit("sr_1", {"action": "retime", "scene_id": "s1", "payload": {"seconds": 3}})
    client.edit_studio_run("sr_1", {"action": "retime", "scene_id": "s1", "payload": {"seconds": 3}}, quoted_credits=4)
    client.render_studio_run("sr_1", output_format={"width": 1080, "height": 1920, "aspect_ratio": "9:16"})
    client.list_studio_dubs("sr_1")
    client.get_studio_timeline("sr_1")
    client.create_studio_drafts("sr_1", text="New video", channels=["linkedin"])
    prefix = "/api/v1/ai-studio/runs/sr_1"
    assert [p.replace(prefix, "") for p in paths(scripted)] == [
        "POST /cancel",
        "POST /retry/quote",
        "POST /retry",
        "POST /edits/plan",
        "POST /edits/quote",
        "POST /edits",
        "POST /render",
        "GET /dubs",
        "GET /timeline",
        "POST /drafts",
    ]
    assert scripted.calls[2].json == {"quote_id": "q1", "quoted_credits": 9}
    assert scripted.calls[3].json == {"text": "make it shorter"}
    edit = {"action": "retime", "scene_id": "s1", "payload": {"seconds": 3}}
    assert scripted.calls[5].json == {**edit, "quoted_credits": 4}
    assert scripted.calls[6].json == {"format": {"width": 1080, "height": 1920, "aspect_ratio": "9:16"}}
    assert scripted.calls[9].json == {"text": "New video", "channels": ["linkedin"]}


def test_generations_list_quote_and_get(client: Sdm, scripted: ScriptedTransport) -> None:
    client.list_studio_generations(limit=10)
    scripted.queue(200, {"credits": 8})
    q = client.quote_studio_generation({"modelId": "m", "prompt": "p"}, count=2)
    client.get_studio_generation("g_1")
    assert paths(scripted) == [
        "GET /api/v1/ai-studio/generations",
        "POST /api/v1/ai-studio/generations/quote",
        "GET /api/v1/ai-studio/generations/g_1",
    ]
    assert scripted.calls[0].url.params["limit"] == "10"
    assert scripted.calls[1].json == {"modelId": "m", "prompt": "p", "count": 2}
    assert q["credits"] == 8


# ---------------------------------------------------------------------------
# Guided intake (RFC-0016 Amendment 1)
# ---------------------------------------------------------------------------


def test_intake_status_plan_and_get_hit_their_v1_paths(client: Sdm, scripted: ScriptedTransport) -> None:
    quote = {"mode": "shadow", "estimatedCredits": 0}
    scripted.queue(200, {"enabled": True, "free_readiness": True, "available": True, "quote": quote})
    status = client.get_studio_intake_status()
    turns: list[StudioIntakeTurn] = [
        {"role": "assistant", "text": "What tone?", "answer_key": "tone"},
        {"role": "person", "text": "Playful", "answer_key": "tone", "value": "playful"},
    ]
    plan = {"id": "si_1", "agent_id": "freeform_video", "brief": {"inputs": {"idea": "x"}}, "charged_credits": 0}
    scripted.queue(200, plan)
    answer = client.create_studio_intake(
        idea="a cat on a skateboard", quote=status["quote"], platforms=["instagram"], duration_s=20, turns=turns
    )
    assert "brief" in answer and answer["id"] == "si_1"
    client.get_studio_intake("si_1")
    assert paths(scripted) == [
        "GET /api/v1/ai-studio/intake",
        "POST /api/v1/ai-studio/intake",
        "GET /api/v1/ai-studio/intake/si_1",
    ]
    assert scripted.calls[1].json == {
        "idea": "a cat on a skateboard",
        "quote": {"mode": "shadow", "estimatedCredits": 0},
        "platforms": ["instagram"],
        "duration_s": 20,
        "turns": turns,
    }
    assert all("idempotency-key" not in c.headers for c in scripted.calls), "planning is not a purchase"
    with pytest.raises(Exception, match="refusing"):
        client.get_studio_intake("..")


def test_create_intake_sends_an_empty_turns_list_so_the_planner_leads(client: Sdm, scripted: ScriptedTransport) -> None:
    client.create_studio_intake(idea="a cat on a skateboard", quote={"mode": "off", "estimatedCredits": 0}, turns=[])
    client.create_studio_intake(idea="a cat on a skateboard", quote={"mode": "off", "estimatedCredits": 0})
    assert scripted.calls[0].json["turns"] == []
    assert "turns" not in scripted.calls[1].json


def test_lists_saved_presenters_and_brand_profiles_at_their_v1_paths(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"avatars": [{"id": "a1", "name": "Priya", "usable": True}]})
    assert client.list_studio_avatars()["avatars"][0]["id"] == "a1"
    scripted.queue(200, {"brands": [{"id": "kit", "name": "Kesar", "source": "kit"}]})
    assert client.list_studio_brands()["brands"][0]["source"] == "kit"
    assert paths(scripted) == ["GET /api/v1/ai-studio/avatars", "GET /api/v1/ai-studio/brands"]


def test_create_intake_sends_files_presenter_site_blueprint_and_setting_turns(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    quote: StudioIntakeQuote = {"mode": "off", "estimatedCredits": 0}
    attachments: list[StudioIntakeAttachment] = [
        {"kind": "image", "asset_id": "asset_mike", "name": "Mike"},
        {"kind": "url", "url": "https://kesar.example/"},
    ]
    turns = [
        studio_setting_turn("video_model", "fal/fal-ai/kling-video/o3/pro/image-to-video"),
        studio_setting_turn("scene_count", 8),
    ]
    ask = {"key": "photo:abc", "text": "Who?", "photo": {"asset_id": "asset_mike"}}
    scripted.queue(200, {"ask": ask, "charged_credits": 0})
    answer = client.create_studio_intake(
        idea="Mike meets the Smilers", quote=quote, attachments=attachments, avatar_id="avatar_1",
        site_url="https://kesar.example/", turns=turns,
    )
    assert answer.get("ask") == ask
    assert scripted.calls[0].json == {
        "idea": "Mike meets the Smilers", "quote": quote, "attachments": attachments, "avatar_id": "avatar_1",
        "site_url": "https://kesar.example/",
        "turns": [
            {
                "role": "person",
                "answer_key": "setting:video_model",
                "text": "fal/fal-ai/kling-video/o3/pro/image-to-video",
            },
            {"role": "person", "answer_key": "setting:scene_count", "text": "8"},
        ],
    }
    # a saved blueprint needs no idea; neither is refused before any request
    client.create_studio_intake(quote=quote, inputs={"source_blueprint_asset": "bp_1", "cast_ref": "cast_1"})
    blueprint = {"source_blueprint_asset": "bp_1", "cast_ref": "cast_1"}
    assert scripted.calls[1].json == {"quote": quote, "inputs": blueprint}
    with pytest.raises(ValueError, match="needs idea"):
        client.create_studio_intake(quote=quote)
    assert len(scripted.calls) == 2


def test_intake_id_replaces_inputs_on_the_estimate_and_the_run(client: Sdm, scripted: ScriptedTransport) -> None:
    client.estimate_studio_run("freeform_video", tier="animatic", intake_id="si_1")
    client.create_studio_run("freeform_video", tier="animatic", quoted_credits=60, intake_id="si_1")
    assert scripted.calls[0].json == {"tier": "animatic", "intake_id": "si_1"}
    assert scripted.calls[1].json == {
        "agent_id": "freeform_video",
        "tier": "animatic",
        "quoted_credits": 60,
        "intake_id": "si_1",
    }


def test_readiness_required_is_an_sdm_error_with_the_code(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(422, {"error": "Check the brief again before a price or a run.", "code": "READINESS_REQUIRED"})
    with pytest.raises(SdmError) as info:
        client.estimate_studio_run("freeform_video", tier="animatic", inputs={})
    assert info.value.status == 422
    assert info.value.body["code"] == "READINESS_REQUIRED"


# ---------------------------------------------------------------------------
# Price and cap errors
# ---------------------------------------------------------------------------


def test_price_changed_carries_the_new_price(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(409, {"error": "the price for this brief changed", "code": "PRICE_CHANGED", "price_credits": 55})
    with pytest.raises(SdmError) as info:
        client.create_studio_run("a", tier="animatic", inputs={}, quoted_credits=40)
    assert info.value.is_price_changed
    assert info.value.price_credits == 55
    assert not info.value.is_price_required


def test_price_required_and_key_cap_are_recognised_by_status_and_code() -> None:
    assert SdmError(400, {"error": "x", "code": "PRICE_REQUIRED"}, "x").is_price_required
    assert not SdmError(409, {"error": "x", "code": "PRICE_REQUIRED"}, "x").is_price_required
    assert not SdmError(409, {"error": "x", "code": "RETRY_QUOTE_CHANGED"}, "x").is_price_changed
    assert SdmError(409, {"error": "x", "code": "RETRY_QUOTE_CHANGED"}, "x").price_credits is None
    cap = SdmError(402, {"error": "x", "code": "API_KEY_DAILY_CREDIT_CAP", "cap_credits": 100, "used_credits": 90}, "x")
    assert cap.is_api_key_daily_credit_cap
    assert not cap.is_workspace_locked
    assert not SdmError(402, {"error": "x", "code": "AI_STUDIO_DAILY_CREDIT_CAP"}, "x").is_api_key_daily_credit_cap


# ---------------------------------------------------------------------------
# ASOS-978: the AI safety screen's refusals
# ---------------------------------------------------------------------------


def test_safety_blocked_carries_the_servers_message_and_categories(client: Sdm, scripted: ScriptedTransport) -> None:
    message = "Blocked by our safety check: violent crimes or threats of violence. See our Acceptable Use Policy."
    scripted.queue(
        422,
        {
            "error": message,
            "code": "SAFETY_BLOCKED",
            "categories": ["violent_crimes"],
            "acceptable_use_url": "https://socialdigitalmarketer.com/legal/acceptable-use",
        },
    )
    with pytest.raises(SdmError) as info:
        client.create_studio_run("a", tier="animatic", inputs={}, quoted_credits=40)
    assert info.value.is_safety_blocked
    assert info.value.safety_message == message
    assert info.value.safety_categories == ["violent_crimes"]
    assert not info.value.is_safety_paused
    assert not info.value.is_safety_unavailable


def test_safety_paused_and_unavailable_are_recognised_by_status_and_code() -> None:
    paused = SdmError(403, {"error": "paused", "code": "SAFETY_PAUSED"}, "x")
    assert paused.is_safety_paused
    assert paused.safety_message == "paused"
    assert paused.safety_categories == []
    down = SdmError(503, {"error": "Safety check unavailable, please try again shortly", "code": "SAFETY_UNAVAILABLE"}, "x")
    assert down.is_safety_unavailable
    assert down.safety_message == "Safety check unavailable, please try again shortly"
    assert not SdmError(400, {"error": "x", "code": "SAFETY_BLOCKED"}, "x").is_safety_blocked
    assert not SdmError(403, {"error": "x", "code": "insufficient_scope"}, "x").is_safety_paused
    assert SdmError(403, {"error": "x", "code": "insufficient_scope"}, "x").safety_message is None


# ---------------------------------------------------------------------------
# Run events (SSE)
# ---------------------------------------------------------------------------


def test_events_parse_split_chunks_skip_pings_and_unknown_events(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue_raw(
        200,
        [
            b": ping\n\n",
            b'event: progress\ndata: {"seq":4,',
            b'"type":"step"}\n\nevent: future_thing\ndata: {}\n\n',
            b'event: state\r\ndata: {"status":"running","stage":"keyframes","progress":40}\r\n\r\n',
            b'event: gate\ndata: {"awaiting":{"gate":"keyframes","decisions":[]}}\n\n',
            b'event: done\ndata: {"status":"completed"}\n\n',
        ],
        SSE,
    )
    seen = list(client.studio_run_events("sr_1", after_seq=3))
    assert paths(scripted) == ["GET /api/v1/ai-studio/runs/sr_1/events"]
    assert scripted.calls[0].url.params["after_seq"] == "3"
    assert scripted.calls[0].headers["accept"] == SSE
    assert seen == [
        {"event": "progress", "data": {"seq": 4, "type": "step"}},
        {"event": "state", "data": {"status": "running", "stage": "keyframes", "progress": 40}},
        {"event": "gate", "data": {"awaiting": {"gate": "keyframes", "decisions": []}}},
        {"event": "done", "data": {"status": "completed"}},
    ]


def test_events_keep_a_line_whose_crlf_is_split_across_chunks(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue_raw(200, [b"event: gate\r", b'\ndata: {"awaiting":{"gate":"script"}}\r', b"\n\r", b"\n"], SSE)
    assert list(client.studio_run_events("sr_1")) == [{"event": "gate", "data": {"awaiting": {"gate": "script"}}}]


def test_events_join_multi_line_data_and_raise_on_refusal(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue_raw(200, [b'event: progress\ndata: {"seq":1,\ndata: "type":"x"}\n\n'], SSE)
    assert list(client.studio_run_events("sr_1")) == [{"event": "progress", "data": {"seq": 1, "type": "x"}}]
    scripted.queue(404, {"error": "not found", "code": "RUN_NOT_FOUND"})
    with pytest.raises(SdmError) as info:
        list(client.studio_run_events("sr_x"))
    assert info.value.status == 404
    assert info.value.code == "RUN_NOT_FOUND"


def test_events_raise_403_access_revoked_when_the_stream_says_the_access_is_gone(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    scripted.queue_raw(
        200,
        [
            b'event: progress\ndata: {"seq":1}\n\n',
            b'event: error\ndata: {"error":"withdrawn","code":"ACCESS_REVOKED"}\n\n',
        ],
        SSE,
    )
    seen = []
    with pytest.raises(SdmError) as info:
        for ev in client.studio_run_events("sr_1"):
            seen.append(ev)
    assert seen == [{"event": "progress", "data": {"seq": 1}}]
    assert info.value.status == 403
    assert info.value.code == "ACCESS_REVOKED"


def test_wait_returns_at_once_when_the_run_already_waits_at_a_gate(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, run("awaiting_approval", awaiting={"gate": "keyframes", "decisions": []}))
    r = client.wait_for_studio_run("sr_1", until="gate")
    assert r["status"] == "awaiting_approval"
    assert len(scripted.calls) == 1


def test_wait_reconnects_after_the_last_seq_and_returns_the_finished_run(
    client: Sdm, scripted: ScriptedTransport, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(client_module, "_RECONNECT_DELAY_S", 0.0)
    scripted.queue(200, run("running", events=[{"seq": 5, "type": "start"}]))
    scripted.queue_raw(200, [b'event: progress\ndata: {"seq":7,"type":"step"}\n\n'], SSE)  # the 15-minute close
    scripted.queue(200, run("running", events=[{"seq": 5, "type": "start"}]))
    scripted.queue_raw(200, [b'event: done\ndata: {"status":"completed"}\n\n'], SSE)
    scripted.queue(200, run("completed"))
    r = client.wait_for_studio_run("sr_1", until="done", timeout=10)
    assert r["status"] == "completed"
    prefix = "/api/v1/ai-studio/runs/sr_1"
    assert [f"{c.url.path.replace(prefix, '')}?{c.url.query.decode()}" for c in scripted.calls] == [
        "?",
        "/events?after_seq=5",
        "?",
        "/events?after_seq=7",
        "?",
    ]


def test_wait_for_a_gate_also_ends_when_the_run_finishes(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, run("running"))
    scripted.queue_raw(200, [b'event: done\ndata: {"status":"failed"}\n\n'], SSE)
    scripted.queue(200, run("failed"))
    assert client.wait_for_studio_run("sr_1", until="gate")["status"] == "failed"


def test_wait_until_done_also_returns_at_a_gate(client: Sdm, scripted: ScriptedTransport) -> None:
    # a run cannot finish before its gate is decided, so a wait for "done" must not sit there until the timeout
    scripted.queue(200, run("awaiting_approval", awaiting={"gate": "script", "decisions": []}))
    assert client.wait_for_studio_run("sr_1", timeout=1)["status"] == "awaiting_approval"
    scripted.queue(200, run("running"))
    scripted.queue_raw(200, [b'event: gate\ndata: {"awaiting":{"gate":"keyframes"}}\n\n'], SSE)
    scripted.queue(200, run("awaiting_approval", awaiting={"gate": "keyframes", "decisions": []}))
    assert client.wait_for_studio_run("sr_1", until="done", timeout=1)["status"] == "awaiting_approval"
    assert len(scripted.calls) == 4


def test_wait_raises_timeout_error_after_the_deadline(
    client: Sdm, scripted: ScriptedTransport, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(client_module, "_RECONNECT_DELAY_S", 0.0)
    scripted.queue(200, run("running"))
    scripted.queue_raw(200, [b": ping\n\n"], SSE)
    with pytest.raises(TimeoutError, match="did not reach 'done' within 0 s"):
        client.wait_for_studio_run("sr_1", timeout=0)


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------


def test_get_media_asset_content_returns_the_bytes(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue_raw(200, [b"\x01\x02", b"\x03"], "video/mp4")
    assert client.get_media_asset_content("as_1") == b"\x01\x02\x03"
    assert paths(scripted) == ["GET /api/v1/media/assets/as_1/content"]


def test_get_media_asset_content_raises_on_refusal(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(409, {"error": "asset is still processing"})
    with pytest.raises(SdmError) as info:
        client.get_media_asset_content("as_1")
    assert info.value.status == 409


def test_download_asset_streams_to_the_file(client: Sdm, scripted: ScriptedTransport, tmp_path: Path) -> None:
    scripted.queue_raw(200, [b"abc", b"def"], "video/mp4")
    target = tmp_path / "final.mp4"
    out = client.download_asset("as_1", target)
    assert out == {"path": str(target), "bytes": 6, "content_type": "video/mp4"}
    assert target.read_bytes() == b"abcdef"


def test_download_asset_leaves_no_file_when_it_fails(client: Sdm, scripted: ScriptedTransport, tmp_path: Path) -> None:
    scripted.queue_raw(200, [b"partial", httpx.ReadError("connection reset")], "video/mp4")
    broken = tmp_path / "broken.mp4"
    with pytest.raises(httpx.ReadError):
        client.download_asset("as_2", broken)
    assert not broken.exists()

    scripted.queue(404, {"error": "asset not found"})
    missing = tmp_path / "missing.mp4"
    with pytest.raises(SdmError):
        client.download_asset("as_3", missing)
    assert not missing.exists()
