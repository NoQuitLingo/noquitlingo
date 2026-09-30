"""Pure, hermetic Phase 5 security tests: no dotenv, database, provider or DNS."""

import base64
from dataclasses import FrozenInstanceError
import hashlib
import hmac
import json
import socket

import pytest
from pydantic import SecretStr, ValidationError
from pydantic_settings import DotEnvSettingsSource, EnvSettingsSource

from app.services.content.core import content_delivery_security as security_module
from app.services.content.core.content_delivery_security import (
    DeliveryCapabilityClaims,
    DeliverySecurity,
    DeliverySecurityError,
    IssuedCapability,
)


NOW = 1_900_000_000
BACKEND_KEY = "backend-only-secret-not-for-the-worker-123456789"
CURRENT = "current-worker-service-secret-123456789"
PREVIOUS = "previous-worker-service-secret-12345678"
ORIGIN = "https://delivery.example.workers.dev"
DEPLOYMENT = "deployment-security-test-001"
VALIDATOR = "ab" * 32
INVALID = "content.delivery.invalid_capability"
EXPIRED = "content.delivery.capability_expired"
DENIED = "content.delivery.service_denied"
RETIRED = "content.delivery.route_retired"
KEY_CONTEXT = b"lumoralingo:content-delivery:capability:v1"


@pytest.fixture
def settings_type(monkeypatch):
    # app.config has a module-level Settings instance. Guard its first import as
    # well as explicit instances; neither may consume a developer's dotenv file.
    monkeypatch.setattr(DotEnvSettingsSource, "_read_env_files", lambda self: {})
    monkeypatch.setattr(EnvSettingsSource, "__call__", lambda self: {})
    from app.config import Settings

    return Settings


@pytest.fixture
def configured(settings_type):
    def build(**overrides):
        values = {
            "CONTENT_DELIVERY_BACKEND": "edge",
            "CONTENT_DELIVERY_CLOUDFLARE_URL": ORIGIN,
            "CONTENT_DELIVERY_DEPLOYMENT_ID": DEPLOYMENT,
            "CONTENT_DELIVERY_SERVICE_SECRET": CURRENT,
            "SECRET_KEY": BACKEND_KEY,
        }
        values.update(overrides)
        return settings_type(_env_file=None, **values)

    return build


@pytest.fixture
def security(configured):
    return DeliverySecurity(configured())


def mint(security, **overrides):
    values = {
        "user_id": 17,
        "token_version": 4,
        "token_expires_at": NOW + 3600,
        "kind": "book-cover",
        "item_id": 29,
        "variant": "cover-thumb",
        "revision": "publication-revision-1",
        "validator": VALIDATOR,
        "now": NOW,
    }
    values.update(overrides)
    return security.mint(**values)


def claim_values(**overrides):
    values = {
        "version": 1,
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
    }
    values.update(overrides)
    return values


def encode(raw):
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def sign_raw(raw, key=None):
    # Independent protocol fixture can sign deliberately invalid claims. Never
    # use model_construct or the production encoder to hide validation gaps.
    if key is None:
        key = hmac.digest(BACKEND_KEY.encode(), KEY_CONTEXT, "sha256")
    payload = encode(raw)
    signature = hmac.digest(key, payload.encode("ascii"), "sha256")
    return f"{payload}.{encode(signature)}"


def sign_claims(values, key=None):
    return sign_raw(
        json.dumps(
            values, sort_keys=True, separators=(",", ":"), ensure_ascii=True
        ).encode(),
        key,
    )


def assert_failure(code, function, *args, **kwargs):
    with pytest.raises(DeliverySecurityError) as caught:
        function(*args, **kwargs)
    assert caught.value.code == code
    assert str(caught.value) == code
    assert repr(caught.value) == f"DeliverySecurityError({code!r})"
    assert caught.value.__cause__ is None
    return caught.value


# Configuration is local, typed and independent from storage/publication choices.
def test_disabled_defaults_and_incomplete_configuration(settings_type):
    config = settings_type(_env_file=None)
    assert config.CONTENT_DELIVERY_BACKEND == "server"
    assert config.CONTENT_DELIVERY_CLOUDFLARE_URL == ""
    assert config.CONTENT_DELIVERY_DEPLOYMENT_ID == ""
    assert config.CONTENT_DELIVERY_SERVICE_SECRET == SecretStr("")
    assert config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS == SecretStr("")
    assert config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT == 0

    for config in (
        config,
        settings_type(
            _env_file=None,
            CONTENT_DELIVERY_CLOUDFLARE_URL="http://user:private-value@localhost/bad",
            CONTENT_DELIVERY_DEPLOYMENT_ID="unfinished",
            CONTENT_DELIVERY_SERVICE_SECRET="short",
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS="short",
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=-1,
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
        assert_failure(RETIRED, disabled.authenticate_service, CURRENT, now=NOW)
        assert "private-value" not in repr(config)


@pytest.mark.parametrize("storage", ["local", "s3"])
def test_configuration_and_security_need_no_network_or_s3_credentials(
    configured, monkeypatch, storage
):
    def forbidden(*args, **kwargs):
        pytest.fail("Security configuration must not use the network")

    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.setattr(socket.socket, "connect", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)
    config = configured(CONTENT_STORAGE_BACKEND=storage)
    assert config.AWS_ACCESS_KEY_ID.get_secret_value() == ""
    assert config.AWS_BUCKET_NAME == ""
    security = DeliverySecurity(config)
    issued = mint(security)
    assert security.verify(issued.value.get_secret_value(), now=NOW).user_id == 17
    security.authenticate_service(CURRENT, now=NOW)


@pytest.mark.parametrize(
    "url, expected",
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
    for secret in (CURRENT, BACKEND_KEY, "password"):
        assert secret not in str(caught.value)
        assert secret not in repr(caught.value)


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
    "secret",
    [
        "",
        "a" * 31,
        "a" * 257,
        "é" * 15,
        "é" * 129,
        "a" * 32 + " ",
        "a" * 32 + "\n",
        "a" * 32 + "\x00",
        "a" * 32 + "\x7f",
        "a" * 32 + "\x85",
        "a" * 32 + "\u00a0",
        "a" * 32 + "\u200b",
        "a" * 32 + "\ud800",
    ],
)
def test_service_secret_bounds_and_characters(configured, secret):
    with pytest.raises(ValidationError) as caught:
        configured(CONTENT_DELIVERY_SERVICE_SECRET=secret)
    assert "input_value" not in repr(caught.value)
    if secret:
        assert secret not in str(caught.value)


@pytest.mark.parametrize("secret", ["a" * 32, "a" * 256, "é" * 16, "é" * 128])
def test_service_secret_limits_are_utf8_bytes(configured, secret):
    config = configured(CONTENT_DELIVERY_SERVICE_SECRET=secret)
    assert isinstance(config.CONTENT_DELIVERY_SERVICE_SECRET, SecretStr)
    DeliverySecurity(config).authenticate_service(secret, now=NOW)
    assert secret not in repr(config)


@pytest.mark.parametrize(
    "overrides",
    [
        {"SECRET_KEY": "a" * 31},
        {"SECRET_KEY": "é" * 15},
        {"SECRET_KEY": "dev-secret-key-change-in-production-use-openssl-rand-hex-32"},
        {"SECRET_KEY": CURRENT},
        {
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS": BACKEND_KEY,
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT": NOW,
        },
        {
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS": CURRENT,
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT": NOW,
        },
        {"CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS": PREVIOUS},
        {"CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT": NOW},
        {
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS": PREVIOUS,
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT": -1,
        },
        {
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS": "short",
            "CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT": NOW,
        },
        {"CONTENT_DELIVERY_BACKEND": "cloudflare"},
    ],
    ids=[
        "short-backend",
        "short-utf8-backend",
        "stock-backend",
        "shared-current",
        "shared-previous",
        "same-service-secrets",
        "unpaired-previous",
        "unpaired-expiry",
        "negative-expiry",
        "short-previous",
        "unknown-mode",
    ],
)
def test_invalid_edge_configuration_is_redacted(configured, overrides):
    with pytest.raises(ValidationError) as caught:
        configured(**overrides)
    for secret in (BACKEND_KEY, CURRENT, PREVIOUS):
        assert secret not in str(caught.value)
        assert secret not in repr(caught.value)


@pytest.mark.parametrize("expiry", [True, False, 12.0, "12.0", "unfinished"])
def test_service_rotation_expiry_does_not_coerce_bool_or_float(configured, expiry):
    with pytest.raises(ValidationError):
        configured(
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS=PREVIOUS,
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=expiry,
        )


def test_epoch_setting_and_backend_key_utf8(configured):
    config = configured(
        SECRET_KEY="é" * 16,
        CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS=PREVIOUS,
        CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=str(NOW),
    )
    assert config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT == NOW
    assert type(config.CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT) is int
    security = DeliverySecurity(config)
    assert "é" * 16 not in repr(config)
    assert_failure(DENIED, security.authenticate_service, PREVIOUS, now=NOW)


# Capabilities preserve exact claims and do not renew an existing admission.
@pytest.mark.parametrize(
    "kind,variant",
    [
        ("book-cover", "cover-thumb"),
        ("book-cover", "cover-large"),
        ("pdf-document", "document"),
    ],
)
@pytest.mark.parametrize("epoch", [0, NOW, 2**53 + 101])
def test_round_trip_is_strict_frozen_and_preserves_original_epochs(
    security, kind, variant, epoch
):
    issued = mint(
        security,
        kind=kind,
        variant=variant,
        now=epoch,
        token_expires_at=epoch + 700,
        user_id=2**53 + 17,
        token_version=2**53 + 19,
        item_id=2**53 + 23,
    )
    token = issued.value.get_secret_value()
    assert isinstance(issued, IssuedCapability)
    assert isinstance(issued.value, SecretStr)
    assert len(token) <= 4096
    assert token not in repr(issued)
    assert token not in str(issued)
    assert issued.expires_at == epoch + 300
    claims = security.verify(token, now=epoch)
    assert claims == security.verify(token, now=epoch + 299)
    assert claims.model_dump() == claim_values(
        kind=kind,
        variant=variant,
        issued_at=epoch,
        expires_at=epoch + 300,
        user_id=2**53 + 17,
        token_version=2**53 + 19,
        item_id=2**53 + 23,
    )
    for field in (
        "version",
        "user_id",
        "token_version",
        "item_id",
        "issued_at",
        "expires_at",
    ):
        assert type(getattr(claims, field)) is int
    with pytest.raises(ValidationError):
        claims.expires_at += 1
    with pytest.raises(FrozenInstanceError):
        issued.expires_at += 1
    assert_failure(EXPIRED, security.verify, token, now=epoch + 300)


@pytest.mark.parametrize("auth_seconds", [1, 299, 300, 301, 3600])
def test_mint_expiry_is_capped_by_verified_auth_expiry(security, auth_seconds):
    issued = mint(security, token_expires_at=NOW + auth_seconds)
    expiry = NOW + min(300, auth_seconds)
    assert issued.expires_at == expiry
    token = issued.value.get_secret_value()
    assert security.verify(token, now=expiry - 1).expires_at == expiry
    assert_failure(EXPIRED, security.verify, token, now=expiry)


@pytest.mark.parametrize("auth_expiry", [0, NOW - 1, NOW])
def test_mint_requires_future_auth_expiry(security, auth_expiry):
    assert_failure(EXPIRED, mint, security, token_expires_at=auth_expiry)


@pytest.mark.parametrize(
    "field", ["user_id", "item_id", "token_version", "token_expires_at", "now"]
)
@pytest.mark.parametrize("value", [True, False, 1.0, "1"])
def test_mint_integer_inputs_never_coerce(security, field, value):
    assert_failure(INVALID, mint, security, **{field: value})


@pytest.mark.parametrize(
    "field",
    ["version", "user_id", "item_id", "token_version", "issued_at", "expires_at"],
)
@pytest.mark.parametrize("value", [True, False, 1.0, "1", None])
def test_signed_claim_integers_are_strict_non_bool(security, field, value):
    token = sign_claims(claim_values(**{field: value}))
    assert_failure(INVALID, security.verify, token, now=NOW)


@pytest.mark.parametrize(
    "overrides",
    [
        {"version": 2},
        {"user_id": 0},
        {"user_id": -1},
        {"item_id": 0},
        {"token_version": -1},
        {"issued_at": -1},
        {"expires_at": 0},
        {"expires_at": NOW},
        {"expires_at": NOW - 1},
        {"expires_at": NOW + 301},
        {"issued_at": NOW + 1, "expires_at": NOW + 301},
        {"revision": ""},
        {"revision": "a" * 201},
        {"revision": 123},
        {"validator": "AB" * 32},
        {"validator": "g" * 64},
        {"validator": "ab"},
        {"kind": "audio"},
        {"variant": "source"},
        {"kind": "pdf-document"},
        {"variant": "document"},
        {"deployment_id": "another-deployment-001"},
        {"audience": "https://other.example.com"},
        {"audience": ORIGIN + "/"},
        {"audience": "http://localhost"},
        {"unexpected": "secret-input"},
    ],
    ids=[
        "version",
        "zero-user",
        "negative-user",
        "zero-item",
        "negative-token-version",
        "negative-iat",
        "zero-exp",
        "empty-interval",
        "negative-interval",
        "long-interval",
        "future-iat",
        "empty-revision",
        "long-revision",
        "non-string-revision",
        "uppercase-digest",
        "invalid-digest",
        "short-digest",
        "unknown-kind",
        "unknown-variant",
        "pdf-with-cover",
        "cover-with-document",
        "deployment",
        "audience",
        "noncanonical-audience",
        "unsafe-audience",
        "extra-field",
    ],
)
def test_signed_invalid_scope_is_rejected(security, overrides):
    assert_failure(
        INVALID, security.verify, sign_claims(claim_values(**overrides)), now=NOW
    )


@pytest.mark.parametrize("field", list(claim_values()))
def test_all_claim_fields_are_required(security, field):
    values = claim_values()
    del values[field]
    assert_failure(INVALID, security.verify, sign_claims(values), now=NOW)


def test_claims_model_is_extra_forbid_and_redacts_validation_errors():
    with pytest.raises(ValidationError) as caught:
        DeliveryCapabilityClaims.model_validate(claim_values(extra=CURRENT))
    assert CURRENT not in str(caught.value)
    assert CURRENT not in repr(caught.value)


@pytest.mark.parametrize("revision", ["x", "界" * 200])
def test_revision_bounds_round_trip(security, revision):
    token = mint(security, revision=revision).value.get_secret_value()
    assert security.verify(token, now=NOW).revision == revision


def test_canonical_wire_and_fixed_signature_comparison(security, monkeypatch):
    issued = mint(security)
    token = issued.value.get_secret_value()
    assert token == sign_claims(claim_values())
    comparisons = []
    original = hmac.compare_digest

    def compare(left, right):
        comparisons.append((type(left), len(left), type(right), len(right)))
        return original(left, right)

    monkeypatch.setattr(security_module.hmac, "compare_digest", compare)
    security.verify(token, now=NOW)
    assert comparisons == [(bytes, 32, bytes, 32)]


def test_tamper_and_noncanonical_base64_are_rejected(security):
    token = mint(security).value.get_secret_value()
    payload, signature = token.split(".")
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    # Alter padding bits without changing decoded signature bytes.
    noncanonical_signature = (
        signature[:-1] + alphabet[alphabet.index(signature[-1]) ^ 1]
    )
    altered_payload = sign_claims(claim_values(user_id=999)).split(".")[0]
    cases = [
        f"{altered_payload}.{signature}",
        f"{payload}.{'A' if signature[0] != 'A' else 'B'}{signature[1:]}",
        f"{payload}.{noncanonical_signature}",
        f"{payload}.{signature}=",
        f"{payload}=.{signature}",
        f"{payload}.short",
        f"{payload}.{signature}.extra",
        f"{payload}+.{'a' * 43}",
        f"é.{signature}",
        "",
        "a" * 4097,
        token + "\n",
        None,
        True,
        token.encode(),
    ]
    for candidate in cases:
        assert_failure(INVALID, security.verify, candidate, now=NOW)


@pytest.mark.parametrize(
    "raw",
    [
        b"{}",
        b"[]",
        b"null",
        b"true",
        b"1",
        b"invalid-json",
        b"\xff",
        b"\xef\xbb\xbf{}",
        b"[" * 1100 + b"]" * 1100,
        json.dumps(claim_values(), sort_keys=True).encode(),
        json.dumps(claim_values()).encode("utf-16"),
        (json.dumps(claim_values())[:-1] + ',"user_id":17}').encode(),
        json.dumps(claim_values(user_id=float("nan"))).encode(),
        json.dumps(claim_values(user_id=float("inf"))).encode(),
    ],
    ids=[
        "empty-object",
        "array",
        "null",
        "bool",
        "number",
        "broken-json",
        "non-utf8",
        "bom",
        "deep-json",
        "whitespace-json",
        "utf16",
        "duplicate-field",
        "nan",
        "infinity",
    ],
)
def test_signed_noncanonical_or_malformed_json_fails_safely(security, raw):
    assert_failure(INVALID, security.verify, sign_raw(raw), now=NOW)


def test_mint_is_bounded_and_maps_claim_errors_to_finite_failures(security):
    for overrides in (
        {"user_id": 10**3000},
        {"user_id": 0},
        {"token_version": -1},
        {"item_id": -1},
        {"kind": "pdf-document"},
        {"variant": "document"},
        {"revision": ""},
        {"validator": CURRENT},
        {"token_expires_at": None},
        {"now": -1},
    ):
        assert_failure(INVALID, mint, security, **overrides)


def test_real_clock_default_is_only_used_when_now_is_absent(security, monkeypatch):
    monkeypatch.setattr(security_module.time, "time", lambda: NOW)
    token = mint(security, now=None).value.get_secret_value()
    assert security.verify(token).issued_at == NOW
    security.authenticate_service(CURRENT)
    assert mint(security, now=0, token_expires_at=1).expires_at == 1


@pytest.mark.parametrize(
    "field,value",
    [
        ("SECRET_KEY", "different-backend-only-secret-123456789"),
        ("CONTENT_DELIVERY_DEPLOYMENT_ID", "different-deployment-001"),
        ("CONTENT_DELIVERY_CLOUDFLARE_URL", "https://different.example.com"),
    ],
)
def test_capabilities_cannot_cross_backend_deployment_or_audience(
    security, configured, field, value
):
    token = mint(security).value.get_secret_value()
    other = DeliverySecurity(configured(**{field: value}))
    assert_failure(INVALID, other.verify, token, now=NOW)


@pytest.mark.parametrize(
    "key",
    [
        BACKEND_KEY.encode(),
        CURRENT.encode(),
        PREVIOUS.encode(),
        hmac.digest(CURRENT.encode(), KEY_CONTEXT, "sha256"),
        hmac.digest(PREVIOUS.encode(), KEY_CONTEXT, "sha256"),
        hmac.digest(BACKEND_KEY.encode(), b"another-domain", "sha256"),
    ],
    ids=[
        "raw-backend",
        "raw-service",
        "raw-previous",
        "derived-service",
        "derived-previous",
        "wrong-domain",
    ],
)
def test_only_domain_separated_backend_key_can_sign(security, key):
    assert_failure(INVALID, security.verify, sign_claims(claim_values(), key), now=NOW)


# Service credential rotation cannot rotate, extend or mint account capabilities.
def test_disabling_delivery_retires_an_existing_capability(security, configured):
    token = mint(security).value.get_secret_value()
    disabled = DeliverySecurity(configured(CONTENT_DELIVERY_BACKEND="server"))
    assert_failure(RETIRED, disabled.verify, token, now=NOW)
    assert_failure(RETIRED, disabled.authenticate_service, CURRENT, now=NOW)
    assert_failure(RETIRED, mint, disabled)


def test_service_rotation_does_not_change_capabilities_or_auth_expiry(
    security, configured
):
    issued = mint(security, token_expires_at=NOW + 100)
    rotated = DeliverySecurity(
        configured(
            CONTENT_DELIVERY_SERVICE_SECRET=PREVIOUS,
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS=CURRENT,
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=NOW + 50,
        )
    )
    token = issued.value.get_secret_value()
    assert rotated.verify(token, now=NOW + 99).expires_at == NOW + 100
    assert mint(rotated, token_expires_at=NOW + 100).value == issued.value
    assert_failure(EXPIRED, rotated.verify, token, now=NOW + 100)


def test_service_rotation_exact_expiry_and_fixed_digest_comparisons(
    configured, monkeypatch
):
    security = DeliverySecurity(
        configured(
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS=PREVIOUS,
            CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=NOW + 10,
        )
    )
    comparisons = []
    original = hmac.compare_digest

    def compare(left, right):
        comparisons.append((left, right))
        assert type(left) is bytes and len(left) == 32
        assert type(right) is bytes and len(right) == 32
        return original(left, right)

    monkeypatch.setattr(security_module.hmac, "compare_digest", compare)
    for checked_at in (NOW, NOW + 9, NOW + 10, NOW + 11):
        comparisons.clear()
        security.authenticate_service(CURRENT, now=checked_at)
        assert len(comparisons) == 2
        assert comparisons[0] == (hashlib.sha256(CURRENT.encode()).digest(),) * 2
        comparisons.clear()
        if checked_at < NOW + 10:
            security.authenticate_service(PREVIOUS, now=checked_at)
        else:
            assert_failure(
                DENIED, security.authenticate_service, PREVIOUS, now=checked_at
            )
        assert len(comparisons) == 2
    comparisons.clear()
    assert_failure(DENIED, security.authenticate_service, "wrong" * 8, now=NOW)
    assert len(comparisons) == 2


def test_absent_previous_still_compares_two_fixed_digests(security, monkeypatch):
    sizes = []
    original = hmac.compare_digest

    def compare(left, right):
        sizes.append((len(left), len(right)))
        return original(left, right)

    monkeypatch.setattr(security_module.hmac, "compare_digest", compare)
    assert_failure(DENIED, security.authenticate_service, PREVIOUS, now=NOW)
    assert sizes == [(32, 32), (32, 32)]


@pytest.mark.parametrize(
    "header",
    [
        None,
        "",
        "short",
        "x" * 257,
        "é" * 129,
        "\ud800" * 32,
        "wrong" * 8,
        " " + CURRENT,
        CURRENT + " ",
        "Bearer " + CURRENT,
        True,
        b"not-a-string",
    ],
)
def test_bad_service_credentials_fail_closed_and_redacted(security, header):
    error = assert_failure(DENIED, security.authenticate_service, header, now=NOW)
    assert CURRENT not in repr(error)


def test_access_jwts_and_capabilities_are_not_service_credentials(security):
    header = encode(b'{"alg":"HS256","typ":"JWT"}')
    body = encode(
        json.dumps({"sub": "17", "exp": NOW + 300, "token_version": 4}).encode()
    )
    signature = encode(
        hmac.digest(BACKEND_KEY.encode(), f"{header}.{body}".encode(), "sha256")
    )
    jwt = f"{header}.{body}.{signature}"
    token = mint(security).value.get_secret_value()
    for credential in (jwt, "Bearer " + jwt, token, "Bearer " + token):
        assert_failure(DENIED, security.authenticate_service, credential, now=NOW)
    assert_failure(INVALID, security.verify, jwt, now=NOW)


@pytest.mark.parametrize("now", [True, False, 1.0, "1", -1])
def test_verify_and_service_clock_injection_is_strict(security, now):
    token = mint(security).value.get_secret_value()
    assert_failure(INVALID, security.verify, token, now=now)
    assert_failure(DENIED, security.authenticate_service, CURRENT, now=now)


def test_security_snapshot_and_all_representations_are_redacted(configured):
    config = configured(
        CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS=PREVIOUS,
        CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT=NOW + 20,
    )
    security = DeliverySecurity(config)
    issued = mint(security)
    token = issued.value.get_secret_value()
    for representation in (
        repr(config),
        str(config),
        repr(security),
        repr(issued),
        str(issued),
    ):
        for secret in (CURRENT, PREVIOUS, BACKEND_KEY, token):
            assert secret not in representation
    config.CONTENT_DELIVERY_CLOUDFLARE_URL = "https://changed.example.com"
    config.CONTENT_DELIVERY_SERVICE_SECRET = SecretStr(
        "changed-service-secret-12345678901"
    )
    config.SECRET_KEY = "changed-backend-secret-12345678901"
    assert security.edge_url == ORIGIN
    security.authenticate_service(CURRENT, now=NOW)
    assert security.verify(token, now=NOW).issued_at == NOW
    with pytest.raises(AttributeError):
        security.enabled = False


def test_errors_only_expose_finite_codes():
    for code in (INVALID, EXPIRED, DENIED, RETIRED):
        assert str(DeliverySecurityError(code)) == code
    for value in (CURRENT, None, {"secret": CURRENT}):
        error = DeliverySecurityError(value)
        assert error.code == INVALID
        assert CURRENT not in repr(error)
