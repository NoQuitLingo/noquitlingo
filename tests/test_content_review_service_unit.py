import pytest


def _load_compute_next_stage():
    try:
        from app.services.learning.content_review_service import compute_next_stage
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"compute_next_stage unavailable: {exc}")

    return compute_next_stage


def _load_build_podcast_signal_seed():
    try:
        from app.services.learning.content_review_service import build_podcast_signal_seed
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"build_podcast_signal_seed unavailable: {exc}")

    return build_podcast_signal_seed


def test_compute_next_stage_for_reading():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=0, outcome="completed", signal_count=0
        )
        == 1
    )
    assert (
        compute_next_stage(
            "reading_chapter", current_stage=2, outcome="completed", signal_count=1
        )
        == 2
    )
    assert (
        compute_next_stage(
            "reading_chapter", current_stage=2, outcome="completed", signal_count=3
        )
        == 1
    )


def test_compute_next_stage_for_interrupted_session():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=4, outcome="interrupted", signal_count=0
        )
        == 4
    )


def test_compute_next_stage_for_abandoned_session():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=4, outcome="abandoned", signal_count=0
        )
        == 0
    )


def test_compute_next_stage_for_podcast():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=0
        )
        == 2
    )
    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=2
        )
        == 1
    )
    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=4
        )
        == 0
    )


def test_build_podcast_signal_seed_dedupes_and_merges_mark_count():
    build_podcast_signal_seed = _load_build_podcast_signal_seed()

    unclear_marks = [
        {
            "sentence": "A",
            "sentence_index": 2,
            "source_id": "podcast:9:2",
            "start_time": 10.0,
            "end_time": 12.0,
            "mark_count": 2,
        },
        {
            "sentence": "A",
            "sentence_index": 2,
            "source_id": "podcast:9:2",
            "start_time": 10.0,
            "end_time": 12.0,
            "mark_count": 1,
        },
    ]

    seeded = build_podcast_signal_seed(unclear_marks)

    assert len(seeded) == 1
    assert seeded[0]["signal_key"] == "podcast:9:2"
    assert seeded[0]["sentence_index"] == 2
    assert seeded[0]["mark_count"] == 3
