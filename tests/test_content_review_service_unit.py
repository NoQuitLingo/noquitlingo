import pytest


def _load_compute_next_stage():
    try:
        from app.services.learning.content_review_service import compute_next_stage
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"compute_next_stage unavailable: {exc}")

    return compute_next_stage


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
