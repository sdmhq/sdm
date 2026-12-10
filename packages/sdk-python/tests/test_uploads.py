"""Uploads, the asset view and the credit balance (ASOS-872). HTTP is mocked via httpx.MockTransport — no network."""

from __future__ import annotations

import pytest

from sdm import Sdm, SdmError
from tests.conftest import ScriptedTransport


def test_each_upload_step_the_asset_and_the_balance_call_their_v1_route(
    client: Sdm, scripted: ScriptedTransport
) -> None:
    scripted.queue(201, {"uploadId": "up_1", "mode": "chunked", "chunkSize": 3, "totalChunks": 1})
    start = client.start_media_upload("shoe.png", 3, "image/png")
    client.sign_media_upload_parts("up_1", [1, 2])
    client.complete_media_upload("up_1", contains_person=False)
    client.abort_media_upload("up_1")
    client.get_media_asset("as_1")
    client.get_credit_balance()
    assert start["mode"] == "chunked"
    assert [f"{c.method} {c.url.path}" for c in scripted.calls] == [
        "POST /api/v1/media/uploads",
        "POST /api/v1/media/uploads/up_1/parts",
        "POST /api/v1/media/uploads/up_1/complete",
        "DELETE /api/v1/media/uploads/up_1",
        "GET /api/v1/media/assets/as_1",
        "GET /api/v1/credits/balance",
    ]
    assert scripted.calls[0].json == {"filename": "shoe.png", "size": 3, "mime": "image/png"}
    assert scripted.calls[1].json == {"partNumbers": [1, 2]}
    assert scripted.calls[2].json == {"declaration": {"rightsConfirmed": True, "containsPerson": False}}


def test_complete_never_sends_a_consent_field(client: Sdm, scripted: ScriptedTransport) -> None:
    client.complete_media_upload("up_1", parts=[{"n": 1, "etag": "e1"}])
    assert scripted.calls[0].json == {"declaration": {"rightsConfirmed": True}, "parts": [{"n": 1, "etag": "e1"}]}


def test_put_media_upload_chunk_sends_the_raw_bytes(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(200, {"received": 1, "totalChunks": 2})
    assert client.put_media_upload_chunk("up_1", 0, b"\x07\x08\x09") == {"received": 1, "totalChunks": 2}
    call = scripted.calls[0]
    assert (call.method, call.url.path, call.headers["content-type"], call.json) == (
        "PUT", "/api/v1/media/uploads/up_1/chunks/0", "application/octet-stream", b"\x07\x08\x09"
    )


def test_put_media_upload_chunk_raises_on_refusal(client: Sdm, scripted: ScriptedTransport) -> None:
    scripted.queue(410, {"error": "expired", "code": "UPLOAD_EXPIRED"})
    with pytest.raises(SdmError) as info:
        client.put_media_upload_chunk("up_1", 0, b"x")
    assert info.value.status == 410
