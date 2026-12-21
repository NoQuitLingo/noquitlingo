"""Avatar schema only: retain legacy keys/accounts, never infer stored bytes."""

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
from app.models.auth.auth_schemas import UserResponse
from app.models.auth.user_orm import User
from tests.test_audiobook_transcript_migration import assert_integrity, engine_for
from tests.test_managed_storage_migration import load_migration as managed_migration

REVISION = (21, "managed-user-avatars-v1")
AVATAR_KEY = "31cb1468-0d1c-4b99-90a0-54ecb079dc53"
OBJECT_ID = "a" * 32
T0 = datetime(2026, 9, 1, 2, 3, 4, 567890, tzinfo=UTC)


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/3df6a9b1e4c5_managed_user_avatars.py"
    )
    spec = spec_from_file_location(path.stem, path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_prior(connection):
    # Frozen pre-link users, not a copy of the evolving ORM. Include all account
    # fields and a cascading child so a SQLite replacement cannot erase history.
    metadata = sa.MetaData()
    users = sa.Table(
        "users",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("hashed_password", sa.String(255), nullable=False),
        sa.Column("username", sa.String(50)),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("is_active", sa.Boolean, nullable=False),
        sa.Column("is_verified", sa.Boolean, nullable=False),
        sa.Column("failed_login_attempts", sa.Integer, nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("last_login_at", sa.DateTime(timezone=True)),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.Column("avatar_key", sa.String(36)),
        sa.Column("token_version", sa.Integer, nullable=False, server_default="0"),
        sa.Index("idx_users_email", "email", unique=True),
        sa.Index("idx_users_username", "username"),
        sa.Index("ix_users_email", "email", unique=True),
    )
    notes = sa.Table(
        "retained_user_notes",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "user_id", sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("metadata", sa.JSON, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    metadata.create_all(connection)
    with Operations.context(MigrationContext.configure(connection)):
        managed_migration().upgrade()
    managed_tables = tuple(
        sa.Table(name, metadata, autoload_with=connection)
        for name in (
            "managed_objects",
            "managed_object_publications",
            "managed_object_references",
        )
    )
    for user_id, key in ((7, AVATAR_KEY), (19, None), (42, OBJECT_ID)):
        connection.execute(
            users.insert().values(
                id=user_id,
                email=f"user-{user_id}@example.test",
                hashed_password=f"synthetic-retained-hash-{user_id}",
                username=None if user_id == 19 else f"Retained {user_id} 世界",
                avatar_key=key,
                role="admin" if user_id == 7 else "user",
                is_active=user_id != 42,
                is_verified=user_id == 7,
                token_version=user_id,
                failed_login_attempts=3,
                locked_until=T0 + timedelta(hours=1),
                created_at=T0,
                updated_at=T0 + timedelta(days=2),
                last_login_at=T0 + timedelta(days=1),
                deleted_at=T0 + timedelta(days=3) if user_id == 42 else None,
            )
        )
        connection.execute(
            notes.insert().values(
                id=user_id + 100,
                user_id=user_id,
                metadata={
                    "note": "Retained personal history 世界",
                    "position": user_id,
                },
                created_at=T0,
            )
        )
    objects, publications, references = managed_tables
    connection.execute(
        objects.insert(),
        [
            dict(
                id=letter * 32,
                sha256=letter * 64,
                size_bytes=17,
                backend="local",
                intent_json={"retained": letter},
                receipt_json={"retained": letter, "version": 1},
                state="ready",
                created_at=T0,
                updated_at=T0,
            )
            for letter in ("a", "b")
        ],
    )
    connection.execute(
        publications.insert().values(
            operation_key="retained-avatar-operation",
            object_id="b" * 32,
            content_type="image/webp",
            state="released",
            created_at=T0,
            updated_at=T0,
        )
    )
    connection.execute(
        references.insert().values(
            owner_kind="user_avatar",
            owner_id="42",
            role="avatar",
            object_id="b" * 32,
            created_at=T0,
        )
    )
    # Neither a matching legacy key nor an existing liveness reference is
    # permission to infer a typed avatar link during this schema-only change.
    return (users, notes, *managed_tables)


def snapshot(connection, tables):
    return {
        table.name: connection.execute(
            sa.select(table).order_by(*table.primary_key.columns)
        ).all()
        for table in tables
    }


def assert_avatar_schema(connection):
    inspector = sa.inspect(connection)
    columns = {c["name"]: c for c in inspector.get_columns("users")}
    assert columns["avatar_key"]["type"].length == 36
    assert columns["avatar_object_id"]["type"].length == 32
    assert columns["avatar_object_id"]["nullable"] is True
    assert columns["avatar_object_id"]["default"] is None
    foreign_key = next(
        fk
        for fk in inspector.get_foreign_keys("users")
        if fk["name"] == "fk_users_avatar_object"
    )
    assert foreign_key["constrained_columns"] == ["avatar_object_id"]
    assert foreign_key["referred_table"] == "managed_objects"
    assert foreign_key["referred_columns"] == ["id"]
    assert foreign_key["options"]["ondelete"] == "RESTRICT"
    assert "ck_users_avatar_object_requires_key" in {
        c["name"] for c in inspector.get_check_constraints("users")
    }


def exercise_conversion(connection):
    tables = seed_prior(connection)
    before = snapshot(connection, tables)
    inspector = sa.inspect(connection)
    prior_columns = {c["name"] for c in inspector.get_columns("users")}
    prior_indexes = inspector.get_indexes("users")
    revision = migration()
    assert revision.revision == "3df6a9b1e4c5"
    assert revision.down_revision == "2ce5f8a0d3b4"
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
        revision.upgrade()
    assert snapshot(connection, tables) == before
    assert sa.inspect(connection).get_indexes("users") == prior_indexes
    assert {c["name"] for c in sa.inspect(connection).get_columns("users")} == (
        prior_columns | {"avatar_object_id"}
    )
    assert_avatar_schema(connection)
    assert (
        connection.scalar(
            sa.text("SELECT count(*) FROM users WHERE avatar_object_id IS NOT NULL")
        )
        == 0
    )

    # A structural downgrade must not discard a committed domain link, even
    # when its old key is still present. Every refusal precedes destructive DDL.
    savepoint = connection.begin_nested()
    try:
        connection.execute(
            sa.text("UPDATE users SET avatar_object_id=:object_id WHERE id=7"),
            {"object_id": OBJECT_ID},
        )
        with Operations.context(MigrationContext.configure(connection)):
            revision.upgrade()
            with pytest.raises(RuntimeError, match="coordinated backup recovery"):
                revision.downgrade()
        assert (
            connection.scalar(sa.text("SELECT avatar_object_id FROM users WHERE id=7"))
            == OBJECT_ID
        )
        assert_avatar_schema(connection)
        assert snapshot(connection, tables) == before
    finally:
        savepoint.rollback()
    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert {
        c["name"] for c in sa.inspect(connection).get_columns("users")
    } == prior_columns
    assert sa.inspect(connection).get_indexes("users") == prior_indexes
    assert snapshot(connection, tables) == before
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert snapshot(connection, tables) == before


def exercise_constraints(connection):
    # Run outside the SQLite schema owner, with real FK enforcement restored.
    savepoint = connection.begin_nested()
    try:
        for statement, sqlstate in (
            (
                "UPDATE users SET avatar_object_id='" + "c" * 32 + "' WHERE id=7",
                "23503",
            ),
            (f"UPDATE users SET avatar_object_id='{OBJECT_ID}' WHERE id=19", "23514"),
            ("UPDATE users SET email='user-7@example.test' WHERE id=42", "23505"),
        ):
            assert_rejected(connection, statement, sqlstate)
        connection.execute(
            sa.text("UPDATE users SET avatar_object_id=:object_id WHERE id=7"),
            {"object_id": OBJECT_ID},
        )
        assert_rejected(
            connection, "UPDATE users SET avatar_key=NULL WHERE id=7", "23514"
        )
        assert_rejected(
            connection, f"DELETE FROM managed_objects WHERE id='{OBJECT_ID}'", "23503"
        )
        # Key-only and no-avatar accounts remain valid alongside the new link.
        assert connection.execute(
            sa.text("SELECT id, avatar_key, avatar_object_id FROM users ORDER BY id")
        ).all() == [(7, AVATAR_KEY, OBJECT_ID), (19, None, None), (42, OBJECT_ID, None)]
    finally:
        savepoint.rollback()


def assert_rejected(connection, statement, sqlstate):
    nested = connection.begin_nested()
    try:
        with pytest.raises(sa.exc.IntegrityError) as caught:
            connection.execute(sa.text(statement))
        if connection.dialect.name == "postgresql":
            assert caught.value.orig.sqlstate == sqlstate
    finally:
        nested.rollback()


async def history(connection):
    return (
        await connection.execute(
            sa.text(
                "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
            )
        )
    ).all()


@pytest.mark.asyncio
async def test_nonempty_sqlite_avatar_roundtrip_and_reopened_constraints(tmp_path):
    engine = engine_for(tmp_path / "avatars.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(exercise_conversion)
        await engine.dispose()
        async with engine.begin() as connection:
            await assert_integrity(connection)
            await connection.run_sync(exercise_constraints)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "replacement", "ledger"])
async def test_desktop_21_rollback_reopen_and_replay_preserve_accounts(
    tmp_path, failure, monkeypatch
):
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 21),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: snapshot(c, tables))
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
                    if n < 21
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
                    "ALTER TABLE _alembic_tmp_users RENAME TO users" in statement
                    if failure == "replacement"
                    else "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 21
                )
                if rejected:
                    raise RuntimeError("injected avatar migration failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected avatar migration"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert await history(connection) == before_history
                assert (
                    await connection.run_sync(lambda c: snapshot(c, tables)) == before
                )
                assert "avatar_object_id" not in await connection.run_sync(
                    lambda c: {
                        col["name"] for col in sa.inspect(c).get_columns("users")
                    }
                )
                assert "_alembic_tmp_users" not in await connection.run_sync(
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
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as connection:
            assert await history(connection) == completed_history
            assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
            assert (
                await connection.scalar(
                    sa.text(
                        "SELECT count(*) FROM users WHERE avatar_object_id IS NOT NULL"
                    )
                )
                == 0
            )
            await connection.run_sync(assert_avatar_schema)
            await connection.run_sync(exercise_constraints)
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_avatar_replacement_requires_exclusive_sqlite_schema_owner(tmp_path):
    engine = engine_for(tmp_path / "unsafe.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: snapshot(c, tables))
        async with engine.begin() as connection:

            def unsafe(conn):
                with Operations.context(MigrationContext.configure(conn)):
                    migration().upgrade()

            with pytest.raises(RuntimeError, match="exclusive SQLite schema owner"):
                await connection.run_sync(unsafe)
            assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_fresh_desktop_schema_and_orm_keep_the_public_avatar_contract(tmp_path):
    engine = engine_for(tmp_path / "fresh.db")
    replacements = []

    def observe(_connection, _cursor, statement, *_):
        if "_alembic_tmp_users" in statement:
            replacements.append(statement)

    sa.event.listen(engine.sync_engine, "before_cursor_execute", observe)
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        assert replacements == []  # The current ORM baseline must not be rebuilt.
        async with engine.begin() as connection:
            await connection.run_sync(assert_avatar_schema)
            await assert_integrity(connection)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            session.add(
                User(
                    email="avatar@example.test",
                    hashed_password="synthetic",
                    username="Retained",
                    avatar_key=AVATAR_KEY,
                )
            )
            await session.commit()
        await engine.dispose()
        async with sessions() as session:
            user = (await session.scalars(sa.select(User))).one()
            assert user.avatar_object_id is None
            # The response must stay unchanged even after a domain attaches bytes.
            user.avatar_object_id = OBJECT_ID
            response = UserResponse.model_validate(user).model_dump()
            assert response["avatar_url"] == f"/api/auth/avatars/{AVATAR_KEY}"
            assert set(response) == {
                "id",
                "email",
                "username",
                "avatar_url",
                "role",
                "is_active",
                "is_verified",
                "email_verification_required",
                "passwordless_provider",
                "created_at",
            }
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", observe)
        await engine.dispose()
