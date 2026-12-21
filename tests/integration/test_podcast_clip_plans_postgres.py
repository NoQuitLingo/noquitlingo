"""Real row-lock coverage for Clip plan confirmation in an owned test schema."""

import asyncio

import pytest
from sqlalchemy import select, text

from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.podcast_review_orm import PodcastClipPlan, PodcastReviewClip
from app.services.learning import podcast_review_service as owner
from tests.integration.test_podcast_clip_local_postgres import (
    USER_ID,
    rehearsal,
    wait_for_blocker,
)

pytestmark = [pytest.mark.integration, pytest.mark.external, pytest.mark.postgres]


async def drafts(sessions, *, changed_key=False):
    async with sessions() as db:
        episode_id = await db.scalar(
            select(PodcastReviewClip.episode_id)
            .where(PodcastReviewClip.user_id == USER_ID)
            .limit(1)
        )
        episode = await db.get(PodcastEpisode, episode_id)
        episode.transcript_status = "completed"
        episode.transcript_revision = "9" * 64
        episode.transcript_segments = [
            {
                "start_time": 100.0,
                "end_time": 110.1,
                "text": "A new manual Clip.",
                "language": "en",
            }
        ]
        plans = []
        for index in range(2):
            shifted = changed_key and index == 1
            candidate = {
                "candidate_key": "window:shifted" if shifted else "window:original",
                "start_seconds": 100.1 if shifted else 100.0,
                "end_seconds": 110.1 if shifted else 110.0,
                "transcript": "A new manual Clip.",
                "reasons": ["manual_clip"],
                "score": 100,
                "is_manual": True,
                "minimum_coverage": 0,
            }
            plan = PodcastClipPlan(
                user_id=USER_ID,
                episode_id=episode_id,
                learning_language="en",
                transcript_revision=episode.transcript_revision,
                session_key=f"device:{index}",
                coverage=0,
                algorithm_version="test",
                candidate_snapshot=[candidate],
                selected_count=1,
            )
            db.add(plan)
            plans.append(plan)
        await db.commit()
        return episode_id, [
            (plan.id, plan.candidate_snapshot[0]["candidate_key"]) for plan in plans
        ]


async def confirm(sessions, plan_id, key, *, barrier=None, connection_pid=None):
    async with sessions() as db:
        # Cache the pre-lock identity too: confirm must refresh after waiting.
        await db.get(PodcastClipPlan, plan_id)
        if connection_pid is not None:
            connection_pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
        if barrier is not None:
            await barrier.wait()
        plan, clips = await owner.confirm_plan(
            db,
            user_id=USER_ID,
            plan_id=plan_id,
            coverage=0,
            plan_revision=1,
            idempotency_key=f"confirm:{plan_id}",
            selected_candidate_keys=[key],
        )
        await db.commit()
        return plan.id, [clip.id for clip in clips]


@pytest.mark.asyncio
@pytest.mark.parametrize("changed_key", [False, True])
async def test_parallel_plan_confirmations_reuse_or_reject_overlapping_clips(
    changed_key,
):
    async with rehearsal() as sessions:
        episode_id, plans = await drafts(sessions, changed_key=changed_key)
        async with sessions() as db:
            before = list(
                (
                    await db.execute(
                        select(
                            PodcastReviewClip.id,
                            PodcastReviewClip.status,
                            PodcastReviewClip.asset_id,
                            PodcastReviewClip.source_sha256,
                        ).where(PodcastReviewClip.user_id == USER_ID)
                    )
                ).all()
            )
        barrier = asyncio.Barrier(2)
        results = await asyncio.wait_for(
            asyncio.gather(
                *(
                    confirm(sessions, plan_id, key, barrier=barrier)
                    for plan_id, key in plans
                ),
                return_exceptions=True,
            ),
            timeout=15,
        )
        failures = [value for value in results if isinstance(value, BaseException)]
        if changed_key:
            assert len(failures) == 1, results
            assert isinstance(failures[0], owner.PodcastReviewConflictError)
            assert "refresh the plan" in str(failures[0])
        else:
            assert not failures, results
            assert results[0][1] == results[1][1]
            # The same confirmed request must remain idempotent too.
            assert await confirm(sessions, *plans[0]) == results[0]
        async with sessions() as db:
            saved = list(
                (
                    await db.scalars(
                        select(PodcastReviewClip).where(
                            PodcastReviewClip.user_id == USER_ID,
                            PodcastReviewClip.episode_id == episode_id,
                        )
                    )
                ).all()
            )
            assert len(saved) == len(before) + 1
            by_id = {clip.id: clip for clip in saved}
            for clip_id, status, asset_id, source_sha256 in before:
                old = by_id[clip_id]
                assert (old.status, old.asset_id, old.source_sha256) == (
                    status,
                    asset_id,
                    source_sha256,
                )


@pytest.mark.asyncio
async def test_confirmation_takes_episode_lock_before_plan_lock():
    async with rehearsal() as sessions:
        episode_id, plans = await drafts(sessions)
        connection_pid = asyncio.get_running_loop().create_future()
        async with sessions() as holder:
            await holder.execute(
                select(PodcastEpisode.id)
                .where(PodcastEpisode.id == episode_id)
                .with_for_update()
            )
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(
                confirm(sessions, *plans[0], connection_pid=connection_pid)
            )
            try:
                await wait_for_blocker(
                    holder,
                    waiter_pid=await asyncio.wait_for(connection_pid, timeout=3),
                    blocker_pid=holder_pid,
                )
                # A plan builder holding the episode lock can still lock its
                # draft. Plan-first confirmation would deadlock this ordering.
                await holder.execute(
                    select(PodcastClipPlan.id)
                    .where(PodcastClipPlan.id == plans[0][0])
                    .with_for_update(nowait=True)
                )
                await holder.commit()
                result = await asyncio.wait_for(pending, timeout=5)
                assert len(result[1]) == 1
            finally:
                if not pending.done():
                    pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
