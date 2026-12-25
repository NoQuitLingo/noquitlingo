import asyncio
import os
from pathlib import Path
from tempfile import gettempdir
from typing import AsyncGenerator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

# FORCE an isolated test database before app imports. A process-specific file keeps
# concurrent pytest-xdist workers and simultaneous local runs from racing over one
# SQLite schema while still allowing services with independent engines to share it.
TEST_DATABASE_PATH = Path(gettempdir()) / f"noquitlingo-pytest-{os.getpid()}.db"
TEST_DATABASE_URL = f"sqlite+aiosqlite:///{TEST_DATABASE_PATH.as_posix()}"
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
# Tests opt into synthetic plugins; never import an operator's Python file.
os.environ["POLICY_PLUGIN_PATH"] = ""
os.environ["POLICY_REQUIRED_OPERATIONS"] = ""
# Signup tests explicitly opt into mocked Turnstile; never inherit live credentials.
os.environ["AUTH_TURNSTILE_REQUIRED"] = "false"
os.environ["TURNSTILE_SECRET_KEY"] = ""
# No ordinary fixture registration may send real mail or inherit hosted gates.
# Email-specific tests opt in with an explicitly controlled sender.
os.environ["AUTH_EMAIL_VERIFICATION_ENABLED"] = "false"
os.environ["RESEND_API_KEY"] = ""
# Ordinary tests must not inherit real error-reporting credentials from .env.
# Sentry tests use an in-memory SDK transport and explicit synthetic settings.
os.environ["SENTRY_ENABLED"] = "false"
os.environ["SENTRY_DSN"] = ""
os.environ["SENTRY_PSEUDONYM_KEY"] = ""
# Fleet-health tests supply their own isolated database/configuration.
os.environ["OPERATIONS_READ_KEY"] = ""
os.environ["OPERATIONS_EXPECTED_PRODUCERS"] = "0"

_PROVIDER_CREDENTIAL_ENV_NAMES = (
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "DASHSCOPE_API_KEY",
)


def _remove_test_database_files() -> None:
    for suffix in ("", "-shm", "-wal"):
        try:
            Path(f"{TEST_DATABASE_PATH}{suffix}").unlink(missing_ok=True)
        except OSError:
            # A separately constructed app engine may still own a Windows handle.
            # The process-specific temp path prevents that file from being reused.
            pass


_remove_test_database_files()


def pytest_configure(config: pytest.Config) -> None:
    """Keep the external-free gate independent from local provider credentials."""

    mark_expression = config.getoption("markexpr") or ""
    if "not external" not in mark_expression:
        return
    for name in _PROVIDER_CREDENTIAL_ENV_NAMES:
        os.environ[name] = ""
    # Drop named profiles from both sources before any app settings are built.
    for name in tuple(os.environ):
        if name.upper().startswith("ASR_"):
            del os.environ[name]
    os.environ["NOQUITLINGO_ASR_PROCESS_ONLY"] = "1"
    os.environ["TRANSCRIPTION_SERVICE_API_KEYS"] = "[]"
    # Clear complete endpoint groups: clearing only keys would leave partial
    # settings when the developer's .env configures text AI.
    for role in ("PRIMARY", "FALLBACK"):
        for field in ("API_KEY", "BASE_URL", "MODEL"):
            os.environ[f"LLM_{role}_{field}"] = ""
        os.environ[f"LLM_{role}_EXTRA_BODY"] = "{}"
        os.environ[f"LLM_{role}_PROVIDER"] = "openai"


@pytest.fixture
def fast_aui_streaming(monkeypatch):
    """Preserve AUI scheduling without paying demo presentation delays."""

    from app.services.aui import timing as aui_timing

    async def skip_delay(_seconds: float) -> None:
        await asyncio.sleep(0)

    monkeypatch.setattr(aui_timing, "delay", skip_delay)


@pytest.fixture(scope="session")
async def db_engine():
    """Create async engine and tables once per session."""
    from app.core import db as app_db
    import app.models.orm  # noqa: F401
    from app.db.pragmas import build_engine_connect_args, install_sqlite_pragmas

    Base = app_db.Base

    engine = create_async_engine(
        TEST_DATABASE_URL,
        echo=False,
        connect_args=build_engine_connect_args(TEST_DATABASE_URL),
        # The externally owned rollback transaction must not reserve the writer
        # before an independently owned API session runs. Production IMMEDIATE
        # and pool-size-one behavior has separate real concurrency coverage.
        execution_options={"noquitlingo_sqlite_begin_mode": "DEFERRED"},
    )
    install_sqlite_pragmas(engine, database_url=TEST_DATABASE_URL)

    async with engine.begin() as conn:
        # Reset DB state: Drop all and Create all
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    try:
        yield engine
    finally:
        await engine.dispose()
        await app_db.engine.dispose()
        _remove_test_database_files()


@pytest.fixture
async def db_session(db_engine) -> AsyncGenerator[AsyncSession, None]:
    """
    Creates a new database session for a test.
    Rolls back the transaction at the end to ensure isolation.
    """
    connection = await db_engine.connect()
    # The shared begin hook makes SELECT/DDL/SAVEPOINT part of this transaction.
    transaction = await connection.begin()

    session_factory = async_sessionmaker(
        bind=connection, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    session = session_factory()
    # Keep the Session transaction aligned with the externally managed
    # connection transaction. Services can then detect that the caller already
    # owns a transaction instead of trying to open a second SQLite transaction.
    await session.begin()

    yield session

    # Cleanup
    await session.close()
    await transaction.rollback()
    await connection.close()


@pytest.fixture
async def client(db_session) -> AsyncGenerator[AsyncClient, None]:
    """
    FastAPI Test Client with overridden DB dependency.
    """
    from app.core.db import get_db
    from app.main import app

    async def override_get_db():
        yield db_session

    async def override_get_current_user_id():
        return "default_user"

    app.dependency_overrides[get_db] = override_get_db

    # Needs to be imported inside/safely to avoid circular imports if any
    from app.api.routers.core.auth import get_current_user_id

    app.dependency_overrides[get_current_user_id] = override_get_current_user_id

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest.fixture
async def audiobook_transcription_service(tmp_path):
    """Independent short sessions, including commits and competing job workers."""
    from app.db.pragmas import install_sqlite_pragmas
    from app.models.content.audiobook_orm import AudiobookTranscriptionJob
    from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
    from app.models.content.library_entry_orm import LibraryEntry
    from app.models.content.content_upload_orm import ContentUploadAsset
    from app.services.content.audiobook.audiobook_transcription_service import (
        AudiobookTranscriptionService,
    )
    from app.services.transcription.job_limiter import BoundedJobLimiter

    url = f"sqlite+aiosqlite:///{(tmp_path / 'audiobook-jobs.db').as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentUploadAsset,
            AudiobookTranscriptionJob,
        ):
            await conn.run_sync(model.__table__.create)
    try:
        yield AudiobookTranscriptionService(
            async_sessionmaker(engine, expire_on_commit=False),
            BoundedJobLimiter(max_concurrent=1, max_queued=1),
        )
    finally:
        await engine.dispose()
