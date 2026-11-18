"""Disk candidate reduction keeps ordinary order, duplicate and nesting policy."""

from dataclasses import replace
import random

import pytest

from app.services.content.reading import epub_collocation_spans as reduction
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service


def item(start, end, difficulty, text="take care", **extra):
    return {
        "start_word_idx": start,
        "end_word_idx": end,
        "difficulty": difficulty,
        "text": text,
        "reasoning": "synthetic",
        "key_word": None,
        "confidence": 0.75,
        **extra,
    }


def reduce(tmp_path, monkeypatch, values, sizing=None):
    monkeypatch.setattr(
        reduction, "_candidates", lambda *_: (value for value in values)
    )
    measured = reduction._measure(None, None, None)
    database = tmp_path / "collocations.sqlite"
    result = reduction._reduce(None, None, None, sizing or measured, database)
    return reduction._read_reduced(database, result)


@pytest.mark.parametrize("empty", [False, True])
def test_first_duplicate_wins_but_later_harder_duplicate_still_filters_outer(
    tmp_path, monkeypatch, empty
):
    values = (
        []
        if empty
        else [
            item(0, 8, 1, "look after the whole family"),
            item(1, 5, 2, "take very good care"),
            item(2, 3, 1, reasoning="first occurrence"),
            item(2, 3, 3, "TAKE CARE", reasoning="must not replace first"),
            item(12, 13, 2),
            item(12, 13, 3, "have fun"),  # Equal extent is not strict containment.
            item(15, 16, 1),
        ]
    )
    expected = sentence_study_service._remove_nested_collocation_noise(values)
    assert reduce(tmp_path, monkeypatch, values) == expected
    if values:
        assert [row["start_word_idx"] for row in expected] == [2, 12, 12, 15]
        assert expected[0]["difficulty"] == 1


def test_generated_interval_cases_match_the_existing_policy(tmp_path, monkeypatch):
    rng = random.Random(201703)
    values = []
    for ordinal in range(300):
        start = rng.randrange(40)
        values.append(
            item(
                start,
                start + rng.randrange(1, 8),
                rng.randrange(1, 4),
                rng.choice(["take care", "TAKE care", "look after", "have fun"]),
                reasoning=f"candidate {ordinal}",
            )
        )
    assert reduce(tmp_path, monkeypatch, values) == (
        sentence_study_service._remove_nested_collocation_noise(values)
    )


@pytest.mark.parametrize("field", ["count", "encoded_bytes"])
@pytest.mark.parametrize("delta", [-1, 1])
def test_changed_candidate_inventory_is_not_published(
    tmp_path, monkeypatch, field, delta
):
    values = [item(0, 1, 2), item(2, 3, 3)]
    monkeypatch.setattr(
        reduction, "_candidates", lambda *_: (value for value in values)
    )
    measured = reduction._measure(None, None, None)
    changed = replace(measured, **{field: getattr(measured, field) + delta})
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        reduce(tmp_path, monkeypatch, values, changed)
    # No native SQLite handle survives a failed worker return on Windows either.
    (tmp_path / "collocations.sqlite").unlink()
