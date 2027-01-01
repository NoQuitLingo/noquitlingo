from __future__ import annotations

import json
import logging
import re
from datetime import UTC, datetime, timezone
from typing import Any
import unicodedata

from sqlalchemy import text

from app.core.datetime_utils import utc_now
from app.db.capabilities import dialect_name_from_url
from app.db.sqlite_schema_transaction import sqlite_schema_transaction

logger = logging.getLogger(__name__)

LOCAL_SCHEMA_MARKER_TABLE = "local_schema_metadata"
DEFAULT_LOCAL_SCHEMA_MARKER = "desktop-local-sqlite-v4"
LOCAL_SCHEMA_MIGRATIONS_TABLE = "local_schema_migrations"

# Immutable ordered identities. The legacy marker remains diagnostic metadata,
# not permission to skip conversions. New existing-column changes need a new
# explicit revision (Alembic batch/move-and-copy where necessary).
LOCAL_SCHEMA_REVISIONS = (
    (1, "baseline-20260907"),
    (2, "legacy-sentence-review-v1"),
    (3, "legacy-reading-review-v1"),
    (4, "audiobook-transcription-jobs-v1"),
    (5, "podcast-transcript-revision-v1"),
    (6, "comic-ocr-job-revision-v1"),
    (7, "content-upload-assets-v1"),
    (8, "managed-audiobook-upload-sessions-v1"),
    (9, "rss-audiobook-learning-v1"),
    (10, "source-item-ownership-v1"),
    (11, "managed-object-lifecycle-v1"),
    (12, "private-library-entries-v1"),
    (13, "content-publication-maps-v1"),
    (14, "retire-preparatory-content-owner-v1"),
    (15, "private-upload-intent-and-domain-identity-v1"),
    (16, "upload-processing-identity-v1"),
    (17, "comic-upload-domain-v1"),
    (18, "normalized-audiobook-transcripts-v1"),
    (19, "audiobook-transcript-staging-v1"),
    (20, "audiobook-generated-transcripts-v1"),
    (21, "managed-user-avatars-v1"),
    (22, "managed-podcast-review-assets-v1"),
    (24, "local-activity-receipts-v1"),
    (25, "local-command-receipts-v1"),
    (26, "local-pdf-annotations-v1"),
    (27, "wordbook-lifetime-v1"),
    (28, "account-deletion-v1"),
    (29, "source-item-metadata-v1"),
    (30, "account-email-verification-v1"),
    (31, "signup-verification-v2"),
    (32, "content-parse-reports-v1"),
    (33, "source-item-catalog-v1"),
    (34, "extension-authorization-v1"),
    (35, "source-item-catalog-identities-v2"),
    (36, "podcast-activity-identity-v1"),
    (37, "redundant-indexes-v1"),
    (38, "recent-podcast-clips-v1"),
    (39, "podcast-review-scope-v1"),
    (40, "reading-target-review-v1"),
    (41, "podcast-rss-duration-v1"),
    (42, "podcast-review-evidence-v2"),
    (43, "provider-sign-in-v1"),
    (44, "podcast-episode-import-v1"),
    (45, "signup-invites-v1"),
    (46, "bearer-signup-invites-v2"),
    (47, "learning-language-v1"),
    (48, "provider-sign-in-v2"),
    (49, "provider-invitation-digest-v1"),
    (50, "content-upload-limits-v1"),
)

_LEGACY_SENTENCE_RATINGS = {
    1: "Again",
    2: "Again",
    3: "Good",
    5: "Easy",
}
_UNICODE_WHITESPACE = re.compile(r"\s+", flags=re.UNICODE)
_QUOTE_TRANSLATION = str.maketrans({"\u2018": "'", "\u2019": "'"})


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


def _json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            return {}
    return dict(value) if isinstance(value, dict) else {}


def _canonicalize_legacy_lexical_text(value: Any) -> str:
    normalized = unicodedata.normalize("NFKC", str(value or ""))
    normalized = normalized.translate(_QUOTE_TRANSLATION)
    normalized = _UNICODE_WHITESPACE.sub(" ", normalized).strip()
    return normalized.casefold()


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


async def _migrate_legacy_reading_review(conn) -> tuple[int, int, int]:
    legacy_items = list(
        (
            await conn.execute(
                text(
                    """
                    SELECT id, user_id, source_type, content_scope_id, title,
                           subtitle, status, created_at, metadata
                    FROM content_review_items
                    WHERE review_type = 'reading_chapter'
                    ORDER BY id
                    """
                )
            )
        ).mappings()
    )
    if not legacy_items:
        return 0, 0, 0

    populated = int(
        (
            await conn.execute(text("SELECT count(*) FROM reading_review_items"))
        ).scalar_one()
    )
    if populated:
        raise RuntimeError(
            "Desktop local Reading Review migration found both legacy and new "
            f"review state: reading_review_items={populated}"
        )

    from app.services.learning.review_scheduling_service import (
        apply_rating_to_state,
        build_initial_schedule_state,
        schedule_fuzz_seed,
    )

    mastered = {
        (str(row["user_id"]), str(row["item_type"]), str(row["canonical_text"]))
        for row in (
            await conn.execute(
                text(
                    """
                    SELECT user_id, item_type, canonical_text
                    FROM user_mastered_lexical_items
                    """
                )
            )
        ).mappings()
    }

    sessions_by_item: dict[int, list[Any]] = {}
    for row in (
        await conn.execute(
            text(
                """
                SELECT id, review_item_id, status, started_at, ended_at,
                       signal_count, progress_state, progress_updated_at
                FROM content_review_sessions
                WHERE review_type = 'reading_chapter'
                ORDER BY review_item_id, started_at, id
                """
            )
        )
    ).mappings():
        sessions_by_item.setdefault(int(row["review_item_id"]), []).append(row)
    signals_by_item: dict[int, list[Any]] = {}
    for row in (
        await conn.execute(
            text(
                """
                SELECT id, review_item_id, sentence_index, sentence_text,
                       signal_text, mark_count, last_marked_at, metadata
                FROM content_review_signals
                WHERE review_item_id IN (
                    SELECT id FROM content_review_items
                    WHERE review_type = 'reading_chapter'
                )
                ORDER BY review_item_id, id
                """
            )
        )
    ).mappings():
        signals_by_item.setdefault(int(row["review_item_id"]), []).append(row)

    migrated_evidence = 0
    migrated_sessions = 0
    for item in legacy_items:
        item_id = int(item["id"])
        enrolled_at = _as_utc(item["created_at"])
        state = build_initial_schedule_state(enrolled_at=enrolled_at)
        schedule_result = await conn.execute(
            text(
                """
                INSERT INTO review_schedules (
                    status, due_at, last_review_at, fsrs_state, fsrs_step,
                    fsrs_stability, fsrs_difficulty, created_at, updated_at
                ) VALUES (
                    'active', :due_at, :last_review_at, :fsrs_state,
                    :fsrs_step, :fsrs_stability, :fsrs_difficulty,
                    :created_at, :updated_at
                )
                """
            ),
            {
                "due_at": _sqlite_instant(state.due_at),
                "last_review_at": None,
                "fsrs_state": state.fsrs_state,
                "fsrs_step": state.fsrs_step,
                "fsrs_stability": state.fsrs_stability,
                "fsrs_difficulty": state.fsrs_difficulty,
                "created_at": _sqlite_instant(enrolled_at),
                "updated_at": _sqlite_instant(enrolled_at),
            },
        )
        schedule_id = int(schedule_result.lastrowid)
        await conn.execute(
            text(
                """
                INSERT INTO reading_review_items (
                    id, schedule_id, user_id, source_type, unit_source_id,
                    title, subtitle, enrolled_at, metadata
                ) VALUES (
                    :id, :schedule_id, :user_id, :source_type,
                    :unit_source_id, :title, :subtitle, :enrolled_at,
                    :metadata
                )
                """
            ),
            {
                "id": item_id,
                "schedule_id": schedule_id,
                "user_id": str(item["user_id"]),
                "source_type": str(item["source_type"]),
                "unit_source_id": str(item["content_scope_id"]),
                "title": str(item["title"]),
                "subtitle": item["subtitle"],
                "enrolled_at": _sqlite_instant(enrolled_at),
                "metadata": json.dumps(
                    _json_object(item["metadata"]), ensure_ascii=False
                ),
            },
        )

        evidence_identities: set[tuple[str, str]] = set()
        evidence_keys: set[str] = set()
        for signal in signals_by_item.get(item_id, []):
            normalized_query = _canonicalize_legacy_lexical_text(signal["signal_text"])
            if not normalized_query:
                logger.warning(
                    "Desktop local Reading Review migration skipped empty "
                    "legacy signal id=%s",
                    signal["id"],
                )
                continue
            query_type = "phrase" if " " in normalized_query else "word"
            evidence_identities.add((query_type, normalized_query))
            sentence_index = max(0, int(signal["sentence_index"] or 0))
            evidence_key = "reading-evidence-v1:" + json.dumps(
                [
                    str(item["content_scope_id"]),
                    sentence_index,
                    query_type,
                    normalized_query,
                ],
                ensure_ascii=False,
                separators=(",", ":"),
            )
            evidence_keys.add(evidence_key)
            observed_at = _as_utc(signal["last_marked_at"] or enrolled_at)
            await conn.execute(
                text(
                    """
                    INSERT INTO reading_review_evidence (
                        review_item_id, evidence_key, query_type,
                        normalized_query, sentence_index, sentence_text,
                        occurrence_count, first_observed_at,
                        last_observed_at, metadata
                    ) VALUES (
                        :review_item_id, :evidence_key, :query_type,
                        :normalized_query, :sentence_index, :sentence_text,
                        :occurrence_count, :first_observed_at,
                        :last_observed_at, :metadata
                    )
                    ON CONFLICT(review_item_id, evidence_key) DO UPDATE SET
                        occurrence_count = occurrence_count
                            + excluded.occurrence_count,
                        first_observed_at = MIN(
                            first_observed_at,
                            excluded.first_observed_at
                        ),
                        last_observed_at = MAX(
                            last_observed_at,
                            excluded.last_observed_at
                        )
                    """
                ),
                {
                    "review_item_id": item_id,
                    "evidence_key": evidence_key,
                    "query_type": query_type,
                    "normalized_query": normalized_query,
                    "sentence_index": sentence_index,
                    "sentence_text": str(signal["sentence_text"] or normalized_query),
                    "occurrence_count": max(1, int(signal["mark_count"] or 1)),
                    "first_observed_at": _sqlite_instant(observed_at),
                    "last_observed_at": _sqlite_instant(observed_at),
                    "metadata": json.dumps(
                        _json_object(signal["metadata"]), ensure_ascii=False
                    ),
                },
            )
        migrated_evidence += len(evidence_keys)

        legacy_sessions = sessions_by_item.get(item_id, [])
        active_session_ids = [
            int(session["id"])
            for session in legacy_sessions
            if str(session["status"]) == "active"
        ]
        latest_session = legacy_sessions[-1] if legacy_sessions else None
        recoverable_session_id = active_session_ids[0] if active_session_ids else None
        if (
            recoverable_session_id is None
            and latest_session is not None
            and str(latest_session["status"]) in {"interrupted", "abandoned"}
        ):
            recoverable_session_id = int(latest_session["id"])
        completed_sequence = 0
        for session in legacy_sessions:
            status = str(session["status"])
            if int(session["id"]) == recoverable_session_id:
                await conn.execute(
                    text(
                        """
                        INSERT INTO reading_review_sessions (
                            id, review_item_id, status, started_at,
                            progress_state, progress_updated_at
                        ) VALUES (
                            :id, :review_item_id, 'unfinished', :started_at,
                            :progress_state, :progress_updated_at
                        )
                        """
                    ),
                    {
                        "id": int(session["id"]),
                        "review_item_id": item_id,
                        "started_at": _sqlite_instant(_as_utc(session["started_at"])),
                        "progress_state": (
                            json.dumps(_json_object(session["progress_state"]))
                            if session["progress_state"] is not None
                            else None
                        ),
                        "progress_updated_at": (
                            _sqlite_instant(_as_utc(session["progress_updated_at"]))
                            if session["progress_updated_at"] is not None
                            else None
                        ),
                    },
                )
                migrated_sessions += 1
                continue
            if status != "completed" or session["ended_at"] is None:
                continue
            completed_sequence += 1
            signal_count = max(0, int(session["signal_count"] or 0))
            rating = (
                "Good"
                if signal_count == 0
                else "Hard"
                if signal_count <= 2
                else "Again"
            )
            answered_at = _as_utc(session["ended_at"])
            state = apply_rating_to_state(
                state=state,
                rating=rating,
                answered_at=answered_at,
                fuzz_seed=schedule_fuzz_seed(schedule_id) + completed_sequence,
            )
            transition_result = await conn.execute(
                text(
                    """
                    INSERT INTO review_transitions (
                        schedule_id, rating, answered_at,
                        rating_mapper_version, scheduler_version, corrected_at
                    ) VALUES (
                        :schedule_id, :rating, :answered_at,
                        'reading-legacy-signal-count-v1', 'fsrs-v1', NULL
                    )
                    """
                ),
                {
                    "schedule_id": schedule_id,
                    "rating": rating,
                    "answered_at": _sqlite_instant(answered_at),
                },
            )
            transition_id = int(transition_result.lastrowid)
            completed_response = {
                "item_id": item_id,
                "session_id": int(session["id"]),
                "transition_id": transition_id,
                "signal_count": signal_count,
                "rating": rating,
                "answered_at": answered_at.isoformat(),
                "next_due_at": state.due_at.isoformat(),
            }
            await conn.execute(
                text(
                    """
                    INSERT INTO reading_review_sessions (
                        id, review_item_id, status, started_at, completed_at,
                        progress_state, progress_updated_at, transition_id,
                        signal_count, rating, rating_mapper_version,
                        completed_response
                    ) VALUES (
                        :id, :review_item_id, 'completed', :started_at,
                        :completed_at, :progress_state, :progress_updated_at,
                        :transition_id, :signal_count, :rating,
                        'reading-legacy-signal-count-v1', :completed_response
                    )
                    """
                ),
                {
                    "id": int(session["id"]),
                    "review_item_id": item_id,
                    "started_at": _sqlite_instant(_as_utc(session["started_at"])),
                    "completed_at": _sqlite_instant(answered_at),
                    "progress_state": (
                        json.dumps(_json_object(session["progress_state"]))
                        if session["progress_state"] is not None
                        else None
                    ),
                    "progress_updated_at": (
                        _sqlite_instant(_as_utc(session["progress_updated_at"]))
                        if session["progress_updated_at"] is not None
                        else None
                    ),
                    "transition_id": transition_id,
                    "signal_count": signal_count,
                    "rating": rating,
                    "completed_response": json.dumps(completed_response),
                },
            )
            migrated_sessions += 1

        all_evidence_mastered = bool(evidence_identities) and all(
            (str(item["user_id"]), query_type, query) in mastered
            for query_type, query in evidence_identities
        )
        schedule_status = (
            "paused"
            if str(item["status"]) != "active" or all_evidence_mastered
            else "active"
        )
        await conn.execute(
            text(
                """
                UPDATE review_schedules
                SET status = :status, due_at = :due_at,
                    last_review_at = :last_review_at,
                    fsrs_state = :fsrs_state, fsrs_step = :fsrs_step,
                    fsrs_stability = :fsrs_stability,
                    fsrs_difficulty = :fsrs_difficulty,
                    updated_at = :updated_at
                WHERE id = :schedule_id
                """
            ),
            {
                "status": schedule_status,
                "due_at": _sqlite_instant(state.due_at),
                "last_review_at": _sqlite_instant(state.last_review_at),
                "fsrs_state": state.fsrs_state,
                "fsrs_step": state.fsrs_step,
                "fsrs_stability": state.fsrs_stability,
                "fsrs_difficulty": state.fsrs_difficulty,
                "updated_at": _sqlite_instant(state.last_review_at or enrolled_at),
                "schedule_id": schedule_id,
            },
        )

    await conn.execute(
        text(
            """
            DELETE FROM content_review_signals
            WHERE review_item_id IN (
                SELECT id FROM content_review_items
                WHERE review_type = 'reading_chapter'
            )
            """
        )
    )
    await conn.execute(
        text(
            "DELETE FROM content_review_sessions WHERE review_type = 'reading_chapter'"
        )
    )
    await conn.execute(
        text("DELETE FROM content_review_items WHERE review_type = 'reading_chapter'")
    )
    return len(legacy_items), migrated_evidence, migrated_sessions


async def ensure_local_sqlite_schema(
    engine,
    *,
    schema_marker: str = DEFAULT_LOCAL_SCHEMA_MARKER,
) -> None:
    from app.core.db import Base
    import app.models.orm  # noqa: F401

    marker = (schema_marker or DEFAULT_LOCAL_SCHEMA_MARKER).strip()
    timestamp = utc_now().astimezone(timezone.utc).isoformat()

    if engine.dialect.name != "sqlite":
        raise ValueError("Local schema migrations require SQLite")
    if not engine.get_execution_options().get("noquitlingo_sqlite_transaction_control"):
        raise RuntimeError(
            "Local schema migrations require explicit SQLite transactions"
        )

    applied = []
    runtime = {}
    async with sqlite_schema_transaction(engine) as conn:
        runtime = conn.info.get("sqlite_runtime", {})
        # The begin hook acquires the writer before observing version state;
        # another connection cannot race a partially applied migration.
        tables = await _table_names(conn)
        if LOCAL_SCHEMA_MARKER_TABLE in tables:
            old_marker = (
                await conn.execute(
                    text(
                        f"SELECT value FROM {LOCAL_SCHEMA_MARKER_TABLE} "
                        "WHERE key='schema_marker'"
                    )
                )
            ).scalar_one_or_none()
            marker_version = re.fullmatch(
                r"desktop-local-sqlite-v(\d+)", old_marker or ""
            )
            if marker_version and int(marker_version[1]) > 4:
                raise RuntimeError("Local SQLite schema was created by a newer release")
        await conn.execute(
            text(
                f"""
                CREATE TABLE IF NOT EXISTS {LOCAL_SCHEMA_MIGRATIONS_TABLE} (
                    revision INTEGER PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE,
                    applied_at TEXT NOT NULL
                )
                """
            )
        )
        recorded = tuple(
            tuple(row)
            for row in await conn.execute(
                text(
                    f"SELECT revision, name FROM {LOCAL_SCHEMA_MIGRATIONS_TABLE} "
                    "ORDER BY revision"
                )
            )
        )
        if recorded != LOCAL_SCHEMA_REVISIONS[: len(recorded)]:
            raise RuntimeError(
                "Unsupported or incomplete local SQLite migration history"
            )

        if not recorded and {"review_items", "content_review_items"} & tables:
            # Retired converters at revisions 2, 3 and 40 insert pre-language
            # rows. Provision their missing destinations before create_all().
            from app.db.learning_language_v1 import prepare_preledger_reviews

            await conn.run_sync(prepare_preledger_reviews, Base.metadata)

        for revision, name in LOCAL_SCHEMA_REVISIONS[len(recorded) :]:
            if revision == 1:
                await conn.run_sync(Base.metadata.create_all)
            elif revision == 2:
                await _migrate_legacy_sentence_review(conn)
            elif revision == 3:
                await _migrate_legacy_reading_review(conn)
            elif revision == 4:
                from app.models.content.audiobook_orm import AudiobookTranscriptionJob

                await conn.run_sync(
                    lambda connection: AudiobookTranscriptionJob.__table__.create(
                        connection, checkfirst=True
                    )
                )
            elif revision == 5:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(podcast_episodes)")
                    )
                }
                if "transcript_revision" not in columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE podcast_episodes ADD COLUMN transcript_revision VARCHAR(64) NOT NULL DEFAULT 'missing'"
                        )
                    )
                    await conn.execute(
                        text("""
                        UPDATE podcast_episodes SET transcript_revision = 'legacy'
                        WHERE CASE WHEN json_valid(transcript_segments) THEN
                          CASE WHEN json_type(transcript_segments) = 'array'
                            THEN json_array_length(transcript_segments) > 0 ELSE 0 END
                          ELSE 0 END
                    """)
                    )
            elif revision == 6:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(content_ocr_jobs)")
                    )
                }
                if "document_revision" not in columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE content_ocr_jobs ADD COLUMN document_revision TEXT"
                        )
                    )
            elif revision == 7:
                from app.models.content.content_upload_orm import (
                    ContentUploadAsset,
                    ContentUploadClaim,
                )

                await conn.run_sync(
                    lambda connection: ContentUploadAsset.__table__.create(
                        connection, checkfirst=True
                    )
                )
                await conn.run_sync(
                    lambda connection: ContentUploadClaim.__table__.create(
                        connection, checkfirst=True
                    )
                )
            elif revision == 8:
                from app.models.content.content_upload_orm import (
                    ContentUploadAsset,
                    ContentUploadSession,
                    ContentUploadSessionFile,
                )

                asset_columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(content_upload_assets)")
                    )
                }
                if "content_kind" not in asset_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE content_upload_assets "
                            "ADD COLUMN content_kind VARCHAR(16) NOT NULL "
                            "DEFAULT 'reading' CHECK "
                            "(content_kind IN ('reading', 'audiobook'))"
                        )
                    )
                await conn.run_sync(
                    lambda connection: next(
                        index
                        for index in ContentUploadAsset.__table__.indexes
                        if index.name == "idx_content_upload_assets_kind_status_updated"
                    ).create(connection, checkfirst=True)
                )
                await conn.run_sync(
                    lambda connection: ContentUploadSession.__table__.create(
                        connection, checkfirst=True
                    )
                )
                await conn.run_sync(
                    lambda connection: ContentUploadSessionFile.__table__.create(
                        connection, checkfirst=True
                    )
                )
            elif revision == 9:
                from app.models.content.audiobook_orm import (
                    AudiobookFeed,
                    AudiobookFeedAlias,
                    AudiobookPreparedTranscript,
                    AudiobookProgressMutation,
                    AudiobookSubscription,
                    AudiobookTranscriptionJob,
                )
                from app.models.learning.learning_orm import StudyBasketState

                transcription_columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(audiobook_transcription_jobs)")
                    )
                }
                if "track_id" not in transcription_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE audiobook_transcription_jobs "
                            "ADD COLUMN track_id VARCHAR(80)"
                        )
                    )
                if "media_revision" not in transcription_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE audiobook_transcription_jobs "
                            "ADD COLUMN media_revision VARCHAR(64)"
                        )
                    )
                if "source_kind" not in transcription_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE audiobook_transcription_jobs "
                            "ADD COLUMN source_kind VARCHAR(20) NOT NULL "
                            "DEFAULT 'local'"
                        )
                    )

                basket_columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(study_basket_states)")
                    )
                }
                if "version" not in basket_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE study_basket_states "
                            "ADD COLUMN version INTEGER NOT NULL DEFAULT 0"
                        )
                    )
                if "tombstones" not in basket_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE study_basket_states "
                            "ADD COLUMN tombstones JSON NOT NULL DEFAULT '{}'"
                        )
                    )
                if "applied_mutation_ids" not in basket_columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE study_basket_states "
                            "ADD COLUMN applied_mutation_ids JSON NOT NULL "
                            "DEFAULT '[]'"
                        )
                    )

                for table in (
                    AudiobookFeed.__table__,
                    AudiobookFeedAlias.__table__,
                    AudiobookSubscription.__table__,
                    AudiobookPreparedTranscript.__table__,
                    AudiobookProgressMutation.__table__,
                ):
                    await conn.run_sync(
                        lambda connection, target=table: target.create(
                            connection, checkfirst=True
                        )
                    )
                # Keep the import above intentional: it verifies the ORM table
                # used by the altered columns is registered in this runtime.
                _ = (AudiobookTranscriptionJob, StudyBasketState)
            elif revision == 10:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(source_items)")
                    )
                }
                if "owner_user_id" not in columns:
                    await conn.execute(
                        text("ALTER TABLE source_items ADD COLUMN owner_user_id TEXT")
                    )
                await conn.execute(
                    text(
                        "CREATE INDEX IF NOT EXISTS idx_source_items_owner_source "
                        "ON source_items (owner_user_id, source_db_id)"
                    )
                )
            elif revision == 11:
                from app.models.core.managed_storage_orm import (
                    ManagedObject,
                    ManagedObjectPublication,
                    ManagedObjectReference,
                )

                for table in (
                    ManagedObject.__table__,
                    ManagedObjectPublication.__table__,
                    ManagedObjectReference.__table__,
                ):
                    await conn.run_sync(
                        lambda connection, table=table: table.create(
                            connection, checkfirst=True
                        )
                    )
            elif revision == 12:
                from app.db.library_entries_v1 import BACKFILL_LIBRARY_ENTRIES_V1
                from app.models.content.library_entry_orm import LibraryEntry

                await conn.run_sync(
                    lambda connection: LibraryEntry.__table__.create(
                        connection, checkfirst=True
                    )
                )
                await conn.execute(text(BACKFILL_LIBRARY_ENTRIES_V1))
            elif revision == 13:
                from app.models.content.content_publication_orm import (
                    ContentPublication,
                    ContentPublicationResource,
                    ContentPublicationUnit,
                )

                for table in (
                    ContentPublication.__table__,
                    ContentPublicationResource.__table__,
                    ContentPublicationUnit.__table__,
                ):
                    await conn.run_sync(
                        lambda connection, table=table: table.create(
                            connection, checkfirst=True
                        )
                    )
            elif revision == 14:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(source_items)")
                    )
                }
                await conn.execute(
                    text("DROP INDEX IF EXISTS idx_source_items_owner_source")
                )
                if "owner_user_id" in columns:
                    await conn.execute(
                        text("ALTER TABLE source_items DROP COLUMN owner_user_id")
                    )
            elif revision == 15:
                from app.db.upload_identity_v1 import upgrade_upload_identity_v1

                await conn.run_sync(upgrade_upload_identity_v1)
            elif revision == 16:
                from app.db.upload_processing_v1 import upgrade_upload_processing_v1

                await conn.run_sync(upgrade_upload_processing_v1)
            elif revision == 17:
                from app.db.upload_comic_v1 import upgrade_upload_comic_v1

                await conn.run_sync(upgrade_upload_comic_v1)
            elif revision == 18:
                from app.db.audiobook_transcripts_v1 import (
                    upgrade_audiobook_transcripts_v1,
                )

                await conn.run_sync(upgrade_audiobook_transcripts_v1)
            elif revision == 19:
                from app.db.audiobook_transcript_staging_v1 import (
                    upgrade_audiobook_transcript_staging_v1,
                )

                await conn.run_sync(upgrade_audiobook_transcript_staging_v1)
            elif revision == 20:
                from app.db.audiobook_generated_transcripts_v1 import (
                    upgrade_audiobook_generated_transcripts_v1,
                )

                await conn.run_sync(upgrade_audiobook_generated_transcripts_v1)
            elif revision == 21:
                from app.db.user_avatar_migration import upgrade_user_avatar_v1

                await conn.run_sync(upgrade_user_avatar_v1)
            elif revision == 22:
                from app.db.podcast_review_asset_migration import (
                    upgrade_podcast_review_assets_v1,
                )

                await conn.run_sync(upgrade_podcast_review_assets_v1)
            elif revision == 24:
                from app.db.local_activity_v1 import upgrade_local_activity_v1

                await conn.run_sync(upgrade_local_activity_v1)
            elif revision == 25:
                from app.db.local_commands_v1 import upgrade_local_commands_v1

                await conn.run_sync(upgrade_local_commands_v1)
            elif revision == 26:
                from app.db.local_annotations_v1 import upgrade_local_annotations_v1

                await conn.run_sync(upgrade_local_annotations_v1)
            elif revision == 27:
                from app.db.wordbook_lifetime_v1 import upgrade_wordbook_lifetime_v1

                await conn.run_sync(upgrade_wordbook_lifetime_v1)
            elif revision == 28:
                from app.db.account_deletion_v1 import upgrade_account_deletion_v1

                await conn.run_sync(upgrade_account_deletion_v1)
            elif revision == 29:
                from app.db.source_item_metadata_v1 import (
                    upgrade_source_item_metadata_v1,
                )

                await conn.run_sync(upgrade_source_item_metadata_v1)
            elif revision == 30:
                from app.db.email_verification_v1 import upgrade_email_verification_v1

                await conn.run_sync(upgrade_email_verification_v1)
            elif revision == 31:
                from app.db.signup_verification_v2 import upgrade_signup_verification_v2

                await conn.run_sync(upgrade_signup_verification_v2)
            elif revision == 32:
                from app.db.content_parse_reports_v1 import (
                    upgrade_content_parse_reports_v1,
                )

                await conn.run_sync(upgrade_content_parse_reports_v1)
            elif revision == 33:
                from app.db.source_item_catalog_v1 import upgrade_source_item_catalog_v1

                await conn.run_sync(upgrade_source_item_catalog_v1)
            elif revision == 34:
                from app.db.extension_auth_v1 import upgrade_extension_auth_v1

                await conn.run_sync(upgrade_extension_auth_v1)
            elif revision == 35:
                from app.db.source_item_catalog_v2 import upgrade_source_item_catalog_v2

                await conn.run_sync(upgrade_source_item_catalog_v2)
            elif revision == 36:
                from app.db.podcast_activity_identity_v1 import (
                    upgrade_podcast_activity_identity_v1,
                )

                await conn.run_sync(upgrade_podcast_activity_identity_v1)
            elif revision == 37:
                from app.db.redundant_indexes_v1 import upgrade_redundant_indexes_v1

                await conn.run_sync(upgrade_redundant_indexes_v1)
            elif revision == 38:
                from app.db.recent_podcast_clips_v1 import (
                    upgrade_recent_podcast_clips_v1,
                )

                await conn.run_sync(upgrade_recent_podcast_clips_v1)
            elif revision == 39:
                from app.db.podcast_review_scope_v1 import (
                    upgrade_podcast_review_scope_v1,
                )

                await conn.run_sync(upgrade_podcast_review_scope_v1)
            elif revision == 40:
                from app.db.reading_target_review_v1 import (
                    upgrade_reading_target_review_v1,
                )

                await conn.run_sync(upgrade_reading_target_review_v1)
            elif revision == 41:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(podcast_episodes)")
                    )
                }
                if "rss_duration_seconds" not in columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE podcast_episodes ADD COLUMN rss_duration_seconds INTEGER"
                        )
                    )
            elif revision == 42:
                from app.db.podcast_review_evidence_v2 import (
                    upgrade_podcast_review_evidence_v2,
                )

                await conn.run_sync(upgrade_podcast_review_evidence_v2)
            elif revision == 43:
                from app.db.social_login_v1 import upgrade_social_login_v1

                await conn.run_sync(upgrade_social_login_v1)
            elif revision == 44:
                from app.db.podcast_episode_import_v1 import (
                    upgrade_podcast_episode_import_v1,
                )

                await conn.run_sync(upgrade_podcast_episode_import_v1)
            elif revision == 45:
                await conn.execute(
                    text("""
                        CREATE TABLE IF NOT EXISTS signup_invites (
                            email_digest VARCHAR(64) NOT NULL PRIMARY KEY,
                            code_digest VARCHAR(64) NOT NULL UNIQUE,
                            expires_at DATETIME NOT NULL
                        )
                        """)
                )
            elif revision == 46:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(signup_invites)")
                    )
                }
                # Fresh databases already use current ORM metadata. Discard
                # only legacy invites rather than removing their email binding.
                if "email_digest" in columns:
                    await conn.execute(text("DROP TABLE signup_invites"))
                await conn.execute(
                    text("""
                        CREATE TABLE IF NOT EXISTS signup_invites (
                            code_digest VARCHAR(64) NOT NULL PRIMARY KEY,
                            expires_at DATETIME NOT NULL
                        )
                        """)
                )
            elif revision == 47:
                from app.db.learning_language_v1 import upgrade_learning_language_v1

                await conn.run_sync(upgrade_learning_language_v1)
            elif revision == 48:
                from app.db.social_login_v2 import upgrade_social_login_v2

                await conn.run_sync(upgrade_social_login_v2)
            elif revision == 49:
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(social_login_attempts)")
                    )
                }
                if "invitation_digest" not in columns:
                    await conn.execute(
                        text(
                            "ALTER TABLE social_login_attempts "
                            "ADD COLUMN invitation_digest VARCHAR(64)"
                        )
                    )
            elif revision == 50:
                from app.db.content_upload_limits_v1 import upgrade_upload_limits

                await conn.run_sync(upgrade_upload_limits)
            else:
                raise RuntimeError("Missing local SQLite migration implementation")
            await conn.execute(
                text(
                    f"INSERT INTO {LOCAL_SCHEMA_MIGRATIONS_TABLE} "
                    "(revision, name, applied_at) VALUES (:revision, :name, :applied_at)"
                ),
                {"revision": revision, "name": name, "applied_at": timestamp},
            )
            applied.append(revision)

        # Never advance the ledger/marker for a conversion with broken references.
        if (await conn.execute(text("PRAGMA foreign_key_check"))).first() is not None:
            raise RuntimeError("Local SQLite migration failed foreign key validation")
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
        "Local SQLite schema ready: marker=%s applied_revisions=%s", marker, applied
    )
    logger.info(
        "Local SQLite runtime: version=%s journal=%s foreign_keys=%s "
        "synchronous=%s busy_timeout_ms=%s schema_revision=%s",
        runtime.get("version"),
        runtime.get("journal_mode"),
        runtime.get("foreign_keys"),
        runtime.get("synchronous"),
        runtime.get("busy_timeout_ms"),
        LOCAL_SCHEMA_REVISIONS[-1][0],
    )
