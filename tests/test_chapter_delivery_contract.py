# ruff: noqa: F811 -- reuse hermetic security fixtures
"""Strict chapter selection, embedded plans/context and Ed25519 ticket binding."""

import json

from pydantic import TypeAdapter, ValidationError
import pytest

from app.models.content.content_delivery_schemas import (
    ChapterCoreProjectionControls,
    ChapterCoreResolution,
    ChapterCoreSelection,
    DeliveryAuthorityResponse,
    DeliveryAuthorityResult,
    DeliveryResolution,
    DeliveryResolveRequest,
    DeliverySelection,
    PackedChapterCoreAuthorityResponse,
)
from app.models.content.content_publication_schemas import GzipMemberDelivery
from app.services.content.core.content_delivery_tickets import (
    DeliveryTicketClaims,
    DeliveryTicketScope,
    prepare_ticket_context,
)
from tests.test_content_delivery_security import (
    BACKEND_KEY,
    EXPIRED,
    INVALID,
    NOW,
    assert_failure,
    configured,  # noqa: F401
    security,  # noqa: F401
    settings_type,  # noqa: F401
    scope_values as ticket_scope_values,
)

REVISION = "a" * 64
BINDING = "b" * 64
CONTEXT_KEY = "c" * 64
MAX_ITEM_ID = 2**31 - 1
MAX_SAFE_INT = 2**53 - 1
MAX_MEMBER = 1024 * 1024


def identities(**changes):
    return {
        "source_id": "epub:29@u8:7",
        "requested_source_id": "epub:requested-book-alias:7",
        **changes,
    }


def selection_values(**changes):
    return {
        "kind": "chapter-core",
        "item_id": 29,
        "variant": "core",
        "revision": REVISION,
        **identities(),
        **changes,
    }


def controls_values(**changes):
    return {
        "artifact_key": REVISION,
        "item_id": 29,
        "filename": "synthetic book.epub",
        "chapter_index": 7,
        **identities(),
        "classification_sentence_count": 17,
        "include_sentences": False,
        **changes,
    }


def authority_values(**changes):
    return {
        "version": 1,
        "representation": "packed-gzip-chapter-core-v1",
        "cache_key": BINDING,
        "cache_mode": "complete-chapter",
        "context_key": CONTEXT_KEY,
        "controls": controls_values(),
        "object_size": 200,
        "object_sha256": "d" * 64,
        "member": {
            "kind": "gzip_member",
            "offset": 50,
            "length": 80,
            "decoded_length": 100,
            "sha256": "e" * 64,
        },
        "source": {
            "url": "https://synthetic.invalid/object?signature=private-test-source",
            "method": "GET",
            "headers": {"If-Match": "private-test-etag", "Range": "bytes=50-129"},
            "etag": "private-test-etag",
            "version_id": "private-test-version",
            "expires_at": NOW + 17,
        },
        **changes,
    }


def resolution_values(**changes):
    return {
        "version": 1,
        "selection": selection_values(),
        "binding": BINDING,
        "read": {
            "url": "https://delivery.example.workers.dev/read",
            "authorization": "capability",
            "capability": "private-test-capability",
            "expires_at": NOW + 17,
        },
        "server": {
            "url": "/api/content/reading/core?source_id=synthetic",
            "authorization": "session",
            "capability": None,
            "expires_at": None,
        },
        **changes,
    }


MODEL_CASES = [
    pytest.param(ChapterCoreSelection, selection_values, id="selection"),
    pytest.param(ChapterCoreProjectionControls, controls_values, id="controls"),
    pytest.param(ChapterCoreResolution, resolution_values, id="resolution"),
    pytest.param(PackedChapterCoreAuthorityResponse, authority_values, id="authority"),
]


@pytest.mark.parametrize("model,values", MODEL_CASES)
def test_models_are_exact_frozen_strict_and_require_their_declared_inputs(
    model, values
):
    raw = values()
    parsed = model.model_validate(raw)
    assert parsed.model_dump() == raw
    assert model.model_validate_json(parsed.model_dump_json()) == parsed
    with pytest.raises(ValidationError):
        model.model_validate({**raw, "unexpected": None})
    for name, field in model.model_fields.items():
        with pytest.raises(ValidationError):
            setattr(parsed, name, getattr(parsed, name))
        if field.is_required():
            with pytest.raises(ValidationError):
                model.model_validate(
                    {key: value for key, value in raw.items() if key != name}
                )


@pytest.mark.parametrize("model,values", MODEL_CASES[:2])
@pytest.mark.parametrize("field", ["source_id", "requested_source_id"])
@pytest.mark.parametrize(
    "value",
    [
        "x",
        "a" * 1024,
        "é" * 512,
        "\U0001d11e" * 256,
        " ../book\\%2F/./e\u0301?alias=é ",
    ],
    ids=[
        "minimum",
        "ascii-limit",
        "utf8-limit",
        "astral-limit",
        "opaque-no-normalization",
    ],
)
def test_source_ids_preserve_exact_unicode_and_aliases(model, values, field, value):
    parsed = model.model_validate(values(**{field: value}))
    assert getattr(parsed, field) == value
    assert getattr(model.model_validate_json(parsed.model_dump_json()), field) == value


@pytest.mark.parametrize("model,values", MODEL_CASES[:2])
@pytest.mark.parametrize("field", ["source_id", "requested_source_id"])
@pytest.mark.parametrize(
    "value",
    [
        "",
        "a" * 1025,
        "é" * 513,
        "\U0001d11e" * 257,
        "\ud800",
        "\udfff",
        "\ud83d\ude00",
        1,
        True,
        b"id",
        None,
    ],
    ids=[
        "empty",
        "chars",
        "utf8",
        "astral",
        "high-surrogate",
        "low-surrogate",
        "surrogate-pair",
        "int",
        "bool",
        "bytes",
        "null",
    ],
)
def test_source_ids_reject_oversized_invalid_unicode_or_coercion(
    model, values, field, value
):
    with pytest.raises(ValidationError):
        model.model_validate(values(**{field: value}))


@pytest.mark.parametrize(
    "filename",
    ["", "a" * 4096, "é" * 2048, "\U0001d11e" * 1024, " ../Book\\file.epub "],
    ids=["empty", "ascii-limit", "utf8-limit", "astral-limit", "opaque"],
)
def test_filename_preserves_empty_and_exact_utf8_profile(filename):
    assert (
        ChapterCoreProjectionControls(**controls_values(filename=filename)).filename
        == filename
    )


@pytest.mark.parametrize(
    "filename",
    ["a" * 4097, "é" * 2049, "\U0001d11e" * 1025, "\ud800", "\udfff", b"file", 1, None],
    ids=[
        "chars",
        "utf8",
        "astral",
        "high-surrogate",
        "low-surrogate",
        "bytes",
        "int",
        "null",
    ],
)
def test_filename_rejects_invalid_utf8_and_coercions(filename):
    with pytest.raises(ValidationError):
        ChapterCoreProjectionControls(**controls_values(filename=filename))


@pytest.mark.parametrize(
    "model,values,field,minimum,maximum",
    [
        (ChapterCoreSelection, selection_values, "item_id", 1, MAX_ITEM_ID),
        (ChapterCoreProjectionControls, controls_values, "item_id", 1, MAX_ITEM_ID),
        (ChapterCoreProjectionControls, controls_values, "chapter_index", 0, 9999),
        (
            ChapterCoreProjectionControls,
            controls_values,
            "classification_sentence_count",
            0,
            MAX_SAFE_INT,
        ),
        (
            PackedChapterCoreAuthorityResponse,
            authority_values,
            "object_size",
            1,
            MAX_SAFE_INT,
        ),
    ],
)
def test_numeric_bounds_are_inclusive_and_never_coerce(
    model, values, field, minimum, maximum
):
    raw = values()
    if field == "object_size":
        raw["member"].update(offset=0, length=1, decoded_length=1)
    for value in (minimum, maximum):
        assert getattr(model.model_validate({**raw, field: value}), field) == value
    for value in (minimum - 1, maximum + 1, True, False, "1", 1.0, None):
        with pytest.raises(ValidationError):
            model.model_validate({**raw, field: value})


@pytest.mark.parametrize("value", [0, 1, "true", "false", "1", None])
def test_include_sentences_is_only_a_boolean(value):
    with pytest.raises(ValidationError):
        ChapterCoreProjectionControls(**controls_values(include_sentences=value))


def test_controls_keep_exact_field_set_and_both_sentence_variants():
    assert set(ChapterCoreProjectionControls.model_fields) == set(controls_values())
    for value in (True, False):
        assert (
            ChapterCoreProjectionControls(
                **controls_values(include_sentences=value)
            ).include_sentences
            is value
        )
    for variant in ("core", "core-sentences"):
        assert (
            ChapterCoreSelection(**selection_values(variant=variant)).variant == variant
        )


@pytest.mark.parametrize("model,values", MODEL_CASES[2:])
@pytest.mark.parametrize("version", [True, False, "1", 1.0, 2, None])
def test_version_is_exact_integer_one(model, values, version):
    with pytest.raises(ValidationError):
        model.model_validate(values(version=version))


@pytest.mark.parametrize(
    "model,values,field",
    [
        (ChapterCoreSelection, selection_values, "revision"),
        (ChapterCoreProjectionControls, controls_values, "artifact_key"),
        (ChapterCoreResolution, resolution_values, "binding"),
        (PackedChapterCoreAuthorityResponse, authority_values, "cache_key"),
        (PackedChapterCoreAuthorityResponse, authority_values, "context_key"),
        (PackedChapterCoreAuthorityResponse, authority_values, "object_sha256"),
    ],
)
def test_digests_are_required_lowercase_sha256(model, values, field):
    for value in (
        "",
        "A" * 64,
        "a" * 63,
        "a" * 65,
        "g" * 64,
        "a" * 64 + "\n",
        "sha256:" + REVISION,
        1,
        b"a" * 64,
        None,
    ):
        with pytest.raises(ValidationError):
            model.model_validate(values(**{field: value}))


@pytest.mark.parametrize(
    "changes",
    [
        {"variant": value}
        for value in ("document", "cover-thumb", "core ", "CORE", None, b"core")
    ]
    + [{"kind": value} for value in ("book-cover", "chapters", b"chapter-core")],
)
def test_selection_has_only_chapter_core_representations(changes):
    with pytest.raises(ValidationError):
        ChapterCoreSelection(**selection_values(**changes))


def test_chapter_selection_stays_out_of_generic_read_and_resolve():
    raw = selection_values()
    for candidate in (raw, ChapterCoreSelection(**raw)):
        with pytest.raises(ValidationError):
            TypeAdapter(DeliverySelection).validate_python(candidate)
        with pytest.raises(ValidationError):
            DeliveryResolveRequest(selection=candidate)
    with pytest.raises(ValidationError):
        DeliveryResolveRequest.model_validate_json(json.dumps({"selection": raw}))
    resolution = resolution_values()
    binding = resolution.pop("binding")
    with pytest.raises(ValidationError):
        DeliveryResolution(**resolution, validator=binding)
    with pytest.raises(ValidationError):
        ChapterCoreResolution(**{**resolution, "validator": binding})


def test_packed_plan_has_exact_member_names_and_no_projected_http_metadata():
    raw = authority_values()
    plan = TypeAdapter(DeliveryAuthorityResult).validate_python(raw)
    assert (
        isinstance(plan, PackedChapterCoreAuthorityResponse)
        and plan.model_dump() == raw
    )
    assert isinstance(plan.member, GzipMemberDelivery)
    assert set(plan.member.model_dump()) == {
        "kind",
        "offset",
        "length",
        "decoded_length",
        "sha256",
    }
    assert {"status_code", "headers", "body_length"}.isdisjoint(plan.model_dump())
    with pytest.raises(ValidationError):
        DeliveryAuthorityResponse.model_validate(raw)
    assert (
        TypeAdapter(DeliveryAuthorityResult).validate_json(plan.model_dump_json())
        == plan
    )


@pytest.mark.parametrize(
    "size,offset,length,decoded",
    [
        (1, 0, 1, 1),
        (MAX_MEMBER, 0, MAX_MEMBER, MAX_MEMBER),
        (MAX_SAFE_INT, MAX_SAFE_INT - MAX_MEMBER, MAX_MEMBER, MAX_MEMBER),
    ],
)
def test_packed_member_may_end_exactly_at_bounded_object_end(
    size, offset, length, decoded
):
    raw = authority_values(object_size=size)
    raw["member"].update(offset=offset, length=length, decoded_length=decoded)
    assert PackedChapterCoreAuthorityResponse(**raw).member.offset + length == size


@pytest.mark.parametrize(
    "changes",
    [
        {"object_size": 129},
        {"source": None},
        {"source": "url"},
        {"cache_mode": "complete-image"},
        {"cache_mode": "bypass"},
        {"representation": "whole-object-v1"},
        {"representation": "zip-member-image-v1"},
        {"status_code": 200},
        {"headers": {}},
        {"body_length": 100},
        {"controls": controls_values(include_sentences=1)},
    ],
)
def test_packed_plan_rejects_wrong_extents_and_projected_http_metadata(changes):
    with pytest.raises(ValidationError):
        PackedChapterCoreAuthorityResponse(**authority_values(**changes))


@pytest.mark.parametrize(
    "changes",
    [
        {"kind": "object"},
        {"kind": "zip_member"},
        {"offset": -1},
        {"offset": True},
        {"offset": "50"},
        {"offset": 50.0},
        {"offset": MAX_SAFE_INT},
        *(
            {field: value}
            for field in ("length", "decoded_length")
            for value in (0, -1, MAX_MEMBER + 1, True, "80", 80.0)
        ),
        {"sha256": "a" * 63},
        {"sha256": "A" * 64},
        {"sha256": b"a" * 64},
        {"compressed_length": 80},
        {"crc32": 0},
    ],
)
def test_gzip_member_is_strict_and_both_lengths_are_independently_bounded(changes):
    raw = authority_values(object_size=MAX_SAFE_INT)
    raw["member"].update(changes)
    with pytest.raises(ValidationError):
        PackedChapterCoreAuthorityResponse(**raw)


def chapter_claims(**changes):
    return DeliveryTicketClaims(
        **{
            **ticket_scope_values(
                kind="chapter-core",
                variant="core",
                revision=REVISION,
                validator=BINDING,
                expires_at=NOW + 17,
            ),
            "authority": authority_values(),
            "context": prepare_ticket_context(b'{"articles":[],"toc":[]}'),
            **changes,
        }
    )


def mint_chapter(security, claims):
    return security.mint(
        DeliveryTicketScope(**claims.model_dump(exclude={"authority", "context"})),
        claims.authority,
        context=claims.context,
    )


@pytest.mark.parametrize("variant", ["core", "core-sentences"])
def test_chapter_ticket_binds_both_ids_context_and_source_expiry(security, variant):
    claims = chapter_claims(
        variant=variant,
        authority=authority_values(
            controls=controls_values(include_sentences=variant == "core-sentences")
        ),
    )
    issued = mint_chapter(security, claims)
    token = issued.value.get_secret_value()
    assert len(token) <= 32 * 1024 and issued.expires_at == NOW + 17
    assert security.verify(token, now=NOW) == claims
    assert (
        claims.authority.controls.source_id
        != claims.authority.controls.requested_source_id
    )
    assert security.verify(token, now=NOW + 16) == claims
    assert_failure(EXPIRED, security.verify, token, now=NOW + 17)
    with pytest.raises(ValidationError):
        claims.authority.controls.source_id = "different"


@pytest.mark.parametrize(
    "field,value",
    [
        ("source_id", "epub:changed-canonical@u8:7"),
        ("requested_source_id", "epub:changed-alias:7"),
        ("filename", "different.epub"),
        ("classification_sentence_count", 18),
        ("chapter_index", 8),
    ],
)
def test_every_projection_control_is_ed25519_bound(security, field, value):
    token = mint_chapter(security, chapter_claims()).value.get_secret_value()
    changed = chapter_claims(
        authority=authority_values(controls=controls_values(**{field: value}))
    )
    replacement = mint_chapter(security, changed).value.get_secret_value()
    assert security.verify(replacement, now=NOW) == changed and replacement != token
    header, payload, _signature = replacement.split(".")
    assert_failure(
        INVALID, security.verify, f"{header}.{payload}.{token.split('.')[2]}", now=NOW
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"context": None},
        {"variant": "document"},
        {"variant": "cover-thumb"},
        {"item_id": 30},
        {"revision": "d" * 64},
        {"expires_at": NOW + 18},
        {
            "authority": authority_values(
                controls=controls_values(include_sentences=True)
            )
        },
    ],
)
def test_chapter_claims_reject_inconsistent_signed_plan(changes):
    with pytest.raises(ValidationError):
        chapter_claims(**changes)


def test_credential_bearing_models_do_not_expose_ticket_or_source(security):
    issued = mint_chapter(security, chapter_claims())
    token = issued.value.get_secret_value()
    resolution_raw = resolution_values()
    resolution_raw["read"]["capability"] = token
    resolution = ChapterCoreResolution(**resolution_raw)
    claims = security.verify(token, now=NOW)
    for model in (
        security,
        issued,
        resolution,
        resolution.read,
        claims,
        claims.authority,
        claims.authority.source,
    ):
        for representation in (repr(model), str(model)):
            for secret in (
                token,
                BACKEND_KEY,
                "private-test-source",
                "private-test-etag",
                "private-test-version",
            ):
                assert secret not in representation
