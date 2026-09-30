# ruff: noqa: F811 -- reuse hermetic security fixtures
"""Optional chapter DTOs and signed scope; no dotenv, credentials, IO or routes."""

import json

from pydantic import TypeAdapter, ValidationError
import pytest

from app.models.content.content_delivery_schemas import (
    ChapterContextRequest,
    ChapterCoreProjectionControls,
    ChapterCoreResolution,
    ChapterCoreScope,
    ChapterCoreSelection,
    DeliveryAuthorityResponse,
    DeliveryAuthorityResult,
    DeliveryResolution,
    DeliveryResolveRequest,
    DeliverySelection,
    PackedChapterCoreAuthorityResponse,
)
from app.models.content.content_publication_schemas import GzipMemberDelivery
from app.services.content.core.content_delivery_security import DeliveryCapabilityClaims
from tests.test_content_delivery_security import (
    BACKEND_KEY,
    CURRENT,
    EXPIRED,
    INVALID,
    NOW,
    assert_failure,
    claim_values,
    configured,  # noqa: F401
    mint,
    security,  # noqa: F401
    settings_type,  # noqa: F401
    sign_claims,
    sign_raw,
)

REVISION = "a" * 64
BINDING = "b" * 64
CONTEXT_KEY = "c" * 64
MAX_ITEM_ID = 2**31 - 1
MAX_SAFE_INT = 2**53 - 1
MAX_MEMBER = 1024 * 1024


def scope_values(**changes):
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
        **scope_values(),
        **changes,
    }


def controls_values(**changes):
    return {
        "artifact_key": REVISION,
        "item_id": 29,
        "filename": "synthetic book.epub",
        "chapter_index": 7,
        **scope_values(),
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
            "expires_at": NOW + 60,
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
            "expires_at": NOW + 300,
        },
        "server": {
            "url": "/api/content/reading/core?source_id=synthetic",
            "authorization": "session",
            "capability": None,
            "expires_at": None,
        },
        **changes,
    }


def context_values(**changes):
    return {
        "version": 1,
        "capability": "private-test-capability",
        "context_key": CONTEXT_KEY,
        **changes,
    }


MODEL_CASES = [
    pytest.param(ChapterCoreScope, scope_values, id="scope"),
    pytest.param(ChapterCoreSelection, selection_values, id="selection"),
    pytest.param(ChapterCoreProjectionControls, controls_values, id="controls"),
    pytest.param(ChapterCoreResolution, resolution_values, id="resolution"),
    pytest.param(ChapterContextRequest, context_values, id="context"),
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


@pytest.mark.parametrize("model,values", MODEL_CASES[:3])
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


@pytest.mark.parametrize("model,values", MODEL_CASES[:3])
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
    assert set(ChapterCoreProjectionControls.model_fields) == {
        "artifact_key",
        "item_id",
        "filename",
        "chapter_index",
        "source_id",
        "requested_source_id",
        "classification_sentence_count",
        "include_sentences",
    }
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


@pytest.mark.parametrize("model,values", MODEL_CASES[3:])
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
        (ChapterContextRequest, context_values, "context_key"),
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
        {"variant": "document"},
        {"variant": "cover-thumb"},
        {"variant": "core "},
        {"variant": "CORE"},
        {"variant": None},
        {"variant": b"core"},
        {"kind": "book-cover"},
        {"kind": "chapters"},
        {"kind": b"chapter-core"},
    ],
)
def test_selection_has_only_chapter_core_representations(changes):
    with pytest.raises(ValidationError):
        ChapterCoreSelection(**selection_values(**changes))


def test_chapter_selection_stays_out_of_existing_generic_read_and_resolve():
    raw = selection_values()
    selection = ChapterCoreSelection(**raw)
    for candidate in (raw, selection):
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
    # A descriptor binding is not the HTTP body validator used by old DTOs.
    with pytest.raises(ValidationError):
        ChapterCoreResolution(**{**resolution, "validator": binding})


def test_packed_plan_adds_only_an_authority_representation_with_exact_member_names():
    raw = authority_values()
    plan = TypeAdapter(DeliveryAuthorityResult).validate_python(raw)
    assert isinstance(plan, PackedChapterCoreAuthorityResponse)
    assert plan.model_dump() == raw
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
        {"controls": {**controls_values(), "include_sentences": 1}},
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
        {"length": 0},
        {"length": -1},
        {"length": MAX_MEMBER + 1},
        {"length": True},
        {"length": "80"},
        {"length": 80.0},
        {"decoded_length": 0},
        {"decoded_length": -1},
        {"decoded_length": MAX_MEMBER + 1},
        {"decoded_length": True},
        {"decoded_length": "100"},
        {"decoded_length": 100.0},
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


def test_context_request_retains_full_capability_budget_and_redacts_repr():
    for size in (1, 4096):
        capability = "x" * size
        request = ChapterContextRequest(**context_values(capability=capability))
        assert request.capability == capability
        assert "capability=" not in repr(request)
    for value in ("", "x" * 4097, b"token", True, None):
        with pytest.raises(ValidationError):
            ChapterContextRequest(**context_values(capability=value))


def chapter_claim_values(**changes):
    return claim_values(
        **{
            "kind": "chapter-core",
            "variant": "core",
            "revision": REVISION,
            "chapter": scope_values(),
            **changes,
        }
    )


def mint_chapter(security, **changes):
    return mint(
        security,
        **{
            "kind": "chapter-core",
            "variant": "core",
            "revision": REVISION,
            "chapter": ChapterCoreScope(**scope_values()),
            **changes,
        },
    )


@pytest.mark.parametrize("variant", ["core", "core-sentences"])
def test_scoped_capability_round_trip_binds_both_ids_and_preserves_auth_expiry(
    security, variant
):
    issued = mint_chapter(security, variant=variant, token_expires_at=NOW + 17)
    token = issued.value.get_secret_value()
    expected = chapter_claim_values(variant=variant, expires_at=NOW + 17)
    assert token == sign_claims(expected)
    assert len(token) <= 4096 and issued.expires_at == NOW + 17
    claims = security.verify(token, now=NOW)
    assert claims.model_dump() == expected
    assert isinstance(claims.chapter, ChapterCoreScope)
    assert claims.chapter.source_id != claims.chapter.requested_source_id
    assert security.verify(token, now=NOW + 16) == claims
    assert_failure(EXPIRED, security.verify, token, now=NOW + 17)
    with pytest.raises(ValidationError):
        claims.chapter.source_id = "different"


@pytest.mark.parametrize(
    "changes",
    [
        {"chapter": scope_values(source_id="epub:changed-canonical@u8:7")},
        {"chapter": scope_values(requested_source_id="epub:changed-alias:7")},
        {
            "chapter": scope_values(
                source_id=scope_values()["requested_source_id"],
                requested_source_id=scope_values()["source_id"],
            )
        },
        {"variant": "core-sentences"},
        {"item_id": 30},
        {"revision": "d" * 64},
        {"validator": "e" * 64},
    ],
    ids=[
        "canonical",
        "requested-alias",
        "swapped-identities",
        "sentences",
        "item",
        "revision",
        "binding",
    ],
)
def test_every_output_varying_scope_is_hmac_bound(security, changes):
    token = mint_chapter(security).value.get_secret_value()
    replacement = sign_claims(chapter_claim_values(**changes))
    assert replacement != token
    assert security.verify(replacement, now=NOW).model_dump() == chapter_claim_values(
        **changes
    )
    tampered = replacement.split(".")[0] + "." + token.split(".")[1]
    assert_failure(INVALID, security.verify, tampered, now=NOW)


@pytest.mark.parametrize(
    "changes",
    [
        {"chapter": None},
        {"chapter": {}},
        {"chapter": {"source_id": "canonical"}},
        {"chapter": {"requested_source_id": "alias"}},
        {"chapter": scope_values(extra="foreign")},
        {"chapter": scope_values(source_id="")},
        {"chapter": scope_values(requested_source_id="")},
        {"chapter": scope_values(source_id="é" * 513)},
        {"chapter": scope_values(requested_source_id="a" * 1025)},
        {"chapter": scope_values(source_id="\ud800")},
        {"chapter": scope_values(requested_source_id="\udfff")},
        {"chapter": scope_values(source_id=True)},
        {"chapter": "scope"},
        {"item_id": 0},
        {"item_id": MAX_ITEM_ID + 1},
        {"item_id": True},
        {"item_id": "29"},
        {"item_id": 29.0},
        {"revision": "publication-revision-1"},
        {"revision": "A" * 64},
        {"revision": "sha256:" + REVISION},
        {"revision": REVISION + "\n"},
        {"variant": "cover-thumb"},
        {"variant": "document"},
        {"variant": "pages/0"},
    ],
)
def test_invalid_chapter_scopes_fail_as_finite_errors_for_mint_and_verify(
    security, changes
):
    assert_failure(INVALID, mint_chapter, security, **changes)
    values = chapter_claim_values(**changes)
    with pytest.raises(ValidationError):
        DeliveryCapabilityClaims.model_validate(values)
    assert_failure(INVALID, security.verify, sign_claims(values), now=NOW)


def test_missing_scope_is_invalid_for_signed_chapters_and_old_mint_signature(security):
    values = chapter_claim_values()
    del values["chapter"]
    assert_failure(INVALID, security.verify, sign_claims(values), now=NOW)
    assert_failure(
        INVALID, mint, security, kind="chapter-core", variant="core", revision=REVISION
    )
    issued = mint_chapter(security, item_id=MAX_ITEM_ID)
    assert (
        security.verify(issued.value.get_secret_value(), now=NOW).item_id == MAX_ITEM_ID
    )


@pytest.mark.parametrize(
    "kind,variant",
    [
        ("book-cover", "cover-thumb"),
        ("book-cover", "cover-large"),
        ("pdf-document", "document"),
        ("original-image", "pages/0"),
        ("original-image", "images/" + "a" * 64),
    ],
)
def test_legacy_payload_stays_byte_identical_and_cannot_acquire_chapter_scope(
    security, kind, variant
):
    values = claim_values(kind=kind, variant=variant)
    # An independent pre-chapter payload has no chapter key at all.
    legacy_token = sign_claims(values)
    claims = security.verify(legacy_token, now=NOW)
    assert claims.chapter is None and claims.model_dump() == values
    assert (
        mint(security, kind=kind, variant=variant).value.get_secret_value()
        == legacy_token
    )
    assert (
        mint(
            security, kind=kind, variant=variant, chapter=None
        ).value.get_secret_value()
        == legacy_token
    )
    assert "chapter" not in json.loads(claims.model_dump_json())
    assert_failure(
        INVALID,
        mint,
        security,
        kind=kind,
        variant=variant,
        chapter=ChapterCoreScope(**scope_values()),
    )
    for scope in (None, scope_values()):
        # Even a correctly signed explicit null is noncanonical legacy JSON.
        assert_failure(
            INVALID, security.verify, sign_claims({**values, "chapter": scope}), now=NOW
        )
    for chapter_variant in ("core", "core-sentences"):
        assert_failure(INVALID, mint, security, kind=kind, variant=chapter_variant)


def test_scoped_tokens_keep_the_entire_4096_budget_and_fail_closed_above_it(security):
    scope = scope_values(source_id="é" * 300, requested_source_id="a")
    values = chapter_claim_values(chapter=scope)
    raw = json.dumps(
        values, sort_keys=True, separators=(",", ":"), ensure_ascii=True
    ).encode("ascii")
    # Base64url payload plus one dot and the 43-character SHA-256 signature.
    target_raw_size = (4096 - 44) * 3 // 4
    scope["requested_source_id"] = "a" * (target_raw_size - len(raw) + 1)
    assert 1 <= len(scope["requested_source_id"]) < 1024
    issued = mint_chapter(security, chapter=ChapterCoreScope(**scope))
    token = issued.value.get_secret_value()
    assert len(token) == 4096
    assert token == sign_claims(chapter_claim_values(chapter=scope))
    assert security.verify(token, now=NOW).chapter.model_dump() == scope
    scope["requested_source_id"] += "a"
    over_budget = ChapterCoreScope(**scope)  # Valid DTO, optional route cannot mint.
    assert_failure(INVALID, mint_chapter, security, chapter=over_budget)
    assert_failure(
        INVALID,
        security.verify,
        sign_claims(chapter_claim_values(chapter=scope)),
        now=NOW,
    )


def test_signed_nested_scope_retains_unique_key_and_ascii_canonical_rules(security):
    values = chapter_claim_values(chapter=scope_values(source_id="epub:é@u8:7"))
    raw = json.dumps(
        values, sort_keys=True, separators=(",", ":"), ensure_ascii=True
    ).encode("ascii")
    assert security.verify(sign_raw(raw), now=NOW).chapter.source_id == "epub:é@u8:7"
    duplicate = raw.replace(
        b'"chapter":{', b'"chapter":{"source_id":"epub:fake@u8:7",', 1
    )
    literal_utf8 = json.dumps(
        values, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    for noncanonical in (duplicate, literal_utf8, raw + b"\n", b" " + raw):
        assert_failure(INVALID, security.verify, sign_raw(noncanonical), now=NOW)


def test_new_credential_bearing_models_and_failures_do_not_expose_secrets_in_repr(
    security,
):
    issued = mint_chapter(security)
    token = issued.value.get_secret_value()
    request = ChapterContextRequest(**context_values(capability=token))
    resolution_raw = resolution_values()
    resolution_raw["read"]["capability"] = token
    resolution = ChapterCoreResolution(**resolution_raw)
    authority = PackedChapterCoreAuthorityResponse(**authority_values())
    failure = assert_failure(INVALID, mint_chapter, security, chapter=token)
    for model in (
        security,
        issued,
        request,
        resolution,
        resolution.read,
        authority,
        authority.source,
        failure,
    ):
        for representation in (repr(model), str(model)):
            for secret in (
                token,
                CURRENT,
                BACKEND_KEY,
                "private-test-source",
                "private-test-etag",
                "private-test-version",
            ):
                assert secret not in representation
