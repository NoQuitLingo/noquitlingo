"""Hermetic Ed25519 delivery configuration and facade tests; no IO or dotenv."""

import base64
from dataclasses import FrozenInstanceError
import hashlib
import json
import socket

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
import jwt
from pydantic import SecretStr, ValidationError
from pydantic_settings import DotEnvSettingsSource, EnvSettingsSource
import pytest

from app.models.content.content_delivery_schemas import (
    DeliveryAuthorityResponse,
    DeliverySource,
)
from app.services.content.core.content_delivery_security import (
    DeliverySecurity,
    DeliverySecurityError,
)
from app.services.content.core.content_delivery_tickets import (
    DeliveryTicketClaims,
    DeliveryTicketScope,
    DeliveryTicketTooLarge,
    IssuedDeliveryTicket,
)

NOW = 1_900_000_000
BACKEND_KEY = "backend-only-secret-not-for-the-worker-123456789"
ORIGIN = "https://delivery.example.workers.dev"
DEPLOYMENT = "deployment-security-test-001"
VALIDATOR = "ab" * 32
INVALID = "content.delivery.invalid_capability"
EXPIRED = "content.delivery.capability_expired"
RETIRED = "content.delivery.route_retired"


@pytest.fixture
def settings_type(monkeypatch):
    monkeypatch.setattr(DotEnvSettingsSource, "_read_env_files", lambda self: {})
    monkeypatch.setattr(EnvSettingsSource, "__call__", lambda self: {})
    from app.config import Settings

    return Settings


@pytest.fixture
def configured(settings_type):
    def build(**overrides):
        return settings_type(
            _env_file=None,
            **{
                "CONTENT_DELIVERY_BACKEND": "edge",
                "CONTENT_DELIVERY_CLOUDFLARE_URL": ORIGIN,
                "CONTENT_DELIVERY_DEPLOYMENT_ID": DEPLOYMENT,
                "SECRET_KEY": BACKEND_KEY,
                **overrides,
            },
        )

    return build


@pytest.fixture
def security(configured):
    return DeliverySecurity(configured())


def scope_values(**overrides):
    return {
        "version": 3,
        "deployment_id": DEPLOYMENT,
        "audience": ORIGIN,
        "user_id": 17,
        "token_version": 4,
        "kind": "book-cover",
        "item_id": 29,
        "variant": "cover-thumb",
        "revision": "publication-revision-1",
        "validator": VALIDATOR,
        "issued_at": NOW,
        "expires_at": NOW + 300,
        **overrides,
    }


def source_plan(*, expires_at=NOW + 300):
    return DeliveryAuthorityResponse(
        cache_key=VALIDATOR,
        cache_mode="complete-image",
        status_code=200,
        headers={"Content-Type": "image/webp", "Content-Length": "1"},
        object_size=1,
        object_sha256=hashlib.sha256(b"x").hexdigest(),
        body_length=1,
        source=DeliverySource(
            url="https://synthetic.invalid/object?signature=private-test-source",
            headers={"If-Match": "private-test-etag"},
            etag="private-test-etag",
            expires_at=expires_at,
        ),
    )


def mint(security, **overrides):
    values = scope_values(**overrides)
    return security.mint(
        DeliveryTicketScope(**values), source_plan(expires_at=values["expires_at"])
    )


def decode(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def assert_failure(code, function, *args, **kwargs):
    with pytest.raises(DeliverySecurityError) as caught:
        function(*args, **kwargs)
    assert caught.value.code == code
    assert str(caught.value) == code
    assert repr(caught.value) == f"DeliverySecurityError({code!r})"
    assert caught.value.__cause__ is None
    return caught.value


def test_disabled_defaults_and_incomplete_configuration(settings_type):
    config = settings_type(_env_file=None)
    assert config.CONTENT_DELIVERY_BACKEND == "server"
    assert config.CONTENT_DELIVERY_CLOUDFLARE_URL == ""
    assert config.CONTENT_DELIVERY_DEPLOYMENT_ID == ""
    assert not any(
        name.startswith("CONTENT_DELIVERY_SERVICE_SECRET")
        for name in settings_type.model_fields
    )
    for config in (
        config,
        settings_type(
            _env_file=None,
            CONTENT_DELIVERY_CLOUDFLARE_URL="http://user:private-value@localhost/bad",
            CONTENT_DELIVERY_DEPLOYMENT_ID="unfinished",
            SECRET_KEY="short",
        ),
    ):
        disabled = DeliverySecurity(config)
        assert (disabled.enabled, disabled.edge_url, disabled.deployment_id) == (
            False,
            "",
            "",
        )
        assert_failure(RETIRED, mint, disabled)
        assert_failure(RETIRED, disabled.verify, "anything", now=NOW)
        assert_failure(RETIRED, lambda: disabled.signing_public_key)
        assert "private-value" not in repr(config)


@pytest.mark.parametrize("storage", ["local", "s3"])
def test_configuration_and_security_need_no_network_or_s3_credentials(
    configured, monkeypatch, storage
):
    def forbidden(*args, **kwargs):
        pytest.fail("Security must not use the network")

    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.setattr(socket.socket, "connect", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)
    config = configured(CONTENT_STORAGE_BACKEND=storage)
    assert config.AWS_ACCESS_KEY_ID.get_secret_value() == ""
    assert config.AWS_BUCKET_NAME == ""
    owner = DeliverySecurity(config)
    issued = mint(owner)
    assert owner.verify(issued.value.get_secret_value(), now=NOW).user_id == 17


@pytest.mark.parametrize(
    "url,expected",
    [
        (ORIGIN, ORIGIN),
        ("HTTPS://Delivery.Example.Workers.Dev:443/", ORIGIN),
        ("https://books.example.com/", "https://books.example.com"),
        ("https://xn--bcher-kva.example", "https://xn--bcher-kva.example"),
    ],
)
def test_canonical_origins(configured, url, expected):
    config = configured(CONTENT_DELIVERY_CLOUDFLARE_URL=url)
    assert config.CONTENT_DELIVERY_CLOUDFLARE_URL == expected
    assert DeliverySecurity(config).edge_url == expected


@pytest.mark.parametrize(
    "url",
    [
        "",
        "http://example.com",
        "//example.com",
        "https://",
        "https://localhost",
        "https://localhost/",
        "https://sub.localhost",
        "https://localhost.localdomain",
        "https://127.0.0.1",
        "https://8.8.8.8",
        "https://127.1",
        "https://2130706433",
        "https://0x7f000001",
        "https://0177.0.0.1",
        "https://0x7f.0x0.0x0.0x1",
        "https://[::1]",
        "https://[2606:4700:4700::1111]",
        "https://internal",
        "https://user:password@example.com",
        "https://example.com@other.example",
        "https://example.com/path",
        "https://example.com//",
        "https://example.com/.",
        "https://example.com?",
        "https://example.com?q=1",
        "https://example.com#",
        "https://example.com#fragment",
        "https://example.com:80",
        "https://example.com:",
        "https://example.com:0443",
        "https://example.com:443:443",
        "https://example.com\\",
        " https://example.com",
        "https://example.com ",
        "https://exam\tple.com",
        "https://example.com\n",
        "https://example.com/\r",
        "https://example.com\x00",
        "https://example.com\u200b",
        "https://%65xample.com",
        "https://bücher.example",
        "httpſ://example.com",
        "https://K.example.com",
        "https://ı.example.com",
        "https://example.com.",
        "https://example..com",
        "https://_service.example.com",
        "https://-host.example.com",
        "https://host-.example.com",
        f"https://{'a' * 64}.example.com",
        f"https://{'a.' * 130}example.com",
    ],
)
def test_malformed_origins_fail_without_echoing_input(configured, url):
    with pytest.raises(ValidationError) as caught:
        configured(CONTENT_DELIVERY_CLOUDFLARE_URL=url)
    assert "CONTENT_DELIVERY_CLOUDFLARE_URL" in str(caught.value)
    assert "input_value" not in str(caught.value)
    for secret in (BACKEND_KEY, "password"):
        assert secret not in str(caught.value) and secret not in repr(caught.value)


@pytest.mark.parametrize(
    "slug", ["", "a" * 15, "a" * 129, "a/b" * 8, "a.b" * 8, "é" * 16, " " * 16]
)
def test_deployment_slug_bounds(configured, slug):
    with pytest.raises(ValidationError):
        configured(CONTENT_DELIVERY_DEPLOYMENT_ID=slug)


@pytest.mark.parametrize("slug", ["a" * 16, "A_b-" * 32])
def test_deployment_slug_valid_bounds(configured, slug):
    assert (
        DeliverySecurity(configured(CONTENT_DELIVERY_DEPLOYMENT_ID=slug)).deployment_id
        == slug
    )


@pytest.mark.parametrize(
    "key",
    [
        "a" * 31,
        "é" * 15,
        "\ud800" * 32,
        "dev-secret-key-change-in-production-use-openssl-rand-hex-32",
    ],
)
def test_edge_requires_nondefault_utf8_backend_key_and_redacts_failures(
    configured, key
):
    with pytest.raises(ValidationError) as caught:
        configured(SECRET_KEY=key)
    assert "input_value" not in str(caught.value)
    assert key not in str(caught.value)


@pytest.mark.parametrize("key", ["a" * 32, "é" * 16])
def test_backend_key_minimum_is_utf8_bytes(configured, key):
    config = configured(SECRET_KEY=key)
    owner = DeliverySecurity(config)
    token = mint(owner).value.get_secret_value()
    assert owner.verify(token, now=NOW).version == 3
    assert key not in repr(config)


def test_only_known_delivery_mode_is_valid(configured):
    with pytest.raises(ValidationError):
        configured(CONTENT_DELIVERY_BACKEND="cloudflare")


def test_public_key_alone_verifies_complete_immutable_ticket(security):
    public = security.signing_public_key
    assert set(public) == {"kid", "key"}
    raw_key = decode(public["key"])
    assert len(raw_key) == 32
    assert public["kid"] == hashlib.sha256(raw_key).hexdigest()[:16]
    issued = mint(security)
    assert isinstance(issued, IssuedDeliveryTicket)
    assert isinstance(issued.value, SecretStr)
    token = issued.value.get_secret_value()
    assert token.isascii() and len(token) <= 32 * 1024
    header, payload, signature = token.split(".")
    assert json.loads(decode(header)) == {
        "alg": "EdDSA",
        "kid": public["kid"],
        "typ": "noquitlingo-delivery+jwt",
    }
    Ed25519PublicKey.from_public_bytes(raw_key).verify(
        decode(signature), f"{header}.{payload}".encode("ascii")
    )
    claims = security.verify(token, now=NOW)
    assert isinstance(claims, DeliveryTicketClaims)
    assert claims.model_dump(exclude={"authority", "context"}) == scope_values()
    assert claims.authority == source_plan() and claims.context is None
    with pytest.raises(ValidationError):
        claims.expires_at += 1
    with pytest.raises(FrozenInstanceError):
        issued.expires_at += 1
    assert claims == security.verify(token, now=NOW + 299)
    assert_failure(EXPIRED, security.verify, token, now=NOW + 300)


def test_scope_is_exact_required_frozen_and_has_no_callback_chapter_fields():
    raw = scope_values()
    scope = DeliveryTicketScope(**raw)
    assert scope.model_dump() == raw
    assert set(DeliveryTicketScope.model_fields) == set(raw)
    for field in raw:
        with pytest.raises(ValidationError):
            DeliveryTicketScope(
                **{key: value for key, value in raw.items() if key != field}
            )
        with pytest.raises(ValidationError):
            setattr(scope, field, raw[field])
    for extra in ("chapter", "authority", "context"):
        with pytest.raises(ValidationError):
            DeliveryTicketScope(**raw, **{extra: None})


@pytest.mark.parametrize(
    "field",
    ["version", "user_id", "token_version", "item_id", "issued_at", "expires_at"],
)
@pytest.mark.parametrize("value", [True, False, "1", 1.0, None])
def test_ticket_scope_integer_fields_do_not_coerce(field, value):
    with pytest.raises(ValidationError):
        DeliveryTicketScope(**scope_values(**{field: value}))


@pytest.mark.parametrize("version", [1, 2, 4])
def test_ticket_scope_rejects_versions_without_the_retention_contract(version):
    with pytest.raises(ValidationError):
        DeliveryTicketScope(**scope_values(version=version))


@pytest.mark.parametrize("remaining", [1, 17, 299, 300])
def test_source_expiry_can_shorten_but_never_extend_the_admitted_scope(
    security, remaining
):
    issued = security.mint(
        DeliveryTicketScope(**scope_values()), source_plan(expires_at=NOW + remaining)
    )
    token = issued.value.get_secret_value()
    assert issued.expires_at == NOW + remaining
    assert (
        security.verify(token, now=NOW).authority.source.expires_at == issued.expires_at
    )
    assert_failure(EXPIRED, security.verify, token, now=issued.expires_at)
    assert_failure(
        INVALID,
        security.mint,
        DeliveryTicketScope(**scope_values(expires_at=NOW + 10)),
        source_plan(expires_at=NOW + 11),
    )


@pytest.mark.parametrize(
    "field,value",
    [
        ("SECRET_KEY", "different-backend-only-secret-123456789"),
        ("CONTENT_DELIVERY_DEPLOYMENT_ID", "different-deployment-001"),
        ("CONTENT_DELIVERY_CLOUDFLARE_URL", "https://different.example.com"),
    ],
)
def test_tickets_cannot_cross_backend_deployment_or_audience(
    security, configured, field, value
):
    token = mint(security).value.get_secret_value()
    other = DeliverySecurity(configured(**{field: value}))
    assert_failure(INVALID, other.verify, token, now=NOW)


@pytest.mark.parametrize(
    "updates",
    [
        {"deployment_id": "different-deployment-001"},
        {"audience": "https://different.example.com"},
        {"audience": ORIGIN + "/"},
        {"audience": "http://localhost"},
    ],
)
def test_mint_rejects_scope_outside_validated_configuration(security, updates):
    assert_failure(
        INVALID,
        security.mint,
        DeliveryTicketScope(**scope_values(**updates)),
        source_plan(),
    )


def test_access_jwts_and_two_part_tokens_are_not_delivery_tickets(security):
    access = jwt.encode(
        {"sub": "17", "exp": NOW + 300, "token_version": 4, "type": "access"},
        BACKEND_KEY,
        algorithm="HS256",
    )
    for value in (access, "Bearer " + access, "e30." + "a" * 43):
        assert_failure(INVALID, security.verify, value, now=NOW)
    assert not hasattr(security, "authenticate_service")
    assert not hasattr(security, "mint_offline") and not hasattr(
        security, "verify_offline"
    )


def test_tampered_ticket_and_wrong_algorithm_fail_closed(security):
    token = mint(security).value.get_secret_value()
    header, payload, signature = token.split(".")
    other = mint(security, user_id=19).value.get_secret_value().split(".")[1]
    for altered in (
        f"{header}.{other}.{signature}",
        f"{header}.{payload}.{'A' if signature[0] != 'A' else 'B'}{signature[1:]}",
        token + "\n",
    ):
        assert_failure(INVALID, security.verify, altered, now=NOW)


@pytest.mark.parametrize("now", [True, False, 1.0, "1", -1])
def test_verify_clock_is_strict(security, now):
    assert_failure(
        INVALID, security.verify, mint(security).value.get_secret_value(), now=now
    )


def test_oversized_ticket_remains_a_distinct_optional_profile_failure(security):
    authority = source_plan().model_copy(
        update={"headers": {"synthetic": "x" * (32 * 1024)}}
    )
    with pytest.raises(DeliveryTicketTooLarge):
        security.mint(DeliveryTicketScope(**scope_values()), authority)


def test_disabling_delivery_retires_facade_without_affecting_issued_wire(
    security, configured
):
    token = mint(security).value.get_secret_value()
    disabled = DeliverySecurity(configured(CONTENT_DELIVERY_BACKEND="server"))
    assert_failure(RETIRED, disabled.verify, token, now=NOW)
    assert_failure(RETIRED, mint, disabled)
    assert security.verify(token, now=NOW).expires_at == NOW + 300


def test_security_snapshot_and_representations_are_redacted(configured):
    config = configured()
    owner = DeliverySecurity(config)
    public = owner.signing_public_key
    issued = mint(owner)
    token = issued.value.get_secret_value()
    claims = owner.verify(token, now=NOW)
    for representation in (
        repr(config),
        str(config),
        repr(owner),
        repr(issued),
        str(issued),
        repr(claims),
        repr(claims.authority),
    ):
        for secret in (BACKEND_KEY, token, "private-test-source", "private-test-etag"):
            assert secret not in representation
    config.CONTENT_DELIVERY_CLOUDFLARE_URL = "https://changed.example.com"
    config.SECRET_KEY = "changed-backend-secret-12345678901"
    assert owner.edge_url == ORIGIN and owner.signing_public_key == public
    assert owner.verify(token, now=NOW).issued_at == NOW
    public["key"] = "changed"
    assert owner.signing_public_key["key"] != "changed"
    with pytest.raises(AttributeError):
        owner.enabled = False


def test_errors_only_expose_finite_codes():
    for code in (INVALID, EXPIRED, RETIRED):
        assert str(DeliverySecurityError(code)) == code
    for value in (
        BACKEND_KEY,
        "content.delivery.service_denied",
        None,
        {"secret": BACKEND_KEY},
    ):
        error = DeliverySecurityError(value)
        assert error.code == INVALID and BACKEND_KEY not in repr(error)
