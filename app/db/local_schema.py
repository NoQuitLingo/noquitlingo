from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timezone
from typing import Any

from sqlalchemy import text

from app.core.datetime_utils import utc_now
from app.db.capabilities import dialect_name_from_url

logger = logging.getLogger(__name__)

LOCAL_SCHEMA_MARKER_TABLE = "local_schema_metadata"
DEFAULT_LOCAL_SCHEMA_MARKER = "desktop-local-sqlite-v3"

_LEGACY_SENTENCE_RATINGS = {
    1: "Again",
    2: "Again",
    3: "Good",
    5: "Easy",
}


def is_desktop_local_sqlite_database(
    *,
    database_url: str,
    local_database_path: str,
) -> bool:
    return (
        bool(local_database_path.strip())
        and dialect_name_from_url(database_url) == "sqlite"
    )


def _as_utc(value: Any) -> datetime:
    if isinstance(value, datetime):
        parsed = value
    else:
        raw = str(value or "").strip()
        if raw.endswith("Z"):
            raw = f"{raw[:-1]}+00:00"
        parsed = datetime.fromisoformat(raw)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _sqlite_instant(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.astimezone(UTC).replace(tzinfo=None)


def _json_list(value: Any, *, fallback: list[str]) -> list[str]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            value = None
    if not isinstance(value, list):
        return list(fallback)
    return [item for item in value if isinstance(item, str)] or list(fallback)


async def _table_names(conn) -> set[str]:
    result = await conn.execute(
        text("SELECT name FROM sqlite_master WHERE type='table'")
    )
    return {str(row[0]) for row in result}


async def _migrate_legacy_sentence_review(conn) -> tuple[int, int]:
    tables = await _table_names(conn)
    if "review_items" not in tables:
        return 0, 0

    populated_new_tables = {}
    for table_name in (
        "sentence_review_items",
        "review_schedules",
        "review_transitions",
    ):
        populated_new_tables[table_name] = int(
            (
                await conn.execute(text(f"SELECT count(*) FROM {table_name}"))
            ).scalar_one()
        )
    if any(populated_new_tables.values()):
        raise RuntimeError(
            "Desktop local Sentence Review migration found both legacy and new "
            f"review state: {populated_new_tables}"
        )

    from app.services.learning.review_scheduling_service import (
        RatingEvent,
        build_initial_schedule_state,
        replay_rating_history,
        schedule_fuzz_seed,
    )

    legacy_items = list(
        (
            await conn.execute(
                text(
                    """
                    SELECT id, user_id, source_id, sentence_index, sentence_text,
                           highlighted_items, difficulty_type,
                           enrollment_reasons, created_at
                    FROM review_items
                    ORDER BY id
                    """
                )
            )
        ).mappings()
    )
    logs_by_item: dict[int, list[Any]] = {}
    if "review_logs" in tables:
        legacy_logs = (
            await conn.execute(
                text(
                    """
                    SELECT id, review_item_id, quality, reviewed_at, duration_ms
                    FROM review_logs
                    ORDER BY review_item_id, reviewed_at, id
                    """
                )
            )
        ).mappings()
        for row in legacy_logs:
            logs_by_item.setdefault(int(row["review_item_id"]), []).append(row)

    migrated_log_count = 0
    for item in legacy_items:
        item_id = int(item["id"])
        enrolled_at = _as_utc(item["created_at"])
        initial_state = build_initial_schedule_state(enrolled_at=enrolled_at)
        schedule_result = await conn.execute(
            text(
                """
                INSERT INTO review_schedules (
                    status, due_at, last_review_at, fsrs_state, fsrs_step,
                    fsrs_stability, fsrs_difficulty, created_at, updated_at
                ) VALUES (
                    'active', :due_at, :last_review_at, :fsrs_state, :fsrs_step,
                    :fsrs_stability, :fsrs_difficulty, :created_at, :updated_at
                )
                """
            ),
            {
                "due_at": _sqlite_instant(initial_state.due_at),
                "last_review_at": None,
                "fsrs_state": initial_state.fsrs_state,
                "fsrs_step": initial_state.fsrs_step,
                "fsrs_stability": initial_state.fsrs_stability,
                "fsrs_difficulty": initial_state.fsrs_difficulty,
                "created_at": _sqlite_instant(enrolled_at),
                "updated_at": _sqlite_instant(enrolled_at),
            },
        )
        schedule_id = int(schedule_result.lastrowid)

        rating_events: list[RatingEvent] = []
        for sequence, legacy_log in enumerate(
            logs_by_item.get(item_id, []),
            start=1,
        ):
            quality = int(legacy_log["quality"])
            rating = _LEGACY_SENTENCE_RATINGS.get(quality)
            if rating is None:
                raise RuntimeError(
                    "Desktop local Sentence Review migration found unsupported "
                    f"quality={quality} for review_log={legacy_log['id']}"
                )
            answered_at = _as_utc(legacy_log["reviewed_at"])
            rating_events.append(
                RatingEvent(
                    rating=rating,
                    answered_at=answered_at,
                    sequence=sequence,
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO review_transitions (
                        schedule_id, rating, answered_at,
                        rating_mapper_version, scheduler_version, corrected_at
                    ) VALUES (
                        :schedule_id, :rating, :answered_at,
                        'sentence-legacy-quality-v1', 'fsrs-v1', NULL
                    )
                    """
                ),
                {
                    "schedule_id": schedule_id,
                    "rating": rating,
                    "answered_at": _sqlite_instant(answered_at),
                },
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO user_action_events (
                        user_id, event_name, module, action, source,
                        source_type, content_id, duration_ms, event_version,
                        dedupe_key, attributes, occurred_at, received_at
                    ) VALUES (
                        :user_id, 'review_submit', 'review', 'rate',
                        'sentence-review-migration', 'review', :content_id,
                        :duration_ms, 1, :dedupe_key, :attributes,
                        :occurred_at, :received_at
                    )
                    ON CONFLICT(user_id, dedupe_key) DO NOTHING
                    """
                ),
                {
                    "user_id": str(item["user_id"]),
                    "content_id": str(item_id),
                    "duration_ms": int(legacy_log["duration_ms"] or 0),
                    "dedupe_key": f"sentence-review-migration:{legacy_log['id']}",
                    "attributes": json.dumps(
                        {"legacy_quality": quality, "rating": rating},
                        sort_keys=True,
                    ),
                    "occurred_at": _sqlite_instant(answered_at),
                    "received_at": _sqlite_instant(answered_at),
                },
            )
            migrated_log_count += 1

        final_state = replay_rating_history(
            enrolled_at=enrolled_at,
            events=rating_events,
            fuzz_seed=schedule_fuzz_seed(schedule_id),
        )
        await conn.execute(
            text(
                """
                UPDATE review_schedules
                SET due_at = :due_at,
                    last_review_at = :last_review_at,
                    fsrs_state = :fsrs_state,
                    fsrs_step = :fsrs_step,
                    fsrs_stability = :fsrs_stability,
                    fsrs_difficulty = :fsrs_difficulty,
                    updated_at = :updated_at
                WHERE id = :schedule_id
                """
            ),
            {
                "schedule_id": schedule_id,
                "due_at": _sqlite_instant(final_state.due_at),
                "last_review_at": _sqlite_instant(final_state.last_review_at),
                "fsrs_state": final_state.fsrs_state,
                "fsrs_step": final_state.fsrs_step,
                "fsrs_stability": final_state.fsrs_stability,
                "fsrs_difficulty": final_state.fsrs_difficulty,
                "updated_at": _sqlite_instant(
                    final_state.last_review_at or enrolled_at
                ),
            },
        )
        await conn.execute(
            text(
                """
                INSERT INTO sentence_review_items (
                    id, schedule_id, user_id, source_id, sentence_index,
                    sentence_text, highlighted_items, difficulty_type,
                    enrollment_reasons, enrolled_at
                ) VALUES (
                    :id, :schedule_id, :user_id, :source_id, :sentence_index,
                    :sentence_text, :highlighted_items, :difficulty_type,
                    :enrollment_reasons, :enrolled_at
                )
                """
            ),
            {
                "id": item_id,
                "schedule_id": schedule_id,
                "user_id": str(item["user_id"]),
                "source_id": str(item["source_id"]),
                "sentence_index": int(item["sentence_index"]),
                "sentence_text": str(item["sentence_text"]),
                "highlighted_items": json.dumps(
                    _json_list(item["highlighted_items"], fallback=[]),
                    ensure_ascii=False,
                ),
                "difficulty_type": str(item["difficulty_type"] or "vocabulary"),
                "enrollment_reasons": json.dumps(
                    _json_list(item["enrollment_reasons"], fallback=["legacy"]),
                    ensure_ascii=False,
                ),
                "enrolled_at": _sqlite_instant(enrolled_at),
            },
        )

    if "review_logs" in tables:
        await conn.execute(text("DROP TABLE review_logs"))
    await conn.execute(text("DROP TABLE review_items"))
    return len(legacy_items), migrated_log_count


async def ensure_local_sqlite_schema(
    engine,
    *,
    schema_marker: str = DEFAULT_LOCAL_SCHEMA_MARKER,
) -> None:
    from app.core.db import Base
    import app.models.orm  # noqa: F401

    marker = (schema_marker or DEFAULT_LOCAL_SCHEMA_MARKER).strip()
    timestamp = utc_now().astimezone(timezone.utc).isoformat()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        migrated_items, migrated_logs = await _migrate_legacy_sentence_review(conn)
        await conn.execute(
            text(
                f"""
                CREATE TABLE IF NOT EXISTS {LOCAL_SCHEMA_MARKER_TABLE} (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
        )
        await conn.execute(
            text(
                f"""
                INSERT INTO {LOCAL_SCHEMA_MARKER_TABLE} (key, value, updated_at)
                VALUES (:key, :value, :updated_at)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """
            ),
            {
                "key": "schema_marker",
                "value": marker,
                "updated_at": timestamp,
            },
        )
    logger.info(
        "Ensured desktop local SQLite schema: marker=%s "
        "migrated_sentence_items=%d migrated_sentence_logs=%d",
        marker,
        migrated_items,
        migrated_logs,
    )
