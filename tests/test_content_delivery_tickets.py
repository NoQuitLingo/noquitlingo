"""Offline delivery signatures and bounded optional transport, without IO."""

import base64
import gzip
import hashlib
import json
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from pydantic import ValidationError
import pytest

from app.models.content.content_delivery_schemas import (
    DeliveryAuthorityResponse,
    DeliverySource,
)
from app.services.content.core.content_delivery_tickets import (
    DeliveryTicketClaims,
    DeliveryTicketError,
    DeliveryTicketSigner,
    DeliveryTicketTooLarge,
    MAX_TICKET_CHARS,
    prepare_ticket_context,
)
from app.services.content.core.local_retention import local_retention_headers

NOW = 1_700_000_000
BACKEND = b"synthetic-offline-ticket-backend-key-0001"
DEPLOYMENT = "synthetic-offline-deployment"
ORIGIN = "https://delivery.example.test"


def decode(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def signer():
    return DeliveryTicketSigner(BACKEND, deployment_id=DEPLOYMENT, audience=ORIGIN)


def claims(**updates):
    digest = "a" * 64
    source = DeliverySource(
        url=(
            "https://s3.us-west-004.backblazeb2.com/synthetic-bucket/lumoralingo/objects/"
            + "b" * 32
            + "?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=synthetic%2F20231114%2Fus-west-004%2Fs3%2Faws4_request"
            + "&X-Amz-Date=20231114T221320Z&X-Amz-Expires=300&X-Amz-SignedHeaders=host%3Bif-match&X-Amz-Signature="
            + "c" * 64
        ),
        headers={"If-Match": '"source-etag"'},
        etag='"source-etag"',
        version_id=None,
        expires_at=NOW + 300,
    )
    authority = DeliveryAuthorityResponse(
        cache_key="d" * 64,
        cache_mode="complete-image",
        status_code=200,
        headers={
            **local_retention_headers(
                key="book-cover/23/cover-thumb", revision="sha256:" + digest
            ),
            "Content-Encoding": "identity",
            "X-Content-Type-Options": "nosniff",
            "Accept-Ranges": "bytes",
            "ETag": '"' + digest + '"',
            "Content-Type": "image/webp",
            "Content-Length": "12",
        },
        object_size=12,
        object_sha256=digest,
        body_length=12,
        source=source,
    )
    values = dict(
        version=3,
        deployment_id=DEPLOYMENT,
        audience=ORIGIN,
        user_id=17,
        token_version=7,
        kind="book-cover",
        item_id=23,
        variant="cover-thumb",
        revision="sha256:" + digest,
        validator=digest,
        issued_at=NOW,
        expires_at=NOW + 300,
        authority=authority,
        context=None,
    )
    return DeliveryTicketClaims(**(values | updates))


def test_ticket_is_locally_verifiable_without_backend_or_minting_key():
    owner = signer()
    issued = owner.mint(claims())
    token = issued.value.get_secret_value()
    header, payload, signature = token.split(".")
    public = owner.public_key
    assert len(decode(public["key"])) == 32
    assert public["kid"] == hashlib.sha256(decode(public["key"])).hexdigest()[:16]
    assert json.loads(decode(header)) == {
        "alg": "EdDSA",
        "typ": "noquitlingo-delivery+jwt",
        "kid": public["kid"],
    }
    Ed25519PublicKey.from_public_bytes(decode(public["key"])).verify(
        decode(signature), f"{header}.{payload}".encode("ascii")
    )
    assert owner.verify(token, now=NOW) == claims()
    assert owner.verify(token, now=NOW + 299) == claims()
    assert issued.expires_at == NOW + 300
    assert token not in repr(issued)
    assert BACKEND.decode() not in token
    with pytest.raises(DeliveryTicketError, match="capability_expired"):
        owner.verify(token, now=NOW + 300)


def test_python_frozen_signature_vector():
    vector = json.loads(
        (
            Path(__file__).parent / "fixtures/content_delivery/offline_ticket_v3.json"
        ).read_text(encoding="utf-8")
    )
    owner = signer()
    assert vector["public_key"] == owner.public_key
    assert vector["ticket"] == owner.mint(claims()).value.get_secret_value()
    assert owner.verify(vector["ticket"], now=vector["now"]) == claims()
    payload = json.loads(decode(vector["ticket"].split(".")[1]))
    expected_retention = local_retention_headers(
        key="book-cover/23/cover-thumb", revision=claims().revision
    )
    assert {
        name: payload["authority"]["headers"][name] for name in expected_retention
    } == expected_retention


@pytest.mark.parametrize("part", [0, 1, 2])
def test_tampering_any_jws_segment_fails(part):
    owner = signer()
    pieces = owner.mint(claims()).value.get_secret_value().split(".")
    original = pieces[part]
    pieces[part] = ("B" if original[0] != "B" else "C") + original[1:]
    with pytest.raises(DeliveryTicketError, match="invalid_capability"):
        owner.verify(".".join(pieces), now=NOW)


@pytest.mark.parametrize(
    "value",
    [None, "", "x", "a.b.c.d", "x" * (MAX_TICKET_CHARS + 1), "☃.a.b"],
    ids=["null", "empty", "single-segment", "extra-segment", "oversize", "unicode"],
)
def test_malformed_tickets_have_finite_safe_errors(value):
    with pytest.raises(DeliveryTicketError) as caught:
        signer().verify(value, now=NOW)
    assert str(caught.value) == "content.delivery.invalid_capability"
    assert (
        repr(caught.value)
        == "DeliveryTicketError('content.delivery.invalid_capability')"
    )


@pytest.mark.parametrize(
    "change",
    [
        {"version": True},
        {"version": 1},
        {"user_id": True},
        {"user_id": 0},
        {"item_id": 2**31},
        {"token_version": -1},
        {"variant": "document"},
        {"kind": "pdf-document", "variant": "document"},
        {"issued_at": NOW - 1},
        {"expires_at": NOW},
        {"expires_at": NOW + 301},
        {"validator": "a"},
        {"unexpected": "field"},
    ],
)
def test_scope_and_interval_reject_invalid_combinations(change):
    with pytest.raises(ValidationError):
        claims(**change)


@pytest.mark.parametrize(
    "other",
    [
        {"backend_key": b"different-synthetic-backend-key-0001"},
        {"deployment_id": "different-offline-deployment"},
        {"audience": "https://another.example.test"},
    ],
)
def test_key_deployment_and_audience_are_not_interchangeable(other):
    token = signer().mint(claims()).value.get_secret_value()
    values = (
        dict(backend_key=BACKEND, deployment_id=DEPLOYMENT, audience=ORIGIN) | other
    )
    with pytest.raises(DeliveryTicketError):
        DeliveryTicketSigner(**values).verify(token, now=NOW)


def test_future_ticket_is_not_accepted():
    with pytest.raises(DeliveryTicketError, match="invalid_capability"):
        signer().verify(signer().mint(claims()).value.get_secret_value(), now=NOW - 1)


def test_source_may_not_outlive_or_precede_ticket_expiry():
    for expiry in (NOW + 299, NOW + 301):
        original = claims().authority
        changed = original.model_copy(
            update={"source": original.source.model_copy(update={"expires_at": expiry})}
        )
        with pytest.raises(ValidationError):
            claims(authority=changed)


def test_context_is_exact_bounded_gzip_not_a_new_book_format_limit():
    body = b'{"fixture":"' + "English 文本".encode() * 1000 + b'"}'
    context = prepare_ticket_context(body)
    assert gzip.decompress(decode(context.data)) == body
    assert context.decoded_length == len(body)
    assert context.sha256 == hashlib.sha256(body).hexdigest()
    assert context == prepare_ticket_context(body)
    for invalid in (b"", b"x" * (256 * 1024 + 1)):
        with pytest.raises(DeliveryTicketTooLarge):
            prepare_ticket_context(invalid)


def test_valid_uncompressible_context_uses_optional_server_profile():
    # Deterministic varied bytes, not an allocation test based on random data.
    body = b"".join(hashlib.sha256(str(i).encode()).digest() for i in range(4000))
    with pytest.raises(DeliveryTicketTooLarge):
        prepare_ticket_context(body)


def test_nonchapter_ticket_cannot_carry_context():
    with pytest.raises(ValidationError):
        claims(context=prepare_ticket_context(b"{}"))


def test_ticket_signer_refuses_oversized_valid_envelope():
    original = claims().authority
    large_source = original.source.model_copy(
        update={"url": "https://synthetic.invalid/" + "x" * 25000}
    )
    large = original.model_copy(update={"source": large_source})
    with pytest.raises(DeliveryTicketTooLarge):
        signer().mint(claims(authority=large))
