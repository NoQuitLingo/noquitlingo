from __future__ import annotations

import json
from collections.abc import Iterable
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import Select, Table, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import Base
from app.db.reading_target_review_v1 import SCHEDULE_OWNERS
from app.services.desktop_local_mutation_service import (
    build_desktop_local_mutation_merge_preview,
    count_desktop_local_mutations,
)

BACKUP_FORMAT = "noquitlingo.desktop-local-backup.v1"
BACKUP_SCHEMA_VERSION = 1

PATH_FIELD_NAMES = {
    "absolute_path",
    "artifact_dir",
    "artifact_file",
    "cache_path",
    "file_path",
    "local_path",
    "primary_path",
    "source_folder",
    "source_path",
}

BODY_FIELD_NAMES = {
    "blocks",
    "body",
    "content",
    "full_text",
    "html",
    "markdown",
    "raw_text",
    "sentences",
    "text",
    "transcript",
}

# User-authored note bodies are primary user data, not redistributable source
# bodies. They must survive a Local-Only backup, including inside a pending
# note mutation that has not yet been merged.
USER_AUTHORED_BODY_FIELDS = {
    "content_notes": {"body"},
}

GLOBAL_METADATA_TABLES = {
    "content_sources",
    "source_items",
    "source_item_units",
    "content_index_states",
}

PODCAST_METADATA_TABLES = {
    "podcast_feeds",
    "podcast_episodes",
}

_SCHEDULE_OWNER_QUERY = (
    " UNION ".join(
        f"SELECT schedule_id FROM {name} WHERE user_id = :user_id"
        for name in SCHEDULE_OWNERS
    )
    + """ UNION SELECT legacy_schedule_id FROM reading_review_target_origins
    WHERE user_id = :user_id AND legacy_schedule_id IS NOT NULL"""
)

# Targets/origins/attempts/help all have user_id and are exported by the generic
# account inventory below. Retained aggregate children do not; include every
# original evidence/signal/completion snapshot without merging repeated origins.
CHILD_TABLE_QUERIES = {
    "review_schedules": f"""
        SELECT rs.* FROM review_schedules rs
        WHERE rs.id IN ({_SCHEDULE_OWNER_QUERY})
        ORDER BY rs.id
    """,
    "review_transitions": f"""
        SELECT rt.* FROM review_transitions rt
        WHERE rt.schedule_id IN ({_SCHEDULE_OWNER_QUERY})
        ORDER BY rt.schedule_id, rt.answered_at, rt.id
    """,
    "reading_review_evidence": """
        SELECT e.* FROM reading_review_evidence e
        JOIN reading_review_items i ON i.id = e.review_item_id
        WHERE i.user_id = :user_id ORDER BY e.id
    """,
    "reading_review_sessions": """
        SELECT s.* FROM reading_review_sessions s
        JOIN reading_review_items i ON i.id = s.review_item_id
        WHERE i.user_id = :user_id ORDER BY s.id
    """,
    "reading_review_session_signals": """
        SELECT s.* FROM reading_review_session_signals s
        JOIN reading_review_sessions r ON r.id = s.session_id
        JOIN reading_review_items i ON i.id = r.review_item_id
        WHERE i.user_id = :user_id ORDER BY s.id
    """,
    "podcast_playlist_items": """
        SELECT ppi.*
        FROM podcast_playlist_items ppi
        JOIN podcast_playlists pp ON pp.id = ppi.playlist_id
        WHERE pp.user_id = :user_id
        ORDER BY ppi.playlist_id, ppi.position, ppi.id
    """,
}


def _json_value(
    value: Any,
    *,
    preserved_body_fields: set[str] | frozenset[str] = frozenset(),
) -> Any:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, bytes):
        return value.hex()
    if isinstance(value, dict):
        return _sanitize_record(
            value,
            preserved_body_fields=preserved_body_fields,
        )
    if isinstance(value, (list, tuple)):
        return [
            _json_value(item, preserved_body_fields=preserved_body_fields)
            for item in value
        ]
    return value


def _sanitize_record(
    record: dict[str, Any],
    *,
    preserved_body_fields: set[str] | frozenset[str] = frozenset(),
) -> dict[str, Any]:
    sanitized: dict[str, Any] = {}
    normalized_preserved_fields = {field.lower() for field in preserved_body_fields}
    for key, value in record.items():
        normalized_key = str(key)
        lower_key = normalized_key.lower()
        if lower_key in PATH_FIELD_NAMES:
            continue
        if (
            lower_key in BODY_FIELD_NAMES
            and lower_key not in normalized_preserved_fields
        ):
            continue
        sanitized[normalized_key] = _json_value(
            value,
            preserved_body_fields=normalized_preserved_fields,
        )
    return sanitized


def _sanitize_table_record(
    table_name: str,
    record: dict[str, Any],
) -> dict[str, Any]:
    preserved_body_fields = set(USER_AUTHORED_BODY_FIELDS.get(table_name, set()))
    if table_name == "desktop_local_mutations" and record.get("entity_type") == "note":
        preserved_body_fields.add("body")
    return _sanitize_record(
        record,
        preserved_body_fields=preserved_body_fields,
    )


def _detail_owner_user_id(record: dict[str, Any]) -> str | None:
    detail = record.get("detail_json")
    if isinstance(detail, dict):
        owner = detail.get("owner_user_id")
        if isinstance(owner, str) and owner.strip():
            return owner.strip()
    return None


def _metadata_record_visible_to_user(record: dict[str, Any], *, user_id: str) -> bool:
    owner = _detail_owner_user_id(record)
    return owner is None or owner == user_id


def _json_size(payload: Any) -> int:
    return len(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str).encode(
            "utf-8"
        )
    )


async def _fetch_statement_rows(
    db: AsyncSession,
    statement: Select[Any],
    *,
    table_name: str,
) -> list[dict[str, Any]]:
    result = await db.execute(statement)
    return [
        _sanitize_table_record(table_name, dict(row)) for row in result.mappings().all()
    ]


async def _fetch_statement_raw_rows(
    db: AsyncSession,
    statement: Select[Any],
) -> list[dict[str, Any]]:
    result = await db.execute(statement)
    return [dict(row) for row in result.mappings().all()]


async def _fetch_raw_rows(
    db: AsyncSession,
    sql: str,
    *,
    user_id: str,
) -> list[dict[str, Any]]:
    from sqlalchemy import text

    result = await db.execute(text(sql), {"user_id": user_id})
    return [_sanitize_record(dict(row)) for row in result.mappings().all()]


def _table_select(table: Table) -> Select[Any]:
    return select(*table.c).order_by(*_stable_order_columns(table))


def _stable_order_columns(table: Table) -> tuple[Any, ...]:
    for column_name in ("id", "created_at", "updated_at"):
        column = table.c.get(column_name)
        if column is not None:
            return (column,)
    return tuple(table.primary_key.columns) or tuple(table.c)[:1]


def _user_scoped_tables() -> list[Table]:
    return [
        table
        for table in Base.metadata.sorted_tables
        if "user_id" in table.c and table.name != "users"
    ]


async def _export_user_scoped_tables(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, list[dict[str, Any]]]:
    data: dict[str, list[dict[str, Any]]] = {}
    for table in _user_scoped_tables():
        statement = _table_select(table).where(table.c.user_id == user_id)
        data[table.name] = await _fetch_statement_rows(
            db,
            statement,
            table_name=table.name,
        )
    for table_name, sql in CHILD_TABLE_QUERIES.items():
        data[table_name] = await _fetch_raw_rows(db, sql, user_id=user_id)
    return data


async def _export_global_metadata_tables(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, list[dict[str, Any]]]:
    data: dict[str, list[dict[str, Any]]] = {}
    visible_source_item_ids: set[Any] | None = None
    table_names = sorted(
        (GLOBAL_METADATA_TABLES | PODCAST_METADATA_TABLES)
        - {"source_items", "source_item_units"}
    )
    table_names.extend(["source_items", "source_item_units"])
    for table_name in table_names:
        table = Base.metadata.tables.get(table_name)
        if table is None:
            continue
        raw_rows = await _fetch_statement_raw_rows(db, _table_select(table))
        if table_name == "source_items":
            raw_rows = [
                row
                for row in raw_rows
                if _metadata_record_visible_to_user(row, user_id=user_id)
            ]
            visible_source_item_ids = {row.get("id") for row in raw_rows}
        elif table_name == "source_item_units" and visible_source_item_ids is not None:
            raw_rows = [
                row
                for row in raw_rows
                if row.get("source_item_id") in visible_source_item_ids
            ]
        data[table_name] = [_sanitize_record(row) for row in raw_rows]
    return data


def _count_rows(data: dict[str, list[dict[str, Any]]]) -> dict[str, int]:
    return {table_name: len(rows) for table_name, rows in sorted(data.items())}


def _count_payload_bytes(
    rows_by_table: Iterable[tuple[str, list[dict[str, Any]]]],
) -> int:
    return sum(_json_size(rows) for _, rows in rows_by_table)


async def _excluded_media_summary(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, Any]:
    del db, user_id
    return {
        "resourceCount": 0,
        "bytes": 0,
        "reason": "Media bodies are excluded from the default Local-Only JSON backup.",
    }


def _empty_bucket() -> dict[str, int]:
    return {"count": 0, "bytes": 0}


def _bucket(count: int, bytes_value: int) -> dict[str, int]:
    return {"count": int(count), "bytes": int(bytes_value)}


def _local_profile_payload(user_id: str, generated_at: str) -> dict[str, Any]:
    return {
        "localProfileId": user_id,
        "deviceId": "python-sidecar",
        "displayName": "Local Profile",
        "cloudAccountId": None,
        "bindingState": "local_only",
        "createdAt": generated_at,
        "updatedAt": generated_at,
    }


async def build_desktop_local_backup_payload(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, Any]:
    generated_at = datetime.now(timezone.utc).isoformat()
    user_data = await _export_user_scoped_tables(db, user_id=user_id)
    metadata = await _export_global_metadata_tables(db, user_id=user_id)
    counts = _count_rows({**metadata, **user_data})
    metadata_bytes = _count_payload_bytes(metadata.items())
    user_bytes = _count_payload_bytes(user_data.items())
    excluded_media = await _excluded_media_summary(db, user_id=user_id)
    user_row_count = sum(len(rows) for rows in user_data.values())
    metadata_row_count = sum(len(rows) for rows in metadata.values())
    mutation_count = await count_desktop_local_mutations(db, user_id=user_id)
    if mutation_count:
        merge_preview = await build_desktop_local_mutation_merge_preview(
            db,
            user_id=user_id,
        )
        merge_preview["localOnly"]["count"] += int(excluded_media["resourceCount"])
        merge_preview["localOnly"]["bytes"] += int(excluded_media["bytes"])
    else:
        merge_preview = {
            "canMerge": _bucket(user_row_count, user_bytes),
            "metadataOnly": _bucket(metadata_row_count, metadata_bytes),
            "localOnly": _bucket(
                int(excluded_media["resourceCount"]),
                int(excluded_media["bytes"]),
            ),
            "optionalUpload": _empty_bucket(),
            "pendingMutationCount": user_row_count + metadata_row_count,
            "conflictCount": 0,
        }

    return {
        "format": BACKUP_FORMAT,
        "generatedAt": generated_at,
        "schemaVersion": BACKUP_SCHEMA_VERSION,
        "includesMediaBodies": False,
        "mediaPolicy": {
            "defaultExportExcludesMediaBodies": True,
            "mediaArchiveIsSeparateExplicitAction": True,
        },
        "localProfile": _local_profile_payload(user_id, generated_at),
        "mergePreview": merge_preview,
        "excludedMedia": excluded_media,
        "counts": counts,
        "data": {
            "metadata": metadata,
            "user": user_data,
        },
    }
