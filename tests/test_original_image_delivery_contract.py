# ruff: noqa: F811 -- reuse hermetic security fixtures
"""Strict original-image scopes and embedded whole/ZIP Ed25519 ticket plans."""

from pydantic import TypeAdapter, ValidationError
import pytest

from app.models.content.content_delivery_schemas import (
    DeliveryAuthorityResponse,
    DeliveryAuthorityResult,
    DeliveryResolveRequest,
    OriginalImageSelection,
    WholeOriginalImageAuthorityResponse,
    ZipMemberImageAuthorityResponse,
)
from app.services.content.core.content_delivery_security import DeliverySecurityError
from app.services.content.core.content_delivery_tickets import (
    DeliveryTicketClaims,
    DeliveryTicketScope,
)
from tests.test_content_delivery_security import (
    NOW,
    configured,  # noqa: F401
    scope_values,
    security,  # noqa: F401
    settings_type,  # noqa: F401
    source_plan,
)

VALID_VARIANTS = ("pages/0", "pages/1", "pages/9999", "images/" + "a0" * 32)
INVALID_VARIANTS = (
    "pages/00",
    "pages/01",
    "pages/-1",
    "pages/+1",
    "pages/10000",
    "pages/١",
    "pages/1/",
    "pages/0\n",
    "pages/0?key=x",
    "pages%2F0",
    "images/" + "A" * 64,
    "images/" + "a" * 63,
    "images/" + "a" * 65,
    "images/" + "g" * 64,
    "cover-thumb",
    "cover-large",
    "cover",
    "document",
    "source",
    "resources",
    "chapters/0",
    "../pages/0",
    "https://host/pages/0",
)


def image_claim_values(**changes):
    values = scope_values(
        **{
            "kind": "original-image",
            "variant": "pages/0",
            "expires_at": NOW + 17,
            **changes,
        }
    )
    plan = source_plan(expires_at=values["expires_at"]).model_dump()
    plan["representation"] = {
        "book-cover": "whole-object-v1",
        "original-image": "whole-original-image-v1",
        "pdf-document": "whole-pdf-v1",
    }[values["kind"]]
    if values["kind"] == "pdf-document":
        plan["cache_mode"] = "bypass"
    return {**values, "authority": plan, "context": None}


@pytest.mark.parametrize("variant", VALID_VARIANTS)
def test_original_selection_and_capability_preserve_exact_scope_and_expiry(
    security, variant
):
    selection = OriginalImageSelection(item_id=29, variant=variant)
    resolved = DeliveryResolveRequest.model_validate(
        {"selection": selection.model_dump()}
    )
    assert resolved.selection == selection and selection.revision is None
    expected = DeliveryTicketClaims(**image_claim_values(variant=variant))
    scope = DeliveryTicketScope(**expected.model_dump(exclude={"authority", "context"}))
    issued = security.mint(scope, expected.authority)
    claims = security.verify(issued.value.get_secret_value(), now=NOW + 1)
    assert claims.kind == "original-image" and claims.variant == variant
    assert (claims.issued_at, claims.expires_at, claims.token_version) == (
        NOW,
        NOW + 17,
        4,
    )
    assert security.verify(issued.value.get_secret_value(), now=NOW + 16) == claims
    with pytest.raises(DeliverySecurityError, match="capability_expired"):
        security.verify(issued.value.get_secret_value(), now=NOW + 17)


@pytest.mark.parametrize("variant", INVALID_VARIANTS)
def test_original_variants_are_exact_in_json_and_signed_claims(security, variant):
    with pytest.raises(ValidationError):
        OriginalImageSelection(item_id=29, variant=variant)
    values = image_claim_values(variant=variant)
    with pytest.raises(ValidationError):
        DeliveryTicketClaims.model_validate(values)


@pytest.mark.parametrize("kind", ["book-cover", "pdf-document", "original-image"])
@pytest.mark.parametrize(
    "variant", ["cover-thumb", "document", "pages/0", "images/" + "a" * 64]
)
def test_kind_specific_rules_do_not_confuse_ticket_scopes(kind, variant):
    valid = (
        (kind == "book-cover" and variant == "cover-thumb")
        or (kind == "pdf-document" and variant == "document")
        or (kind == "original-image" and variant.startswith(("pages/", "images/")))
    )
    values = image_claim_values(kind=kind, variant=variant)
    request = {"selection": {"kind": kind, "item_id": 1, "variant": variant}}
    if valid:
        assert DeliveryTicketClaims.model_validate(values).variant == variant
        assert (
            DeliveryResolveRequest.model_validate(request).selection.variant == variant
        )
    else:
        with pytest.raises(ValidationError):
            DeliveryTicketClaims.model_validate(values)
        with pytest.raises(ValidationError):
            DeliveryResolveRequest.model_validate(request)


@pytest.mark.parametrize(
    "changes",
    [
        {"item_id": 0},
        {"item_id": -1},
        {"item_id": 2**31},
        {"item_id": True},
        {"item_id": "1"},
        {"revision": "private/path"},
        {"revision": "x" * 201},
        {"variant": None},
        {"provider_key": "private"},
        {"member": {"offset": 1}},
    ],
)
def test_original_selection_is_strict_and_contains_no_physical_controls(changes):
    with pytest.raises(ValidationError):
        OriginalImageSelection.model_validate(
            {"item_id": 1, "variant": "pages/0", **changes}
        )


def wire(**changes):
    return {
        "version": 1,
        "representation": "zip-member-image-v1",
        "cache_key": "a" * 64,
        "cache_mode": "complete-image",
        "status_code": 200,
        "headers": {"Accept-Ranges": "none", "Content-Length": "100"},
        "object_size": 300,
        "object_sha256": "b" * 64,
        "body_length": 100,
        "source": None,
        "member": {
            "kind": "zip_member",
            "method": "deflate",
            "offset": 50,
            "length": 80,
            "decoded_length": 100,
            "crc32": 123,
        },
        **changes,
    }


def test_zip_union_adds_only_the_member_wire_and_keeps_named_whole_constructor():
    raw = wire()
    member = TypeAdapter(DeliveryAuthorityResult).validate_python(raw)
    assert isinstance(member, ZipMemberImageAuthorityResponse)
    assert member.model_dump() == raw
    old = {key: value for key, value in raw.items() if key != "member"}
    old["representation"] = "whole-object-v1"
    whole = DeliveryAuthorityResponse(**old)
    assert whole.model_dump() == old
    assert TypeAdapter(DeliveryAuthorityResult).validate_python(old) == whole
    assert "member" not in whole.model_dump()
    original_wire = {**old, "representation": "whole-original-image-v1"}
    original = TypeAdapter(DeliveryAuthorityResult).validate_python(original_wire)
    assert isinstance(original, WholeOriginalImageAuthorityResponse)
    assert original.model_dump() == original_wire
    assert set(original.model_dump()) == set(whole.model_dump())
    with pytest.raises(ValidationError):
        DeliveryAuthorityResponse.model_validate(original_wire)
    with pytest.raises(ValidationError):
        DeliveryAuthorityResponse.model_validate(raw)
    with pytest.raises(ValidationError):
        ZipMemberImageAuthorityResponse.model_validate(old)
    unchanged = ZipMemberImageAuthorityResponse.model_validate(
        wire(status_code=304, cache_mode="bypass", body_length=0)
    )
    assert unchanged.source is None


@pytest.mark.parametrize(
    "changes",
    [
        {"version": True},
        {"version": "1"},
        {"status_code": 206},
        {"body_length": 80},
        {"cache_mode": "bypass"},
        {"object_size": 129},
        {"status_code": 304, "body_length": 0},
        {"extra": None},
    ],
)
def test_zip_plan_rejects_wrong_wire_or_identity_bounds(changes):
    with pytest.raises(ValidationError):
        ZipMemberImageAuthorityResponse.model_validate(wire(**changes))


@pytest.mark.parametrize(
    "changes",
    [
        {"kind": "object"},
        {"method": "gzip"},
        {"method": "stored"},
        {"offset": -1},
        {"offset": True},
        {"length": 0},
        {"length": "80"},
        {"decoded_length": 0},
        {"length": 2 * 1024**2 + 1},
        {"decoded_length": 2 * 1024**2 + 1},
        {"crc32": -1},
        {"crc32": 2**32},
    ],
)
def test_zip_physical_map_is_strict_and_bounded(changes):
    value = wire()
    value["member"].update(changes)
    with pytest.raises(ValidationError):
        ZipMemberImageAuthorityResponse.model_validate(value)
