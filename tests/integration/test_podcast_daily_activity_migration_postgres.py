from __future__ import annotations

import os
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from tests.helpers.podcast_daily_activity_migration import (
    create_compact_podcast_parent_schema,
    load_compact_podcast_activity_migration,
    run_migration,
)


pytestmark = pytest.mark.integration


def _rehearsal_url() -> URL:
    raw = os.getenv("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")

    url = make_url(raw)
    if url.get_backend_name() != "postgresql":
        pytest.fail("LUMORA_TEST_POSTGRES_URL must use PostgreSQL")

    database = (url.database or "").lower()
    if "test" not in database and "rehearsal" not in database:
        pytest.fail("PostgreSQL migration target name must contain test or rehearsal")

    host = (url.host or "").lower()
    loopback_hosts = {"localhost", "127.0.0.1", "::1"}
    in_ci = os.getenv("CI", "").strip().lower() in {"1", "true", "yes"}
    if host not in loopback_hosts and not in_ci:
        pytest.fail("PostgreSQL migration target must be loopback unless running in CI")

    return url.set(drivername="postgresql+asyncpg")


async def _create_isolated_engines() -> tuple[AsyncEngine, AsyncEngine, str]:
    url = _rehearsal_url()
    schema = f"lumora_podcast_migration_{uuid.uuid4().hex[:12]}"
    admin_engine = create_async_engine(url)
    async with admin_engine.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))

    migration_engine = create_async_engine(
        url,
        connect_args={"server_settings": {"search_path": schema}},
    )
    return admin_engine, migration_engine, schema


async def _drop_isolated_schema(
    admin_engine: AsyncEngine,
    migration_engine: AsyncEngine,
    schema: str,
) -> None:
    await migration_engine.dispose()
    async with admin_engine.begin() as connection:
        await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    await admin_engine.dispose()


async def _daily_rows(engine: AsyncEngine) -> list[tuple[str, str, int]]:
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                """
                SELECT local_date::text, mode, active_seconds
                FROM content_activity_daily
                WHERE source_type = 'podcast'
                ORDER BY local_date, mode
                """
            )
        )
        return [(row[0], row[1], row[2]) for row in rows]


@pytest.mark.asyncio
async def test_postgres_upgrade_downgrade_reupgrade_splits_local_midnight() -> None:
    migration = load_compact_podcast_activity_migration()
    admin_engine, engine, schema = await _create_isolated_engines()
    try:
        async with engine.begin() as connection:
            await connection.run_sync(create_compact_podcast_parent_schema)
            await connection.execute(
                text("INSERT INTO podcast_episodes (id) VALUES (7)")
            )
            await connection.execute(
                text(
                    """
                    INSERT INTO practice_days (id, user_id, local_date, timezone)
                    VALUES (1, 'u1', DATE '2026-06-16', 'Asia/Shanghai')
                    """
                )
            )
            await connection.execute(
                text(
                    """
                    INSERT INTO podcast_listening_sessions (
                        id, user_id, episode_id, started_at, ended_at,
                        total_active_seconds, tracking_version, listening_mode,
                        last_seq, last_server_ts
                    ) VALUES
                        (
                            1, 'u1', 7,
                            TIMESTAMPTZ '2026-06-15 15:59:50+00',
                            TIMESTAMPTZ '2026-06-15 16:00:10+00',
                            20, 2, 'intensive', 1,
                            TIMESTAMPTZ '2026-06-15 16:00:10+00'
                        ),
                        (
                            2, 'u1', 7,
                            TIMESTAMPTZ '2026-06-15 16:05:00+00',
                            TIMESTAMPTZ '2026-06-15 16:05:07+00',
                            7, 1, 'normal', 0,
                            TIMESTAMPTZ '2026-06-15 16:05:07+00'
                        )
                    """
                )
            )
            await connection.execute(
                text(
                    """
                    INSERT INTO podcast_listening_deltas (
                        id, session_id, user_id, episode_id, seq,
                        delta_seconds, occurred_at, ingest_source, created_at
                    ) VALUES
                        (
                            1, 1, 'u1', 7, 1, 20,
                            TIMESTAMPTZ '2026-06-15 16:00:10+00',
                            'heartbeat', TIMESTAMPTZ '2026-06-15 16:00:10+00'
                        ),
                        (
                            2, 2, 'u1', 7, 0, 0,
                            TIMESTAMPTZ '2026-06-15 16:05:07+00',
                            'legacy', TIMESTAMPTZ '2026-06-15 16:05:07+00'
                        )
                    """
                )
            )
            await connection.run_sync(
                lambda sync: run_migration(sync, migration.upgrade)
            )

        expected = [
            ("2026-06-15", "podcast_intensive", 10),
            ("2026-06-16", "podcast_intensive", 10),
            ("2026-06-16", "podcast_normal", 7),
        ]
        assert await _daily_rows(engine) == expected

        async with engine.begin() as connection:
            delta_table = await connection.scalar(
                text("SELECT to_regclass('podcast_listening_deltas')::text")
            )
            assert delta_table is None
            timezones = await connection.execute(
                text("SELECT id, timezone FROM podcast_listening_sessions ORDER BY id")
            )
            assert list(timezones) == [(1, "Asia/Shanghai"), (2, "Asia/Shanghai")]
            await connection.run_sync(
                lambda sync: run_migration(sync, migration.downgrade)
            )

        async with engine.connect() as connection:
            restored = await connection.execute(
                text(
                    """
                    SELECT session_id, SUM(delta_seconds)::integer
                    FROM podcast_listening_deltas
                    GROUP BY session_id
                    ORDER BY session_id
                    """
                )
            )
            assert list(restored) == [(1, 20)]
            timezone_column = await connection.scalar(
                text(
                    """
                    SELECT COUNT(*)
                    FROM information_schema.columns
                    WHERE table_schema = current_schema()
                      AND table_name = 'podcast_listening_sessions'
                      AND column_name = 'timezone'
                    """
                )
            )
            assert timezone_column == 0
            assert (
                await connection.scalar(
                    text(
                        """
                    SELECT COUNT(*)
                    FROM content_activity_daily
                    WHERE source_type = 'podcast'
                    """
                    )
                )
                == 0
            )

        async with engine.begin() as connection:
            await connection.run_sync(
                lambda sync: run_migration(sync, migration.upgrade)
            )

        assert await _daily_rows(engine) == expected
    finally:
        await _drop_isolated_schema(admin_engine, engine, schema)
