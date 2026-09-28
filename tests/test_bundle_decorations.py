"""Partial bundle validation and exact account-decoration wire sizing."""

from copy import deepcopy
from io import BytesIO
import json

import pytest
from pydantic import ValidationError

from app.models.content.content_schemas import ContentBundleResponse
from app.services.content.core.bundle_decorations import project_bundle_decorations
from app.services.content_providers.epub.span_json import JsonWriter, Object
from app.services.core.managed_storage import StorageError


def test_empty_projection_does_not_materialize_optional_envelope_or_bootstraps():
    value, size = project_bundle_decorations({})
    assert value == {"metadata": {}, "highlights": []}
    assert size == len(b'{"metadata":{},"highlights":[]}')


def test_selects_only_overlays_without_validating_or_serializing_chapter_content():
    # These values cannot pass envelope validation or JSON serialization. Neither
    # the immutable content nor arbitrary metadata may enter the partial model.
    unreadable = object()
    state = {
        "id": unreadable,
        "requested_source_id": unreadable,
        "source_type": unreadable,
        "title": unreadable,
        "full_text": unreadable,
        "blocks": unreadable,
        "sentences": unreadable,
        "highlights": unreadable,
        "metadata": {
            "artifact_key": unreadable,
            "toc": unreadable,
            "capabilities": unreadable,
            "custom_user_metadata": unreadable,
            "resume_anchor": None,
            "resume_progress_current": 0,
        },
        "lookup_count": unreadable,
        "study_highlights": ["word"],
        "unclear_sentences": [{"sentence_index": 1, "reason": "future reason"}],
    }
    value, _ = project_bundle_decorations(state, highlights=iter(["文"]))
    assert value == {
        "metadata": {"resume_anchor": None, "resume_progress_current": 0},
        "highlights": ["文"],
        "study_highlights": ["word"],
        "unclear_sentences": [{"sentence_index": 1, "reason": "future reason"}],
    }
    assert state["metadata"]["toc"] is unreadable
    assert state["highlights"] is unreadable


@pytest.mark.parametrize(
    "field",
    [
        "study_highlights",
        "unclear_sentences",
        "reader_bootstrap",
        "collocation_bootstrap",
    ],
)
def test_preserves_explicit_null_without_setting_other_optional_decorations(field):
    value, _ = project_bundle_decorations({field: None})
    assert value == {"metadata": {}, "highlights": [], field: None}


@pytest.mark.parametrize(
    "extension",
    [
        ["word", {"future": {"label": "学習", "detail": None}}],
        [{"sentence_index": "1", "reason": "future", "unknown": [None]}],
        {"future_container": ["문장"]},
    ],
)
def test_study_and_unclear_fields_keep_bundle_extensibility(extension):
    state = {"study_highlights": extension, "unclear_sentences": extension}
    original = deepcopy(state)
    value, _ = project_bundle_decorations(state)
    assert value == ContentBundleResponse.model_validate(
        {"metadata": {}, "highlights": [], **state}
    ).model_dump(mode="json", exclude_unset=True)
    assert value["study_highlights"] == extension
    assert value["unclear_sentences"] == extension
    assert state == original


def test_bootstrap_models_coerce_fields_but_preserve_nested_null_and_unset():
    state = {
        "reader_bootstrap": {
            "navigation": {"next": None},
            "lookup": {"count": "3"},
            "revisions": {"core": "revision", "study": "content:1"},
        },
        "collocation_bootstrap": {
            "anchor_index": "0",
            "anchor_source": "start",
            "start_index": 0,
            "end_index": 1,
            "requested_sentence_count": 1,
            "cache_hit_count": 1,
            "cache_miss_count": 0,
            "entries": [
                {
                    "sentence_index": 0,
                    "collocations": [
                        {
                            "text": "in context",
                            "start_word_idx": "0",
                            "end_word_idx": "1",
                            "reasoning": None,
                            "future": {"label": "文"},
                        }
                    ],
                }
            ],
        },
    }
    original = deepcopy(state)
    value, _ = project_bundle_decorations(state)
    assert value == ContentBundleResponse.model_validate(
        {"metadata": {}, "highlights": [], **state}
    ).model_dump(mode="json", exclude_unset=True)
    reader = value["reader_bootstrap"]
    assert reader["navigation"] == {"next": None}
    assert reader["lookup"] == {"count": 3}
    assert "schema_version" not in reader
    collocation = value["collocation_bootstrap"]["entries"][0]["collocations"][0]
    assert collocation == {
        "text": "in context",
        "start_word_idx": 0,
        "end_word_idx": 1,
        "reasoning": None,
        "future": {"label": "文"},
    }
    assert state == original


@pytest.mark.parametrize("field", ["reader_bootstrap", "collocation_bootstrap"])
def test_typed_bootstraps_still_require_valid_wire_models(field):
    with pytest.raises(ValidationError):
        project_bundle_decorations({field: {}})


@pytest.mark.parametrize(
    "text",
    [
        "plain ASCII",
        'quote" backslash\\ slash/',
        "".join(chr(code) for code in range(32)),
        "文 Français العربية 😀\u2028\u2029\x7f",
    ],
)
def test_encoded_size_matches_json_writer_utf8_escaping_and_capacity(text):
    state = {
        "metadata": {
            "resume_anchor": {"kind": "sentence", "index": 0, text: None},
            "resume_progress_current": 1,
            "resume_progress_total": 3,
        },
        "study_highlights": [text],
        "unclear_sentences": [{"reason": text, "score": -0.0, "detail": None}],
        "reader_bootstrap": None,
        "collocation_bootstrap": None,
    }
    value, size = project_bundle_decorations(state, highlights=[text])
    for wire_value in (value, Object(value.items())):
        destination = BytesIO()
        writer = JsonWriter(destination, maximum=size)
        writer.value(wire_value)
        assert writer.size == size == len(destination.getvalue())
        assert json.loads(destination.getvalue()) == value

        bounded = BytesIO()
        with pytest.raises(StorageError) as error:
            JsonWriter(bounded, maximum=size - 1).value(wire_value)
        assert error.value.code == "storage.capacity_exhausted"
        assert error.value.retryable
        assert len(bounded.getvalue()) <= size - 1


@pytest.mark.parametrize("number", [float("nan"), float("inf"), float("-inf")])
def test_nonfinite_extras_follow_bundle_normalization_before_wire_sizing(number):
    state = {"unclear_sentences": [{"future": number}]}
    value, size = project_bundle_decorations(state)
    expected = ContentBundleResponse.model_validate(
        {"metadata": {}, "highlights": [], **state}
    ).model_dump(mode="json", exclude_unset=True)
    assert value == expected
    assert value["unclear_sentences"] == [{"future": None}]
    destination = BytesIO()
    writer = JsonWriter(destination, maximum=size)
    writer.value(value)
    assert len(destination.getvalue()) == size
    assert json.loads(destination.getvalue()) == expected
