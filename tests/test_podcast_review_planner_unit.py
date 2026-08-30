from app.services.learning.podcast_review_planner import (
    build_clip_candidates,
    select_clip_candidates,
    selected_candidate_count,
)


def _segments(count: int = 30):
    return [
        {
            "index": index,
            "start_time": index * 4.0,
            "end_time": index * 4.0 + 3.5,
            "text": f"Sentence {index}",
        }
        for index in range(count)
    ]


def test_manual_clip_uses_complete_current_sentence_and_is_always_selected():
    candidates = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[
            {
                "kind": "manual_clip",
                "position_seconds": 41.25,
                "occurrence_count": 1,
            }
        ],
        episode_duration=120,
    )

    assert len(candidates) == 1
    assert candidates[0].is_manual is True
    assert candidates[0].start_seconds == 39.75
    assert candidates[0].end_seconds == 43.85
    assert candidates[0].end_seconds > 41.25
    assert candidates[0].transcript == "Sentence 10"
    assert select_clip_candidates(candidates, coverage=0) == candidates


def test_manual_clip_near_episode_start_keeps_the_complete_first_sentence():
    candidates = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[{"kind": "manual_clip", "position_seconds": 0.1}],
        episode_duration=120,
    )

    assert len(candidates) == 1
    assert candidates[0].start_seconds == 0
    assert candidates[0].end_seconds == 3.85


def test_contiguous_segments_keep_adjacent_sentences_as_context_only():
    candidates = build_clip_candidates(
        transcript_segments=[
            {"index": 0, "start_time": 0, "end_time": 4, "text": "Before."},
            {"index": 1, "start_time": 4, "end_time": 8, "text": "Target."},
            {"index": 2, "start_time": 8, "end_time": 12, "text": "After."},
        ],
        evidence=[{"kind": "manual_clip", "position_seconds": 6}],
        episode_duration=12,
    )

    assert len(candidates) == 1
    assert candidates[0].transcript == "Target."
    assert candidates[0].previous_context == "Before."
    assert candidates[0].next_context == "After."


def test_overlong_transcript_unit_is_split_at_semantic_punctuation():
    candidates = build_clip_candidates(
        transcript_segments=[
            {
                "index": 0,
                "start_time": 0,
                "end_time": 60,
                "text": "First idea is complete. Second idea is the one we need. Third idea ends.",
            }
        ],
        evidence=[{"kind": "manual_clip", "position_seconds": 31}],
        episode_duration=60,
    )

    assert len(candidates) == 1
    assert "Second idea" in candidates[0].transcript
    assert candidates[0].end_seconds - candidates[0].start_seconds <= 30


def test_observed_audio_duration_excludes_transcript_segments_past_media_end():
    candidates = build_clip_candidates(
        transcript_segments=[
            {"index": 0, "start_time": 0, "end_time": 4, "text": "Playable."},
            {
                "index": 1,
                "start_time": 480,
                "end_time": 484,
                "text": "Stale transcript tail.",
            },
        ],
        evidence=[
            {"kind": "manual_clip", "sentence_index": 0},
            {"kind": "manual_clip", "sentence_index": 1},
        ],
        episode_duration=300,
    )

    assert len(candidates) == 1
    assert candidates[0].transcript == "Playable."
    assert candidates[0].end_seconds <= 300


def test_repeated_nearby_evidence_merges_and_single_weak_signal_is_excluded():
    candidates = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[
            {"kind": "lookup", "sentence_index": 6, "occurrence_count": 1},
            {"kind": "replay", "sentence_index": 6, "occurrence_count": 2},
            {"kind": "transcript_reveal", "sentence_index": 20},
        ],
        episode_duration=120,
    )

    assert len(candidates) == 1
    assert set(candidates[0].reasons) == {"lookup", "replay"}
    assert candidates[0].end_seconds - candidates[0].start_seconds <= 20


def test_duplicate_projections_do_not_promote_one_weak_replay():
    duplicated = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[
            {"kind": "replay", "sentence_index": 6},
            {"kind": "replay", "sentence_index": 6},
        ],
        episode_duration=120,
    )
    repeated = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[{"kind": "replay", "sentence_index": 6} for _ in range(5)],
        episode_duration=120,
    )

    assert duplicated == []
    assert len(repeated) == 1
    assert repeated[0].reasons == ("replay",)


def test_unclear_is_strong_enough_without_an_arbitrary_episode_cap():
    evidence = [
        {"kind": "unclear", "sentence_index": index, "occurrence_count": 1}
        for index in range(0, 30, 2)
    ]
    candidates = build_clip_candidates(
        transcript_segments=_segments(40),
        evidence=evidence,
        episode_duration=160,
    )

    assert len(candidates) > 8
    assert selected_candidate_count(
        total_candidates=len(candidates), manual_count=0, coverage=3
    ) == len(candidates)


def test_coverage_keeps_all_manual_clips_before_ranked_automatic_clips():
    candidates = build_clip_candidates(
        transcript_segments=_segments(),
        evidence=[
            {"kind": "manual_clip", "position_seconds": 12},
            {"kind": "manual_clip", "position_seconds": 92},
            {"kind": "unclear", "sentence_index": 8},
            {"kind": "unclear", "sentence_index": 14},
            {"kind": "unclear", "sentence_index": 25},
        ],
        episode_duration=120,
    )
    selected = select_clip_candidates(candidates, coverage=0)

    assert sum(candidate.is_manual for candidate in selected) == 2
    assert len(selected) >= 2
