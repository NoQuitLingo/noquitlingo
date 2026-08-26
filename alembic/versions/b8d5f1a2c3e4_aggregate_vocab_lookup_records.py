"""aggregate vocabulary lookup records

Revision ID: b8d5f1a2c3e4
Revises: a7c4e9d2f6b1
Create Date: 2026-07-29 00:00:00.000000
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from datetime import datetime
from typing import Optional, Sequence, Union
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import sqlalchemy as sa
from alembic import op


revision: str = "b8d5f1a2c3e4"
down_revision: Union[str, Sequence[str], None] = "a7c4e9d2f6b1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_TABLE = "vocab_learning_logs"
_BACKFILL_INDEX = "ix_vocab_log_user_lookup_key_backfill"
_AGGREGATE_TABLE = "tmp_vocab_lookup_aggregates"
_LOOKUP_INDEX = "idx_vocab_log_user_last_lookup_id"
_UNIQUE_CONSTRAINT = "uq_vocab_log_user_lookup_key"
_COUNT_CONSTRAINT = "ck_vocab_log_lookup_count_positive"
_BATCH_SIZE = 1000
_TRACKING_QUERY_KEYS = {
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
    "ref_src",
}


def _display_text(value: Optional[str]) -> str:
    return unicodedata.normalize("NFKC", value or "").strip()


def _identity_text(value: Optional[str]) -> str:
    return " ".join(_display_text(value).lower().split())


def _youtube_video_id(source_id: str) -> str:
    try:
        parsed = urlsplit(source_id)
    except ValueError:
        return ""
    hostname = (parsed.hostname or "").lower()
    for prefix in ("www.", "m."):
        if hostname.startswith(prefix):
            hostname = hostname[len(prefix) :]
    path_parts = [part for part in parsed.path.split("/") if part]
    if hostname == "youtu.be":
        return path_parts[0].strip() if path_parts else ""
    if hostname != "youtube.com" and not hostname.endswith(".youtube.com"):
        return ""
    if parsed.path == "/watch":
        return dict(parse_qsl(parsed.query, keep_blank_values=True)).get("v", "").strip()
    if len(path_parts) > 1 and path_parts[0] in {"embed", "live", "shorts"}:
        return path_parts[1].strip()
    return ""


def _canonical_source_id(value: Optional[str]) -> Optional[str]:
    source_id = _display_text(value)
    if not source_id:
        return None
    if not re.match(r"^https?://", source_id, flags=re.IGNORECASE):
        return source_id
    try:
        parsed = urlsplit(source_id)
    except ValueError:
        return source_id
    youtube_id = _youtube_video_id(source_id)
    if youtube_id:
        return f"https://www.youtube.com/watch?v={youtube_id}"
    query = sorted(
        (key, item_value)
        for key, item_value in parse_qsl(parsed.query, keep_blank_values=True)
        if not key.lower().startswith("utm_")
        and key.lower() not in _TRACKING_QUERY_KEYS
    )
    path = parsed.path.rstrip("/") if len(parsed.path) > 1 else parsed.path
    return urlunsplit(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            urlencode(query),
            "",
        )
    )


def _normalized_row(row) -> dict[str, object]:
    word = _identity_text(row.word)
    source_type = _identity_text(row.source_type) or "sentence_study"
    source_id = _canonical_source_id(row.source_id)
    context_sentence = _display_text(row.context_sentence)
    identity = json.dumps(
        [1, word, source_type, source_id or "", _identity_text(context_sentence)],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return {
        "id": row.id,
        "lookup_key": hashlib.sha256(identity.encode("utf-8")).hexdigest(),
        "word": word,
        "source_type": source_type,
        "source_id": source_id,
        "context_sentence": context_sentence,
    }


def _backfill_lookup_keys() -> None:
    bind = op.get_bind()
    last_id = 0
    select_batch = sa.text(
        f"""
        SELECT id, word, source_type, source_id, context_sentence
        FROM {_TABLE}
        WHERE id > :last_id
        ORDER BY id
        LIMIT :batch_size
        """
    )
    update_row = sa.text(
        f"""
        UPDATE {_TABLE}
        SET lookup_key = :lookup_key,
            word = :word,
            source_type = :source_type,
            source_id = :source_id,
            context_sentence = :context_sentence,
            lookup_count = 1,
            first_looked_up_at = created_at,
            last_looked_up_at = created_at
        WHERE id = :id
        """
    )
    while True:
        rows = bind.execute(
            select_batch,
            {"last_id": last_id, "batch_size": _BATCH_SIZE},
        ).fetchall()
        if not rows:
            return
        bind.execute(update_row, [_normalized_row(row) for row in rows])
        last_id = rows[-1].id


def _timestamp_seconds(value: object) -> float:
    if isinstance(value, datetime):
        parsed = value
    else:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is not None:
        return parsed.timestamp()
    return (parsed - datetime(1970, 1, 1)).total_seconds()


def _write_aggregate_batch(bind, rows: list[dict[str, object]]) -> None:
    if not rows:
        return
    bind.execute(
        sa.text(
            f"""
            INSERT INTO {_AGGREGATE_TABLE} (
                survivor_id, user_id, lookup_key, lookup_count,
                first_looked_up_at, last_looked_up_at, created_at,
                source_title_snapshot, chapter_title_snapshot, audio_timestamp
            ) VALUES (
                :survivor_id, :user_id, :lookup_key, :lookup_count,
                :first_looked_up_at, :last_looked_up_at, :created_at,
                :source_title_snapshot, :chapter_title_snapshot, :audio_timestamp
            )
            """
        ),
        rows,
    )
    rows.clear()


def _merge_lookup_records() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(f"DROP TABLE IF EXISTS {_AGGREGATE_TABLE}"))
    bind.execute(
        sa.text(
            f"""
            CREATE TEMPORARY TABLE {_AGGREGATE_TABLE} (
                survivor_id BIGINT PRIMARY KEY,
                user_id TEXT NOT NULL,
                lookup_key TEXT NOT NULL,
                lookup_count INTEGER NOT NULL,
                first_looked_up_at TIMESTAMPTZ NOT NULL,
                last_looked_up_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL,
                source_title_snapshot TEXT,
                chapter_title_snapshot TEXT,
                audio_timestamp FLOAT
            )
            """
        )
    )

    first_page = sa.text(
        f"""
        SELECT id, user_id, lookup_key, created_at,
               source_title_snapshot, chapter_title_snapshot, audio_timestamp
        FROM {_TABLE}
        ORDER BY user_id, lookup_key, created_at, id
        LIMIT :batch_size
        """
    )
    next_page = sa.text(
        f"""
        SELECT id, user_id, lookup_key, created_at,
               source_title_snapshot, chapter_title_snapshot, audio_timestamp
        FROM {_TABLE}
        WHERE (user_id, lookup_key, created_at, id) > (
            :last_user_id, :last_lookup_key, :last_created_at, :last_id
        )
        ORDER BY user_id, lookup_key, created_at, id
        LIMIT :batch_size
        """
    )

    aggregate_rows: list[dict[str, object]] = []
    current: Optional[dict[str, object]] = None
    cursor: Optional[dict[str, object]] = None

    while True:
        if cursor is None:
            rows = bind.execute(
                first_page,
                {"batch_size": _BATCH_SIZE},
            ).fetchall()
        else:
            rows = bind.execute(
                next_page,
                {**cursor, "batch_size": _BATCH_SIZE},
            ).fetchall()
        if not rows:
            break

        for row in rows:
            group_key = (row.user_id, row.lookup_key)
            if current is None or current["group_key"] != group_key:
                if current is not None:
                    aggregate_rows.append(
                        {
                            key: value
                            for key, value in current.items()
                            if key not in {"group_key", "last_accepted_seconds"}
                        }
                    )
                    if len(aggregate_rows) >= _BATCH_SIZE:
                        _write_aggregate_batch(bind, aggregate_rows)
                current = {
                    "group_key": group_key,
                    "survivor_id": row.id,
                    "user_id": row.user_id,
                    "lookup_key": row.lookup_key,
                    "lookup_count": 1,
                    "first_looked_up_at": row.created_at,
                    "last_looked_up_at": row.created_at,
                    "created_at": row.created_at,
                    "source_title_snapshot": row.source_title_snapshot,
                    "chapter_title_snapshot": row.chapter_title_snapshot,
                    "audio_timestamp": row.audio_timestamp,
                    "last_accepted_seconds": _timestamp_seconds(row.created_at),
                }
                continue

            current["survivor_id"] = max(int(current["survivor_id"]), row.id)
            looked_up_seconds = _timestamp_seconds(row.created_at)
            if looked_up_seconds - float(current["last_accepted_seconds"]) >= 60:
                current["lookup_count"] = int(current["lookup_count"]) + 1
                current["last_looked_up_at"] = row.created_at
                current["last_accepted_seconds"] = looked_up_seconds
            if row.source_title_snapshot:
                current["source_title_snapshot"] = row.source_title_snapshot
            if row.chapter_title_snapshot:
                current["chapter_title_snapshot"] = row.chapter_title_snapshot
            if row.audio_timestamp is not None:
                current["audio_timestamp"] = row.audio_timestamp

        last_row = rows[-1]
        cursor = {
            "last_user_id": last_row.user_id,
            "last_lookup_key": last_row.lookup_key,
            "last_created_at": last_row.created_at,
            "last_id": last_row.id,
        }
        if len(rows) < _BATCH_SIZE:
            break

    if current is not None:
        aggregate_rows.append(
            {
                key: value
                for key, value in current.items()
                if key not in {"group_key", "last_accepted_seconds"}
            }
        )
    _write_aggregate_batch(bind, aggregate_rows)

    bind.execute(
        sa.text(
            f"""
            UPDATE {_TABLE} AS target
            SET lookup_count = (
                    SELECT aggregate.lookup_count
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ),
                first_looked_up_at = (
                    SELECT aggregate.first_looked_up_at
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ),
                last_looked_up_at = (
                    SELECT aggregate.last_looked_up_at
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ),
                created_at = (
                    SELECT aggregate.created_at
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ),
                source_title_snapshot = COALESCE((
                    SELECT aggregate.source_title_snapshot
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ), target.source_title_snapshot),
                chapter_title_snapshot = COALESCE((
                    SELECT aggregate.chapter_title_snapshot
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ), target.chapter_title_snapshot),
                audio_timestamp = COALESCE((
                    SELECT aggregate.audio_timestamp
                    FROM {_AGGREGATE_TABLE} AS aggregate
                    WHERE aggregate.survivor_id = target.id
                ), target.audio_timestamp)
            WHERE target.id IN (
                SELECT aggregate.survivor_id
                FROM {_AGGREGATE_TABLE} AS aggregate
            )
            """
        )
    )
    bind.execute(
        sa.text(
            f"""
            DELETE FROM {_TABLE}
            WHERE id NOT IN (
                SELECT aggregate.survivor_id
                FROM {_AGGREGATE_TABLE} AS aggregate
            )
            """
        )
    )
    bind.execute(sa.text(f"DROP TABLE {_AGGREGATE_TABLE}"))


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("lookup_key", sa.Text(), nullable=True))
    op.add_column(
        _TABLE,
        sa.Column("lookup_count", sa.Integer(), nullable=False, server_default="1"),
    )
    op.add_column(
        _TABLE,
        sa.Column("first_looked_up_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.add_column(
        _TABLE,
        sa.Column("last_looked_up_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )

    _backfill_lookup_keys()
    op.create_index(
        _BACKFILL_INDEX,
        _TABLE,
        ["user_id", "lookup_key", "created_at", "id"],
        unique=False,
    )

    # Keep the most recent id for compatibility, while retaining aggregate count
    # and the first/latest timestamps from every prior accepted lookup record.
    _merge_lookup_records()

    op.alter_column(_TABLE, "lookup_key", existing_type=sa.Text(), nullable=False)
    op.alter_column(
        _TABLE,
        "first_looked_up_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        nullable=False,
        server_default=sa.text("now()"),
    )
    op.alter_column(
        _TABLE,
        "last_looked_up_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        nullable=False,
        server_default=sa.text("now()"),
    )
    op.create_check_constraint(
        _COUNT_CONSTRAINT,
        _TABLE,
        sa.text("lookup_count >= 1"),
    )
    op.drop_index(_BACKFILL_INDEX, table_name=_TABLE)
    op.create_unique_constraint(
        _UNIQUE_CONSTRAINT,
        _TABLE,
        ["user_id", "lookup_key"],
    )
    op.create_index(
        _LOOKUP_INDEX,
        _TABLE,
        ["user_id", "last_looked_up_at", "id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(_LOOKUP_INDEX, table_name=_TABLE)
    op.drop_constraint(_UNIQUE_CONSTRAINT, _TABLE, type_="unique")
    op.drop_constraint(_COUNT_CONSTRAINT, _TABLE, type_="check")
    op.drop_column(_TABLE, "last_looked_up_at")
    op.drop_column(_TABLE, "first_looked_up_at")
    op.drop_column(_TABLE, "lookup_count")
    op.drop_column(_TABLE, "lookup_key")
