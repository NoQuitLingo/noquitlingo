"""Pure bounded context/projection evidence, not auth/cache/Worker acceptance."""

import copy
import hashlib
import json
from pathlib import Path

import pytest

from app.models.content.epub_core_context_schemas import EpubCoreContextV1
from app.services.content.core.canonical_json_stream import canonical_json_bytes
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreProjectionError,
    MAX_CONTEXT_BYTES,
    MAX_CORE_BYTES,
    MAX_INPUT_BYTES,
    MAX_TOKENS,
    bounded_canonical_json,
    prepare_core_context,
    project_context_core,
)

_FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures/content_delivery/epub_core_v1.json").read_text(
        encoding="utf-8"
    )
)
_CASES = _FIXTURE["cases"]


def _prepared(case):
    return prepare_core_context(
        canonical_json_bytes(case["directory"]),
        canonical_json_bytes(case["package"]),
        artifact_key=case["directory"]["artifact_key"],
        item_id=case["admission"]["item_id"],
    )


def _project(case, *, context=None, **changes):
    admission = case["admission"]
    arguments = dict(
        artifact_key=case["directory"]["artifact_key"],
        item_id=admission["item_id"],
        filename=admission["filename"],
        chapter_index=admission["chapter_index"],
        source_id=admission["canonical_source_id"],
        requested_source_id=admission["requested_source_id"],
        classification_sentence_count=admission["classification_sentence_count"],
        include_sentences=admission["include_sentences"],
    )
    arguments.update(changes)
    return project_context_core(
        context or _prepared(case).body,
        canonical_json_bytes(case["article"]),
        **arguments,
    )


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["id"])
def test_context_projection_matches_frozen_ordinary_and_span_core(case, monkeypatch):
    from app.services.content_providers.epub import core_projection, toc_metadata

    # The portable frozen vectors explicitly retain their historical v8
    # fallback, not whatever unit epoch the live producer currently declares.
    monkeypatch.setattr(core_projection, "EPUB_UNIT_MODEL_VERSION", 8)
    monkeypatch.setattr(toc_metadata, "EPUB_UNIT_MODEL_VERSION", 8)
    before = copy.deepcopy(case)
    context = _prepared(case)
    assert len(context.body) <= MAX_CONTEXT_BYTES
    assert hashlib.sha256(context.body).hexdigest() == context.sha256
    decoded = EpubCoreContextV1.model_validate_json(context.body)
    assert decoded.artifact_key == case["directory"]["artifact_key"]
    assert decoded.item_id == case["admission"]["item_id"]
    assert list(decoded.toc) == case["expected_core"]["metadata"]["toc"]
    body = _project(case, context=context.body)
    assert len(body) <= MAX_CORE_BYTES
    assert json.loads(body) == case["expected_core"]
    assert case == before


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["id"])
def test_context_preparation_never_constructs_provider_or_accesses_files(
    case, monkeypatch
):
    from app.services.content_providers.epub_provider import EpubProvider

    def forbidden(*args, **kwargs):
        pytest.fail("context preparation must not discover a source or touch files")

    with monkeypatch.context() as guard:
        guard.setattr(EpubProvider, "__init__", forbidden)
        guard.setattr("builtins.open", forbidden)
        guard.setattr("io.open", forbidden)
        guard.setattr(Path, "stat", forbidden)
        guard.setattr(Path, "mkdir", forbidden)
        context = _prepared(case)
    assert context.body


def test_shared_context_excludes_filename_alias_account_and_selected_article():
    case = copy.deepcopy(_CASES[0])
    context = _prepared(case)
    case["admission"]["filename"] = "renamed.epub"
    case["admission"]["requested_source_id"] = "epub:recorded-alias:0"
    case["article"]["study_highlights"] = ["PRIVATE-SENTINEL"]
    case["article"]["resume_anchor"] = "PRIVATE-SENTINEL"
    assert _prepared(case) == context
    assert set(json.loads(context.body)) == {
        "format",
        "format_version",
        "artifact_key",
        "item_id",
        "source_item_id",
        "articles",
        "toc",
        "image_aliases",
    }
    assert b"PRIVATE-SENTINEL" not in _project(case, context=context.body)
    result = json.loads(_project(case, context=context.body))
    assert result["requested_source_id"] == "epub:recorded-alias:0"
    assert result["metadata"]["filename"] == "renamed.epub"


@pytest.mark.parametrize(
    "value", [None, True, False, 0, -3, 1.25, 1e-10, {}, [], "字😀", {"a": [0, "x\n"]}]
)
def test_bounded_canonical_json_preserves_portable_values(value):
    assert bounded_canonical_json(canonical_json_bytes(value)) == value


@pytest.mark.parametrize(
    "encoded",
    [
        b"",
        b"{} ",
        b"[1,]",
        b'{"b":0,"a":1}',
        b'{"a":0,"a":1}',
        b'{"a":NaN}',
        b"01",
        b"-0",
        b"1E+10",
        b"truefalse",
        b"[[]",
        b"\xef\xbb\xbf{}",
        b'"\xff"',
        b'"\\ud800"',
        b'{"a":1e+999}',
        b'"\\u0061"',
    ],
)
def test_noncanonical_or_malformed_input_is_integrity_failure(encoded):
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(encoded)
    assert not raised.value.profile
    assert str(raised.value) == "content.resource.integrity.failed"


@pytest.mark.parametrize("value", [2**53, -(2**53), 10**40, 1e20])
def test_valid_unsafe_numbers_are_profile_refusals(value):
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(canonical_json_bytes(value))
    assert raised.value.profile


def test_depth_and_tokens_are_bounded_before_native_json_hydration(monkeypatch):
    import app.services.content.reading.epub_delivery_projection as owner

    native_loads = owner.json.loads
    hydrated = []

    def observed(encoded):
        hydrated.append(encoded)
        return native_loads(encoded)

    monkeypatch.setattr(owner.json, "loads", observed)
    assert bounded_canonical_json(b"[" * 32 + b"null" + b"]" * 32)
    assert len(hydrated) == 1
    hydrated.clear()
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(b"[" * 33 + b"null" + b"]" * 33)
    assert raised.value.profile
    assert hydrated == []
    accepted = b"[" + b",".join([b"null"] * (MAX_TOKENS - 1)) + b"]"
    assert len(bounded_canonical_json(accepted)) == MAX_TOKENS - 1
    hydrated.clear()
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(accepted[:-1] + b",null]")
    assert raised.value.profile
    assert hydrated == []


def test_object_keys_count_towards_token_limit(monkeypatch):
    import app.services.content.reading.epub_delivery_projection as owner

    monkeypatch.setattr(owner, "MAX_TOKENS", 5)
    assert bounded_canonical_json(b'{"a":0,"b":1}') == {"a": 0, "b": 1}
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(b'{"a":0,"b":[1]}')
    assert raised.value.profile


def test_input_byte_bound_is_profile_refusal():
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(b'"' + b"x" * MAX_INPUT_BYTES + b'"')
    assert raised.value.profile
    assert bounded_canonical_json(b"null", maximum=4) is None
    with pytest.raises(EpubCoreProjectionError) as raised:
        bounded_canonical_json(b"null", maximum=3)
    assert raised.value.profile


@pytest.mark.parametrize(
    "change",
    [
        {"artifact_key": "f" * 64},
        {"item_id": 42},
        {"chapter_index": -1},
        {"chapter_index": True},
        {"chapter_index": 10000},
        {"source_id": "epub:foreign@u8:0"},
        {"include_sentences": 1},
        {"classification_sentence_count": -1},
    ],
)
def test_context_and_selected_identity_fail_closed(change):
    with pytest.raises(EpubCoreProjectionError) as raised:
        _project(_CASES[0], **change)
    assert not raised.value.profile


def test_context_revision_mismatch_is_not_profile_refusal():
    case = _CASES[0]
    with pytest.raises(EpubCoreProjectionError) as raised:
        prepare_core_context(
            canonical_json_bytes(case["directory"]),
            canonical_json_bytes(case["package"]),
            artifact_key="f" * 64,
            item_id=case["admission"]["item_id"],
        )
    assert not raised.value.profile


def test_selected_descriptor_cannot_change_under_context():
    case = copy.deepcopy(_CASES[0])
    context = _prepared(case).body
    case["article"]["title"] = "Different chapter"
    with pytest.raises(EpubCoreProjectionError) as raised:
        _project(case, context=context)
    assert not raised.value.profile


def test_legacy_model_coercion_is_refused_but_invalid_span_is_corruption():
    case = copy.deepcopy(_CASES[0])
    case["article"]["blocks"][0]["level"] = "2"
    with pytest.raises(EpubCoreProjectionError) as raised:
        _project(case)
    assert raised.value.profile
    case["article"]["blocks"][0]["level"] = 2
    case["article"]["blocks"][0]["sentence_spans"] = [{"start": 2, "end": 1}]
    with pytest.raises(EpubCoreProjectionError) as raised:
        _project(case)
    assert not raised.value.profile


def test_context_output_and_core_growth_have_separate_preflight_bounds(monkeypatch):
    import app.services.content.reading.epub_delivery_projection as owner

    case = _CASES[0]
    context = _prepared(case).body
    monkeypatch.setattr(owner, "MAX_CONTEXT_BYTES", 16)
    with pytest.raises(EpubCoreProjectionError) as raised:
        _prepared(case)
    assert raised.value.profile
    monkeypatch.setattr(owner, "MAX_CONTEXT_BYTES", MAX_CONTEXT_BYTES)
    monkeypatch.setattr(owner, "MAX_CORE_BYTES", 16)
    with pytest.raises(EpubCoreProjectionError) as raised:
        _project(case, context=context)
    assert raised.value.profile


def test_wrong_context_version_and_unknown_fields_are_rejected():
    decoded = json.loads(_prepared(_CASES[0]).body)
    for updates in ({"format_version": True}, {"format_version": 2}, {"account": "x"}):
        with pytest.raises(EpubCoreProjectionError) as raised:
            _project(_CASES[0], context=canonical_json_bytes({**decoded, **updates}))
        assert not raised.value.profile
