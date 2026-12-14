"""SQL-only Clip fixtures; no media acquisition or provider work."""

from uuid import uuid4

from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.learning.podcast_clip_local_schemas import PodcastClipLocalCommand
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewClip,
    PodcastReviewClipAsset,
)


async def clips(db, user_id="a"):
    feed = PodcastFeed(
        rss_url=f"https://example.test/clip-local/{user_id}", title="Clips"
    )
    db.add(feed)
    await db.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="clip-local",
        title="Episode",
        audio_url="https://example.test/audio.mp3",
        published_at=utc_now(),
    )
    db.add(episode)
    await db.flush()
    plan = PodcastClipPlan(
        user_id=user_id,
        episode_id=episode.id,
        session_key="clip-local",
        coverage=0,
        algorithm_version="test",
        candidate_snapshot=[],
        status="confirmed",
    )
    db.add(plan)
    await db.flush()
    result = []
    for index in range(2):
        asset = PodcastReviewClipAsset(
            owner_user_id=user_id,
            sha256=str(index + 1) * 64,
            source_sha256=str(index + 3) * 64,
            relative_path=f"test/{user_id}/{index}.m4a",
            mime_type="audio/mp4",
            byte_size=100,
            duration_seconds=10,
        )
        db.add(asset)
        await db.flush()
        clip = PodcastReviewClip(
            plan_id=plan.id,
            user_id=user_id,
            episode_id=episode.id,
            clip_key=f"clip-{index}",
            candidate_key=f"candidate-{index}",
            start_seconds=index * 15,
            end_seconds=index * 15 + 10,
            transcript=f"Sentence {index}.",
            reasons=["manual_clip"],
            score=1,
            is_manual=True,
            status="ready_new",
            asset_id=asset.id,
            source_sha256=asset.source_sha256,
            ready_at=utc_now(),
        )
        db.add(clip)
        result.append(clip)
    await db.flush()
    ids = [clip.id for clip in result]
    await db.commit()
    return ids


def command(value):
    return PodcastClipLocalCommand(
        protocol_version=1, operation_id=uuid4(), command=value
    )


def start_request(prepared, selection=None):
    items = prepared.items if selection is None else selection
    return command(
        {
            "type": "clip.start",
            "queue_kind": prepared.queue_kind,
            "expected_session_id": prepared.session_id,
            "selection": [
                {
                    key: getattr(item, key)
                    for key in (
                        "clip_id",
                        "learning_language",
                        "transcript_revision",
                        "basis",
                        "content_revision",
                    )
                }
                for item in items
            ],
        }
    )


def answer_request(start, *, index=0, outcome="understood", assistance=None):
    return command(
        {
            "type": "clip.answer",
            "session": start.operation_id,
            "subject": start.command.selection[index].model_dump(),
            "outcome": outcome,
            "assistance": assistance or {},
        }
    )
