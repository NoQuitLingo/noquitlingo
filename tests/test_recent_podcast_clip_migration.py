import pytest
import sqlalchemy as sa

from app.db.recent_podcast_clips_v1 import (
    downgrade_recent_podcast_clips_v1,
    upgrade_recent_podcast_clips_v1,
)
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.test_audiobook_transcript_migration import assert_integrity, engine_for
from tests.test_podcast_review_asset_migration import seed_prior, snapshot


def exercise(connection):
    tables = seed_prior(connection)
    before = snapshot(connection, tables)
    upgrade_recent_podcast_clips_v1(connection)
    assert snapshot(connection, tables) == before
    assert connection.execute(
        sa.text("SELECT DISTINCT origin FROM podcast_review_clips")
    ).scalars().all() == ["plan"]
    metadata = sa.MetaData()
    metadata.reflect(connection)
    clips = metadata.tables["podcast_review_clips"]
    source = dict(
        connection.execute(sa.select(clips).where(clips.c.id == 300)).mappings().one()
    )
    recent = {
        **source,
        "id": 900,
        "plan_id": None,
        "origin": "recent_capture",
        "clip_key": "recent-900",
        "candidate_key": "recent-900",
    }
    connection.execute(clips.insert().values(**recent))
    with pytest.raises(RuntimeError, match="recent capture Clips exist"):
        downgrade_recent_podcast_clips_v1(connection)
    connection.execute(clips.delete().where(clips.c.id == 900))
    downgrade_recent_podcast_clips_v1(connection)
    assert snapshot(connection, tables) == before
    upgrade_recent_podcast_clips_v1(connection)
    upgrade_recent_podcast_clips_v1(connection)
    assert snapshot(connection, tables) == before


@pytest.mark.asyncio
async def test_recent_clip_conversion_preserves_existing_learning_and_refuses_loss(
    tmp_path,
):
    engine = engine_for(tmp_path / "recent-clips.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(exercise)
        async with engine.connect() as connection:
            await assert_integrity(connection)
    finally:
        await engine.dispose()
