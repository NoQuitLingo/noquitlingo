#!/usr/bin/env python3
"""Repair EPUB user-activity timestamps from a pre-migration backup.

The plan phase reads a restored pre-migration database and the current database,
maps old EPUB unit IDs through the current alias payloads, and writes an
optimistic repair plan. The apply phase updates only rows whose activity time,
technical update time, and progress position still exactly match that plan.

Database URLs are read from environment variables so credentials do not need to
appear in command history. Run ``--help`` for examples and required arguments.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Iterable, Mapping

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

sys.path.insert(0, str(Path(__file__).parent.parent))

from app.services.content.reading.epub_unit_migration import (  # noqa: E402
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    resolve_epub_unit_alias,
)
from app.services.core.source_id import parse_source_id  # noqa: E402


PLAN_SCHEMA_VERSION = 1
PROGRESS_TABLE = "content_progress"
CURSOR_TABLE = "content_progress_cursors"
ProgressIdentityKey = tuple[str, str, datetime, int, bool]
CursorIdentityKey = tuple[str, str, datetime, float, bool]


def _datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        normalized = value.strip().replace("Z", "+00:00")
        try:
            parsed = datetime.fromisoformat(normalized)
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _iso(value: Any) -> str | None:
    parsed = _datetime(value)
    return parsed.isoformat() if parsed else None


def _activity_key(row: Mapping[str, Any]) -> tuple[float, int]:
    activity_at = _datetime(row.get("activity_at"))
    return (
        activity_at.timestamp() if activity_at else 0.0,
        int(row.get("anchor_index") or 0),
    )


def _alias_lookup(
    alias_payloads: Iterable[Mapping[str, Any]],
) -> dict[str, Mapping[str, Any]]:
    lookup: dict[str, Mapping[str, Any]] = {}
    for payload in alias_payloads:
        aliases = payload.get("aliases")
        if isinstance(aliases, Mapping):
            for old_source_id in aliases:
                lookup[str(old_source_id)] = payload
        for old_source_id in payload.get("unmapped_source_ids") or []:
            lookup[str(old_source_id)] = payload
    return lookup


def _current_row_is_polluted(
    row: Mapping[str, Any],
    *,
    pollution_start: datetime,
    pollution_end: datetime,
) -> bool:
    activity_at = _datetime(row.get("last_activity_at"))
    updated_at = _datetime(row.get("updated_at"))
    return bool(
        activity_at
        and updated_at
        and activity_at == updated_at
        and pollution_start <= activity_at <= pollution_end
    )


def _skip(
    skipped: list[dict[str, Any]],
    *,
    table: str,
    user_id: str,
    source_id: str,
    reason: str,
) -> None:
    skipped.append(
        {
            "table": table,
            "user_id": user_id,
            "source_id": source_id,
            "reason": reason,
        }
    )


def _epub_item_id(source_id: str) -> str | None:
    parsed = parse_source_id(source_id)
    if parsed is None or parsed.source_type != "epub":
        return None
    return parsed.item_id


def _progress_identity_key(row: Mapping[str, Any]) -> ProgressIdentityKey | None:
    source_id = str(row.get("source_id") or "")
    item_id = _epub_item_id(source_id)
    created_at = _datetime(row.get("created_at"))
    if item_id is None or created_at is None:
        return None
    return (
        str(row.get("user_id") or ""),
        item_id,
        created_at,
        max(int(row.get("anchor_index") or 0), 0),
        bool(row.get("is_completed")),
    )


def _cursor_identity_key(row: Mapping[str, Any]) -> CursorIdentityKey | None:
    source_id = str(row.get("content_id") or "")
    item_id = _epub_item_id(source_id)
    created_at = _datetime(row.get("created_at"))
    if item_id is None or created_at is None:
        return None
    return (
        str(row.get("user_id") or ""),
        item_id,
        created_at,
        float(row.get("position_seconds") or 0),
        bool(row.get("is_finished")),
    )


def _progress_identity_lookup(
    rows: Iterable[Mapping[str, Any]],
) -> dict[ProgressIdentityKey, list[Mapping[str, Any]]]:
    lookup: dict[ProgressIdentityKey, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        key = _progress_identity_key(row)
        if key is None:
            continue
        lookup[key].append(row)
    return lookup


def _cursor_identity_lookup(
    rows: Iterable[Mapping[str, Any]],
) -> dict[CursorIdentityKey, list[Mapping[str, Any]]]:
    lookup: dict[CursorIdentityKey, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        key = _cursor_identity_key(row)
        if key is None:
            continue
        lookup[key].append(row)
    return lookup


def _progress_identity_counts(
    rows: Iterable[Mapping[str, Any]],
) -> Counter[ProgressIdentityKey]:
    return Counter(
        key for row in rows if (key := _progress_identity_key(row)) is not None
    )


def _cursor_identity_counts(
    rows: Iterable[Mapping[str, Any]],
) -> Counter[CursorIdentityKey]:
    return Counter(
        key for row in rows if (key := _cursor_identity_key(row)) is not None
    )


def _progress_identity_candidate(
    row: Mapping[str, Any],
    lookup: Mapping[ProgressIdentityKey, list[Mapping[str, Any]]],
    backup_counts: Mapping[ProgressIdentityKey, int],
) -> dict[str, Any] | None:
    old_source_id = str(row.get("source_id") or "")
    key = _progress_identity_key(row)
    if key is None or backup_counts.get(key, 0) != 1:
        return None
    matches = lookup.get(key, [])
    if len(matches) != 1:
        return None
    current = matches[0]
    current_anchor = max(int(current.get("anchor_index") or 0), 0)
    return {
        "activity_at": row.get("updated_at"),
        "anchor_index": current_anchor,
        "expected_anchor_index": current_anchor,
        "is_completed": bool(current.get("is_completed")),
        "total": current_anchor + 1,
        "old_source_id": old_source_id,
        "target_source_id": str(current.get("source_id") or ""),
        "mapping_method": "created_at_state_identity",
    }


def _cursor_identity_candidate(
    row: Mapping[str, Any],
    lookup: Mapping[CursorIdentityKey, list[Mapping[str, Any]]],
    backup_counts: Mapping[CursorIdentityKey, int],
) -> dict[str, Any] | None:
    old_source_id = str(row.get("content_id") or "")
    key = _cursor_identity_key(row)
    if key is None or backup_counts.get(key, 0) != 1:
        return None
    matches = lookup.get(key, [])
    if len(matches) != 1:
        return None
    current = matches[0]
    position = float(current.get("position_seconds") or 0)
    duration = float(current.get("duration_seconds") or 0)
    is_finished = bool(current.get("is_finished"))
    return {
        "activity_at": row.get("updated_at"),
        "anchor_index": max(int(round(position)) - 1, 0),
        "expected_position_seconds": position,
        "expected_duration_seconds": duration,
        "is_finished": is_finished,
        "total": max(int(round(duration)), 1),
        "old_source_id": old_source_id,
        "target_source_id": str(current.get("content_id") or ""),
        "mapping_method": "created_at_state_identity",
    }


def _mapped_progress_groups(
    rows: Iterable[Mapping[str, Any]],
    alias_by_source_id: Mapping[str, Mapping[str, Any]],
    skipped: list[dict[str, Any]],
    *,
    identity_lookup: Mapping[ProgressIdentityKey, list[Mapping[str, Any]]]
    | None = None,
    identity_counts: Mapping[ProgressIdentityKey, int] | None = None,
) -> dict[tuple[str, str], list[dict[str, Any]]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        user_id = str(row.get("user_id") or "")
        old_source_id = str(row.get("source_id") or "")
        payload = alias_by_source_id.get(old_source_id)
        if payload is None:
            identity_candidate = (
                _progress_identity_candidate(row, identity_lookup, identity_counts)
                if identity_lookup is not None and identity_counts is not None
                else None
            )
            if identity_candidate is not None:
                groups[(user_id, identity_candidate["target_source_id"])].append(
                    identity_candidate
                )
                continue
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=old_source_id,
                reason="alias_payload_missing",
            )
            continue
        old_anchor = max(int(row.get("anchor_index") or 0), 0)
        resolved = resolve_epub_unit_alias(
            payload,
            old_source_id,
            old_anchor,
            strict_anchor=True,
        )
        if resolved is None:
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=old_source_id,
                reason="alias_unresolved",
            )
            continue
        is_completed = bool(row.get("is_completed"))
        anchor_index = resolved.total - 1 if is_completed else resolved.anchor_index
        groups[(user_id, resolved.source_id)].append(
            {
                "activity_at": row.get("updated_at"),
                "anchor_index": anchor_index,
                "is_completed": is_completed,
                "total": resolved.total,
                "old_source_id": old_source_id,
                "mapping_method": "unit_alias",
            }
        )
    return groups


def _cursor_anchor(row: Mapping[str, Any]) -> int:
    locator = row.get("locator")
    if isinstance(locator, str):
        try:
            locator = json.loads(locator)
        except json.JSONDecodeError:
            locator = None
    if isinstance(locator, Mapping):
        try:
            return max(int(locator.get("sentence_index")), 0)
        except (TypeError, ValueError):
            pass
    return max(int(round(float(row.get("position_seconds") or 0))) - 1, 0)


def _mapped_cursor_groups(
    rows: Iterable[Mapping[str, Any]],
    alias_by_source_id: Mapping[str, Mapping[str, Any]],
    skipped: list[dict[str, Any]],
    *,
    identity_lookup: Mapping[CursorIdentityKey, list[Mapping[str, Any]]] | None = None,
    identity_counts: Mapping[CursorIdentityKey, int] | None = None,
) -> dict[tuple[str, str], list[dict[str, Any]]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        user_id = str(row.get("user_id") or "")
        old_source_id = str(row.get("content_id") or "")
        payload = alias_by_source_id.get(old_source_id)
        if payload is None:
            identity_candidate = (
                _cursor_identity_candidate(row, identity_lookup, identity_counts)
                if identity_lookup is not None and identity_counts is not None
                else None
            )
            if identity_candidate is not None:
                groups[(user_id, identity_candidate["target_source_id"])].append(
                    identity_candidate
                )
                continue
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=old_source_id,
                reason="alias_payload_missing",
            )
            continue
        resolved = resolve_epub_unit_alias(
            payload,
            old_source_id,
            _cursor_anchor(row),
            strict_anchor=True,
        )
        if resolved is None:
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=old_source_id,
                reason="alias_unresolved",
            )
            continue
        is_finished = bool(row.get("is_finished"))
        anchor_index = resolved.total - 1 if is_finished else resolved.anchor_index
        groups[(user_id, resolved.source_id)].append(
            {
                "activity_at": row.get("updated_at"),
                "anchor_index": anchor_index,
                "is_finished": is_finished,
                "total": resolved.total,
                "old_source_id": old_source_id,
                "mapping_method": "unit_alias",
            }
        )
    return groups


def _reject_identity_collisions(
    groups: dict[tuple[str, str], list[dict[str, Any]]],
    skipped: list[dict[str, Any]],
    *,
    table: str,
) -> None:
    """Fail closed when an identity fallback shares a target with another row."""

    for key, candidates in tuple(groups.items()):
        uses_identity_fallback = any(
            candidate.get("mapping_method") == "created_at_state_identity"
            for candidate in candidates
        )
        if not uses_identity_fallback or len(candidates) == 1:
            continue
        user_id, _target_source_id = key
        for candidate in candidates:
            _skip(
                skipped,
                table=table,
                user_id=user_id,
                source_id=str(candidate.get("old_source_id") or ""),
                reason="ambiguous_created_at_state_identity",
            )
        del groups[key]


def _corroborated_maintenance_rows(
    current_progress: Mapping[tuple[str, str], Mapping[str, Any]],
    current_cursors: Mapping[tuple[str, str], Mapping[str, Any]],
    pollution_markers: Iterable[datetime],
) -> tuple[set[tuple[str, str]], set[tuple[str, str]]]:
    markers = {
        marker
        for value in pollution_markers
        if (marker := _datetime(value)) is not None
    }
    progress_keys: set[tuple[str, str]] = set()
    cursor_keys: set[tuple[str, str]] = set()
    paired_keys = current_progress.keys() & current_cursors.keys()
    for key, row in current_progress.items():
        activity_at = _datetime(row.get("last_activity_at"))
        updated_at = _datetime(row.get("updated_at"))
        if (
            key not in paired_keys
            and activity_at == updated_at
            and activity_at in markers
        ):
            progress_keys.add(key)
    for key, row in current_cursors.items():
        activity_at = _datetime(row.get("last_activity_at"))
        updated_at = _datetime(row.get("updated_at"))
        if (
            key not in paired_keys
            and activity_at == updated_at
            and activity_at in markers
        ):
            cursor_keys.add(key)
    for key in paired_keys:
        progress = current_progress[key]
        cursor = current_cursors[key]
        timestamps = {
            _datetime(progress.get("last_activity_at")),
            _datetime(progress.get("updated_at")),
            _datetime(cursor.get("last_activity_at")),
            _datetime(cursor.get("updated_at")),
        }
        if None not in timestamps and len(timestamps) == 1:
            progress_keys.add(key)
            cursor_keys.add(key)
    return progress_keys, cursor_keys


def build_repair_plan(
    *,
    backup_progress_rows: Iterable[Mapping[str, Any]],
    backup_cursor_rows: Iterable[Mapping[str, Any]],
    current_progress_rows: Iterable[Mapping[str, Any]],
    current_cursor_rows: Iterable[Mapping[str, Any]],
    alias_payloads: Iterable[Mapping[str, Any]],
    pollution_start: datetime,
    pollution_end: datetime,
    pollution_markers: Iterable[datetime] = (),
    allow_created_at_state_fallback: bool = False,
) -> dict[str, Any]:
    backup_progress_rows = list(backup_progress_rows)
    backup_cursor_rows = list(backup_cursor_rows)
    current_progress_rows = list(current_progress_rows)
    current_cursor_rows = list(current_cursor_rows)
    pollution_start = _datetime(pollution_start) or pollution_start
    pollution_end = _datetime(pollution_end) or pollution_end
    if pollution_start > pollution_end:
        raise ValueError("pollution_start must not be after pollution_end")
    normalized_pollution_markers = tuple(
        marker
        for value in pollution_markers
        if (marker := _datetime(value)) is not None
    )

    aliases = _alias_lookup(alias_payloads)
    current_progress = {
        (str(row.get("user_id") or ""), str(row.get("source_id") or "")): row
        for row in current_progress_rows
    }
    current_cursors = {
        (str(row.get("user_id") or ""), str(row.get("content_id") or "")): row
        for row in current_cursor_rows
    }
    operations: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    corroborated_progress_keys, corroborated_cursor_keys = (
        _corroborated_maintenance_rows(
            current_progress,
            current_cursors,
            normalized_pollution_markers,
        )
    )

    progress_groups = _mapped_progress_groups(
        backup_progress_rows,
        aliases,
        skipped,
        identity_lookup=(
            _progress_identity_lookup(current_progress_rows)
            if allow_created_at_state_fallback
            else None
        ),
        identity_counts=(
            _progress_identity_counts(backup_progress_rows)
            if allow_created_at_state_fallback
            else None
        ),
    )
    _reject_identity_collisions(progress_groups, skipped, table=PROGRESS_TABLE)
    for (user_id, source_id), candidates in progress_groups.items():
        candidate = max(candidates, key=_activity_key)
        desired_activity = _datetime(candidate.get("activity_at"))
        current = current_progress.get((user_id, source_id))
        if current is None:
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="current_progress_missing",
            )
            continue
        if not _current_row_is_polluted(
            current,
            pollution_start=pollution_start,
            pollution_end=pollution_end,
        ):
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="activity_outside_pollution_window",
            )
            continue
        is_completed = any(bool(item["is_completed"]) for item in candidates)
        expected_anchor = int(
            candidate.get(
                "expected_anchor_index",
                int(candidate["total"]) - 1
                if is_completed
                else int(candidate["anchor_index"]),
            )
        )
        if (
            int(current.get("anchor_index") or 0) != expected_anchor
            or bool(current.get("is_completed")) != is_completed
        ):
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="current_progress_changed",
            )
            continue
        if (user_id, source_id) not in corroborated_progress_keys:
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="uncorroborated_maintenance_timestamp",
            )
            continue
        current_activity = _datetime(current.get("last_activity_at"))
        if desired_activity is None or current_activity is None:
            _skip(
                skipped,
                table=PROGRESS_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="activity_timestamp_missing",
            )
            continue
        if desired_activity >= current_activity:
            continue
        operations.append(
            {
                "table": PROGRESS_TABLE,
                "user_id": user_id,
                "source_id": source_id,
                "expected_anchor_index": expected_anchor,
                "expected_is_completed": is_completed,
                "expected_last_activity_at": current_activity.isoformat(),
                "expected_updated_at": _iso(current.get("updated_at")),
                "desired_last_activity_at": desired_activity.isoformat(),
                "mapped_from": sorted(
                    {str(item["old_source_id"]) for item in candidates}
                ),
                "mapping_method": str(candidate.get("mapping_method") or "unit_alias"),
            }
        )

    cursor_groups = _mapped_cursor_groups(
        backup_cursor_rows,
        aliases,
        skipped,
        identity_lookup=(
            _cursor_identity_lookup(current_cursor_rows)
            if allow_created_at_state_fallback
            else None
        ),
        identity_counts=(
            _cursor_identity_counts(backup_cursor_rows)
            if allow_created_at_state_fallback
            else None
        ),
    )
    _reject_identity_collisions(cursor_groups, skipped, table=CURSOR_TABLE)
    for (user_id, source_id), candidates in cursor_groups.items():
        candidate = max(candidates, key=_activity_key)
        desired_activity = _datetime(candidate.get("activity_at"))
        current = current_cursors.get((user_id, source_id))
        if current is None:
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="current_cursor_missing",
            )
            continue
        if not _current_row_is_polluted(
            current,
            pollution_start=pollution_start,
            pollution_end=pollution_end,
        ):
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="activity_outside_pollution_window",
            )
            continue
        is_finished = any(bool(item["is_finished"]) for item in candidates)
        expected_position = float(
            candidate.get(
                "expected_position_seconds",
                candidate["total"]
                if is_finished
                else int(candidate["anchor_index"]) + 1,
            )
        )
        expected_duration = float(
            candidate.get("expected_duration_seconds", candidate["total"])
        )
        if (
            abs(float(current.get("position_seconds") or 0) - expected_position) > 1e-6
            or abs(float(current.get("duration_seconds") or 0) - expected_duration)
            > 1e-6
            or bool(current.get("is_finished")) != is_finished
        ):
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="current_cursor_changed",
            )
            continue
        if (user_id, source_id) not in corroborated_cursor_keys:
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="uncorroborated_maintenance_timestamp",
            )
            continue
        current_activity = _datetime(current.get("last_activity_at"))
        if desired_activity is None or current_activity is None:
            _skip(
                skipped,
                table=CURSOR_TABLE,
                user_id=user_id,
                source_id=source_id,
                reason="activity_timestamp_missing",
            )
            continue
        if desired_activity >= current_activity:
            continue
        operations.append(
            {
                "table": CURSOR_TABLE,
                "user_id": user_id,
                "source_id": source_id,
                "expected_position_seconds": expected_position,
                "expected_duration_seconds": expected_duration,
                "expected_is_finished": is_finished,
                "expected_last_activity_at": current_activity.isoformat(),
                "expected_updated_at": _iso(current.get("updated_at")),
                "desired_last_activity_at": desired_activity.isoformat(),
                "mapped_from": sorted(
                    {str(item["old_source_id"]) for item in candidates}
                ),
                "mapping_method": str(candidate.get("mapping_method") or "unit_alias"),
            }
        )

    table_order = {PROGRESS_TABLE: 0, CURSOR_TABLE: 1}
    operations.sort(
        key=lambda item: (
            table_order[str(item["table"])],
            str(item["user_id"]),
            str(item["source_id"]),
        )
    )
    skipped.sort(
        key=lambda item: (
            table_order[str(item["table"])],
            str(item["user_id"]),
            str(item["source_id"]),
        )
    )
    return {
        "schema_version": PLAN_SCHEMA_VERSION,
        "generated_at": datetime.now(UTC).isoformat(),
        "pollution_window": {
            "start": pollution_start.isoformat(),
            "end": pollution_end.isoformat(),
            "markers": sorted(
                marker.isoformat() for marker in normalized_pollution_markers
            ),
        },
        "created_at_state_fallback_enabled": allow_created_at_state_fallback,
        "summary": {
            PROGRESS_TABLE: sum(
                operation["table"] == PROGRESS_TABLE for operation in operations
            ),
            CURSOR_TABLE: sum(
                operation["table"] == CURSOR_TABLE for operation in operations
            ),
            "skipped": len(skipped),
        },
        "operations": operations,
        "skipped": skipped,
    }


def _async_database_url(value: str) -> str:
    if value.startswith("postgresql://"):
        return value.replace("postgresql://", "postgresql+asyncpg://", 1)
    if value.startswith("postgres://"):
        return value.replace("postgres://", "postgresql+asyncpg://", 1)
    return value


def _database_url_from_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Database URL environment variable is missing: {name}")
    return _async_database_url(value)


async def _fetch_mappings(engine: AsyncEngine, sql: str) -> list[dict[str, Any]]:
    async with engine.connect() as connection:
        result = await connection.execute(text(sql))
        return [dict(row) for row in result.mappings().all()]


def _extract_alias_payloads(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    payloads: list[dict[str, Any]] = []
    for row in rows:
        detail = row.get("detail_json")
        if isinstance(detail, str):
            try:
                detail = json.loads(detail)
            except json.JSONDecodeError:
                continue
        if not isinstance(detail, Mapping):
            continue
        payload = detail.get(EPUB_UNIT_ALIAS_DETAIL_KEY)
        if isinstance(payload, Mapping):
            payloads.append(dict(payload))
    return payloads


async def create_plan_from_databases(
    *,
    backup_engine: AsyncEngine,
    target_engine: AsyncEngine,
    pollution_start: datetime,
    pollution_end: datetime,
    pollution_markers: Iterable[datetime] = (),
    allow_created_at_state_fallback: bool = False,
) -> dict[str, Any]:
    backup_progress_rows = await _fetch_mappings(
        backup_engine,
        """
        SELECT user_id, source_id, anchor_index, is_completed,
               created_at, updated_at
        FROM content_progress
        WHERE source_type = 'epub'
        """,
    )
    backup_cursor_rows = await _fetch_mappings(
        backup_engine,
        """
        SELECT user_id, content_id, position_seconds, duration_seconds,
               is_finished, locator, created_at, updated_at
        FROM content_progress_cursors
        WHERE source_type = 'epub'
        """,
    )
    current_progress_rows = await _fetch_mappings(
        target_engine,
        """
        SELECT user_id, source_id, anchor_index, is_completed,
               created_at, last_activity_at, updated_at
        FROM content_progress
        WHERE source_type = 'epub'
        """,
    )
    current_cursor_rows = await _fetch_mappings(
        target_engine,
        """
        SELECT user_id, content_id, position_seconds, duration_seconds,
               is_finished, created_at, last_activity_at, updated_at
        FROM content_progress_cursors
        WHERE source_type = 'epub'
        """,
    )
    source_item_rows = await _fetch_mappings(
        target_engine,
        "SELECT detail_json FROM source_items WHERE detail_json IS NOT NULL",
    )
    return build_repair_plan(
        backup_progress_rows=backup_progress_rows,
        backup_cursor_rows=backup_cursor_rows,
        current_progress_rows=current_progress_rows,
        current_cursor_rows=current_cursor_rows,
        alias_payloads=_extract_alias_payloads(source_item_rows),
        pollution_start=pollution_start,
        pollution_end=pollution_end,
        pollution_markers=pollution_markers,
        allow_created_at_state_fallback=allow_created_at_state_fallback,
    )


async def apply_repair_plan(
    engine: AsyncEngine,
    plan: Mapping[str, Any],
    *,
    commit: bool,
) -> int:
    if int(plan.get("schema_version") or 0) != PLAN_SCHEMA_VERSION:
        raise RuntimeError("Unsupported repair plan schema version")
    operations = plan.get("operations")
    if not isinstance(operations, list):
        raise RuntimeError("Repair plan operations must be a list")

    async with engine.connect() as connection:
        transaction = await connection.begin()
        try:
            for operation in operations:
                if not isinstance(operation, Mapping):
                    raise RuntimeError("Invalid repair operation")
                common_params = {
                    "user_id": str(operation["user_id"]),
                    "source_id": str(operation["source_id"]),
                    "expected_last_activity_at": _datetime(
                        operation["expected_last_activity_at"]
                    ),
                    "expected_updated_at": _datetime(operation["expected_updated_at"]),
                    "desired_last_activity_at": _datetime(
                        operation["desired_last_activity_at"]
                    ),
                }
                if operation["table"] == PROGRESS_TABLE:
                    result = await connection.execute(
                        text(
                            """
                            UPDATE content_progress
                            SET last_activity_at = :desired_last_activity_at
                            WHERE user_id = :user_id
                              AND source_type = 'epub'
                              AND source_id = :source_id
                              AND anchor_index = :expected_anchor_index
                              AND is_completed = :expected_is_completed
                              AND last_activity_at = :expected_last_activity_at
                              AND updated_at = :expected_updated_at
                            """
                        ),
                        {
                            **common_params,
                            "expected_anchor_index": int(
                                operation["expected_anchor_index"]
                            ),
                            "expected_is_completed": bool(
                                operation["expected_is_completed"]
                            ),
                        },
                    )
                elif operation["table"] == CURSOR_TABLE:
                    result = await connection.execute(
                        text(
                            """
                            UPDATE content_progress_cursors
                            SET last_activity_at = :desired_last_activity_at
                            WHERE user_id = :user_id
                              AND source_type = 'epub'
                              AND content_id = :source_id
                              AND position_seconds = :expected_position_seconds
                              AND duration_seconds = :expected_duration_seconds
                              AND is_finished = :expected_is_finished
                              AND last_activity_at = :expected_last_activity_at
                              AND updated_at = :expected_updated_at
                            """
                        ),
                        {
                            **common_params,
                            "expected_position_seconds": float(
                                operation["expected_position_seconds"]
                            ),
                            "expected_duration_seconds": float(
                                operation["expected_duration_seconds"]
                            ),
                            "expected_is_finished": bool(
                                operation["expected_is_finished"]
                            ),
                        },
                    )
                else:
                    raise RuntimeError(
                        f"Unsupported repair table: {operation['table']}"
                    )
                if result.rowcount != 1:
                    raise RuntimeError(
                        "Repair plan is stale; expected exactly one matching row for "
                        f"{operation['table']}:{operation['user_id']}:"
                        f"{operation['source_id']}"
                    )
            if commit:
                await transaction.commit()
            else:
                await transaction.rollback()
        except Exception:
            if transaction.is_active:
                await transaction.rollback()
            raise
    return len(operations)


def _parse_datetime_arg(value: str) -> datetime:
    parsed = _datetime(value)
    if parsed is None:
        raise argparse.ArgumentTypeError(f"Invalid ISO datetime: {value}")
    return parsed


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    plan_parser = subparsers.add_parser("plan", help="Create a guarded repair plan")
    plan_parser.add_argument(
        "--backup-url-env",
        default="REPAIR_BACKUP_DATABASE_URL",
        help="Environment variable containing the restored-backup database URL",
    )
    plan_parser.add_argument(
        "--target-url-env",
        default="DATABASE_URL",
        help="Environment variable containing the current database URL",
    )
    plan_parser.add_argument(
        "--pollution-start",
        required=True,
        type=_parse_datetime_arg,
    )
    plan_parser.add_argument(
        "--pollution-end",
        required=True,
        type=_parse_datetime_arg,
    )
    plan_parser.add_argument(
        "--pollution-marker",
        action="append",
        default=[],
        type=_parse_datetime_arg,
        help=(
            "Exact parser-migration transaction time confirmed from logs; "
            "repeat for multiple migrations"
        ),
    )
    plan_parser.add_argument(
        "--allow-created-at-state-fallback",
        action="store_true",
        help=(
            "When an alias is unavailable, allow a unique match only when the "
            "stable EPUB item ID, created_at, position, and completion state all "
            "match exactly"
        ),
    )
    plan_parser.add_argument("--output", required=True, type=Path)

    apply_parser = subparsers.add_parser(
        "apply", help="Validate and optionally commit a repair plan"
    )
    apply_parser.add_argument(
        "--target-url-env",
        default="DATABASE_URL",
        help="Environment variable containing the current database URL",
    )
    apply_parser.add_argument("--plan", required=True, type=Path)
    apply_parser.add_argument(
        "--yes",
        action="store_true",
        help="Commit the updates; without this flag the transaction is rolled back",
    )
    return parser.parse_args()


async def _main() -> int:
    args = parse_args()
    if args.command == "plan":
        backup_engine = create_async_engine(_database_url_from_env(args.backup_url_env))
        target_engine = create_async_engine(_database_url_from_env(args.target_url_env))
        try:
            plan = await create_plan_from_databases(
                backup_engine=backup_engine,
                target_engine=target_engine,
                pollution_start=args.pollution_start,
                pollution_end=args.pollution_end,
                pollution_markers=args.pollution_marker,
                allow_created_at_state_fallback=bool(
                    args.allow_created_at_state_fallback
                ),
            )
        finally:
            await backup_engine.dispose()
            await target_engine.dispose()
        args.output.write_text(
            json.dumps(plan, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"Repair plan written: {args.output}")
        print(json.dumps(plan["summary"], ensure_ascii=False, sort_keys=True))
        return 0

    plan = json.loads(args.plan.read_text(encoding="utf-8"))
    target_engine = create_async_engine(_database_url_from_env(args.target_url_env))
    try:
        operation_count = await apply_repair_plan(
            target_engine,
            plan,
            commit=bool(args.yes),
        )
    finally:
        await target_engine.dispose()
    action = "committed" if args.yes else "validated and rolled back"
    print(f"Repair operations {action}: {operation_count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
