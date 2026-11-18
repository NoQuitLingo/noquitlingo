"""Private encodings preserve fields without retaining expanded account models."""

from contextlib import ExitStack
import io
import json

import pytest

from app.services.content.core.bundle_decorations import project_bundle_decorations
from app.services.content.reading.epub_bundle_decorations import (
    write_bundle_decorations,
)
from app.services.content_providers.epub.span_json import JsonWriter
from app.services.core.managed_storage import StorageError


def sample():
    return project_bundle_decorations(
        {
            "metadata": {
                "artifact_key": "not-a-decoration",
                "resume_anchor": {"kind": "sentence", "index": 2},
                "resume_progress_current": 3,
                "resume_progress_total": 12,
            },
            "study_highlights": ["العربية", "word", "word"],
            "unclear_sentences": [{"sentence_index": 2, "extra": "😀\u0000"}],
            "reader_bootstrap": None,
            "collocation_bootstrap": None,
        },
        highlights=["highlight", "highlight"],
    )


def test_encoded_fields_preserve_null_unicode_and_multiplicity(tmp_path):
    value, size = sample()
    encoded = write_bundle_decorations(tmp_path, value, maximum=size)
    assert encoded.size <= size
    assert encoded.has_highlights
    with ExitStack() as owners:
        actual = encoded.open(owners)
        for key, expected in value.items():
            pairs = actual[key].items() if key == "metadata" else [(key, actual[key])]
            for name, field in pairs:
                stream = io.BytesIO()
                JsonWriter(stream, maximum=size).value(field)
                assert json.loads(stream.getvalue()) == (
                    expected[name] if key == "metadata" else expected
                )
        streams = [field.source for field in actual["metadata"].values()]
    assert all(stream.closed for stream in streams)
    assert "collocation_bootstrap" not in encoded.without("collocation_bootstrap")
    assert not encoded.without("highlights").has_highlights
    with pytest.raises(ValueError):
        encoded.without("study_highlights")


@pytest.mark.parametrize("damage", ["truncate", "append"])
def test_changed_output_lengths_are_not_copied(tmp_path, damage):
    value, size = sample()
    encoded = write_bundle_decorations(tmp_path, value, maximum=size)
    path = tmp_path / "field-study_highlights.json"
    path.write_bytes(b"[]" if damage == "truncate" else path.read_bytes() + b" ")
    with ExitStack() as owners, pytest.raises(StorageError) as caught:
        encoded.open(owners)
    assert caught.value.code == "storage.integrity_failed"


def test_encoding_is_bounded_and_create_only(tmp_path):
    value, size = sample()
    with pytest.raises(StorageError) as caught:
        write_bundle_decorations(tmp_path, value, maximum=0)
    assert caught.value.code == "storage.capacity_exhausted"
    retained = {path: path.read_bytes() for path in tmp_path.iterdir()}
    with pytest.raises(FileExistsError):
        write_bundle_decorations(tmp_path, value, maximum=size)
    assert {path: path.read_bytes() for path in tmp_path.iterdir()} == retained


@pytest.mark.parametrize("value", [{"title": "no"}, {"metadata": {"toc": []}}])
def test_immutable_fields_cannot_become_decorations(tmp_path, value):
    with pytest.raises(StorageError):
        write_bundle_decorations(tmp_path, value, maximum=100)
    assert not list(tmp_path.iterdir())
