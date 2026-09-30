"""Real ORM/HTTP boundaries for local UTC instants, not decorator-only tests."""

from datetime import UTC, date, datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import Date, DateTime, MetaData, TIMESTAMP, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.schema import CreateTable

from app.api.routers.core import auth as auth_router
from app.api.security.auth_deps import AuthenticatedPrincipal, require_current_user
from app.core.db import Base, get_async_session_factory
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.db.types import AppDateTime
from app.models.core.managed_storage_orm import ManagedObject
from app.models.orm import User


@pytest.fixture
async def instant_database(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'instants.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as connection:
        await connection.run_sync(ManagedObject.__table__.create)
        await connection.run_sync(User.__table__.create)
    try:
        yield engine, async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def _insert_user(
    factory, *, created_at=None, locked_until=None, email="instant@example.com"
):
    values = {
        "email": email,
        "hashed_password": "unused-fixture-hash",
        "locked_until": locked_until,
    }
    if created_at is not None:
        values["created_at"] = created_at
    async with factory() as session:
        user = User(**values)
        session.add(user)
        await session.commit()
        return user.id


@pytest.mark.asyncio
@pytest.mark.parametrize("offset", [-7, 0, 8])
async def test_actual_user_instant_round_trip_reopens_as_utc(instant_database, offset):
    engine, factory = instant_database
    instant = datetime(2030, 9, 8, 4, 15, 16, 123456, tzinfo=UTC)
    supplied = instant.astimezone(timezone(timedelta(hours=offset)))
    user_id = await _insert_user(factory, created_at=supplied, locked_until=supplied)
    await engine.dispose()
    async with factory() as session:
        user = await session.get(User, user_id)
        assert user.created_at == instant
        assert user.locked_until == instant
        assert user.locked_until.tzinfo is UTC
        assert user.locked_until > instant - timedelta(seconds=1)
        assert user.last_login_at is None
        raw = await session.scalar(
            text("SELECT locked_until FROM users WHERE id=:id"), {"id": user_id}
        )
        assert raw == "2030-09-08 04:15:16.123456"


@pytest.mark.asyncio
async def test_server_defaults_and_updates_restore_aware_utc(instant_database):
    _, factory = instant_database
    before = datetime.now(UTC).replace(microsecond=0)
    user_id = await _insert_user(factory)
    async with factory() as session:
        user = await session.get(User, user_id)
        assert before <= user.created_at <= datetime.now(UTC)
        assert user.created_at.tzinfo is UTC
        assert user.updated_at.tzinfo is UTC
        user.username = "updated"
        await session.commit()
        await session.refresh(user)
        assert before <= user.updated_at <= datetime.now(UTC)
        assert user.updated_at.tzinfo is UTC


@pytest.mark.asyncio
async def test_typed_filters_normalize_offsets_before_sql_comparison(instant_database):
    _, factory = instant_database
    earlier = datetime(2030, 9, 8, 4, 15, 16, 123456, tzinfo=UTC)
    later = earlier + timedelta(hours=1)
    first_id = await _insert_user(
        factory, locked_until=earlier.astimezone(timezone(timedelta(hours=8)))
    )
    second_id = await _insert_user(
        factory,
        email="second@example.test",
        locked_until=later.astimezone(timezone(timedelta(hours=-7))),
    )
    async with factory() as session:
        equivalent = earlier.astimezone(timezone(timedelta(hours=-4)))
        assert (
            await session.scalar(select(User.id).where(User.locked_until == equivalent))
            == first_id
        )
        ids = (
            await session.scalars(
                select(User.id).where(
                    User.locked_until >= equivalent, User.locked_until < later
                )
            )
        ).all()
        assert ids == [first_id]
        ordered = (
            await session.scalars(select(User.id).order_by(User.locked_until))
        ).all()
        assert ordered == [first_id, second_id]


@pytest.mark.asyncio
async def test_existing_timestamp_schema_and_naive_utc_rows_are_not_shifted(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'legacy-instants.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    metadata = MetaData()
    managed_objects = ManagedObject.__table__.to_metadata(metadata)
    legacy = User.__table__.to_metadata(metadata)
    for column in legacy.columns:
        if isinstance(column.type, AppDateTime):
            column.type = TIMESTAMP(timezone=True)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(managed_objects.create)
            await connection.run_sync(legacy.create)
            await connection.execute(
                text(
                    "INSERT INTO users (email, hashed_password, role, is_active, is_verified, failed_login_attempts, created_at, updated_at, locked_until) VALUES ('legacy@example.com', 'unused', 'user', 1, 0, 0, '2026-07-03 04:15:16', '2026-07-03 04:15:16.123456', '2030-09-08 04:15:16')"
                )
            )
        await engine.dispose()
        factory = async_sessionmaker(engine)
        async with factory() as session:
            user = await session.scalar(select(User))
            assert user.created_at == datetime(2026, 7, 3, 4, 15, 16, tzinfo=UTC)
            assert user.updated_at == datetime(
                2026, 7, 3, 4, 15, 16, 123456, tzinfo=UTC
            )
            assert user.locked_until == datetime(2030, 9, 8, 4, 15, 16, tzinfo=UTC)
            assert (
                await session.scalar(text("SELECT created_at FROM users"))
                == "2026-07-03 04:15:16"
            )
            types = {
                row[1]: row[2]
                for row in await session.execute(text("PRAGMA table_info(users)"))
            }
            assert types["created_at"] == "TIMESTAMP"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_auth_api_serializes_utc_and_compares_real_sqlite_lock(
    instant_database, monkeypatch
):
    _, factory = instant_database
    supplied = datetime(2030, 9, 8, 12, 15, 16, tzinfo=timezone(timedelta(hours=8)))
    user_id = await _insert_user(
        factory, created_at=supplied, locked_until=datetime(2099, 1, 1, tzinfo=UTC)
    )
    app = FastAPI()
    app.include_router(auth_router.router)
    app.dependency_overrides[get_async_session_factory] = lambda: factory
    app.dependency_overrides[require_current_user] = lambda: AuthenticatedPrincipal(
        user_id=user_id
    )

    async def authenticated_fixture(_factory, _email, _password):
        async with factory() as session:
            return await session.get(User, user_id)

    # Only password verification is replaced; the returned lock is read from the
    # actual model, and the real login/profile routes perform comparison/JSON.
    monkeypatch.setattr(auth_router, "authenticate_user", authenticated_fixture)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://fixture"
    ) as client:
        response = await client.get("/api/auth/me")
        assert response.status_code == 200
        assert response.json()["created_at"] == "2030-09-08T04:15:16Z"
        assert "hashed_password" not in response.json()
        locked = await client.post(
            "/api/auth/login",
            json={"email": "instant@example.com", "password": "fixture-only"},
        )
        assert locked.status_code == 403


def test_all_registered_instant_columns_use_portable_type_and_preserve_postgres_ddl():
    # Model registration includes the actual app schema; new raw datetime types
    # fail this guard even if no particular domain's small fixture touched them.
    instant_columns = [
        column
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, (DateTime, AppDateTime))
    ]
    assert instant_columns
    assert not [
        f"{column.table.name}.{column.name}"
        for column in instant_columns
        if not isinstance(column.type, AppDateTime)
    ]
    dialect = postgresql.dialect()
    baseline_metadata = MetaData()
    for table in Base.metadata.tables.values():
        table.to_metadata(baseline_metadata)
    for table in Base.metadata.tables.values():
        original = str(CreateTable(table).compile(dialect=dialect))
        baseline = baseline_metadata.tables[table.name]
        for column in baseline.columns:
            if isinstance(column.type, AppDateTime):
                column.type = TIMESTAMP(timezone=True)
        baseline_ddl = str(CreateTable(baseline).compile(dialect=dialect))
        # to_metadata rebuilds an unordered constraint set. Keep column order
        # explicit, but ignore only the nonsemantic order/trailing commas of
        # otherwise identical DDL lines (including every default/constraint).
        assert list(baseline.columns.keys()) == list(table.columns.keys())

        def normalize(ddl):
            return sorted(
                line.strip().rstrip(",") for line in ddl.splitlines() if line.strip()
            )

        assert normalize(baseline_ddl) == normalize(original), table.name
    calendar_columns = [
        column
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, Date)
    ]
    assert calendar_columns
    assert all(column.type.python_type is date for column in calendar_columns)
