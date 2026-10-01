"""A choice identifies existing text; it is never publication input."""

import pytest
from pydantic import ValidationError

from app.models.content.audiobook_transcript_selection_schemas import (
    AudiobookTranscriptSelectionRequest,
)


@pytest.mark.parametrize(
    "change",
    [
        {"source_revision": "A" * 64},
        {"source_revision": "a" * 63},
        {"source_revision": 1},
        {"publication_id": ""},
        {"publication_id": "x" * 129},
        {"publication_id": 1},
        {"expected_publication_id": ""},
        {"expected_publication_id": "x" * 129},
        {"expected_publication_id": True},
        {"document_id": "a" * 64},
        {"segments": []},
        {"user_id": "foreign"},
        {"language": "en"},
        {"force": True},
    ],
)
def test_untrusted_identity_or_publication_material_is_rejected(change):
    with pytest.raises(ValidationError):
        AudiobookTranscriptSelectionRequest.model_validate(
            {
                "source_revision": "a" * 64,
                "publication_id": "existing-publication",
                "expected_publication_id": None,
                **change,
            }
        )


def test_explicit_null_basis_required_for_first_choice():
    with pytest.raises(ValidationError):
        AudiobookTranscriptSelectionRequest.model_validate(
            {"source_revision": "a" * 64, "publication_id": "existing-publication"}
        )
    value = AudiobookTranscriptSelectionRequest.model_validate(
        {
            "source_revision": "a" * 64,
            "publication_id": "existing-publication",
            "expected_publication_id": None,
        }
    )
    assert value.expected_publication_id is None
