"""Exceptions raised by the Social Digital Marketer client."""

from __future__ import annotations

from typing import Any, List, Optional


class SdmError(Exception):
    """Raised when the Social Digital Marketer API returns a non-2xx response.

    ``status`` is the HTTP status code and ``body`` is the parsed JSON error
    body (or ``None`` if the response body wasn't valid JSON). Neither this
    exception's message nor its ``repr()`` ever include the API key used to
    make the request.

    A 402 has one of two bodies, told apart by ``code``:

    - ``ENTITLEMENT_EXCEEDED``: a plan limit was hit (e.g. the ownedWorkspaces cap);
      ``{error, code, entitlement, upgradeUrl, used, limit}``.
    - ``WORKSPACE_LOCKED``: the workspace has no active plan, so it is read-only. Reads and
      exports still work; writes are refused until an OWNER/ADMIN chooses a plan.
      ``{error, code, lockReason, workspaceId, billingUrl}``. See :attr:`is_workspace_locked`.
    """

    def __init__(self, status: int, body: Any, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.body = body

    @property
    def code(self) -> Optional[str]:
        """The body's machine-readable ``code`` (e.g. ``"WORKSPACE_LOCKED"``), if any."""
        if isinstance(self.body, dict):
            code = self.body.get("code")
            return code if isinstance(code, str) else None
        return None

    @property
    def is_workspace_locked(self) -> bool:
        """True for a 402 ``WORKSPACE_LOCKED``: the workspace has no active plan and is read-only."""
        return self.status == 402 and self.code == "WORKSPACE_LOCKED"

    @property
    def is_entitlement_exceeded(self) -> bool:
        """True for a 402 ``ENTITLEMENT_EXCEEDED``: a plan limit was hit."""
        return self.status == 402 and self.code == "ENTITLEMENT_EXCEEDED"

    @property
    def is_insufficient_scope(self) -> bool:
        """True for a 403 ``insufficient_scope``: this API key lacks :attr:`required_scope`.

        For ``approve`` (approve/reject), a workspace OWNER grants it to one key in Studio, with an
        expiry of at most 90 days. ``billing:read`` (the credit history) is opt-in: create a key with
        it ticked in Studio. Nothing in the request can substitute for the scope.
        """
        return self.status == 403 and self.code == "insufficient_scope"

    @property
    def required_scope(self) -> Optional[str]:
        """The scope the key lacked (``read``, ``publish-status``, ``draft``, ``schedule``,
        ``settings``, ``billing:read``, ``studio`` or ``approve``), for an :attr:`is_insufficient_scope` error."""
        if self.is_insufficient_scope and isinstance(self.body, dict):
            scope = self.body.get("requiredScope")
            return scope if isinstance(scope, str) else None
        return None

    @property
    def is_price_changed(self) -> bool:
        """True for a 409 ``PRICE_CHANGED`` (AI Studio): the price is now higher than the quoted credits
        sent, and nothing was held. :attr:`price_credits` is the new price: show it and ask again."""
        return self.status == 409 and self.code == "PRICE_CHANGED"

    @property
    def price_credits(self) -> Optional[int]:
        """The current price in credits, for an :attr:`is_price_changed` error."""
        if self.is_price_changed and isinstance(self.body, dict):
            price = self.body.get("price_credits")
            return price if isinstance(price, int) else None
        return None

    @property
    def is_price_required(self) -> bool:
        """True for a 400 ``PRICE_REQUIRED`` (AI Studio): a purchase was sent without the price the
        person agreed to."""
        return self.status == 400 and self.code == "PRICE_REQUIRED"

    @property
    def is_api_key_daily_credit_cap(self) -> bool:
        """True for a 402 ``API_KEY_DAILY_CREDIT_CAP`` (AI Studio): the purchase would take this key past
        its daily credit cap (``cap_credits``, ``used_credits`` and, from newer servers, the refused hold
        ``requested_credits`` in :attr:`body`). Nothing was held."""
        return self.status == 402 and self.code == "API_KEY_DAILY_CREDIT_CAP"

    # ASOS-978: the AI safety screen. Every input that drives AI generation (a pack's text, a regenerate
    # instruction, a Studio brief or chat message, an uploaded image or video frame) is checked before
    # anything is generated or charged. ``body["error"]`` (:attr:`safety_message`) is the message to show
    # the person as it is; nothing was generated or charged.

    @property
    def is_safety_blocked(self) -> bool:
        """True for a 422 ``SAFETY_BLOCKED``: "Blocked by our safety check: <category in plain words>. See
        our Acceptable Use Policy." :attr:`safety_categories` names the blocked categories. Do not retry
        the same input."""
        return self.status == 422 and self.code == "SAFETY_BLOCKED"

    @property
    def is_safety_paused(self) -> bool:
        """True for a 403 ``SAFETY_PAUSED``: repeated blocks paused this account's AI generation until
        staff review it."""
        return self.status == 403 and self.code == "SAFETY_PAUSED"

    @property
    def is_safety_unavailable(self) -> bool:
        """True for a 503 ``SAFETY_UNAVAILABLE``: "Safety check unavailable, please try again shortly".
        Retry after a short wait."""
        return self.status == 503 and self.code == "SAFETY_UNAVAILABLE"

    @property
    def safety_message(self) -> Optional[str]:
        """The server's message for a safety refusal (any of the three above), else ``None``."""
        if (self.is_safety_blocked or self.is_safety_paused or self.is_safety_unavailable) and isinstance(self.body, dict):
            message = self.body.get("error")
            return message if isinstance(message, str) else None
        return None

    @property
    def safety_categories(self) -> List[str]:
        """The blocked categories hit, most severe first (e.g. ``"violent_crimes"``), for an
        :attr:`is_safety_blocked` error; empty otherwise."""
        if self.is_safety_blocked and isinstance(self.body, dict):
            categories = self.body.get("categories")
            if isinstance(categories, list):
                return [c for c in categories if isinstance(c, str)]
        return []

    def __repr__(self) -> str:
        return f"SdmError(status={self.status!r}, body={self.body!r})"


class SdmConfigError(ValueError):
    """Raised for invalid client configuration (e.g. an insecure base_url)."""
