"""Schema-only Podcast asset conversion; no inferred links or audio migration."""

from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db import local_schema
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from app.models.learning.podcast_review_orm import PodcastReviewClipAsset
from tests.test_audiobook_transcript_migration import assert_integrity, engine_for
from tests.test_managed_storage_migration import load_migration as managed_migration
from tests.test_podcast_review_migration_unit import _load_migration as review_migration

REVISION = (22, "managed-podcast-review-assets-v1")
ASSETS = "podcast_review_clip_assets"
OBJECT_ID = "a" * 32
LOCAL_OWNER = "local-profile:retained-世界"
T0 = datetime(2026, 9, 1, 2, 3, 4, 567890, tzinfo=UTC)


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/4ea7b0c2f5d6_managed_podcast_review_assets.py"
    )
    spec = spec_from_file_location(path.stem, path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_prior(connection):
    # The historical migration owns the complete pre-link Podcast schema. Its
    # prerequisite tables are frozen here, not copied from the changing ORM.
    metadata = sa.MetaData()
    sa.Table(
        "podcast_episodes",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("transcript_segments", sa.JSON, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    sa.Table(
        "review_schedules",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_review_at", sa.DateTime(timezone=True)),
        sa.Column("fsrs_state", sa.Text, nullable=False),
        sa.Column("fsrs_step", sa.Integer),
        sa.Column("fsrs_stability", sa.Float),
        sa.Column("fsrs_difficulty", sa.Float),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status IN ('active', 'paused')", name="ck_review_schedules_status"
        ),
        sa.CheckConstraint(
            "fsrs_state IN ('learning', 'review', 'relearning')",
            name="ck_review_schedules_fsrs_state",
        ),
        sa.Index("idx_review_schedules_status_due", "status", "due_at"),
    )
    sa.Table(
        "review_transitions",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "schedule_id",
            sa.ForeignKey("review_schedules.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("rating", sa.Text, nullable=False),
        sa.Column("answered_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rating_mapper_version", sa.Text, nullable=False),
        sa.Column("scheduler_version", sa.Text, nullable=False),
        sa.Column("corrected_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "rating IN ('Again', 'Hard', 'Good', 'Easy')",
            name="ck_review_transitions_rating",
        ),
        sa.Index(
            "idx_review_transitions_schedule_history",
            "schedule_id",
            "answered_at",
            "id",
        ),
    )
    metadata.create_all(connection)
    with Operations.context(MigrationContext.configure(connection)):
        managed_migration().upgrade()
        review_migration("a9c4e7f2b6d1_add_podcast_clip_review_v1.py").upgrade()
    metadata = sa.MetaData()
    metadata.reflect(connection)

    def insert(table, **values):
        connection.execute(metadata.tables[table].insert().values(**values))

    insert(
        "podcast_episodes",
        id=1,
        title="Retained Episode 世界",
        transcript_segments=[{"text": "Original transcript", "start": 1.125}],
        created_at=T0,
    )
    for asset_id, owner, canonical, source, path in (
        (10, LOCAL_OWNER, "a", "b", "legacy/世界/../Unchanged clip.m4a"),
        (20, "7", "a", "b", "account7/nested\\Original.M4A"),
        (30, LOCAL_OWNER, "c", "d", OBJECT_ID),  # Retained without any Clip.
    ):
        insert(
            ASSETS,
            id=asset_id,
            owner_user_id=owner,
            sha256=canonical * 64,
            source_sha256=source * 64,
            relative_path=path,
            mime_type="audio/mp4",
            byte_size=1024 + asset_id,
            duration_seconds=12.375,
            created_at=T0 + timedelta(seconds=asset_id),
        )
    for i, (owner, asset_id) in enumerate(((LOCAL_OWNER, 10), ("7", 20))):
        insert(
            "podcast_review_evidence",
            id=200 + i,
            user_id=owner,
            episode_id=1,
            session_key="stable-session",
            evidence_key="manual:1",
            kind="manual_clip",
            observed_at=T0,
            position_seconds=5.125,
            start_seconds=1.125,
            end_seconds=13.5,
            sentence_index=3,
            sentence_text="Retained learning evidence 世界",
            occurrence_count=4,
            metadata={"source_sha256": "b" * 64, "retained": [1, "世界"]},
            created_at=T0,
            updated_at=T0 + timedelta(hours=1),
        )
        insert(
            "podcast_clip_plans",
            id=100 + i,
            user_id=owner,
            episode_id=1,
            session_key="stable-session",
            batch_number=2,
            status="confirmed",
            revision=3,
            coverage=2,
            algorithm_version="retained-v1",
            candidate_snapshot=[{"key": "candidate", "evidence_ids": [200 + i]}],
            selected_count=2,
            selected_candidate_keys=["candidate", "candidate-two"],
            confirmation_key="retained-confirmation",
            created_at=T0,
            confirmed_at=T0 + timedelta(minutes=1),
        )
        for j in range(2):
            insert(
                "podcast_review_clips",
                id=300 + i * 10 + j,
                plan_id=100 + i,
                user_id=owner,
                episode_id=1,
                clip_key=f"clip-{j}",
                candidate_key=f"candidate-{j}",
                start_seconds=1.125 + j * 20,
                end_seconds=13.5 + j * 20,
                transcript="Retained transcript 世界",
                previous_context="Before",
                next_context="After",
                reasons=["manual_clip", "lookup"],
                score=2.75,
                is_manual=True,
                status="scheduled" if j == 0 else "ready_new",
                asset_id=asset_id,
                source_sha256="b" * 64,
                upload_attempts=2,
                upload_error=None,
                created_at=T0,
                ready_at=T0 + timedelta(minutes=2),
            )
        insert(
            "review_schedules",
            id=500 + i,
            status="active",
            due_at=T0 + timedelta(days=3),
            last_review_at=T0 + timedelta(days=1),
            fsrs_state="review",
            fsrs_step=None,
            fsrs_stability=2.5,
            fsrs_difficulty=4.25,
            created_at=T0,
            updated_at=T0 + timedelta(days=1),
        )
        insert(
            "podcast_review_items",
            id=400 + i,
            clip_id=300 + i * 10,
            schedule_id=500 + i,
            user_id=owner,
            enrolled_at=T0 + timedelta(minutes=3),
        )
        insert(
            "podcast_review_sessions",
            id=600 + i,
            user_id=owner,
            queue_kind="due",
            status="completed",
            started_at=T0 + timedelta(days=1),
            completed_at=T0 + timedelta(days=1, minutes=1),
        )
        insert(
            "podcast_review_session_items",
            id=700 + i,
            session_id=600 + i,
            clip_id=300 + i * 10,
            review_item_id=400 + i,
            position=0,
            status="answered",
        )
        insert(
            "review_transitions",
            id=800 + i,
            schedule_id=500 + i,
            rating="Good",
            answered_at=T0 + timedelta(days=1),
            rating_mapper_version="retained-podcast-v1",
            scheduler_version="fsrs-v1",
            corrected_at=None,
        )
        insert(
            "podcast_review_answers",
            id=900 + i,
            session_item_id=700 + i,
            review_item_id=400 + i,
            transition_id=800 + i,
            outcome="understood",
            assistance={"replays": 2, "lookup": ["retained"]},
            rating="Good",
            rating_mapper_version="retained-podcast-v1",
            answered_at=T0 + timedelta(days=1),
        )
    insert(
        "podcast_review_sessions",
        id=650,
        user_id=LOCAL_OWNER,
        queue_kind="new",
        status="active",
        started_at=T0 + timedelta(days=2),
        completed_at=None,
    )
    insert(
        "podcast_review_session_items",
        id=750,
        session_id=650,
        clip_id=301,
        review_item_id=None,
        position=0,
        status="pending",
    )
    for letter in ("a", "b"):
        insert(
            "managed_objects",
            id=letter * 32,
            sha256=letter * 64,
            size_bytes=1034,
            backend="local",
            intent_json={"retained": letter},
            receipt_json={"retained": letter, "version": 1},
            state="ready",
            created_at=T0,
            updated_at=T0,
        )
    insert(
        "managed_object_publications",
        operation_key="retained-podcast-operation",
        object_id="b" * 32,
        content_type="audio/mp4",
        state="released",
        created_at=T0,
        updated_at=T0,
    )
    insert(
        "managed_object_references",
        owner_kind="podcast_review_audio",
        owner_id="30",
        role="audio",
        object_id="b" * 32,
        created_at=T0,
    )
    # Equal hashes, a path equal to an object ID, and a retained liveness record
    # are deliberately NOT permission to infer the new typed link.
    return tuple(metadata.sorted_tables)


def snapshot(connection, tables):
    return {
        table.name: connection.execute(
            sa.select(table).order_by(*table.primary_key.columns)
        ).all()
        for table in tables
    }


def indexes(connection, tables):
    inspector = sa.inspect(connection)
    return {
        table.name: [
            {
                **index,
                "dialect_options": {
                    key: str(value)
                    for key, value in index.get("dialect_options", {}).items()
                },
            }
            for index in inspector.get_indexes(table.name)
        ]
        for table in tables
    }


def columns(connection):
    return {
        column["name"]: {
            **column,
            "type": str(column["type"]),
        }
        for column in sa.inspect(connection).get_columns(ASSETS)
    }


def assert_asset_schema(connection):
    inspector = sa.inspect(connection)
    schema = {c["name"]: c for c in inspector.get_columns(ASSETS)}
    assert schema["managed_object_id"]["type"].length == 32
    assert schema["managed_object_id"]["nullable"] is True
    assert schema["managed_object_id"]["default"] is None
    assert isinstance(schema["relative_path"]["type"], sa.Text)
    assert schema["relative_path"]["nullable"] is True
    foreign_keys = inspector.get_foreign_keys(ASSETS)
    assert len(foreign_keys) == 1  # In particular, no User FK for string owners.
    foreign_key = foreign_keys[0]
    assert foreign_key["name"] == "fk_podcast_review_clip_asset_object"
    assert foreign_key["constrained_columns"] == ["managed_object_id"]
    assert foreign_key["referred_table"] == "managed_objects"
    assert foreign_key["referred_columns"] == ["id"]
    assert foreign_key["options"]["ondelete"] == "RESTRICT"
    assert "ck_podcast_review_clip_asset_storage" in {
        c["name"] for c in inspector.get_check_constraints(ASSETS)
    }
    assert {
        c["name"]: c["column_names"] for c in inspector.get_unique_constraints(ASSETS)
    } == {
        "uq_podcast_review_clip_asset_hash": ["owner_user_id", "sha256"],
        "uq_podcast_review_clip_asset_source_hash": ["owner_user_id", "source_sha256"],
    }
    clip_fk = next(
        fk
        for fk in inspector.get_foreign_keys("podcast_review_clips")
        if fk["constrained_columns"] == ["asset_id"]
    )
    assert clip_fk["referred_table"] == ASSETS
    assert clip_fk["options"]["ondelete"] == "SET NULL"


def upgrade(connection):
    with Operations.context(MigrationContext.configure(connection)):
        migration().upgrade()


def exercise_conversion(connection):
    tables = seed_prior(connection)
    before = snapshot(connection, tables)
    prior_indexes = indexes(connection, tables)
    prior_columns = columns(connection)
    revision = migration()
    assert revision.revision == "4ea7b0c2f5d6"
    assert revision.down_revision == "3df6a9b1e4c5"
    upgrade(connection)
    upgrade(connection)
    assert snapshot(connection, tables) == before
    assert indexes(connection, tables) == prior_indexes
    expected_columns = {
        **prior_columns,
        "relative_path": {**prior_columns["relative_path"], "nullable": True},
    }
    upgraded_columns = columns(connection)
    assert upgraded_columns.pop("managed_object_id")
    assert upgraded_columns == expected_columns
    assert_asset_schema(connection)
    assert (
        connection.scalar(
            sa.text(
                f"SELECT count(*) FROM {ASSETS} WHERE managed_object_id IS NOT NULL"
            )
        )
        == 0
    )

    savepoint = connection.begin_nested()
    try:
        connection.execute(
            sa.text(
                f"UPDATE {ASSETS} SET relative_path=NULL, managed_object_id=:object_id WHERE id=30"
            ),
            {"object_id": OBJECT_ID},
        )
        # Even the independent retained Asset with no Clip prevents downgrade.
        current = snapshot(connection, tables)
        with Operations.context(MigrationContext.configure(connection)):
            revision.upgrade()
            with pytest.raises(RuntimeError, match="coordinated backup recovery"):
                revision.downgrade()
        assert snapshot(connection, tables) == current
        assert (
            connection.scalar(
                sa.text(f"SELECT managed_object_id FROM {ASSETS} WHERE id=30")
            )
            == OBJECT_ID
        )
        assert_asset_schema(connection)
    finally:
        savepoint.rollback()
    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert columns(connection) == prior_columns
    assert indexes(connection, tables) == prior_indexes
    assert snapshot(connection, tables) == before
    assert_rejected(
        connection,
        f"UPDATE {ASSETS} SET relative_path=NULL WHERE id=30",
        "23502",
        "NOT NULL constraint failed",
    )
    upgrade(connection)
    assert snapshot(connection, tables) == before
    assert indexes(connection, tables) == prior_indexes
    return tables, before


def assert_rejected(connection, statement, sqlstate, sqlite_message):
    nested = connection.begin_nested()
    try:
        with pytest.raises(sa.exc.IntegrityError) as caught:
            connection.execute(sa.text(statement))
        if connection.dialect.name == "postgresql":
            assert caught.value.orig.sqlstate == sqlstate
        else:
            assert sqlite_message in str(caught.value.orig)
    finally:
        nested.rollback()


def exercise_constraints(connection):
    # Real enforcement must be restored outside the SQLite schema owner.
    savepoint = connection.begin_nested()
    try:
        for statement, state, message in (
            (
                f"UPDATE {ASSETS} SET relative_path=NULL WHERE id=10",
                "23514",
                "ck_podcast_review_clip_asset_storage",
            ),
            (
                f"UPDATE {ASSETS} SET managed_object_id='{OBJECT_ID}' WHERE id=10",
                "23514",
                "ck_podcast_review_clip_asset_storage",
            ),
            (
                f"UPDATE {ASSETS} SET relative_path=NULL, managed_object_id='{'c' * 32}' WHERE id=10",
                "23503",
                "FOREIGN KEY constraint failed",
            ),
            (
                f"UPDATE {ASSETS} SET sha256='{'a' * 64}' WHERE id=30",
                "23505",
                "owner_user_id, podcast_review_clip_assets.sha256",
            ),
            (
                f"UPDATE {ASSETS} SET source_sha256='{'b' * 64}' WHERE id=30",
                "23505",
                "owner_user_id, podcast_review_clip_assets.source_sha256",
            ),
        ):
            assert_rejected(connection, statement, state, message)
        # Two owners with equal hashes may share bytes, never logical identity.
        connection.execute(
            sa.text(
                f"UPDATE {ASSETS} SET relative_path=NULL, managed_object_id=:object_id WHERE id IN (10, 20)"
            ),
            {"object_id": OBJECT_ID},
        )
        assert connection.execute(
            sa.text(
                f"SELECT id, owner_user_id, managed_object_id FROM {ASSETS} ORDER BY id"
            )
        ).all() == [
            (10, LOCAL_OWNER, OBJECT_ID),
            (20, "7", OBJECT_ID),
            (30, LOCAL_OWNER, None),
        ]
        assert_rejected(
            connection,
            f"DELETE FROM managed_objects WHERE id='{OBJECT_ID}'",
            "23503",
            "FOREIGN KEY constraint failed",
        )
        assert_rejected(
            connection,
            f"UPDATE {ASSETS} SET managed_object_id=NULL WHERE id=10",
            "23514",
            "ck_podcast_review_clip_asset_storage",
        )
        assert_rejected(
            connection,
            f"UPDATE {ASSETS} SET relative_path='guessed.m4a' WHERE id=10",
            "23514",
            "ck_podcast_review_clip_asset_storage",
        )
        # Removing the last Clip still does not prune its independent Asset.
        connection.execute(
            sa.text("DELETE FROM podcast_review_clips WHERE asset_id=10")
        )
        assert connection.scalar(sa.text(f"SELECT count(*) FROM {ASSETS}")) == 3
        connection.execute(
            sa.text(
                f"UPDATE {ASSETS} SET relative_path='legacy/retained.m4a', managed_object_id=NULL WHERE id=20"
            )
        )
        # Only the now-Clip-less Asset still links this object; no liveness
        # reference or publication exists for OBJECT_ID to mask its RESTRICT.
        assert_rejected(
            connection,
            f"DELETE FROM managed_objects WHERE id='{OBJECT_ID}'",
            "23503",
            "FOREIGN KEY constraint failed",
        )
    finally:
        savepoint.rollback()


async def history(connection):
    return (
        await connection.execute(
            sa.text(
                "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
            )
        )
    ).all()


@pytest.mark.asyncio
async def test_nonempty_sqlite_asset_roundtrip_and_reopened_constraints(tmp_path):
    engine = engine_for(tmp_path / "assets.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables, before = await connection.run_sync(exercise_conversion)
        await engine.dispose()
        async with engine.begin() as connection:
            assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
            await assert_integrity(connection)
            await connection.run_sync(assert_asset_schema)
            await connection.run_sync(exercise_constraints)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "replacement", "ledger"])
async def test_desktop_22_rollback_reopen_and_replay_preserve_review(
    tmp_path, failure, monkeypatch
):
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 22),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: snapshot(c, tables))
            before_columns = await connection.run_sync(columns)
            before_indexes = await connection.run_sync(lambda c: indexes(c, tables))
            await connection.execute(
                sa.text(
                    "CREATE TABLE local_schema_migrations (revision INTEGER PRIMARY KEY, "
                    "name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO local_schema_migrations VALUES (:revision, :name, '2026-09-01')"
                ),
                [
                    dict(revision=n, name=name)
                    for n, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if n < 22
                ],
            )
            await connection.execute(
                sa.text(
                    "CREATE TABLE local_schema_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
                )
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO local_schema_metadata VALUES ('schema_marker', 'desktop-local-sqlite-v4', '2026-09-01')"
                )
            )
            before_history = await history(connection)
        if failure:

            def inject(_connection, _cursor, statement, parameters, *_):
                rejected = (
                    f"ALTER TABLE _alembic_tmp_{ASSETS} RENAME TO {ASSETS}" in statement
                    if failure == "replacement"
                    else "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 22
                )
                if rejected:
                    raise RuntimeError("injected Podcast asset migration failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(
                    RuntimeError, match="injected Podcast asset migration"
                ):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            # Also check the held pool immediately; reopening alone could hide
            # failure to restore FK enforcement on the migration connection.
            async with engine.connect() as connection:
                await assert_integrity(connection)
            await engine.dispose()
            async with engine.connect() as connection:
                assert await history(connection) == before_history
                assert (
                    await connection.run_sync(lambda c: snapshot(c, tables)) == before
                )
                assert await connection.run_sync(columns) == before_columns
                assert (
                    await connection.run_sync(lambda c: indexes(c, tables))
                    == before_indexes
                )
                assert f"_alembic_tmp_{ASSETS}" not in await connection.run_sync(
                    lambda c: sa.inspect(c).get_table_names()
                )
                assert (
                    await connection.execute(
                        sa.text("SELECT value, updated_at FROM local_schema_metadata")
                    )
                ).one() == ("desktop-local-sqlite-v4", "2026-09-01")
                await assert_integrity(connection)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            completed_history = await history(connection)
            assert completed_history[:-1] == before_history
            assert completed_history[-1][:2] == REVISION
            await assert_integrity(connection)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as connection:
            assert await history(connection) == completed_history
            assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
            assert (
                await connection.run_sync(lambda c: indexes(c, tables))
                == before_indexes
            )
            assert (
                await connection.scalar(
                    sa.text(
                        f"SELECT count(*) FROM {ASSETS} WHERE managed_object_id IS NOT NULL"
                    )
                )
                == 0
            )
            await connection.run_sync(assert_asset_schema)
            await connection.run_sync(exercise_constraints)
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("direction", ["upgrade", "downgrade"])
async def test_asset_replacement_requires_exclusive_sqlite_schema_owner(
    tmp_path, direction
):
    engine = engine_for(tmp_path / "unsafe.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_prior)
            if direction == "downgrade":
                await connection.run_sync(upgrade)
            before = await connection.run_sync(lambda c: snapshot(c, tables))
            before_columns = await connection.run_sync(columns)
        async with engine.begin() as connection:

            def unsafe(conn):
                with Operations.context(MigrationContext.configure(conn)):
                    getattr(migration(), direction)()

            with pytest.raises(RuntimeError, match="exclusive SQLite schema owner"):
                await connection.run_sync(unsafe)
            assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
            assert await connection.run_sync(columns) == before_columns
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_fresh_desktop_baseline_and_orm_preserve_owner_scoped_identity(tmp_path):
    engine = engine_for(tmp_path / "fresh.db")
    replacements = []

    def observe(_connection, _cursor, statement, *_):
        if f"_alembic_tmp_{ASSETS}" in statement:
            replacements.append(statement)

    sa.event.listen(engine.sync_engine, "before_cursor_execute", observe)
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as connection:
            await connection.run_sync(assert_asset_schema)
            await assert_integrity(connection)
            assert [tuple(row[:2]) for row in await history(connection)] == list(
                local_schema.LOCAL_SCHEMA_REVISIONS
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO managed_objects (id, sha256, size_bytes, backend, intent_json, state) "
                    "VALUES (:id, :sha, 12, 'local', '{}', 'ready')"
                ),
                {"id": OBJECT_ID, "sha": "a" * 64},
            )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            session.add_all(
                [
                    PodcastReviewClipAsset(
                        owner_user_id=owner,
                        sha256="a" * 64,
                        source_sha256="b" * 64,
                        relative_path=path,
                        managed_object_id=object_id,
                        mime_type="audio/mp4",
                        byte_size=12,
                        duration_seconds=1.25,
                        created_at=T0,
                    )
                    for owner, path, object_id in (
                        (LOCAL_OWNER, "kept/Original.M4A", None),
                        ("7", None, OBJECT_ID),
                        ("another-local-profile", None, OBJECT_ID),
                    )
                ]
            )
            await session.commit()
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        assert replacements == []
        async with sessions() as session:
            assets = (
                await session.scalars(
                    sa.select(PodcastReviewClipAsset).order_by(
                        PodcastReviewClipAsset.id
                    )
                )
            ).all()
            assert [asset.owner_user_id for asset in assets] == [
                LOCAL_OWNER,
                "7",
                "another-local-profile",
            ]
            assert [asset.relative_path for asset in assets] == [
                "kept/Original.M4A",
                None,
                None,
            ]
            assert [asset.managed_object_id for asset in assets] == [
                None,
                OBJECT_ID,
                OBJECT_ID,
            ]
            assert len({asset.id for asset in assets}) == 3
            assert all(asset.created_at == T0 for asset in assets)
            assert (
                await session.scalar(
                    sa.text("SELECT count(*) FROM managed_object_references")
                )
                == 0
            )
            assert (
                await session.scalar(
                    sa.text("SELECT count(*) FROM managed_object_publications")
                )
                == 0
            )
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", observe)
        await engine.dispose()
