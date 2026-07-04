from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse


POSTGRES_DIALECTS = {"postgresql", "postgres"}
SQLITE_DIALECTS = {"sqlite"}


@dataclass(frozen=True)
class DatabaseCapabilities:
    dialect: str
    supports_jsonb: bool
    supports_upsert: bool
    supports_partial_indexes: bool
    supports_for_update: bool
    supports_skip_locked: bool
    supports_advisory_locks: bool
    supports_strict_tables: bool
    supports_returning: bool
    supports_wal: bool


def normalize_dialect_name(value: str | None) -> str:
    raw = (value or "").split("+", 1)[0].strip().lower()
    if raw in POSTGRES_DIALECTS:
        return "postgresql"
    if raw in SQLITE_DIALECTS:
        return "sqlite"
    return raw or "unknown"


def dialect_name_from_url(database_url: str | None) -> str:
    if not database_url:
        return "unknown"
    try:
        parsed = urlparse(str(database_url))
    except Exception:
        return "unknown"
    return normalize_dialect_name(parsed.scheme)


def dialect_name_from_bind(bind: Any) -> str:
    dialect = getattr(getattr(bind, "dialect", None), "name", None)
    return normalize_dialect_name(dialect)


def dialect_name_from_session(session: Any, default: str = "postgresql") -> str:
    bind = None
    get_bind = getattr(session, "get_bind", None)
    if callable(get_bind):
        try:
            bind = get_bind()
        except Exception:
            bind = None
    if bind is None:
        bind = getattr(session, "bind", None)
    dialect = dialect_name_from_bind(bind)
    return default if dialect == "unknown" else dialect


def capabilities_for_dialect(dialect: str | None) -> DatabaseCapabilities:
    normalized = normalize_dialect_name(dialect)
    if normalized == "postgresql":
        return DatabaseCapabilities(
            dialect="postgresql",
            supports_jsonb=True,
            supports_upsert=True,
            supports_partial_indexes=True,
            supports_for_update=True,
            supports_skip_locked=True,
            supports_advisory_locks=True,
            supports_strict_tables=False,
            supports_returning=True,
            supports_wal=True,
        )
    if normalized == "sqlite":
        return DatabaseCapabilities(
            dialect="sqlite",
            supports_jsonb=False,
            supports_upsert=True,
            supports_partial_indexes=True,
            supports_for_update=False,
            supports_skip_locked=False,
            supports_advisory_locks=False,
            supports_strict_tables=True,
            supports_returning=True,
            supports_wal=True,
        )
    return DatabaseCapabilities(
        dialect=normalized,
        supports_jsonb=False,
        supports_upsert=False,
        supports_partial_indexes=False,
        supports_for_update=False,
        supports_skip_locked=False,
        supports_advisory_locks=False,
        supports_strict_tables=False,
        supports_returning=False,
        supports_wal=False,
    )


def capabilities_for_url(database_url: str | None) -> DatabaseCapabilities:
    return capabilities_for_dialect(dialect_name_from_url(database_url))


def capabilities_for_session(session: Any) -> DatabaseCapabilities:
    return capabilities_for_dialect(dialect_name_from_session(session))
