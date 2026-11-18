from __future__ import annotations

import enum
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from sqlalchemy import Boolean, DateTime, JSON, String
from sqlalchemy.dialects import postgresql
from sqlalchemy.types import CHAR, TypeDecorator

from app.db.capabilities import normalize_dialect_name


class AppUUID(TypeDecorator):
    """Portable UUID column type for PostgreSQL and SQLite-backed local DBs."""

    impl = CHAR
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if normalize_dialect_name(dialect.name) == "postgresql":
            return dialect.type_descriptor(postgresql.UUID(as_uuid=True))
        return dialect.type_descriptor(CHAR(36))

    def process_bind_param(self, value: Any, dialect):
        if value is None:
            return None
        normalized = value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
        if normalize_dialect_name(dialect.name) == "postgresql":
            return normalized
        return str(normalized)

    def process_result_value(self, value: Any, dialect):
        if value is None or isinstance(value, uuid.UUID):
            return value
        return uuid.UUID(str(value))


class AppJSON(TypeDecorator):
    """JSON payload type that uses JSONB on PostgreSQL and JSON on SQLite."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if normalize_dialect_name(dialect.name) == "postgresql":
            return dialect.type_descriptor(postgresql.JSONB())
        return dialect.type_descriptor(JSON())


class AppDateTime(TypeDecorator):
    """UTC-normalized instant type with SQLite-safe round-tripping."""

    # The public type describes an aware instant. Only SQLite's physical codec
    # is naive; load_dialect_impl and the processors own that representation.
    impl = DateTime(timezone=True)
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if normalize_dialect_name(dialect.name) == "postgresql":
            return dialect.type_descriptor(DateTime(timezone=True))
        return dialect.type_descriptor(DateTime(timezone=False))

    def process_bind_param(self, value: Any, dialect):
        if value is None:
            return None
        if not isinstance(value, datetime):
            raise TypeError("AppDateTime values must be datetime instances")
        if value.tzinfo is None:
            normalized = value.replace(tzinfo=timezone.utc)
        else:
            normalized = value.astimezone(timezone.utc)
        if normalize_dialect_name(dialect.name) == "sqlite":
            return normalized.replace(tzinfo=None)
        return normalized

    def process_result_value(self, value: Any, dialect):
        if value is None:
            return None
        if not isinstance(value, datetime):
            return value
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class AppEnum(TypeDecorator):
    """Portable string enum with optional value validation."""

    impl = String
    cache_ok = True

    def __init__(
        self,
        values: Iterable[str | enum.Enum] | type[enum.Enum] | None = None,
        *,
        name: str | None = None,
        length: int = 64,
    ) -> None:
        if isinstance(values, type) and issubclass(values, enum.Enum):
            normalized_values = tuple(str(item.value) for item in values)
        elif values is None:
            normalized_values = ()
        else:
            normalized_values = tuple(
                str(item.value) if isinstance(item, enum.Enum) else str(item)
                for item in values
            )
        self.values = normalized_values
        self.name = name
        self.length = length
        super().__init__(length=length)

    def load_dialect_impl(self, dialect):
        if normalize_dialect_name(dialect.name) == "postgresql" and self.values:
            return dialect.type_descriptor(
                postgresql.ENUM(*self.values, name=self.name, create_type=False)
            )
        return dialect.type_descriptor(String(self.length))

    def process_bind_param(self, value: Any, dialect):
        if value is None:
            return None
        normalized = str(value.value) if isinstance(value, enum.Enum) else str(value)
        if self.values and normalized not in self.values:
            allowed = ", ".join(self.values)
            raise ValueError(
                f"Invalid enum value {normalized!r}; expected one of: {allowed}"
            )
        return normalized


class AppBoolean(TypeDecorator):
    """Portable boolean type seam for future dialect-specific behavior."""

    impl = Boolean
    cache_ok = True

    def load_dialect_impl(self, dialect):
        return dialect.type_descriptor(Boolean())

    def process_result_value(self, value: Any, dialect):
        if value is None:
            return None
        return bool(value)
