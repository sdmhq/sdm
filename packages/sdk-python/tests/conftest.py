"""Shared pytest fixtures: a fake httpx transport that never touches the network."""

from __future__ import annotations

import json as json_module
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any, Callable, Union

import httpx
import pytest

from sdm import Sdm


@dataclass
class RecordedRequest:
    method: str
    url: httpx.URL
    headers: httpx.Headers
    json: Any


@dataclass
class _Raw:
    chunks: list[Union[bytes, Exception]]
    content_type: str


class _ChunkStream(httpx.SyncByteStream):
    """A body that arrives in the given chunks; an ``Exception`` chunk is raised mid-stream."""

    def __init__(self, chunks: list[Union[bytes, Exception]]) -> None:
        self._chunks = chunks

    def __iter__(self) -> Iterator[bytes]:
        for chunk in self._chunks:
            if isinstance(chunk, Exception):
                raise chunk
            yield chunk


@dataclass
class ScriptedTransport:
    """Records every request and replays scripted (status, body) responses in order.

    Call ``queue(status, body)`` before each request you expect to make; if
    the queue is empty when a request arrives, it gets ``200 {}``.
    """

    calls: list[RecordedRequest] = field(default_factory=list)
    _responses: list[tuple[int, Any]] = field(default_factory=list)

    def queue(self, status: int, body: Any) -> None:
        self._responses.append((status, body))

    def queue_raw(self, status: int, chunks: list[Union[bytes, Exception]], content_type: str) -> None:
        """Queue a non-JSON answer whose body arrives in ``chunks`` (an SSE stream, a file's bytes)."""
        self._responses.append((status, _Raw(chunks, content_type)))

    def handler(self, request: httpx.Request) -> httpx.Response:
        body: Any = None
        if request.content:
            # JSON bodies are decoded; anything else (an upload chunk's bytes) is kept as it was sent.
            is_json = "json" in request.headers.get("content-type", "")
            body = json_module.loads(request.content) if is_json else request.content
        self.calls.append(RecordedRequest(method=request.method, url=request.url, headers=request.headers, json=body))
        status, resp_body = self._responses.pop(0) if self._responses else (200, {})
        if isinstance(resp_body, _Raw):
            return httpx.Response(
                status, stream=_ChunkStream(resp_body.chunks), headers={"content-type": resp_body.content_type}
            )
        return httpx.Response(status, json=resp_body, request=request)

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)


@pytest.fixture
def scripted() -> ScriptedTransport:
    return ScriptedTransport()


@pytest.fixture
def make_client(scripted: ScriptedTransport) -> Callable[..., Sdm]:
    def _make(
        api_key: str = "sdm_live_test",
        base_url: str = "https://api.example.com",
        **kwargs: Any,
    ) -> Sdm:
        return Sdm(api_key=api_key, base_url=base_url, transport=scripted.transport(), **kwargs)

    return _make


@pytest.fixture
def client(make_client: Callable[..., Sdm]) -> Sdm:
    return make_client()
