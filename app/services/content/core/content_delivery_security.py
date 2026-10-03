"""Validated Ed25519 delivery configuration; live admission belongs to the caller.

Only a public verification key leaves the backend. This owner performs no IO,
accepts no access JWTs, and has no callback/service-authentication credentials.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Literal

from app.models.content.content_delivery_schemas import DeliveryAuthorityResult
from app.services.content.core.content_delivery_tickets import (
    DeliveryTicketClaims,
    DeliveryTicketError,
    DeliveryTicketScope,
    DeliveryTicketSigner,
    DeliveryTicketTooLarge,
    IssuedDeliveryTicket,
    TicketContext,
)

if TYPE_CHECKING:
    from app.config import Settings


_STOCK_BACKEND_KEY = "dev-secret-key-change-in-production-use-openssl-rand-hex-32"
_SLUG = re.compile(r"[A-Za-z0-9_-]{16,128}")

DeliverySecurityCode = Literal[
    "content.delivery.invalid_capability",
    "content.delivery.capability_expired",
    "content.delivery.route_retired",
]
_ERROR_CODES = (
    "content.delivery.invalid_capability",
    "content.delivery.capability_expired",
    "content.delivery.route_retired",
)


class DeliverySecurityError(RuntimeError):
    """Finite, log-safe failures; never echo tickets or provider details."""

    def __init__(self, code: DeliverySecurityCode):
        self.code = (
            code
            if type(code) is str and code in _ERROR_CODES
            else "content.delivery.invalid_capability"
        )
        super().__init__(self.code)


def _normalize_origin(value: str) -> str:
    # Parse only a DNS HTTPS origin, rather than allowing URL parsers to strip
    # controls, interpret credentials, IDNA, legacy IP spellings or empty ports.
    match = (
        re.fullmatch(
            r"https://([A-Za-z0-9.-]+)(?::443)?/?",
            value,
            flags=re.IGNORECASE | re.ASCII,
        )
        if len(value) <= 266
        else None
    )
    if match is None:
        raise ValueError("CONTENT_DELIVERY_CLOUDFLARE_URL must be an HTTPS DNS origin")
    host = match.group(1).lower()
    labels = host.split(".")
    if (
        len(host) > 253
        or len(labels) < 2
        or any(
            not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
            for label in labels
        )
        # An alphabetic TLD also excludes WHATWG numeric/hex/octal IP forms.
        or not re.fullmatch(r"[a-z][a-z0-9-]*", labels[-1])
        or host.endswith(".localhost")
        or host == "localhost.localdomain"
        or host.endswith(".localhost.localdomain")
    ):
        raise ValueError("CONTENT_DELIVERY_CLOUDFLARE_URL must be an HTTPS DNS origin")
    return f"https://{host}"


def _deployment_slug(value: str) -> str:
    if _SLUG.fullmatch(value) is None:
        raise ValueError(
            "CONTENT_DELIVERY_DEPLOYMENT_ID must be a 16..128 character slug"
        )
    return value


class DeliverySecurity:
    """Snapshot locally validated deployment configuration and its ticket signer."""

    def __init__(self, config: Settings):
        self._enabled = config.CONTENT_DELIVERY_BACKEND == "edge"
        self._edge_url = ""
        self._deployment_id = ""
        self._tickets: DeliveryTicketSigner | None = None
        if not self._enabled:
            return
        self._edge_url = _normalize_origin(config.CONTENT_DELIVERY_CLOUDFLARE_URL)
        self._deployment_id = _deployment_slug(config.CONTENT_DELIVERY_DEPLOYMENT_ID)
        try:
            backend_key = config.SECRET_KEY.encode("utf-8")
        except UnicodeError:
            raise ValueError(
                "Edge delivery requires a non-default backend SECRET_KEY"
            ) from None
        if len(backend_key) < 32 or config.SECRET_KEY.strip() == _STOCK_BACKEND_KEY:
            raise ValueError(
                "Edge delivery requires a non-default backend SECRET_KEY of at least 32 bytes"
            )
        self._tickets = DeliveryTicketSigner(
            backend_key, deployment_id=self._deployment_id, audience=self._edge_url
        )

    @property
    def enabled(self) -> bool:
        return self._enabled

    @property
    def edge_url(self) -> str:
        return self._edge_url

    @property
    def deployment_id(self) -> str:
        return self._deployment_id

    def _signer(self) -> DeliveryTicketSigner:
        if self._tickets is None:
            raise DeliverySecurityError("content.delivery.route_retired")
        return self._tickets

    @property
    def signing_public_key(self) -> dict[str, str]:
        return self._signer().public_key

    def mint(
        self,
        scope: DeliveryTicketScope,
        authority: DeliveryAuthorityResult,
        *,
        context: TicketContext | None = None,
    ) -> IssuedDeliveryTicket:
        """Bind a freshly admitted scope to its exact, no-longer-lived source."""
        signer = self._signer()
        try:
            if (
                authority.source is None
                or authority.source.expires_at > scope.expires_at
            ):
                raise ValueError("Invalid source interval")
            values = scope.model_dump()
            values["expires_at"] = authority.source.expires_at
            claims = DeliveryTicketClaims(
                **values, authority=authority, context=context
            )
            return signer.mint(claims)
        except DeliveryTicketTooLarge:
            # The caller preserves ordinary server delivery outside this profile.
            raise
        except DeliveryTicketError as exc:
            raise DeliverySecurityError(exc.code) from None
        except (ValueError, TypeError, OverflowError):
            raise DeliverySecurityError("content.delivery.invalid_capability") from None

    def verify(
        self, capability: str, *, now: int | None = None
    ) -> DeliveryTicketClaims:
        signer = self._signer()
        try:
            return signer.verify(capability, now=now)
        except DeliveryTicketError as exc:
            raise DeliverySecurityError(exc.code) from None
