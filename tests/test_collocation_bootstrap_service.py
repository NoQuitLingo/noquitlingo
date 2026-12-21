from unittest.mock import AsyncMock

import pytest

from app.services.learning import collocation_bootstrap_service as bootstrap_module


@pytest.mark.asyncio
async def test_disabled_language_does_not_read_even_a_matching_english_cache():
    db = AsyncMock()
    result = await bootstrap_module.collocation_bootstrap_service.build_cached_snapshot(
        db=db, sentences=["Sit down."], learning_language=None
    )
    assert result is None
    db.execute.assert_not_awaited()


def test_resolve_collocation_bootstrap_anchor_prefers_hint_then_resume():
    assert bootstrap_module.resolve_collocation_bootstrap_anchor(
        sentence_count=50,
        anchor_hint=20,
        resume_anchor={"kind": "sentence", "index": 9},
    ) == (20, "client_hint")
    assert bootstrap_module.resolve_collocation_bootstrap_anchor(
        sentence_count=50,
        anchor_hint=None,
        resume_anchor={"kind": "sentence", "index": 9},
    ) == (9, "server_resume")
    assert bootstrap_module.resolve_collocation_bootstrap_anchor(
        sentence_count=3,
        anchor_hint=99,
        resume_anchor=None,
    ) == (2, "client_hint")
    assert bootstrap_module.resolve_collocation_bootstrap_anchor(
        sentence_count=3,
        anchor_hint=None,
        resume_anchor={"kind": "page", "index": 2},
    ) == (0, "start")
    assert (
        bootstrap_module.resolve_collocation_bootstrap_anchor(
            sentence_count=0,
            anchor_hint=None,
            resume_anchor=None,
        )
        is None
    )


@pytest.mark.asyncio
async def test_build_cached_snapshot_returns_only_hits_and_keeps_cached_empty(
    monkeypatch,
):
    cached_batch = AsyncMock(
        return_value=[
            None,
            [],
            [
                {
                    "text": "third sentence",
                    "start_word_idx": 0,
                    "end_word_idx": 1,
                    "difficulty": 1,
                }
            ],
        ]
    )
    monkeypatch.setattr(
        bootstrap_module.sentence_study_service,
        "load_cached_collocations_batch",
        cached_batch,
    )

    db = object()
    snapshot = (
        await bootstrap_module.collocation_bootstrap_service.build_cached_snapshot(
            db=db,
            sentences=["First sentence.", "Second sentence.", "Third sentence."],
            anchor_hint=1,
            resume_anchor={"kind": "sentence", "index": 0},
        )
    )

    assert snapshot is not None
    assert snapshot.model_dump(mode="json", exclude_none=True) == {
        "anchor_index": 1,
        "anchor_source": "client_hint",
        "start_index": 0,
        "end_index": 2,
        "requested_sentence_count": 3,
        "cache_hit_count": 2,
        "cache_miss_count": 1,
        "entries": [
            {"sentence_index": 1, "collocations": []},
            {
                "sentence_index": 2,
                "collocations": [
                    {
                        "text": "third sentence",
                        "start_word_idx": 0,
                        "end_word_idx": 1,
                        "difficulty": 1,
                    }
                ],
            },
        ],
    }
    cached_batch.assert_awaited_once_with(
        db,
        ["First sentence.", "Second sentence.", "Third sentence."],
    )


@pytest.mark.asyncio
async def test_build_cached_snapshot_bounds_window_to_24_sentences(monkeypatch):
    cached_batch = AsyncMock(return_value=[None] * 24)
    monkeypatch.setattr(
        bootstrap_module.sentence_study_service,
        "load_cached_collocations_batch",
        cached_batch,
    )
    sentences = [f"Sentence {index}." for index in range(50)]

    db = object()
    snapshot = (
        await bootstrap_module.collocation_bootstrap_service.build_cached_snapshot(
            db=db,
            sentences=sentences,
            anchor_hint=20,
        )
    )

    assert snapshot is not None
    assert snapshot.start_index == 12
    assert snapshot.end_index == 35
    assert snapshot.requested_sentence_count == 24
    cached_batch.assert_awaited_once_with(db, sentences[12:36])
