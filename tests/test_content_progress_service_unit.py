import pytest
from fastapi import HTTPException

from app.services.content.content_progress_service import validate_anchor_for_unit


def test_validate_sentence_anchor_accepts_valid_index():
    validate_anchor_for_unit(
        anchor_kind="sentence",
        anchor_index=3,
        expected_progress_unit="sentence",
        total=10,
    )


def test_validate_anchor_rejects_kind_mismatch():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="page",
            anchor_index=3,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


def test_validate_anchor_rejects_out_of_range_index():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=10,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400
