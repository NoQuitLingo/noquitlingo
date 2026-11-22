from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, inspect, select

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastListeningSession,
)
from app.models.learning.podcast_review_orm import (
    PodcastReviewAnswer,
    PodcastReviewClip,
    PodcastReviewClipAsset,
    PodcastReviewItem,
)
from app.models.learning.learning_orm import StudyBasketState, UserActionEvent
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.learning.podcast_review_planner import (
    candidate_from_dict,
    select_clip_candidates,
)
from app.services.learning.podcast_review_service import (
    PodcastReviewConflictError,
    answer_session_item,
    build_plan,
    confirm_plan,
    get_inventory,
    get_episode_for_review,
    list_evidence,
    start_session,
    upsert_evidence,
)


async def _episode(db_session) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url="https://example.com/feed.xml",
        title="A useful show",
        description=None,
        author=None,
        image_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="podcast-review-v1-episode",
        title="A long conversation",
        description=None,
        audio_url="https://example.com/episode.mp3",
        duration_seconds=120,
        transcript_status="completed",
        transcript_segments=[
            {
                "index": index,
                "start_time": index * 4.0,
                "end_time": index * 4.0 + 3.5,
                "text": f"Sentence {index}.",
            }
            for index in range(30)
        ],
        published_at=datetime.now(UTC),
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


@pytest.mark.asyncio
async def test_review_reader_hydrates_a_cached_metadata_only_episode(db_session):
    seeded = await _episode(db_session)
    episode_id = seeded.id
    db_session.expunge_all()
    metadata = await db_session.get(PodcastEpisode, episode_id)
    assert "transcript_segments" in inspect(metadata).unloaded

    episode = await get_episode_for_review(db_session, episode_id=episode_id)
    assert episode is metadata
    assert len(episode.transcript_segments) == 30
    assert episode.transcript_segments[0] == {
        "index": 0,
        "start_time": 0.0,
        "end_time": 3.5,
        "text": "Sentence 0.",
    }
    episode.transcript_segments = []
    await db_session.flush()
    with pytest.raises(PodcastReviewConflictError):
        await get_episode_for_review(db_session, episode_id=episode_id)


async def _confirm(db_session, *, user_id: str, plan, coverage: int):
    return await confirm_plan(
        db_session,
        user_id=user_id,
        plan_id=plan.id,
        coverage=coverage,
        plan_revision=plan.revision,
        idempotency_key=f"confirm:{user_id}:{plan.id}",
        selected_candidate_keys=[
            candidate.candidate_key
            for candidate in select_clip_candidates(
                [candidate_from_dict(value) for value in plan.candidate_snapshot],
                coverage=coverage,
            )
        ],
    )


@pytest.mark.asyncio
async def test_clip_is_new_until_first_answer_then_gets_exactly_one_schedule(
    db_session,
):
    episode = await _episode(db_session)
    plan = await build_plan(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        session_key="session:u1",
        coverage=1,
        observations=[
            {
                "session_key": "session:u1",
                "evidence_key": "manual:one",
                "kind": "manual_clip",
                "position_seconds": 42,
            }
        ],
    )
    plan, clips = await _confirm(db_session, user_id="u1", plan=plan, coverage=1)
    clip = clips[0]
    asset = PodcastReviewClipAsset(
        owner_user_id="u1",
        sha256="a" * 64,
        source_sha256="1" * 64,
        relative_path="test/clip.m4a",
        mime_type="audio/mp4",
        byte_size=100,
        duration_seconds=12,
    )
    db_session.add(asset)
    await db_session.flush()
    clip.asset_id = asset.id
    clip.status = "ready_new"
    await db_session.flush()

    before = await get_inventory(db_session, user_id="u1")
    assert before.new_count == 1
    assert before.due_count == 0
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewSchedule)) == 0
    )

    session = await start_session(db_session, user_id="u1", queue_kind="new", limit=20)
    resumed_session = await start_session(
        db_session, user_id="u1", queue_kind="new", limit=20
    )
    assert resumed_session.id == session.id
    session_item = session.items[0]
    answer, schedule, completed = await answer_session_item(
        db_session,
        user_id="u1",
        session_id=session.id,
        session_item_id=session_item.id,
        outcome="understood",
        assistance={},
    )

    assert answer.rating == "Good"
    assert schedule.last_review_at is not None
    assert completed.status == "completed"
    assert clip.status == "scheduled"
    assert (
        await db_session.scalar(select(func.count()).select_from(PodcastReviewItem))
        == 1
    )
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
    )
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    )

    repeated, repeated_schedule, _ = await answer_session_item(
        db_session,
        user_id="u1",
        session_id=session.id,
        session_item_id=session_item.id,
        outcome="still_unclear",
        assistance={"transcript": True},
    )
    assert repeated.id == answer.id
    assert repeated_schedule.id == schedule.id
    assert (
        await db_session.scalar(select(func.count()).select_from(PodcastReviewAnswer))
        == 1
    )
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    )


@pytest.mark.asyncio
async def test_assisted_understanding_maps_to_hard(db_session):
    episode = await _episode(db_session)
    plan = await build_plan(
        db_session,
        user_id="u2",
        episode_id=episode.id,
        session_key="session:u2",
        coverage=0,
        observations=[
            {
                "session_key": "session:u2",
                "evidence_key": "manual:two",
                "kind": "manual_clip",
                "position_seconds": 20,
            }
        ],
    )
    _, clips = await _confirm(db_session, user_id="u2", plan=plan, coverage=0)
    clip = clips[0]
    asset = PodcastReviewClipAsset(
        owner_user_id="u2",
        sha256="b" * 64,
        source_sha256="2" * 64,
        relative_path="test/clip-b.m4a",
        mime_type="audio/mp4",
        byte_size=100,
        duration_seconds=12,
    )
    db_session.add(asset)
    await db_session.flush()
    clip.asset_id = asset.id
    clip.status = "ready_new"
    await db_session.flush()
    session = await start_session(db_session, user_id="u2", queue_kind="new", limit=20)

    answer, _, _ = await answer_session_item(
        db_session,
        user_id="u2",
        session_id=session.id,
        session_item_id=session.items[0].id,
        outcome="understood",
        assistance={"transcript": True},
    )
    assert answer.rating == "Hard"


@pytest.mark.asyncio
async def test_existing_clip_is_not_offered_again_in_a_later_plan(db_session):
    episode = await _episode(db_session)
    observation = {
        "session_key": "session:u3",
        "evidence_key": "manual:duplicate",
        "kind": "manual_clip",
        "position_seconds": 48,
    }
    first = await build_plan(
        db_session,
        user_id="u3",
        episode_id=episode.id,
        session_key="session:u3",
        coverage=3,
        observations=[observation],
    )
    _, clips = await _confirm(db_session, user_id="u3", plan=first, coverage=3)
    assert len(clips) == 1

    later = await build_plan(
        db_session,
        user_id="u3",
        episode_id=episode.id,
        session_key="session:u3",
        coverage=3,
    )

    assert later.id != first.id
    assert later.status == "draft"
    assert later.candidate_snapshot == []
    assert later.selected_count == 0


@pytest.mark.asyncio
async def test_overlapping_manual_windows_in_a_long_segment_can_be_saved(db_session):
    episode = await _episode(db_session)
    episode.transcript_segments = [
        {
            "start_time": 0,
            "end_time": 120,
            "text": "A long transcript without a semantic sentence boundary",
        }
    ]
    scope = f"podcast-episode:{episode.id}"
    first = await build_plan(
        db_session,
        user_id="u-overlapping",
        episode_id=episode.id,
        session_key=scope,
        coverage=0,
        observations=[
            {
                "session_key": scope,
                "evidence_key": f"manual:{position}",
                "kind": "manual_clip",
                "position_seconds": position,
            }
            for position in (40, 43)
        ],
    )
    assert len(first.candidate_snapshot) == first.selected_count == 1
    _, clips = await _confirm(
        db_session, user_id="u-overlapping", plan=first, coverage=0
    )
    assert len(clips) == 1
    assert (clips[0].start_seconds, clips[0].end_seconds) == (25, 55)
    _, retry = await _confirm(
        db_session, user_id="u-overlapping", plan=first, coverage=0
    )
    assert [clip.id for clip in retry] == [clips[0].id]
    later = await build_plan(
        db_session,
        user_id="u-overlapping",
        episode_id=episode.id,
        session_key=scope,
        coverage=3,
    )
    assert later.candidate_snapshot == []
    assert later.selected_count == 0


@pytest.mark.asyncio
async def test_coverage_adds_only_the_missing_target_and_preserves_review_progress(
    db_session,
):
    episode = await _episode(db_session)
    scope = f"podcast-episode:{episode.id}"
    first = await build_plan(
        db_session,
        user_id="u-cumulative",
        episode_id=episode.id,
        session_key=scope,
        coverage=0,
        observations=[
            {
                "session_key": scope,
                "evidence_key": f"unclear:{position}",
                "kind": "unclear",
                "position_seconds": position,
            }
            for position in (10, 38, 66, 94)
        ],
    )
    assert len(first.candidate_snapshot) == 4
    _, initial = await _confirm(
        db_session, user_id="u-cumulative", plan=first, coverage=0
    )
    assert len(initial) == 1
    clip = initial[0]
    asset = PodcastReviewClipAsset(
        owner_user_id="u-cumulative",
        sha256="c" * 64,
        source_sha256="3" * 64,
        relative_path="test/cumulative.m4a",
        mime_type="audio/mp4",
        byte_size=100,
        duration_seconds=clip.end_seconds - clip.start_seconds,
    )
    db_session.add(asset)
    await db_session.flush()
    clip.asset_id = asset.id
    clip.status = "ready_new"
    await db_session.flush()
    session = await start_session(
        db_session, user_id="u-cumulative", queue_kind="new", limit=20
    )
    _, schedule, _ = await answer_session_item(
        db_session,
        user_id="u-cumulative",
        session_id=session.id,
        session_item_id=session.items[0].id,
        outcome="understood",
        assistance={},
    )
    progress = (
        clip.id,
        clip.asset_id,
        clip.status,
        schedule.id,
        schedule.due_at,
        schedule.last_review_at,
    )

    second = await build_plan(
        db_session,
        user_id="u-cumulative",
        episode_id=episode.id,
        session_key=scope,
        coverage=0,
    )
    assert second.selected_count == 0
    assert [value["minimum_coverage"] for value in second.candidate_snapshot] == [
        1,
        2,
        3,
    ]
    _, added = await _confirm(
        db_session, user_id="u-cumulative", plan=second, coverage=1
    )
    assert len(added) == 1
    assert added[0].id != clip.id
    _, retry = await _confirm(
        db_session, user_id="u-cumulative", plan=second, coverage=1
    )
    assert [value.id for value in retry] == [value.id for value in added]

    third = await build_plan(
        db_session,
        user_id="u-cumulative",
        episode_id=episode.id,
        session_key=scope,
        coverage=1,
    )
    assert third.selected_count == 0
    _, remainder = await _confirm(
        db_session, user_id="u-cumulative", plan=third, coverage=3
    )
    assert len(remainder) == 2
    empty = await build_plan(
        db_session,
        user_id="u-cumulative",
        episode_id=episode.id,
        session_key=scope,
        coverage=3,
    )
    assert empty.candidate_snapshot == []
    assert empty.selected_count == 0
    assert (
        await db_session.scalar(select(func.count()).select_from(PodcastReviewClip))
        == 4
    )
    await db_session.refresh(clip)
    await db_session.refresh(schedule)
    assert (
        clip.id,
        clip.asset_id,
        clip.status,
        schedule.id,
        schedule.due_at,
        schedule.last_review_at,
    ) == progress
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("changed_key", [False, True])
async def test_stale_plan_reuses_exact_clip_or_rejects_a_changed_overlapping_key(
    db_session, changed_key
):
    episode = await _episode(db_session)

    async def draft(scope):
        return await build_plan(
            db_session,
            user_id="u-stale",
            episode_id=episode.id,
            session_key=scope,
            coverage=3,
            observations=[
                {
                    "session_key": scope,
                    "evidence_key": "manual:one",
                    "kind": "manual_clip",
                    "position_seconds": 42,
                }
            ],
        )

    first = await draft("session:device-a")
    if changed_key:
        episode.transcript_segments = [
            dict(segment, text=segment["text"] + " Revised.")
            for segment in episode.transcript_segments
        ]
        await db_session.flush()
    second = await draft("session:device-b")
    _, original = await _confirm(db_session, user_id="u-stale", plan=first, coverage=3)
    if changed_key:
        assert (
            first.candidate_snapshot[0]["candidate_key"]
            != second.candidate_snapshot[0]["candidate_key"]
        )
        with pytest.raises(PodcastReviewConflictError, match="refresh the plan"):
            await _confirm(db_session, user_id="u-stale", plan=second, coverage=3)
        assert second.status == "draft"
    else:
        _, reused = await _confirm(
            db_session, user_id="u-stale", plan=second, coverage=3
        )
        assert [clip.id for clip in reused] == [clip.id for clip in original]
    assert (
        await db_session.scalar(select(func.count()).select_from(PodcastReviewClip))
        == 1
    )


@pytest.mark.asyncio
async def test_manual_clip_reopens_a_candidate_skipped_by_lower_coverage(db_session):
    episode = await _episode(db_session)
    session_key = "session:manual-override"
    first = await build_plan(
        db_session,
        user_id="u-manual-override",
        episode_id=episode.id,
        session_key=session_key,
        coverage=0,
        observations=[
            {
                "session_key": session_key,
                "evidence_key": "unclear:first",
                "kind": "unclear",
                "position_seconds": 20,
            },
            {
                "session_key": session_key,
                "evidence_key": "unclear:second",
                "kind": "unclear",
                "position_seconds": 80,
            },
        ],
    )
    assert len(first.candidate_snapshot) == 2
    await confirm_plan(
        db_session,
        user_id="u-manual-override",
        plan_id=first.id,
        coverage=0,
        plan_revision=first.revision,
        idempotency_key="confirm:manual-override:1",
        selected_candidate_keys=[first.candidate_snapshot[0]["candidate_key"]],
    )

    second = await build_plan(
        db_session,
        user_id="u-manual-override",
        episode_id=episode.id,
        session_key=session_key,
        coverage=0,
        observations=[
            {
                "session_key": session_key,
                "evidence_key": "manual:second",
                "kind": "manual_clip",
                "position_seconds": 80,
            }
        ],
    )

    assert second.id != first.id
    assert second.batch_number == 2
    assert second.status == "draft"
    assert len(second.candidate_snapshot) == 1
    assert second.candidate_snapshot[0]["is_manual"] is True


@pytest.mark.asyncio
async def test_plan_confirmation_is_idempotent_only_for_the_same_selection(db_session):
    episode = await _episode(db_session)
    plan = await build_plan(
        db_session,
        user_id="u-idempotent",
        episode_id=episode.id,
        session_key="session:u-idempotent",
        coverage=1,
        observations=[
            {
                "session_key": "session:u-idempotent",
                "evidence_key": "manual:idempotent",
                "kind": "manual_clip",
                "position_seconds": 24,
            }
        ],
    )
    candidate_keys = [
        candidate["candidate_key"] for candidate in plan.candidate_snapshot
    ]
    confirmed, clips = await confirm_plan(
        db_session,
        user_id="u-idempotent",
        plan_id=plan.id,
        coverage=1,
        plan_revision=plan.revision,
        idempotency_key="confirm:same",
        selected_candidate_keys=candidate_keys,
    )
    repeated, repeated_clips = await confirm_plan(
        db_session,
        user_id="u-idempotent",
        plan_id=plan.id,
        coverage=1,
        plan_revision=plan.revision,
        idempotency_key="confirm:same",
        selected_candidate_keys=candidate_keys,
    )

    assert repeated.id == confirmed.id
    assert [clip.id for clip in repeated_clips] == [clip.id for clip in clips]
    assert repeated.selected_candidate_keys == candidate_keys

    with pytest.raises(ValueError, match="already confirmed"):
        await confirm_plan(
            db_session,
            user_id="u-idempotent",
            plan_id=plan.id,
            coverage=1,
            plan_revision=plan.revision,
            idempotency_key="confirm:different",
            selected_candidate_keys=candidate_keys,
        )


@pytest.mark.asyncio
async def test_web_podcast_module_actions_feed_the_clip_plan(db_session):
    episode = await _episode(db_session)
    db_session.add(
        UserActionEvent(
            user_id="u4",
            event_name="podcast_intensive_control",
            module="podcast",
            action="mark_unclear",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=32,
            event_version=1,
            dedupe_key="podcast-review-web-action",
            attributes={"sentence_index": 8},
            occurred_at=datetime.now(UTC),
        )
    )
    await db_session.flush()

    plan = await build_plan(
        db_session,
        user_id="u4",
        episode_id=episode.id,
        session_key="session:u4",
        coverage=1,
    )

    assert len(plan.candidate_snapshot) == 1
    assert plan.candidate_snapshot[0]["reasons"] == ["unclear"]


@pytest.mark.asyncio
async def test_episode_scoped_plan_uses_prior_study_basket_signals(
    db_session,
):
    episode = await _episode(db_session)
    db_session.add(
        StudyBasketState(
            user_id="u-prior-basket",
            source_type="podcast",
            content_id=str(episode.id),
            lookup_items=[],
            bookmarked_sentences=[],
            unclear_marks=[
                {
                    "key": "prior-unclear",
                    "sentence_index": 8,
                    "sentence": "Sentence 8",
                    "marked_at_time": 32,
                    "mark_count": 2,
                    "jump_count": 1,
                }
            ],
        )
    )
    await db_session.flush()

    plan = await build_plan(
        db_session,
        user_id="u-prior-basket",
        episode_id=episode.id,
        session_key=f"podcast-episode:{episode.id}",
        coverage=1,
    )

    assert len(plan.candidate_snapshot) == 1
    assert plan.candidate_snapshot[0]["reasons"] == ["unclear"]


@pytest.mark.asyncio
async def test_listening_session_excludes_events_from_another_device(db_session):
    episode = await _episode(db_session)
    now = datetime.now(UTC)
    listening_session = PodcastListeningSession(
        user_id="u-session-scope",
        episode_id=episode.id,
        started_at=now - timedelta(minutes=1),
        ended_at=now + timedelta(minutes=1),
        listening_mode="intensive",
        timezone="UTC",
    )
    db_session.add(listening_session)
    await db_session.flush()

    def action_event(
        *,
        action: str,
        position_seconds: float,
        session_id: str | None,
        dedupe_key: str,
    ) -> UserActionEvent:
        return UserActionEvent(
            user_id="u-session-scope",
            event_name="podcast_intensive_control",
            module="podcast",
            action=action,
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            session_id=session_id,
            position_seconds=position_seconds,
            event_version=1,
            dedupe_key=dedupe_key,
            attributes={},
            occurred_at=now,
        )

    db_session.add_all(
        [
            action_event(
                action="mark_unclear",
                position_seconds=22,
                session_id=str(listening_session.id),
                dedupe_key="podcast-review-current-session",
            ),
            action_event(
                action="mark_unclear",
                position_seconds=62,
                session_id=str(listening_session.id + 1),
                dedupe_key="podcast-review-other-device",
            ),
            action_event(
                action="mark_unclear",
                position_seconds=102,
                session_id=None,
                dedupe_key="podcast-review-legacy-sessionless",
            ),
        ]
    )
    await db_session.flush()

    plan = await build_plan(
        db_session,
        user_id="u-session-scope",
        episode_id=episode.id,
        session_key=f"podcast-session:{listening_session.id}",
        coverage=3,
    )

    assert {candidate["transcript"] for candidate in plan.candidate_snapshot} == {
        "Sentence 5.",
        "Sentence 25.",
    }


@pytest.mark.asyncio
async def test_previous_sentence_navigation_counts_as_replay_evidence(db_session):
    episode = await _episode(db_session)
    now = datetime.now(UTC)
    db_session.add_all(
        [
            UserActionEvent(
                user_id="u4-replay",
                event_name="podcast_intensive_control",
                module="podcast",
                action="sentence_prev",
                source="web",
                source_type="podcast",
                content_id=str(episode.id),
                position_seconds=32,
                event_version=1,
                dedupe_key="podcast-review-previous-sentence",
                attributes={"to_segment_index": 8},
                occurred_at=now,
            ),
            UserActionEvent(
                user_id="u4-replay",
                event_name="podcast_intensive_control",
                module="podcast",
                action="save_sentence",
                source="web",
                source_type="podcast",
                content_id=str(episode.id),
                position_seconds=32,
                event_version=1,
                dedupe_key="podcast-review-save-sentence",
                attributes={"sentence_index": 8},
                occurred_at=now,
            ),
        ]
    )
    await db_session.flush()

    plan = await build_plan(
        db_session,
        user_id="u4-replay",
        episode_id=episode.id,
        session_key="session:u4-replay",
        coverage=1,
    )

    assert len(plan.candidate_snapshot) == 1
    assert plan.candidate_snapshot[0]["reasons"] == ["bookmark", "replay"]


@pytest.mark.asyncio
async def test_intensive_practice_survives_retry_and_is_used_by_later_plans(db_session):
    episode = await _episode(db_session)
    owner = "practice-owner"
    scope = f"podcast-episode:{episode.id}"
    now = datetime.now(UTC)
    reveal = {
        "session_key": scope,
        "evidence_key": "reveal:4",
        "kind": "subtitle_reveal",
        "sentence_index": 4,
    }
    repeated = {
        "session_key": scope,
        "evidence_key": "returns:12",
        "kind": "repeated_replay",
        "observed_at": now,
        "sentence_index": 12,
        "occurrence_count": 3,
    }
    loop = {
        "session_key": scope,
        "evidence_key": "loop:ab:80:88",
        "kind": "practice_loop",
        "start_seconds": 80,
        "end_seconds": 88,
    }
    for evidence in (reveal, repeated, loop):
        await upsert_evidence(
            db_session, user_id=owner, episode_id=episode.id, evidence=evidence
        )
    for offset, sentence, action, trigger in (
        (-39, 12, "sentence_prev", None),
        (-20, 12, "replay_start", None),
        (0, 12, "seek_backward", None),
        (-60, 12, "sentence_prev", None),
        (-1, 4, "replay_start", "unclear_mark_replay"),
        (1, 4, "lookup", None),
    ):
        db_session.add(
            UserActionEvent(
                user_id=owner,
                event_name="unified_player_replay_start"
                if trigger
                else "podcast_intensive_control",
                module="player",
                action=action,
                source="mobile" if trigger else "web",
                source_type="podcast",
                content_id=str(episode.id),
                dedupe_key=f"practice-action:{offset}",
                attributes={"to_segment_index": sentence, "trigger": trigger},
                occurred_at=now + timedelta(seconds=offset),
            )
        )
    await db_session.flush()

    first = await build_plan(
        db_session,
        user_id=owner,
        episode_id=episode.id,
        session_key=scope,
        coverage=3,
        observations=[repeated],
    )
    later = await build_plan(
        db_session,
        user_id=owner,
        episode_id=episode.id,
        session_key=scope,
        coverage=3,
    )
    assert first.candidate_snapshot == later.candidate_snapshot
    assert {
        tuple(clip["reasons"]): clip["score"] for clip in later.candidate_snapshot
    } == {
        ("repeated_replay", "replay"): 10.0,
        ("practice_loop",): 6.0,
        ("lookup", "subtitle_reveal"): 5.5,
    }
    assert (
        len(
            await list_evidence(
                db_session, user_id=owner, episode_id=episode.id, session_key=scope
            )
        )
        == 3
    )
    other_user = await build_plan(
        db_session,
        user_id="another-account",
        episode_id=episode.id,
        session_key=scope,
        coverage=3,
    )
    assert other_user.candidate_snapshot == []


@pytest.mark.asyncio
async def test_existing_structured_player_events_remain_clip_evidence(db_session):
    episode = await _episode(db_session)
    now = datetime.now(UTC)
    events = [
        UserActionEvent(
            user_id="u5",
            event_name="study_unclear_mark",
            module="player",
            action="add",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=40,
            event_version=1,
            dedupe_key="legacy-unclear",
            attributes={"sentence_index": 10},
            occurred_at=now,
        ),
        UserActionEvent(
            user_id="u5",
            event_name="study_lookup_add",
            module="player",
            action="add",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=80,
            event_version=1,
            dedupe_key="legacy-lookup",
            attributes={"sentence_index": 20},
            occurred_at=now,
        ),
        UserActionEvent(
            user_id="u5",
            event_name="podcast_speed_change",
            module="podcast",
            action="rate_change",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=81,
            event_version=1,
            dedupe_key="legacy-rate",
            attributes={"rate": 0.75},
            occurred_at=now,
        ),
        UserActionEvent(
            user_id="u5",
            event_name="study_bookmark_toggle",
            module="player",
            action="remove",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=100,
            event_version=1,
            dedupe_key="legacy-bookmark-remove-one",
            attributes={},
            occurred_at=now,
        ),
        UserActionEvent(
            user_id="u5",
            event_name="study_bookmark_toggle",
            module="player",
            action="remove",
            source="web",
            source_type="podcast",
            content_id=str(episode.id),
            position_seconds=101,
            event_version=1,
            dedupe_key="legacy-bookmark-remove-two",
            attributes={},
            occurred_at=now,
        ),
    ]
    db_session.add_all(events)
    await db_session.flush()

    plan = await build_plan(
        db_session,
        user_id="u5",
        episode_id=episode.id,
        session_key="session:u5",
        coverage=3,
    )

    assert len(plan.candidate_snapshot) == 2
    assert {tuple(item["reasons"]) for item in plan.candidate_snapshot} == {
        ("unclear",),
        ("lookup", "slow_playback"),
    }


@pytest.mark.asyncio
async def test_confirmed_clips_wait_for_client_upload_without_a_server_timeout(
    db_session,
):
    episode = await _episode(db_session)
    plan = await build_plan(
        db_session,
        user_id="u6",
        episode_id=episode.id,
        session_key="session:u6",
        coverage=3,
        observations=[
            {
                "session_key": "session:u6",
                "evidence_key": "manual:stale",
                "kind": "manual_clip",
                "position_seconds": 20,
            },
            {
                "session_key": "session:u6",
                "evidence_key": "manual:fresh",
                "kind": "manual_clip",
                "position_seconds": 80,
            },
        ],
    )
    _, clips = await _confirm(db_session, user_id="u6", plan=plan, coverage=3)
    assert len(clips) == 2

    inventory = await get_inventory(db_session, user_id="u6")

    assert inventory.pending_sync_count == 2
    assert inventory.upload_failed_count == 0
    assert all(clip.status == "awaiting_upload" for clip in clips)
    clips[0].status = "upload_failed"
    clips[0].upload_error = "offline_upload_failed"
    await db_session.flush()
    updated = await get_inventory(db_session, user_id="u6")
    assert updated.pending_sync_count == 1
    assert updated.upload_failed_count == 1
    persisted = list(
        (
            await db_session.scalars(
                select(PodcastReviewClip).where(PodcastReviewClip.user_id == "u6")
            )
        ).all()
    )
    assert {clip.status for clip in persisted} == {
        "awaiting_upload",
        "upload_failed",
    }
