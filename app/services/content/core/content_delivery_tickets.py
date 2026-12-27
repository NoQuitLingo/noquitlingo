"""Bounded Ed25519 delivery grants; verification performs no IO.

A backend admission authorizes a short interval, not a live permission lookup.
Only the public verification key leaves the backend. Signed source URLs are
short-lived bearer grants too; neither tickets nor their payloads are log-safe.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
import gzip
import hashlib
import hmac
import json
import re
import time
from typing import Literal, Self

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

from app.models.content.content_delivery_schemas import (
    DeliveryAuthorityResult,
    ORIGINAL_IMAGE_VARIANT_PATTERN,
)

MAX_TICKET_CHARS = 32 * 1024
MAX_TICKET_SECONDS = 300
MAX_TICKET_CONTEXT_BYTES = 256 * 1024
_KEY_CONTEXT = b"lumoralingo:content-delivery:ed25519:v2"
_TYPE = "noquitlingo-delivery+jwt"
_B64 = re.compile(r"[A-Za-z0-9_-]+")
_SHA = r"^[0-9a-f]{64}$"


class DeliveryTicketError(RuntimeError):
    def __init__(self, *, expired: bool = False):
        self.code = (
            "content.delivery.capability_expired"
            if expired
            else "content.delivery.invalid_capability"
        )
        super().__init__(self.code)


class DeliveryTicketTooLarge(DeliveryTicketError):
    """Valid content outside the optional header transport profile."""


class TicketContext(BaseModel):
    model_config = ConfigDict(
        strict=True, frozen=True, extra="forbid", hide_input_in_errors=True
    )

    encoding: Literal["gzip"] = "gzip"
    data: str = Field(
        min_length=1,
        max_length=MAX_TICKET_CHARS,
        pattern=r"^[A-Za-z0-9_-]+$",
        repr=False,
    )
    decoded_length: int = Field(gt=0, le=MAX_TICKET_CONTEXT_BYTES)
    sha256: str = Field(pattern=_SHA)


def encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if _B64.fullmatch(value) is None:
        raise ValueError("Invalid encoding")
    decoded = base64.b64decode(
        value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
    )
    if encode(decoded) != value:
        raise ValueError("Noncanonical encoding")
    return decoded


def _canonical(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


class DeliveryTicketScope(BaseModel):
    model_config = ConfigDict(
        strict=True, frozen=True, extra="forbid", hide_input_in_errors=True
    )

    version: int = Field(ge=3, le=3)
    deployment_id: str = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")
    audience: str = Field(min_length=1, max_length=266)
    user_id: int = Field(gt=0, le=2**31 - 1)
    token_version: int = Field(ge=0, le=2**53 - 1)
    kind: Literal["book-cover", "original-image", "pdf-document", "chapter-core"]
    item_id: int = Field(gt=0, le=2**31 - 1)
    variant: str = Field(min_length=1, max_length=71)
    revision: str = Field(min_length=1, max_length=200)
    validator: str = Field(pattern=_SHA)
    issued_at: int = Field(ge=0, le=2**53 - 1)
    expires_at: int = Field(gt=0, le=2**53 - 1)


class DeliveryTicketClaims(DeliveryTicketScope):
    authority: DeliveryAuthorityResult = Field(repr=False)
    context: TicketContext | None = Field(repr=False)

    @model_validator(mode="after")
    def consistent_grant(self) -> Self:
        representation = self.authority.representation
        allowed = {
            "book-cover": {"whole-object-v1"},
            "original-image": {"whole-original-image-v1", "zip-member-image-v1"},
            "pdf-document": {"whole-pdf-v1"},
            "chapter-core": {"packed-gzip-chapter-core-v1"},
        }
        variant_valid = (
            self.variant in {"cover-thumb", "cover-large"}
            if self.kind == "book-cover"
            else self.variant == "document"
            if self.kind == "pdf-document"
            else self.variant in {"core", "core-sentences"}
            if self.kind == "chapter-core"
            else re.fullmatch(ORIGINAL_IMAGE_VARIANT_PATTERN, self.variant) is not None
        )
        if (
            representation not in allowed[self.kind]
            or not variant_valid
            or not 0 < self.expires_at - self.issued_at <= MAX_TICKET_SECONDS
            or self.authority.source is None
            or self.authority.source.expires_at != self.expires_at
        ):
            raise ValueError("Invalid grant scope")
        if self.kind == "chapter-core":
            controls = self.authority.controls
            if (
                self.context is None
                or controls.item_id != self.item_id
                or controls.artifact_key != self.revision
                or controls.include_sentences != (self.variant == "core-sentences")
            ):
                raise ValueError("Invalid chapter grant")
        elif self.context is not None or self.authority.status_code != 200:
            raise ValueError("Invalid complete grant")
        return self


@dataclass(frozen=True, slots=True)
class IssuedDeliveryTicket:
    value: SecretStr = field(repr=False)
    expires_at: int


def prepare_ticket_context(body: bytes) -> TicketContext:
    if not 0 < len(body) <= MAX_TICKET_CONTEXT_BYTES:
        raise DeliveryTicketTooLarge()
    # The caller owns the input and compression/encoding allowance until return.
    encoded = encode(gzip.compress(body, compresslevel=6, mtime=0))
    if len(encoded) > MAX_TICKET_CHARS:
        raise DeliveryTicketTooLarge()
    return TicketContext(
        data=encoded, decoded_length=len(body), sha256=hashlib.sha256(body).hexdigest()
    )


class DeliveryTicketSigner:
    def __init__(self, backend_key: bytes, *, deployment_id: str, audience: str):
        self._key = Ed25519PrivateKey.from_private_bytes(
            hmac.digest(backend_key, _KEY_CONTEXT, "sha256")
        )
        self._public = self._key.public_key()
        raw = self._public.public_bytes_raw()
        self._kid = hashlib.sha256(raw).hexdigest()[:16]
        self._public_key = encode(raw)
        self._header = encode(
            _canonical({"alg": "EdDSA", "kid": self._kid, "typ": _TYPE})
        )
        self._deployment = deployment_id
        self._audience = audience

    @property
    def public_key(self) -> dict[str, str]:
        """Safe configuration export, never a private key or minting credential."""
        return {"kid": self._kid, "key": self._public_key}

    def mint(self, claims: DeliveryTicketClaims) -> IssuedDeliveryTicket:
        if (
            claims.deployment_id != self._deployment
            or claims.audience != self._audience
        ):
            raise DeliveryTicketError()
        encoded = encode(_canonical(claims.model_dump(mode="json")))
        unsigned = f"{self._header}.{encoded}"
        # Avoid retaining/signing an over-budget envelope before profile fallback.
        if len(unsigned) + 1 + 86 > MAX_TICKET_CHARS:
            raise DeliveryTicketTooLarge()
        value = unsigned + "." + encode(self._key.sign(unsigned.encode("ascii")))
        return IssuedDeliveryTicket(SecretStr(value), claims.expires_at)

    def verify(self, value: str, *, now: int | None = None) -> DeliveryTicketClaims:
        checked_at = int(time.time()) if now is None else now
        try:
            if type(checked_at) is not int or checked_at < 0:
                raise ValueError("Invalid time")
            if type(value) is not str or not 1 <= len(value) <= MAX_TICKET_CHARS:
                raise ValueError("Invalid ticket size")
            header, payload, signature = value.split(".")
            if header != self._header or len(signature) != 86:
                raise ValueError("Invalid ticket header")
            self._public.verify(
                _decode(signature), f"{header}.{payload}".encode("ascii")
            )
            raw = _decode(payload)
            claims = DeliveryTicketClaims.model_validate_json(raw)
            # Canonical serialization also rejects duplicate keys and coercions.
            if raw != _canonical(claims.model_dump(mode="json")):
                raise ValueError("Noncanonical ticket")
            if (
                claims.deployment_id != self._deployment
                or claims.audience != self._audience
                or claims.issued_at > checked_at
            ):
                raise ValueError("Invalid ticket scope")
        except (InvalidSignature, ValueError, TypeError, OverflowError, RecursionError):
            raise DeliveryTicketError() from None
        if claims.expires_at <= checked_at:
            raise DeliveryTicketError(expired=True)
        return claims
