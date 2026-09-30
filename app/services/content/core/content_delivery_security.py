"""Backend-only delivery credentials; live account/resource admission lives elsewhere.

Capabilities are not access JWTs and the Worker cannot sign them. Verification
preserves the original scope and timestamps; renewal requires fresh backend
admission followed by a separate mint. This module performs no network or IO.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import re
import time
from typing import TYPE_CHECKING, Literal, Self
import unicodedata

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)

from app.models.content.content_delivery_schemas import (
    ORIGINAL_IMAGE_VARIANT_PATTERN,
    ChapterCoreScope,
)

if TYPE_CHECKING:
    from app.config import Settings


_CAPABILITY_MAX_CHARS = 4096
_CAPABILITY_LIFETIME = 300
_CAPABILITY_KEY_CONTEXT = b"lumoralingo:content-delivery:capability:v1"
_STOCK_BACKEND_KEY = "dev-secret-key-change-in-production-use-openssl-rand-hex-32"
_SLUG = re.compile(r"[A-Za-z0-9_-]{16,128}")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_SHA256 = re.compile(r"[0-9a-f]{64}")

DeliverySecurityCode = Literal[
    "content.delivery.invalid_capability",
    "content.delivery.capability_expired",
    "content.delivery.service_denied",
    "content.delivery.route_retired",
]
_ERROR_CODES = (
    "content.delivery.invalid_capability",
    "content.delivery.capability_expired",
    "content.delivery.service_denied",
    "content.delivery.route_retired",
)


class DeliverySecurityError(RuntimeError):
    """Finite, log-safe failures; messages never echo inputs or provider details."""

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


def _service_secret_bytes(value: SecretStr) -> bytes:
    raw = value.get_secret_value()
    try:
        encoded = raw.encode("utf-8") if len(raw) <= 256 else b""
    except UnicodeError:
        encoded = b""
    if not 32 <= len(encoded) <= 256 or any(
        char.isspace() or unicodedata.category(char) in {"Cc", "Cf", "Cs"}
        for char in raw
    ):
        raise ValueError(
            "Content delivery service secrets require 32..256 UTF-8 bytes without whitespace or controls"
        )
    return encoded


class DeliveryCapabilityClaims(BaseModel):
    """Immutable internal claims, not an admission decision or a public DTO."""

    model_config = ConfigDict(
        strict=True, frozen=True, extra="forbid", hide_input_in_errors=True
    )

    # int bounds instead of Literal[1]: Literal equality alone can admit True.
    version: int = Field(ge=1, le=1)
    deployment_id: str = Field(min_length=16, max_length=128)
    audience: str = Field(min_length=1, max_length=266)
    user_id: int = Field(gt=0)
    token_version: int = Field(ge=0)
    kind: Literal["book-cover", "pdf-document", "original-image", "chapter-core"]
    item_id: int = Field(gt=0)
    variant: str = Field(min_length=1, max_length=71)
    revision: str = Field(min_length=1, max_length=200)
    validator: str = Field(min_length=64, max_length=64)
    issued_at: int = Field(ge=0)
    expires_at: int = Field(gt=0)
    # Omit absent scope entirely: already minted legacy JSON has no chapter key.
    # Canonical verification consequently rejects an explicitly supplied null.
    chapter: ChapterCoreScope | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @field_validator("deployment_id")
    @classmethod
    def validate_deployment_id(cls, value: str) -> str:
        return _deployment_slug(value)

    @field_validator("audience")
    @classmethod
    def validate_audience(cls, value: str) -> str:
        if _normalize_origin(value) != value:
            raise ValueError("Capability audience must be a canonical origin")
        return value

    @field_validator("validator")
    @classmethod
    def validate_digest(cls, value: str) -> str:
        if _SHA256.fullmatch(value) is None:
            raise ValueError("Capability validator must be lowercase SHA-256")
        return value

    @model_validator(mode="after")
    def validate_scope_and_interval(self) -> Self:
        valid_variant = (
            self.variant in {"cover-thumb", "cover-large"}
            if self.kind == "book-cover"
            else self.variant == "document"
            if self.kind == "pdf-document"
            else self.variant in {"core", "core-sentences"}
            if self.kind == "chapter-core"
            else re.fullmatch(ORIGINAL_IMAGE_VARIANT_PATTERN, self.variant) is not None
        )
        if not valid_variant:
            raise ValueError("Invalid delivery representation")
        if self.kind == "chapter-core":
            if (
                self.chapter is None
                or self.item_id > 2**31 - 1
                or _SHA256.fullmatch(self.revision) is None
            ):
                raise ValueError("Invalid chapter delivery scope")
        elif self.chapter is not None:
            raise ValueError("Unexpected chapter delivery scope")
        if not 0 < self.expires_at - self.issued_at <= _CAPABILITY_LIFETIME:
            raise ValueError("Invalid capability interval")
        return self


@dataclass(frozen=True, slots=True)
class IssuedCapability:
    value: SecretStr = field(repr=False)
    expires_at: int


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if _BASE64URL.fullmatch(value) is None:
        raise ValueError("Invalid capability encoding")
    decoded = base64.b64decode(
        value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
    )
    if _encode(decoded) != value:
        raise ValueError("Noncanonical capability encoding")
    return decoded


def _payload(claims: DeliveryCapabilityClaims) -> bytes:
    return json.dumps(
        claims.model_dump(),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    ).encode("ascii")


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate capability field")
        result[key] = value
    return result


def _epoch(value: int | None, code: DeliverySecurityCode) -> int:
    if value is None:
        return int(time.time())
    if type(value) is not int or value < 0:
        raise DeliverySecurityError(code)
    return value


class DeliverySecurity:
    """Snapshot validated deployment configuration without retaining raw secrets.

    Service authentication consumes the exact dedicated service header value,
    not an Authorization/Bearer token. Configuration errors are safe ValueErrors
    so Settings can report them without including credentials.
    """

    def __init__(self, config: Settings):
        self._enabled = config.CONTENT_DELIVERY_BACKEND == "edge"
        self._edge_url = ""
        self._deployment_id = ""
        self._capability_key = b""
        self._service_digest = hashlib.sha256(b"").digest()
        self._previous_digest = hashlib.sha256(b"").digest()
        self._previous_expires_at = 0
        if not self._enabled:
            return

        self._edge_url = _normalize_origin(config.CONTENT_DELIVERY_CLOUDFLARE_URL)
        self._deployment_id = _deployment_slug(config.CONTENT_DELIVERY_DEPLOYMENT_ID)
        current = _service_secret_bytes(config.CONTENT_DELIVERY_SERVICE_SECRET)
        previous = (
            _service_secret_bytes(config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS)
            if config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS.get_secret_value()
            else None
        )
        expiry = config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT
        if type(expiry) is not int or (
            expiry != 0 if previous is None else expiry <= 0
        ):
            raise ValueError(
                "Previous delivery secret requires a paired positive expiry"
            )
        if previous == current:
            raise ValueError(
                "Current and previous delivery service secrets must differ"
            )
        try:
            backend_key = config.SECRET_KEY.encode("utf-8")
        except UnicodeError:
            raise ValueError(
                "Edge delivery requires a non-default backend SECRET_KEY"
            ) from None
        if (
            len(backend_key) < 32
            or config.SECRET_KEY.strip() == _STOCK_BACKEND_KEY
            or backend_key == current
            or backend_key == previous
        ):
            raise ValueError(
                "Edge delivery requires a distinct non-default backend SECRET_KEY of at least 32 bytes"
            )
        # Never expose this key to the Worker or derive it from service credentials.
        self._capability_key = hmac.digest(
            backend_key, _CAPABILITY_KEY_CONTEXT, "sha256"
        )
        self._service_digest = hashlib.sha256(current).digest()
        if previous is not None:
            self._previous_digest = hashlib.sha256(previous).digest()
            self._previous_expires_at = expiry

    @property
    def enabled(self) -> bool:
        return self._enabled

    @property
    def edge_url(self) -> str:
        return self._edge_url

    @property
    def deployment_id(self) -> str:
        return self._deployment_id

    def _require_enabled(self) -> None:
        if not self.enabled:
            raise DeliverySecurityError("content.delivery.route_retired")

    def mint(
        self,
        *,
        user_id: int,
        token_version: int,
        token_expires_at: int,
        kind: Literal["book-cover", "pdf-document", "original-image", "chapter-core"],
        item_id: int,
        variant: str,
        revision: str,
        validator: str,
        now: int | None = None,
        chapter: ChapterCoreScope | None = None,
    ) -> IssuedCapability:
        self._require_enabled()
        issued_at = _epoch(now, "content.delivery.invalid_capability")
        if type(token_expires_at) is not int or token_expires_at < 0:
            raise DeliverySecurityError("content.delivery.invalid_capability")
        if token_expires_at <= issued_at:
            raise DeliverySecurityError("content.delivery.capability_expired")
        try:
            claims = DeliveryCapabilityClaims(
                version=1,
                deployment_id=self.deployment_id,
                audience=self.edge_url,
                user_id=user_id,
                token_version=token_version,
                kind=kind,
                item_id=item_id,
                variant=variant,
                revision=revision,
                validator=validator,
                chapter=chapter,
                issued_at=issued_at,
                expires_at=min(issued_at + _CAPABILITY_LIFETIME, token_expires_at),
            )
            payload = _encode(_payload(claims))
            signature = hmac.digest(
                self._capability_key, payload.encode("ascii"), "sha256"
            )
            token = f"{payload}.{_encode(signature)}"
            if len(token) > _CAPABILITY_MAX_CHARS:
                raise ValueError("Capability too large")
        except (ValueError, TypeError, OverflowError):
            raise DeliverySecurityError("content.delivery.invalid_capability") from None
        return IssuedCapability(SecretStr(token), claims.expires_at)

    def verify(
        self, capability: str, *, now: int | None = None
    ) -> DeliveryCapabilityClaims:
        self._require_enabled()
        checked_at = _epoch(now, "content.delivery.invalid_capability")
        try:
            if (
                type(capability) is not str
                or not 1 <= len(capability) <= _CAPABILITY_MAX_CHARS
            ):
                raise ValueError("Invalid capability size")
            payload, signature = capability.split(".")
            if len(signature) != 43:
                raise ValueError("Invalid signature size")
            supplied_signature = _decode(signature)
            expected_signature = hmac.digest(
                self._capability_key, payload.encode("ascii"), "sha256"
            )
            if len(supplied_signature) != 32 or not hmac.compare_digest(
                supplied_signature, expected_signature
            ):
                raise ValueError("Invalid signature")
            raw = _decode(payload)
            claims = DeliveryCapabilityClaims.model_validate(
                json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object)
            )
            if _payload(claims) != raw:
                raise ValueError("Noncanonical capability JSON")
            if (
                claims.deployment_id != self.deployment_id
                or claims.audience != self.edge_url
                or claims.issued_at > checked_at
            ):
                raise ValueError("Invalid capability scope")
        except (ValueError, TypeError, OverflowError, RecursionError):
            raise DeliverySecurityError("content.delivery.invalid_capability") from None
        if claims.expires_at <= checked_at:
            raise DeliverySecurityError("content.delivery.capability_expired")
        return claims

    def authenticate_service(
        self, header: str | None, *, now: int | None = None
    ) -> None:
        self._require_enabled()
        checked_at = _epoch(now, "content.delivery.service_denied")
        try:
            if type(header) is not str or not 1 <= len(header) <= 256:
                raise ValueError("Invalid service credential")
            encoded = header.encode("utf-8")
            if not 32 <= len(encoded) <= 256:
                raise ValueError("Invalid service credential")
        except (ValueError, TypeError):
            raise DeliverySecurityError("content.delivery.service_denied") from None
        digest = hashlib.sha256(encoded).digest()
        # Both comparisons always use fixed-length SHA-256 digests, including
        # deployments with no previous credential. No short-circuit comparison.
        current_matches = hmac.compare_digest(digest, self._service_digest)
        previous_matches = hmac.compare_digest(digest, self._previous_digest)
        if not (
            current_matches
            or (previous_matches and checked_at < self._previous_expires_at)
        ):
            raise DeliverySecurityError("content.delivery.service_denied")
