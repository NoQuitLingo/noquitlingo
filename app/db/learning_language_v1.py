"""Frozen, single-transaction migration for Alembic and desktop revision 47.

Requires quiescent writers and the caller's transaction. Only English-only
learning contracts are backfilled. Nothing reads or changes material languages,
preferences, schedules, receipts or original selections. Do not import live ORM
models, processors or services here.
"""

from __future__ import annotations

from collections import Counter
from contextlib import closing
import hashlib
import json
import sqlite3

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

from app.db.learning_keys_v1 import basket_values, vocabulary_values
from app.db.social_login_v1 import install_account_write_fences

_LOG = "vocab_learning_logs"
_BASKET = "study_basket_states"
_ENTRIES = "user_wordbook_entries"
_EVIDENCE = "podcast_review_evidence"
_CLIPS = "podcast_review_clips"
_BATCH = 256
_VOCABULARY_SOURCES = {
    "epub",
    "rss",
    "podcast",
    "audiobook",
    "plain_text",
    "dictionary",
    "sentence_study",
    "browser_extension",
}
ADDED_COLUMNS = {
    name: ("learning_language",)
    for name in (
        "user_mastered_lexical_items",
        "reading_review_targets",
        "user_wordbooks",
        "word_books",
        "sentence_learning_records",
        "sentence_review_items",
        "reading_review_items",
        "user_comprehension_profiles",
        "practice_days",
        "practice_sessions",
        "practice_memories",
        "content_review_items",
    )
}
ADDED_COLUMNS[_LOG] = ("learning_language", "item_type", "canonical_text")
for _table in (_EVIDENCE, "podcast_clip_plans", _CLIPS):
    ADDED_COLUMNS[_table] = ("learning_language", "transcript_revision")

# All these existing keys gain precisely one column. Preserve constraint names
# for PostgreSQL ON CONFLICT, and align SQLite's column-list conflict targets.
_UNIQUES = {
    "user_mastered_lexical_items": (
        "uq_mastered_lexical_item_identity",
        "user_id learning_language item_type canonical_text",
    ),
    "reading_review_targets": (
        "uq_reading_target_context",
        "user_id learning_language source_id sentence_index kind lexical_key",
    ),
    "user_wordbooks": (
        "uq_user_wordbooks_user_comparison_name",
        "user_id learning_language comparison_name",
    ),
    _ENTRIES: (
        "uq_user_wordbook_entries_book_comparison_value",
        "book_id kind comparison_value",
    ),
    "practice_days": (
        "uq_practice_days_user_date_timezone",
        "user_id learning_language local_date timezone",
    ),
    "content_review_items": (
        "uq_content_review_item_scope",
        "user_id learning_language review_type content_scope_id",
    ),
    _EVIDENCE: (
        "uq_podcast_review_evidence_key",
        "user_id learning_language episode_id session_key evidence_key",
    ),
    "podcast_clip_plans": (
        "uq_podcast_clip_plan_session_batch",
        "user_id learning_language episode_id session_key batch_number",
    ),
    _CLIPS: ("uq_podcast_review_clip_user_key", "user_id learning_language clip_key"),
}
_DRAFT = "uq_podcast_clip_plan_active_draft"
_PROFILE = "idx_comprehension_user"
# name -> (table, final ordered columns, new rather than replacing an index)
_INDEXES = {
    "idx_vocab_log_user_lexical": (
        _LOG,
        "user_id learning_language item_type canonical_text",
        True,
    ),
    "idx_vocab_log_language_lookup": (
        _LOG,
        "user_id learning_language last_looked_up_at id",
        True,
    ),
    "idx_reading_target_user_lexical": (
        "reading_review_targets",
        "user_id learning_language kind lexical_key",
        True,
    ),
    "idx_slr_language_updated": (
        "sentence_learning_records",
        "user_id learning_language updated_at",
        True,
    ),
    "idx_user_wordbooks_user_active": (
        "user_wordbooks",
        "user_id learning_language is_active",
        False,
    ),
    _PROFILE: ("user_comprehension_profiles", "user_id learning_language", False),
    "idx_practice_days_user_date": (
        "practice_days",
        "user_id learning_language local_date",
        False,
    ),
    "idx_practice_sessions_user_started": (
        "practice_sessions",
        "user_id learning_language started_at",
        False,
    ),
    "idx_practice_memories_user_status": (
        "practice_memories",
        "user_id learning_language status",
        False,
    ),
    "idx_practice_memories_user_kind": (
        "practice_memories",
        "user_id learning_language kind",
        False,
    ),
    _DRAFT: (
        "podcast_clip_plans",
        "user_id learning_language episode_id session_key",
        False,
    ),
}
_LANGUAGE_CHECK = (
    "learning_language = trim(learning_language) "
    "AND length(learning_language) BETWEEN 2 AND 63 "
    "AND lower(learning_language) <> 'und'"
)
_FACTS = (*ADDED_COLUMNS, _ENTRIES, _BASKET)
# Reconcile relationship owners too; no scheduler or event-producing ORM writes.
_RELATED = (
    "word_book_entries",
    "review_schedules",
    "review_transitions",
    "reading_review_target_origins",
    "reading_review_target_attempts",
    "reading_review_target_help",
    "reading_review_evidence",
    "reading_review_sessions",
    "reading_review_session_signals",
    "practice_steps",
    "content_review_signals",
    "content_review_sessions",
    "podcast_review_clip_assets",
    "podcast_review_items",
    "podcast_review_sessions",
    "podcast_review_session_items",
    "podcast_review_answers",
    "local_command_receipts",
)


def prepare_preledger_reviews(connection, metadata) -> None:
    """Only for pre-ledger desktop DBs where old conversion destinations are absent."""
    from app.db.reading_target_review_v1 import target_tables

    # create_all() otherwise installs NOT NULL destinations before the frozen
    # revision 2/3 inserts run. Do not relax live metadata or existing tables.
    temporary = sa.MetaData()
    metadata.tables["review_schedules"].to_metadata(temporary)
    for name in ("sentence_review_items", "reading_review_items"):
        table = metadata.tables[name].to_metadata(temporary)
        table.c.learning_language.nullable = True
        table.create(connection, checkfirst=True)
    target_tables()[0].create(connection, checkfirst=True)


def _lock(connection) -> None:
    if connection.dialect.name == "sqlite":
        if connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
            raise RuntimeError(
                "Learning conversion requires the exclusive SQLite schema owner"
            )
        if not connection.connection.driver_connection.in_transaction:
            raise RuntimeError(
                "Learning conversion requires an explicit SQLite transaction"
            )
    elif connection.dialect.name == "postgresql":
        # Cutover runs with writers quiesced. A stray reader or an unrelated
        # job must fail the transaction instead of stalling the maintenance window.
        connection.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
        tables = ", ".join(sorted((*_FACTS, *_RELATED)))
        connection.execute(sa.text(f"LOCK TABLE {tables} IN ACCESS EXCLUSIVE MODE"))
    else:
        raise RuntimeError("Unsupported learning database dialect")


def _pages(connection, table):
    # Never use OFFSET or keep an open result over a write to the same table.
    # The first page also admits zero/negative IDs and textual target UUIDs.
    keys = ("user_id", "operation_id") if table == "local_command_receipts" else ("id",)
    # The same connection may inspect both sides of a DDL savepoint.
    # SELECT * reuses a cached asyncpg plan with the wrong result columns
    # after rollback. Give each concrete row shape its own projection.
    quote = connection.dialect.identifier_preparer.quote
    fields = ", ".join(
        quote(c["name"]) for c in sa.inspect(connection).get_columns(table)
    )
    order = ", ".join(keys)
    params = ", ".join(":" + key for key in keys)
    after = {}
    while True:
        where = f"WHERE ({order}) > ({params})" if after else ""
        rows = (
            connection.execute(
                sa.text(
                    f'SELECT {fields} FROM "{table}" {where} ORDER BY {order} LIMIT {_BATCH}'
                ),
                after,
            )
            .mappings()
            .all()
        )
        if not rows:
            return
        yield rows
        if len(rows) < _BATCH:
            return
        after = {key: rows[-1][key] for key in keys}


def _decode(value):
    return json.loads(value) if isinstance(value, str) else value


def _changes(table, row):
    if table == _BASKET:
        return basket_values(row)
    if table == _LOG:
        values = vocabulary_values(row)
    elif table == _EVIDENCE:
        # Only evidence recorded at capture can establish an old track revision.
        revision = row.get("transcript_revision")
        if revision is None:
            metadata = _decode(row["metadata"])
            if isinstance(metadata, dict) and isinstance(
                metadata.get("transcript_revision"), str
            ):
                revision = metadata["transcript_revision"] or None
        values = {
            "learning_language": row.get("learning_language") or "en",
            "transcript_revision": revision,
        }
    else:
        return {}
    return values if any(row.get(k) != v for k, v in values.items()) else {}


def _remember_lookup(seen, row):
    # The preflight is read-only on the business database. Use a private,
    # automatically removed disk-backed digest set, not an unbounded Python set
    # of selections/URLs. This also detects collisions spanning page boundaries.
    digest = hashlib.sha256(
        json.dumps([row["user_id"], row["lookup_key"]]).encode()
    ).digest()
    try:
        seen.execute("INSERT INTO keys VALUES (?, ?)", (digest, row["id"]))
    except sqlite3.IntegrityError:
        first = seen.execute(
            "SELECT log_id FROM keys WHERE digest=?", (digest,)
        ).fetchone()[0]
        raise RuntimeError(
            f"Vocabulary lookup identity collision: log IDs {first}, {row['id']}"
        ) from None


def _encode(table, row):
    return json.dumps(
        [table, row],
        sort_keys=True,
        ensure_ascii=False,
        default=str,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")


def _project(table, row, *, verify):
    """Compute the intended final record without changing the stored evidence."""
    if table in ADDED_COLUMNS:
        language = row.get("learning_language")
        if language is not None and (
            language != language.strip()
            or not 2 <= len(language) <= 63
            or language.lower() == "und"
        ):
            raise ValueError("invalid language")
        if verify and language is None:
            raise ValueError("missing language")
    changes = _changes(table, row)
    if verify and changes:
        raise ValueError("incomplete conversion")
    row.update(changes)
    if table in ADDED_COLUMNS:
        row["learning_language"] = row.get("learning_language") or "en"
        for column in ADDED_COLUMNS[table]:
            row.setdefault(column, None)
    if table == _CLIPS:
        row.setdefault("timed_spans", None)
    if table == "user_mastered_lexical_items" and not row["canonical_text"].strip():
        raise ValueError("empty mastery identity")


def preflight_learning_language_v1(connection, *, verify=False) -> dict:
    """Redacted report with separate original and projected row fingerprints.

    Set verify=True after conversion: a still-pending change is then an error,
    not a successful comparison against the same hypothetical transformation.
    """
    if (
        connection.dialect.name == "sqlite"
        and connection.exec_driver_sql("PRAGMA foreign_key_check").first()
    ):
        raise RuntimeError("Missing relationship in learning migration source")
    fingerprint = hashlib.sha256()
    projected = hashlib.sha256()
    counts = {}
    sources = Counter()
    versions = Counter()
    lookups = unresolved = 0
    with closing(sqlite3.connect("")) as seen:
        seen.execute(
            "CREATE TABLE keys (digest BLOB PRIMARY KEY, log_id INTEGER) WITHOUT ROWID"
        )
        for table in _FACTS:
            counts[table] = 0
            for rows in _pages(connection, table):
                counts[table] += len(rows)
                for original in rows:
                    row = dict(original)
                    try:
                        if table == _BASKET:
                            for field in ("lookup_items", "tombstones"):
                                row[field] = _decode(row[field])
                        original_data = _encode(table, row)
                        fingerprint.update(original_data)
                        _project(table, row, verify=verify)
                        if table == _LOG:
                            if row["lookup_count"] < 1:
                                raise ValueError("invalid count")
                            _remember_lookup(seen, row)
                            lookups += row["lookup_count"]
                            source = row["source_type"]
                            sources[
                                source if source in _VOCABULARY_SOURCES else "other"
                            ] += 1
                            versions[
                                "v2" if original.get("learning_language") else "v1"
                            ] += 1
                        if table == "reading_review_targets":
                            unresolved += row["material_status"] == "unresolved"
                        projected.update(
                            original_data if verify else _encode(table, row)
                        )
                    except (ValueError, TypeError, KeyError, AttributeError):
                        raise RuntimeError(
                            f"Unverifiable learning fact: {table} ID {row['id']}"
                        ) from None
    # A row count alone cannot establish that due dates, transitions, original
    # attempt links or command receipts have not changed between checks.
    for table in _RELATED:
        counts[table] = 0
        for rows in _pages(connection, table):
            counts[table] += len(rows)
            for row in rows:
                data = _encode(table, dict(row))
                fingerprint.update(data)
                projected.update(data)
    for digest in (fingerprint, projected):
        digest.update(json.dumps(counts, sort_keys=True).encode())
    return {
        "fingerprint": fingerprint.hexdigest(),
        "projected_fingerprint": projected.hexdigest(),
        "rows": counts,
        "lookup_count": lookups,
        "vocabulary_by_source": dict(sources),
        "vocabulary_by_version": dict(versions),
        "unresolved_targets": unresolved,
    }


def _populate(connection, op):
    inspector = sa.inspect(connection)
    for table, names in ADDED_COLUMNS.items():
        columns = {c["name"]: c for c in inspector.get_columns(table)}
        for name in names:
            if name not in columns:
                op.add_column(table, sa.Column(name, sa.Text(), nullable=True))
        if table == _CLIPS and "timed_spans" not in columns:
            # Present at the Alembic predecessor and in fresh desktop metadata,
            # but not on every revision-46 desktop business database.
            op.add_column(table, sa.Column("timed_spans", sa.JSON(), nullable=True))
        if table not in {_LOG, _EVIDENCE} and columns.get("learning_language", {}).get(
            "nullable", True
        ):
            connection.execute(
                sa.text(
                    f"UPDATE \"{table}\" SET learning_language='en' WHERE learning_language IS NULL"
                )
            )

    statements = {
        _LOG: sa.text(
            "UPDATE vocab_learning_logs SET learning_language=:learning_language, "
            "item_type=:item_type, canonical_text=:canonical_text, lookup_key=:lookup_key WHERE id=:id"
        ),
        _EVIDENCE: sa.text(
            "UPDATE podcast_review_evidence SET learning_language=:learning_language, "
            "transcript_revision=:transcript_revision WHERE id=:id"
        ),
        _BASKET: sa.text(
            "UPDATE study_basket_states SET lookup_items=:lookup_items, tombstones=:tombstones WHERE id=:id"
        ).bindparams(
            sa.bindparam("lookup_items", type_=sa.JSON()),
            sa.bindparam("tombstones", type_=sa.JSON()),
        ),
    }
    for table, statement in statements.items():
        for rows in _pages(connection, table):
            updates = [
                {"id": row["id"], **changes}
                for row in rows
                if (changes := _changes(table, row))
            ]
            if updates:
                connection.execute(statement, updates)


def _constraints(connection, op, *, downgrade=False):
    inspector = sa.inspect(connection)
    for table in (*ADDED_COLUMNS, _ENTRIES):
        columns = {c["name"]: c for c in inspector.get_columns(table)}
        checks = {c["name"] for c in inspector.get_check_constraints(table)}
        unique = {
            c["name"]: c["column_names"]
            for c in inspector.get_unique_constraints(table)
        }
        required = (
            {"ck_learning_language": _LANGUAGE_CHECK} if table != _ENTRIES else {}
        )
        if table == _LOG:
            if unique.get("uq_vocab_log_user_lookup_key") != ["user_id", "lookup_key"]:
                raise RuntimeError("Missing vocabulary account/lookup uniqueness")
            required.update(
                ck_vocab_log_item_type="item_type IN ('word', 'phrase')",
                ck_vocab_log_canonical_text="canonical_text <> ''",
            )
        # Only this table is being rebuilt; recursively reflecting podcast
        # dependencies would also inspect unrelated expression indexes.
        with op.batch_alter_table(
            table, reflect_kwargs={"resolve_fks": False}
        ) as batch:
            if table in _UNIQUES:
                name, keys = _UNIQUES[table]
                new = keys.split()
                old = [
                    k
                    for k in new
                    if k != ("kind" if table == _ENTRIES else "learning_language")
                ]
                if unique.get(name) not in (new, old):
                    raise RuntimeError(f"Unexpected identity constraint: {name}")
                wanted = old if downgrade else new
                if unique[name] != wanted:
                    batch.drop_constraint(name, type_="unique")
                    batch.create_unique_constraint(name, wanted)
            for name, sql in required.items():
                if downgrade:
                    batch.drop_constraint(name, type_="check")
                elif name not in checks:
                    batch.create_check_constraint(name, sql)
            for name in ADDED_COLUMNS.get(table, ()):
                if downgrade:
                    batch.drop_column(name)
                elif name != "transcript_revision" and (
                    columns[name]["nullable"] or columns[name]["default"] is not None
                ):
                    batch.alter_column(
                        name,
                        existing_type=sa.Text(),
                        nullable=False,
                        server_default=None,
                    )


def _indexes(connection, op, *, downgrade=False):
    inspector = sa.inspect(connection)
    for name, (table, keys, added) in _INDEXES.items():
        current = next(
            (i for i in inspector.get_indexes(table) if i["name"] == name), None
        )
        columns = keys.split()
        if downgrade:
            columns.remove("learning_language")
        unique = name in {_PROFILE, _DRAFT}
        if current is not None:
            if current["column_names"] == columns and bool(current["unique"]) == unique:
                continue
            op.drop_index(name, table_name=table)
        if not (downgrade and added):
            where = sa.text("status = 'draft'") if name == _DRAFT else None
            op.create_index(
                name,
                table,
                columns,
                unique=unique,
                sqlite_where=where,
                postgresql_where=where,
            )


def _finish_sqlite(connection):
    if connection.dialect.name == "sqlite":
        # Batch replacement drops the original triggers along with the old
        # table. Reinstall the complete trusted chain, including UUID targets.
        install_account_write_fences(connection)
        if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is not None:
            raise RuntimeError("Learning conversion failed foreign key validation")
        if connection.exec_driver_sql("PRAGMA quick_check").all() != [("ok",)]:
            raise RuntimeError("Learning conversion failed SQLite quick_check")


def upgrade_learning_language_v1(connection, *, expected_fingerprint=None) -> dict:
    _lock(connection)
    before = preflight_learning_language_v1(connection)
    if (
        expected_fingerprint is not None
        and before["fingerprint"] != expected_fingerprint
    ):
        raise RuntimeError("Learning migration preflight changed")
    op = Operations(MigrationContext.configure(connection))
    _populate(connection, op)
    _constraints(connection, op)
    _indexes(connection, op)
    _finish_sqlite(connection)
    after = preflight_learning_language_v1(connection, verify=True)
    if after["fingerprint"] != before["projected_fingerprint"]:
        raise RuntimeError("Learning migration reconciliation failed")
    return after


def downgrade_empty_learning_language_v1(connection) -> None:
    """Only the disposable, entirely empty Alembic release gate can round-trip."""
    _lock(connection)
    for table in (*_FACTS, *_RELATED):
        if connection.execute(sa.text(f'SELECT 1 FROM "{table}" LIMIT 1')).first():
            raise RuntimeError("Learning history requires coordinated backup recovery")
    op = Operations(MigrationContext.configure(connection))
    _indexes(connection, op, downgrade=True)
    _constraints(connection, op, downgrade=True)
    _finish_sqlite(connection)
