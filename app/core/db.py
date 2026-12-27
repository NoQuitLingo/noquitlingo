from __future__ import annotations

import logging
import time
from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Any, TypeAlias

from sqlalchemy import event
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings
from app.db.pragmas import (
    build_engine_connect_args,
    build_engine_pool_options,
    install_sqlite_pragmas,
)
from app.services.core.runtime_metrics import runtime_metrics

logger = logging.getLogger(__name__)

# Create Async Engine
# SQL logging is controlled by SQL_ECHO env var

engine = create_async_engine(
    settings.DATABASE_URL,
    echo=settings.SQL_ECHO,
    future=True,
    connect_args=build_engine_connect_args(settings.DATABASE_URL),
    **build_engine_pool_options(settings.DATABASE_URL),
)
install_sqlite_pragmas(engine, database_url=settings.DATABASE_URL)

# Create Session Factory
AsyncSessionLocal = async_sessionmaker(
    bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
)
AsyncSessionFactory: TypeAlias = Callable[[], AbstractAsyncContextManager[AsyncSession]]

_POOL_HOLD_STARTED_KEY = "noquitlingo_runtime_metrics_checkout_started"


def _pool_value(pool: Any, method_name: str) -> int | None:
    method = getattr(pool, method_name, None)
    if not callable(method):
        return None
    try:
        return int(method())
    except (TypeError, ValueError, AttributeError):
        return None


def refresh_runtime_pool_metrics() -> None:
    pool = engine.sync_engine.pool
    pool_size = _pool_value(pool, "size")
    max_overflow = getattr(pool, "_max_overflow", None)
    capacity = pool_size
    if pool_size is not None and isinstance(max_overflow, int):
        capacity = pool_size + max(max_overflow, 0)

    overflow = _pool_value(pool, "overflow")
    runtime_metrics.update_pool_state(
        checked_out=_pool_value(pool, "checkedout"),
        checked_in=_pool_value(pool, "checkedin"),
        overflow=max(overflow, 0) if overflow is not None else None,
        capacity=capacity,
    )


def _install_pool_metrics() -> None:
    pool = engine.sync_engine.pool
    if getattr(pool, "_noquitlingo_runtime_metrics_installed", False):
        return
    setattr(pool, "_noquitlingo_runtime_metrics_installed", True)

    @event.listens_for(pool, "checkout")
    def _record_checkout(_connection, connection_record, _proxy) -> None:
        try:
            connection_record.info[_POOL_HOLD_STARTED_KEY] = time.perf_counter()
            refresh_runtime_pool_metrics()
        except Exception:
            logger.debug(
                "Failed to record database pool checkout metrics", exc_info=True
            )

    @event.listens_for(pool, "checkin")
    def _record_checkin(_connection, connection_record) -> None:
        try:
            started = connection_record.info.pop(_POOL_HOLD_STARTED_KEY, None)
            if isinstance(started, (int, float)):
                runtime_metrics.record_connection_hold(time.perf_counter() - started)
            refresh_runtime_pool_metrics()
        except Exception:
            logger.debug(
                "Failed to record database pool checkin metrics", exc_info=True
            )

    refresh_runtime_pool_metrics()


def _record_checkout_timeout() -> None:
    runtime_metrics.record_checkout_timeout()
    refresh_runtime_pool_metrics()
    snapshot = runtime_metrics.snapshot()
    logger.warning(
        "Database pool checkout timeout: checked_out=%s capacity=%s observed_timeouts=%s",
        snapshot.pool_checked_out,
        snapshot.pool_capacity,
        snapshot.checkout_timeout_count,
    )


def get_async_session_factory() -> AsyncSessionFactory:
    """FastAPI dependency seam for short, internally-owned database sessions."""
    return AsyncSessionLocal


@asynccontextmanager
async def open_async_session(
    session_factory: AsyncSessionFactory,
) -> AsyncGenerator[AsyncSession, None]:
    """Open one measured short session from an injected factory."""
    async with session_factory() as session:
        wait_started = time.perf_counter()
        try:
            await session.connection()
        except SQLAlchemyTimeoutError:
            runtime_metrics.record_checkout_wait(time.perf_counter() - wait_started)
            _record_checkout_timeout()
            raise
        runtime_metrics.record_checkout_wait(time.perf_counter() - wait_started)

        try:
            yield session
        except SQLAlchemyTimeoutError:
            _record_checkout_timeout()
            raise


_install_pool_metrics()


# Base Model
class Base(DeclarativeBase):
    pass


# Dependency Injection for API Routes
async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    Standard dependency injection for API routes.
    Usage: async def endpoint(db: AsyncSession = Depends(get_db)):
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except SQLAlchemyTimeoutError:
            _record_checkout_timeout()
            raise
        finally:
            await session.close()


@asynccontextmanager
async def get_db_context() -> AsyncGenerator[AsyncSession, None]:
    """
    Context manager for database sessions (alternative to dependency injection).
    Use this when you need explicit session control.

    Usage:
        async with get_db_context() as db:
            await db.execute(...)
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except SQLAlchemyTimeoutError:
            _record_checkout_timeout()
            raise
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


async def get_db_health() -> bool:
    """
    Check database connectivity.

    Returns:
        True if database is connected, False otherwise.
    """
    from sqlalchemy import text

    try:
        async with AsyncSessionLocal() as session:
            await session.execute(text("SELECT 1"))
            return True
    except SQLAlchemyTimeoutError:
        _record_checkout_timeout()
        return False
    except Exception:
        return False
