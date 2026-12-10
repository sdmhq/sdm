"""Coverage of the v1 API.

``packages/connectors.json`` (ASOS-872) maps every v1 ``operationId`` to each connector's name for it; its ``python``
value is this package's :class:`~sdm.Sdm` method, or ``{"none": why}`` for a deliberate gap. ``app/tests/
connector-parity.test.ts`` checks that file against ``app/src/app/api/v1/openapi.ts`` on every CI run; here each named
method must exist. Skipped outside the monorepo (an sdist or a standalone checkout).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from sdm import Sdm

_ROOT = Path(__file__).resolve().parents[3]
_MAP = _ROOT / "packages" / "connectors.json"
_SPEC = _ROOT / "app" / "src" / "app" / "api" / "v1" / "openapi.ts"

pytestmark = pytest.mark.skipif(
    not _MAP.exists(), reason="packages/connectors.json not present (sdist/standalone checkout)"
)


def _operations() -> dict[str, dict[str, Any]]:
    return json.loads(_MAP.read_text())["operations"]  # type: ignore[no-any-return]


def test_has_a_client_method_for_every_operation_the_connector_map_names() -> None:
    dp = Sdm(api_key="sdm_live_test", base_url="https://api.example.com")
    missing = [
        f"{op} -> {c['python']}"
        for op, c in _operations().items()
        if isinstance(c["python"], str) and not callable(getattr(dp, c["python"], None))
    ]
    assert missing == []


def test_leaves_out_only_the_sse_pack_events_stream() -> None:
    assert [op for op, c in _operations().items() if not isinstance(c["python"], str)] == ["packEvents"]


@pytest.mark.skipif(not _SPEC.exists(), reason="app/ OpenAPI source not present")
def test_the_map_has_every_operation_id_in_the_live_openapi_source() -> None:
    spec_ids = set(re.findall(r"operationId:\s*[\"']([A-Za-z0-9_]+)[\"']", _SPEC.read_text()))
    assert spec_ids, "no operationIds parsed from openapi.ts"
    assert spec_ids == set(_operations())
