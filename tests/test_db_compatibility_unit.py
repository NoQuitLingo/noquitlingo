from datetime import datetime, timezone
from types import SimpleNamespace
import uuid

import pytest
from sqlalchemy import Column, MetaData, Table, create_engine, text
from sqlalchemy.schema import CreateTable
from sqlalchemy.dialects import postgresql, sqlite

from app.db.capabilities import capabilities_for_url, dialect_name_from_url
from app.db.pragmas import build_engine_connect_args, install_sqlite_pragmas
from app.db.types import AppBoolean, AppDateTime, AppEnum, AppJSON, AppUUID
from app.db.upsert import (
    for_update_kwargs_if_supported,
    insert_for_session,
    on_conflict_do_nothing_for_session,
    on_conflict_do_update_for_session,
    with_for_update_if_supported,
)
from app.models.ai_tools.cache_orm import SentenceCollocationCache
from app.models.content.podcast_orm import PodcastFavoriteEpisode
from app.models.learning.content_review_orm import ContentReviewSession
from app.models.learning.learning_orm import PracticeSession
from app.models.orm import ContentProgress


def _session_for_dialect(name: str):
    return SimpleNamespace(bind=SimpleNamespace(dialect=SimpleNamespace(name=name)))


def test_capabilities_detect_postgresql_and_sqlite_urls():
    assert (
        dialect_name_from_url("postgresql+asyncpg://u:p@localhost/db") == "postgresql"
    )
    assert dialect_name_from_url("sqlite+aiosqlite:///local.db") == "sqlite"

    postgres = capabilities_for_url("postgresql+asyncpg://u:p@localhost/db")
    sqlite_caps = capabilities_for_url("sqlite+aiosqlite:///local.db")

    assert postgres.supports_jsonb is True
    assert postgres.supports_skip_locked is True
    assert sqlite_caps.supports_jsonb is False
    assert sqlite_caps.supports_for_update is False
    assert sqlite_caps.supports_upsert is True


def test_engine_connect_args_stay_dialect_specific():
    assert build_engine_connect_args("postgresql+asyncpg://u:p@localhost/db") == {
        "server_settings": {"timezone": "UTC"}
    }
    assert build_engine_connect_args("sqlite+aiosqlite:///local.db") == {
        "check_same_thread": False
    }
    assert build_engine_connect_args("mysql://localhost/db") == {}


def test_sqlite_pragmas_enable_foreign_keys_and_busy_timeout():
    engine = create_engine("sqlite:///:memory:")
    install_sqlite_pragmas(
        engine,
        database_url="sqlite:///:memory:",
        busy_timeout_ms=3210,
    )

    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA foreign_keys")).scalar() == 1
        assert conn.execute(text("PRAGMA busy_timeout")).scalar() == 3210

    engine.dispose()


def test_upsert_helper_uses_postgresql_constraint_by_default():
    session = SimpleNamespace()
    stmt = insert_for_session(session, ContentProgress).values(
        user_id="u1",
        source_type="epub",
        source_id="book",
        anchor_kind="sentence",
        anchor_index=1,
    )
    stmt = on_conflict_do_update_for_session(
        stmt,
        session,
        constraint="uq_content_progress_user_source",
        index_elements=["user_id", "source_type", "source_id"],
        set_={"anchor_index": 2},
    )

    sql = str(stmt.compile(dialect=postgresql.dialect()))
    assert "ON CONFLICT ON CONSTRAINT uq_content_progress_user_source" in sql


def test_upsert_helper_uses_sqlite_index_elements_for_sqlite_sessions():
    session = _session_for_dialect("sqlite")
    stmt = insert_for_session(session, ContentProgress).values(
        user_id="u1",
        source_type="epub",
        source_id="book",
        anchor_kind="sentence",
        anchor_index=1,
    )
    stmt = on_conflict_do_update_for_session(
        stmt,
        session,
        constraint="uq_content_progress_user_source",
        index_elements=["user_id", "source_type", "source_id"],
        set_={"anchor_index": 2},
    )

    sql = str(stmt.compile(dialect=sqlite.dialect()))
    assert "ON CONFLICT (user_id, source_type, source_id)" in sql
    assert "ON CONSTRAINT" not in sql


def test_upsert_helper_uses_postgresql_index_elements_when_constraint_is_absent():
    session = _session_for_dialect("postgresql")
    stmt = insert_for_session(session, SentenceCollocationCache).values(
        sentence_hash="h1",
        sentence_preview="A sentence",
        collocations=[],
    )
    stmt = on_conflict_do_update_for_session(
        stmt,
        session,
        index_elements=["sentence_hash"],
        set_={"sentence_preview": "Updated sentence"},
    )

    sql = str(stmt.compile(dialect=postgresql.dialect()))
    assert "ON CONFLICT (sentence_hash)" in sql
    assert "ON CONSTRAINT" not in sql


def test_do_nothing_helper_uses_postgresql_constraint_when_available():
    session = _session_for_dialect("postgresql")
    stmt = insert_for_session(session, PodcastFavoriteEpisode).values(
        user_id="u1",
        episode_id=9,
    )
    stmt = on_conflict_do_nothing_for_session(
        stmt,
        session,
        constraint="uq_podcast_favorite_episode",
        index_elements=[
            PodcastFavoriteEpisode.user_id,
            PodcastFavoriteEpisode.episode_id,
        ],
    )

    sql = str(stmt.compile(dialect=postgresql.dialect()))
    assert "ON CONFLICT ON CONSTRAINT uq_podcast_favorite_episode" in sql


def test_do_nothing_helper_uses_sqlite_index_elements_for_named_constraints():
    session = _session_for_dialect("sqlite")
    stmt = insert_for_session(session, PodcastFavoriteEpisode).values(
        user_id="u1",
        episode_id=9,
    )
    stmt = on_conflict_do_nothing_for_session(
        stmt,
        session,
        constraint="uq_podcast_favorite_episode",
        index_elements=[
            PodcastFavoriteEpisode.user_id,
            PodcastFavoriteEpisode.episode_id,
        ],
    )

    sql = str(stmt.compile(dialect=sqlite.dialect()))
    assert "ON CONFLICT (user_id, episode_id)" in sql
    assert "ON CONSTRAINT" not in sql


def test_for_update_helper_skips_sqlite_lock_clause():
    stmt = with_for_update_if_supported(
        ContentProgress.__table__.select(),
        _session_for_dialect("sqlite"),
    )
    sql = str(stmt.compile(dialect=sqlite.dialect()))
    assert "FOR UPDATE" not in sql

    pg_stmt = with_for_update_if_supported(
        ContentProgress.__table__.select(),
        _session_for_dialect("postgresql"),
    )
    pg_sql = str(pg_stmt.compile(dialect=postgresql.dialect()))
    assert "FOR UPDATE" in pg_sql


def test_for_update_kwargs_skip_sqlite_get_locks():
    assert for_update_kwargs_if_supported(_session_for_dialect("sqlite")) == {}
    assert for_update_kwargs_if_supported(_session_for_dialect("postgresql")) == {
        "with_for_update": True
    }


def test_partial_indexes_keep_where_clauses_for_postgresql_and_sqlite():
    practice_index = next(
        index
        for index in PracticeSession.__table__.indexes
        if index.name == "uq_practice_active_continuation_source"
    )
    review_index = next(
        index
        for index in ContentReviewSession.__table__.indexes
        if index.name == "uq_content_review_active_session"
    )

    for index in (practice_index, review_index):
        assert index.dialect_options["postgresql"]["where"] is not None
        assert index.dialect_options["sqlite"]["where"] is not None


def test_portable_types_compile_for_postgresql_and_sqlite():
    metadata = MetaData()
    table = Table(
        "portable_types",
        metadata,
        Column("id", AppUUID(), primary_key=True),
        Column("payload", AppJSON(), nullable=False),
        Column("created_at", AppDateTime(), nullable=False),
        Column("state", AppEnum(["queued", "done"], name="portable_state")),
        Column("enabled", AppBoolean(), nullable=False),
    )

    pg_sql = str(CreateTable(table).compile(dialect=postgresql.dialect()))
    sqlite_sql = str(CreateTable(table).compile(dialect=sqlite.dialect()))

    assert "UUID" in pg_sql
    assert "JSONB" in pg_sql
    assert "portable_state" in pg_sql
    assert "CHAR(36)" in sqlite_sql
    assert "JSON" in sqlite_sql
    assert "VARCHAR(64)" in sqlite_sql


def test_portable_uuid_round_trips_as_uuid_instances():
    value = uuid.uuid4()
    app_uuid = AppUUID()

    assert app_uuid.process_bind_param(value, postgresql.dialect()) == value
    assert app_uuid.process_bind_param(str(value), sqlite.dialect()) == str(value)
    assert app_uuid.process_result_value(str(value), sqlite.dialect()) == value


def test_portable_datetime_normalizes_sqlite_values_to_utc():
    app_datetime = AppDateTime()
    assert app_datetime.timezone is True
    assert app_datetime.dialect_impl(postgresql.dialect()).impl.timezone is True
    assert app_datetime.dialect_impl(sqlite.dialect()).impl.timezone is False
    aware = datetime(2026, 7, 3, 8, 30, tzinfo=timezone.utc)

    sqlite_value = app_datetime.process_bind_param(aware, sqlite.dialect())
    assert sqlite_value == datetime(2026, 7, 3, 8, 30)
    assert sqlite_value.tzinfo is None

    result_value = app_datetime.process_result_value(sqlite_value, sqlite.dialect())
    assert result_value == aware
    assert result_value.tzinfo == timezone.utc


def test_portable_enum_validates_known_values():
    app_enum = AppEnum(["queued", "done"], name="job_state")

    assert app_enum.process_bind_param("queued", sqlite.dialect()) == "queued"
    with pytest.raises(ValueError):
        app_enum.process_bind_param("invalid", sqlite.dialect())
