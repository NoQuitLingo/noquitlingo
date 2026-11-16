"""Frozen one-time Reading target conversion (Alembic and Local-Only revision 40).

No legacy row is updated/deleted and no rating/enrollment is replayed. Original
schedules/transitions stay historical; targets receive separate schedules. Only
identity is deduplicated. Legacy unfinished sessions/signals/progress remain
historical only: lookup signals do not prove assistance exposure or current attempt
admission. Conversion creates no target attempts or help events. Never import the
mutable target ORM or learning service.

For populated stores, preflight is read-only. The operator must independently read
canonical material and provide an approval JSON file via
READING_TARGET_REVIEW_V1_APPROVAL_FILE (or the explicit ``approval`` argument):
{"fingerprint": report["fingerprint"], "material_sha256": {target_uuid: digest},
 "material_resolutions": {"version": "reading-target-material-v1",
     "base_fingerprint": base_report["fingerprint"],
     "projections": {target_uuid: projection}, "unresolved": {target_uuid: disposition}}}.
Material resolutions are optional only when every original snapshot is canonical.
The unchanged base fingerprint binds the original snapshot and schedule proposal;
the final fingerprint also binds the entire explicit material policy. Projection
records bind the original snapshot SHA256, unchanged unique lexical surface and
half-open character spans in both texts, same-unit canonical coordinates/text/hash,
provenance kind and proof SHA256. Unresolved records bind the original snapshot,
reason ``lexical_identity_unproved`` and proof SHA256, never a canonical hash.
The material_sha256 map must cover precisely all canonical targets with SHA256 of
the exact UTF-8 sentence (no normalization/fallback); explicit disjoint unresolved
dispositions complete coverage. UUIDs and verified SourceItem lineage survive both
outcomes, with hashed derivations in every affected origin and originals untouched.

Approval accepts the *reported* conservative schedule initialization proposal;
material disposition cannot change that proposal, waive ownership/collision
failures or turn retained pending history into current attempts/help/grades.
All overrides and approval are validated before DDL. Use only on a quiescent,
backed-up store after isolated restored-data rehearsal.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any
import unicodedata
from uuid import UUID, uuid5

import sqlalchemy as sa

from app.db.extension_auth_v1 import (
    ACCOUNT_TABLES as PREVIOUS_ACCOUNT_TABLES,
    install_account_write_fences as install_previous_fences,
    sqlite_account_write_fence_statements as previous_sqlite_fences,
)

VERSION = "reading-target-review-v1"
MATERIAL_VERSION = "reading-target-material-v1"
NAMESPACE = UUID("a3e9a7ee-a6d1-54f3-8db4-cd0ef9917c9c")
TARGET_TABLES = (
    "reading_review_targets",
    "reading_review_target_origins",
    "reading_review_target_attempts",
    "reading_review_target_help",
)
ACCOUNT_TABLES = PREVIOUS_ACCOUNT_TABLES | frozenset(TARGET_TABLES)
SCHEDULE_OWNERS = (
    "sentence_review_items",
    "reading_review_items",
    "podcast_review_items",
    "reading_review_targets",
)
LEGACY_TABLES = (
    "sentence_review_items",
    "reading_review_items",
    "reading_review_evidence",
    "reading_review_sessions",
    "reading_review_session_signals",
    "review_schedules",
    "review_transitions",
    "user_mastered_lexical_items",
)
# This is an explicit proposal, NOT reconstructed per-target FSRS history.
UNATTRIBUTED_POLICY = "retain_due_and_pause_barriers_initialize_learning_without_rating"
PENDING_HISTORY_POLICY = (
    "retain_original_sessions_signals_progress_historical_only;"
    "no_target_attempts_or_help_events"
)


def sqlite_account_write_fence_statements(table_names: set[str]) -> dict[str, str]:
    statements = previous_sqlite_fences(table_names)
    if "users" not in table_names:
        return statements
    for table in sorted(set(TARGET_TABLES) & table_names):
        for event, suffix in (("INSERT", "insert"), ('UPDATE OF "user_id"', "update")):
            name = f"account_guard_{table}_{suffix}"
            statements[name] = (
                f'CREATE TRIGGER {name} BEFORE {event} ON "{table}" '
                'WHEN EXISTS (SELECT 1 FROM users WHERE CAST(id AS TEXT) = NEW."user_id" AND deleted_at IS NOT NULL) '
                "BEGIN SELECT RAISE(ABORT, 'account permanently deleted'); END"
            )
    return statements


def install_account_write_fences(connection) -> None:
    install_previous_fences(connection)
    names = set(sa.inspect(connection).get_table_names())
    if "users" not in names:
        return
    statements = sqlite_account_write_fence_statements(names)
    for table in sorted(set(TARGET_TABLES) & names):
        if connection.dialect.name == "postgresql":
            connection.execute(
                sa.text(f'DROP TRIGGER IF EXISTS account_write_guard ON "{table}"')
            )
            connection.execute(
                sa.text(
                    f'CREATE TRIGGER account_write_guard BEFORE INSERT OR UPDATE OF "user_id" ON "{table}" '
                    "FOR EACH ROW EXECUTE FUNCTION lumora_account_write_guard('user_id')"
                )
            )
        else:
            for suffix in ("insert", "update"):
                connection.execute(
                    sa.text(
                        statements[f"account_guard_{table}_{suffix}"].replace(
                            "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ", 1
                        )
                    )
                )


def target_tables():
    """Independent, frozen declaration matching the approved target ORM exactly."""
    m = sa.MetaData()
    dt = sa.DateTime(timezone=True)
    sa.Table("review_schedules", m, sa.Column("id", sa.Integer, primary_key=True))
    sa.Table("review_transitions", m, sa.Column("id", sa.Integer, primary_key=True))
    target = sa.Table(
        TARGET_TABLES[0],
        m,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column(
            "schedule_id",
            sa.Integer,
            sa.ForeignKey("review_schedules.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("sentence_index", sa.Integer, nullable=False),
        sa.Column("sentence_text", sa.Text, nullable=False),
        sa.Column(
            "material_status",
            sa.Text,
            nullable=False,
            server_default=sa.text("'canonical'"),
        ),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("lexical_key", sa.Text, nullable=False, server_default=sa.text("''")),
        sa.Column("enrolled_at", dt, nullable=False),
        sa.Column("created_at", dt, nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("id", "user_id", name="uq_reading_target_account"),
        sa.UniqueConstraint("schedule_id", name="uq_reading_target_schedule"),
        sa.UniqueConstraint(
            "user_id",
            "source_id",
            "sentence_index",
            "kind",
            "lexical_key",
            name="uq_reading_target_context",
        ),
        sa.CheckConstraint(
            "kind IN ('word', 'phrase', 'sentence')", name="ck_reading_target_kind"
        ),
        sa.CheckConstraint("sentence_index >= 0", name="ck_reading_target_index"),
        sa.CheckConstraint(
            "material_status IN ('canonical', 'unresolved')",
            name="ck_reading_target_material_status",
        ),
        sa.CheckConstraint(
            "(kind = 'sentence' AND lexical_key = '') OR (kind IN ('word', 'phrase') AND lexical_key <> '')",
            name="ck_reading_target_lexical_key",
        ),
        sa.Index("idx_reading_target_user_source", "user_id", "source_id"),
    )
    origin = sa.Table(
        TARGET_TABLES[1],
        m,
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("target_id", sa.String(36), nullable=False),
        sa.Column("origin_key", sa.Text, nullable=False),
        sa.Column("origin_kind", sa.Text, nullable=False),
        sa.Column("legacy_item_id", sa.Integer, nullable=False),
        sa.Column("legacy_evidence_id", sa.Integer),
        sa.Column(
            "legacy_schedule_id",
            sa.Integer,
            sa.ForeignKey("review_schedules.id", ondelete="SET NULL"),
        ),
        sa.Column("migration_version", sa.Text, nullable=False),
        sa.Column("history_disposition", sa.Text, nullable=False),
        sa.Column("schedule_snapshot", sa.JSON, nullable=False),
        sa.Column("resolution", sa.JSON, nullable=False),
        sa.Column("created_at", dt, nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["target_id", "user_id"],
            ["reading_review_targets.id", "reading_review_targets.user_id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("user_id", "origin_key", name="uq_reading_target_origin"),
        sa.Index("idx_reading_target_origin_target", "target_id"),
        sa.CheckConstraint(
            "origin_kind IN ('sentence', 'reading')",
            name="ck_reading_target_origin_kind",
        ),
    )
    attempt = sa.Table(
        TARGET_TABLES[2],
        m,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("target_id", sa.String(36), nullable=False),
        sa.Column("cycle", sa.Integer, nullable=False),
        sa.Column("content_revision", sa.Text, nullable=False),
        sa.Column("rating_mapper_version", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False, server_default=sa.text("'open'")),
        sa.Column(
            "evidence_count", sa.Integer, nullable=False, server_default=sa.text("0")
        ),
        sa.Column(
            "strongest_help", sa.Text, nullable=False, server_default=sa.text("'none'")
        ),
        sa.Column("opened_at", dt, nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", dt),
        sa.Column(
            "transition_id",
            sa.Integer,
            sa.ForeignKey("review_transitions.id", ondelete="RESTRICT"),
        ),
        sa.Column("completed_response", sa.JSON),
        sa.ForeignKeyConstraint(
            ["target_id", "user_id"],
            ["reading_review_targets.id", "reading_review_targets.user_id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("id", "user_id", name="uq_reading_target_attempt_account"),
        sa.UniqueConstraint(
            "target_id", "cycle", name="uq_reading_target_attempt_cycle"
        ),
        sa.UniqueConstraint(
            "transition_id", name="uq_reading_target_attempt_transition"
        ),
        sa.Index("idx_reading_target_attempt_user", "user_id", "target_id"),
        sa.CheckConstraint(
            "cycle >= 0 AND evidence_count >= 0",
            name="ck_reading_target_attempt_counts",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'completed')", name="ck_reading_target_attempt_status"
        ),
        sa.CheckConstraint(
            "strongest_help IN ('none', 'hint', 'full_meaning', 'follow_up', 'still_unclear')",
            name="ck_reading_target_attempt_help",
        ),
        sa.CheckConstraint(
            "(status = 'open' AND completed_at IS NULL AND transition_id IS NULL) OR (status = 'completed' AND completed_at IS NOT NULL AND transition_id IS NOT NULL)",
            name="ck_reading_target_attempt_completion",
        ),
    )
    help_table = sa.Table(
        TARGET_TABLES[3],
        m,
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("attempt_id", sa.String(36), nullable=False),
        sa.Column("event_id", sa.String(36), nullable=False),
        sa.Column("sequence", sa.Integer, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("observed_at", dt, nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["attempt_id", "user_id"],
            [
                "reading_review_target_attempts.id",
                "reading_review_target_attempts.user_id",
            ],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "attempt_id", "event_id", name="uq_reading_target_help_event"
        ),
        sa.UniqueConstraint(
            "attempt_id", "sequence", name="uq_reading_target_help_sequence"
        ),
        sa.Index("idx_reading_target_help_user", "user_id", "attempt_id"),
        sa.CheckConstraint("sequence > 0", name="ck_reading_target_help_sequence"),
        sa.CheckConstraint(
            "kind IN ('hint', 'full_meaning', 'follow_up', 'still_unclear')",
            name="ck_reading_target_help_kind",
        ),
    )
    return target, origin, attempt, help_table


def _json(value):
    if isinstance(value, datetime):
        return _instant(value).isoformat()
    raise TypeError("Unsupported migration snapshot value")


def _dump(value) -> str:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=_json
    )


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _uuid(value) -> str:
    return str(uuid5(NAMESPACE, _dump(value)))


def _instant(value) -> datetime:
    try:
        if not isinstance(value, datetime):
            value = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        )
    except (TypeError, ValueError, OverflowError):
        raise ValueError("invalid_legacy_timestamp") from None


def _decode(value, default):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return default
    return value if value is not None else default


def _lexical(value) -> tuple[str, str]:
    if not isinstance(value, str):
        raise ValueError("invalid_lexical_identity")
    key = (
        re.sub(
            r"\s+",
            " ",
            unicodedata.normalize("NFKC", value).translate(
                str.maketrans({"\u2018": "'", "\u2019": "'"})
            ),
        )
        .strip()
        .casefold()
    )
    if not key:
        raise ValueError("invalid_lexical_identity")
    return ("phrase" if " " in key else "word", key)


def _key(source: str, index: int, kind: str, key: str) -> str:
    return "reading-evidence-v1:" + _dump([source, index, kind, key])


@dataclass
class TargetPlan:
    # Private material stays in memory. Only MigrationPlan.report is log-safe.
    values: dict[str, Any] = field(repr=False)
    revision: str
    origins: list[dict[str, Any]] = field(default_factory=list, repr=False)
    schedule: dict[str, Any] = field(default_factory=dict, repr=False)
    # Exact references to retained history, never a plan for live admission.
    historical_signals: list[dict[str, Any]] = field(default_factory=list, repr=False)
    historical_progress: list[dict[str, Any]] = field(default_factory=list, repr=False)


@dataclass
class MigrationPlan:
    targets: list[TargetPlan] = field(repr=False)
    report: dict[str, Any]


class ReadingTargetMigrationBlocked(RuntimeError):
    def __init__(self, report):
        self.report = report
        # Never include SQL, source keys, private material or operator file paths.
        super().__init__(
            "Reading target preflight requires review: "
            + _dump({key: value for key, value in report.items() if key != "targets"})
        )


def _is_sha256(value) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _is_canonical_uuid(value) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _unique_lexical_span(sentence, surface, span) -> bool:
    return (
        isinstance(span, list)
        and len(span) == 2
        and all(type(offset) is int for offset in span)
        and 0 <= span[0] < span[1] <= len(sentence)
        and sentence[span[0] : span[1]] == surface
        and sentence.find(surface) == span[0]
        and sentence.find(surface, span[0] + 1) == -1
    )


def _apply_material_resolutions(targets, units, policy, base_fingerprint):
    """Validate every override and final identity before changing the in-memory plan.

    Receipts are operator-reviewed proof digests, not fetched chat or regenerated
    text. The entire private policy is fingerprint-bound; origins retain only its
    auditable coordinates/digests, not another copy of the proof's private body.
    """
    if (
        not isinstance(policy, dict)
        or set(policy) != {"version", "base_fingerprint", "projections", "unresolved"}
        or policy["version"] != MATERIAL_VERSION
        or not _is_sha256(policy["base_fingerprint"])
        or policy["base_fingerprint"] != base_fingerprint
        or not isinstance(policy["projections"], dict)
        or not isinstance(policy["unresolved"], dict)
    ):
        raise ValueError("invalid_material_policy_binding")
    projections, unresolved = policy["projections"], policy["unresolved"]
    if set(projections) & set(unresolved):
        raise ValueError("overlapping_material_dispositions")
    if any(
        not _is_canonical_uuid(target_id) or target_id not in targets
        for target_id in (*projections, *unresolved)
    ):
        raise ValueError("unknown_or_invalid_material_target")
    common_keys = {"original_snapshot_sha256", "proof_sha256"}
    updates = {}
    derivations = {}
    for disposition, records in (
        ("projected", projections),
        ("unresolved", unresolved),
    ):
        for target_id, record in records.items():
            target = targets[target_id]
            original = target.values
            required = common_keys | (
                {
                    "source_id",
                    "sentence_index",
                    "canonical_sentence_text",
                    "canonical_sentence_sha256",
                    "lexical_surface",
                    "legacy_lexical_span",
                    "canonical_lexical_span",
                    "provenance_kind",
                }
                if disposition == "projected"
                else {"reason"}
            )
            if (
                not isinstance(record, dict)
                or set(record) != required
                or not _is_sha256(record["original_snapshot_sha256"])
                or record["original_snapshot_sha256"]
                != _hash(original["sentence_text"])
                or not _is_sha256(record["proof_sha256"])
                or original["kind"] not in {"word", "phrase"}
            ):
                raise ValueError("invalid_material_record_binding")
            derivation = {
                "version": MATERIAL_VERSION,
                "base_fingerprint": base_fingerprint,
                "target_id": target_id,
                "disposition": disposition,
                "original_snapshot_sha256": record["original_snapshot_sha256"],
                "original_source_id": original["source_id"],
                "original_sentence_index": original["sentence_index"],
                "source_item_id": target.origins[0]["resolution"]["source_item_id"],
                "proof_sha256": record["proof_sha256"],
            }
            if disposition == "unresolved":
                if record["reason"] != "lexical_identity_unproved":
                    raise ValueError("invalid_unresolved_material_reason")
                updates[target_id] = {"material_status": "unresolved"}
                derivation["reason"] = record["reason"]
            else:
                sentence, surface = (
                    record["canonical_sentence_text"],
                    record["lexical_surface"],
                )
                if (
                    not isinstance(sentence, str)
                    or not sentence.strip()
                    or not _is_sha256(record["canonical_sentence_sha256"])
                    or _hash(sentence) != record["canonical_sentence_sha256"]
                    or not isinstance(surface, str)
                    or _lexical(surface) != (original["kind"], original["lexical_key"])
                    or not _unique_lexical_span(
                        original["sentence_text"],
                        surface,
                        record["legacy_lexical_span"],
                    )
                    or not _unique_lexical_span(
                        sentence, surface, record["canonical_lexical_span"]
                    )
                ):
                    raise ValueError("invalid_material_lexical_projection")
                available = units.get(original["source_id"], [])
                index = record["sentence_index"]
                if (
                    record["source_id"] != original["source_id"]
                    or len(available) != 1
                    or available[0]["source_type"] != original["source_type"]
                    or available[0]["progress_unit"] != "sentence"
                    or type(index) is not int
                    or not 0 <= index < int(available[0]["progress_total"] or 0)
                    or any(
                        origin["resolution"]["source_item_id"]
                        != available[0]["source_item_id"]
                        for origin in target.origins
                    )
                ):
                    raise ValueError("invalid_material_projection_destination")
                if (
                    not isinstance(record["provenance_kind"], str)
                    or re.fullmatch(r"[a-z][a-z0-9_-]{0,99}", record["provenance_kind"])
                    is None
                ):
                    raise ValueError("invalid_material_provenance_kind")
                updates[target_id] = {
                    "material_status": "canonical",
                    "sentence_index": index,
                    "sentence_text": sentence,
                }
                derivation.update(
                    {
                        "source_id": record["source_id"],
                        "sentence_index": index,
                        "canonical_sentence_sha256": record[
                            "canonical_sentence_sha256"
                        ],
                        "lexical_surface_sha256": _hash(surface),
                        "legacy_lexical_span": list(record["legacy_lexical_span"]),
                        "canonical_lexical_span": list(
                            record["canonical_lexical_span"]
                        ),
                        "provenance_kind": record["provenance_kind"],
                    }
                )
            derivation["derivation_sha256"] = _hash(_dump(derivation))
            derivations[target_id] = derivation
    identities = set()
    for target_id, target in targets.items():
        values = {**target.values, **updates.get(target_id, {})}
        identity = tuple(
            values[key]
            for key in ("user_id", "source_id", "sentence_index", "kind", "lexical_key")
        )
        if identity in identities:
            raise ValueError("material_projection_identity_collision")
        identities.add(identity)
    policy_sha256 = _hash(_dump(policy))
    for target_id, changes in updates.items():
        target = targets[target_id]
        target.values.update(changes)
        for origin in target.origins:
            origin["resolution"].update(
                {
                    "source_id": target.values["source_id"],
                    "sentence_index": target.values["sentence_index"],
                    "material_validation": (
                        "operator_proven_exact_lexical_projection"
                        if target_id in projections
                        else "historical_only_unresolved"
                    ),
                    "material_policy_sha256": policy_sha256,
                    "material_derivation": derivations[target_id],
                }
            )
    return policy_sha256


def preflight_reading_target_review_v1(
    connection, *, material_resolutions=None
) -> MigrationPlan:
    """Read only; exact classifications and opaque target IDs, never private text.

    A single current Sentence highlight is NOT attribution proof. Reading history
    is inheritable only when *all retained evidence* maps to one target and every
    transition has a consistent completed session with explicit target signals.
    Zero-signal aggregate success is not proof that a target was reviewed.
    """
    names = set(sa.inspect(connection).get_table_names())
    data = {
        name: [
            dict(row)
            for row in connection.execute(
                sa.text(f'SELECT * FROM "{name}" ORDER BY id')
            ).mappings()
        ]
        for name in LEGACY_TABLES
    }
    schedules = {row["id"]: row for row in data["review_schedules"]}
    transitions = defaultdict(list)
    for row in data["review_transitions"]:
        transitions[row["schedule_id"]].append(row)
    sessions = defaultdict(list)
    for row in data["reading_review_sessions"]:
        sessions[row["review_item_id"]].append(row)
    signals = defaultdict(list)
    for row in data["reading_review_session_signals"]:
        signals[row["session_id"]].append(row)
    units = defaultdict(list)
    source_rows = [
        dict(row)
        for row in connection.execute(
            sa.text(
                "SELECT u.source_id, u.source_type, u.progress_unit, u.progress_total, u.status, "
                "u.source_item_id, u.indexed_generation, i.active_epub_artifact_key, i.checksum "
                "FROM source_item_units u JOIN source_items i ON i.id = u.source_item_id ORDER BY u.id"
            )
        ).mappings()
    ]
    # Extract aliases once per book, never decode/repeat the entire detail payload
    # per Unit (it can contain large publication/parse manifests).
    source_table = sa.table(
        "source_items", sa.column("id", sa.Integer), sa.column("detail_json", sa.JSON)
    )
    alias_rows = [
        dict(row)
        for row in connection.execute(
            sa.select(
                source_table.c.id,
                source_table.c.detail_json["epub_unit_aliases"].label("aliases"),
            ).order_by(source_table.c.id)
        ).mappings()
    ]
    aliases = [
        _decode(row["aliases"], {}) for row in alias_rows if row["aliases"] is not None
    ]
    aliases = [payload for payload in aliases if isinstance(payload, dict) and payload]
    for row in source_rows:
        units[row["source_id"]].append(row)
    known = {
        (str(row["user_id"]), row["item_type"], row["canonical_text"])
        for row in data["user_mastered_lexical_items"]
    }
    counts = Counter()
    blockers = []
    targets = {}
    by_item = defaultdict(set)
    evidence_targets = {}
    item_origins = defaultdict(list)

    def block(reason, identity):
        # A malformed numeric/alias payload must not smuggle a raw value from a
        # library ValueError into the operator report.
        if not re.fullmatch(r"[a-z][a-z_]{2,100}", reason):
            reason = "invalid_legacy_value"
        blockers.append({"reason": reason, "id": _uuid(["blocked", identity])})
        counts[reason] += 1

    def position(source, index):
        if type(index) is not int or index < 0:
            raise ValueError("invalid_sentence_index")
        # The only runtime import is the existing pure exact-alias resolver, not
        # its in-place legacy Review plan (which rejects converging evidence).
        from app.services.content.reading.epub_unit_migration import (
            resolve_epub_unit_alias,
        )

        matching = [
            p
            for p in aliases
            if source in p.get("aliases", {})
            or source in p.get("unmapped_source_ids", [])
        ]
        if len(matching) > 1:
            raise ValueError("ambiguous_alias_owner")
        if matching:
            resolved = resolve_epub_unit_alias(
                matching[0], source, index, strict_anchor=True, require_exact=True
            )
            if resolved is None:
                raise ValueError("unresolved_exact_alias")
            from app.services.core.source_id import parse_strict_source_id

            old_source = parse_strict_source_id(source)
            new_source = parse_strict_source_id(resolved.source_id)
            if (
                old_source is None
                or new_source is None
                or old_source.source_type != "epub"
                or new_source.source_type != "epub"
                or old_source.item_id != new_source.item_id
            ):
                raise ValueError("alias_crosses_book_identity")
            source, index, method = (
                resolved.source_id,
                resolved.anchor_index,
                "exact_alias",
            )
        else:
            method = "exact_current_unit"
        available = units.get(source, [])
        if len(available) != 1 or available[0]["source_type"] not in {
            "epub",
            "plain_text",
        }:
            raise ValueError("missing_or_ambiguous_unit")
        unit = available[0]
        if matching and resolved.total != int(unit["progress_total"] or 0):
            raise ValueError("alias_total_disagrees_with_unit")
        if unit["progress_unit"] != "sentence" or not 0 <= index < int(
            unit["progress_total"] or 0
        ):
            raise ValueError("sentence_outside_unit")
        return source, index, method, unit

    def reading_position(item, row, key_column):
        kind, lexical = _lexical(row["normalized_query"])
        if kind != row["query_type"]:
            raise ValueError("lexical_kind_mismatch")
        payload = _decode(str(row[key_column]).partition(":")[2], None)
        if (
            not isinstance(payload, list)
            or len(payload) != 4
            or not isinstance(payload[0], str)
        ):
            raise ValueError("invalid_historical_key")
        source = payload[0]
        if row[key_column] != _key(source, row["sentence_index"], kind, lexical):
            raise ValueError("historical_key_components_disagree")
        resolved = position(source, row["sentence_index"])
        current = position(item["unit_source_id"], row["sentence_index"])
        if (
            resolved[:2] != current[:2]
            or resolved[3]["source_item_id"] != current[3]["source_item_id"]
        ):
            raise ValueError("historical_key_destination_disagrees")
        if source != item["unit_source_id"]:
            # Drift is allowed only for a strictly older identity in the same book.
            from app.services.core.source_id import parse_strict_source_id

            old, new = (
                parse_strict_source_id(source),
                parse_strict_source_id(item["unit_source_id"]),
            )
            if (
                old is None
                or new is None
                or old.source_type != "epub"
                or new.source_type != "epub"
                or old.item_id != new.item_id
                or (old.unit_model_version or 1) >= (new.unit_model_version or 1)
            ):
                raise ValueError("historical_key_source_not_older_same_book")
            counts[f"{key_column}_source_drift"] += 1
        return kind, lexical, source, resolved

    def add(
        item,
        origin_kind,
        origin_key,
        index,
        sentence,
        kind,
        lexical,
        *,
        evidence=None,
        resolved=None,
        original_source=None,
    ):
        original_source = original_source or item.get(
            "source_id", item.get("unit_source_id")
        )
        source, target_index, method, unit = resolved or position(
            original_source, index
        )
        if item.get("source_type", unit["source_type"]) != unit["source_type"]:
            raise ValueError("source_type_disagrees_with_unit")
        if not isinstance(sentence, str) or not sentence.strip():
            raise ValueError("missing_sentence_snapshot")
        identity = (str(item["user_id"]), source, target_index, kind, lexical)
        target_id = _uuid([VERSION, *identity])
        if (
            target_id in targets
            and targets[target_id].values["sentence_text"] != sentence
        ):
            raise ValueError("same_target_snapshot_disagreement")
        schedule = schedules.get(item["schedule_id"])
        if schedule is None:
            raise ValueError("missing_legacy_schedule")
        stamp = item["enrolled_at"]
        if target_id not in targets:
            targets[target_id] = TargetPlan(
                values=dict(
                    id=target_id,
                    user_id=identity[0],
                    source_id=source,
                    source_type=unit["source_type"],
                    sentence_index=target_index,
                    sentence_text=sentence,
                    kind=kind,
                    lexical_key=lexical,
                    enrolled_at=_instant(stamp),
                ),
                revision=str(
                    (
                        unit["active_epub_artifact_key"]
                        if unit["source_type"] == "epub"
                        else unit["checksum"]
                    )
                    or ""
                ),
            )
        target = targets[target_id]
        target.values["enrolled_at"] = min(
            target.values["enrolled_at"], _instant(stamp)
        )
        origin = dict(
            user_id=identity[0],
            target_id=target_id,
            origin_key=origin_key,
            origin_kind=origin_kind,
            legacy_item_id=item["id"],
            legacy_evidence_id=evidence["id"] if evidence is not None else None,
            legacy_schedule_id=schedule["id"],
            migration_version=VERSION,
            schedule_snapshot=json.loads(_dump(schedule)),
            resolution={
                "method": method,
                "original_source_id": original_source,
                "original_sentence_index": index,
                "source_id": source,
                "source_item_id": unit["source_item_id"],
                "sentence_index": target_index,
                "content_revision": target.revision,
                "material_validation": "operator_exact_canonical_sha256",
                "original_rows": "unchanged",
            },
        )
        target.origins.append(origin)
        item_key = (origin_kind, item["id"])
        by_item[item_key].add(target_id)
        item_origins[item_key].append(origin)
        return target_id

    for item in data["sentence_review_items"]:
        highlights = _decode(item["highlighted_items"], [])
        reasons = _decode(item["enrollment_reasons"], [])
        if not isinstance(highlights, list) or not isinstance(reasons, list):
            block("invalid_sentence_enrollment", ["sentence", item["id"]])
            continue
        counts["sentence_raw_highlights"] += len(highlights)
        candidates = []
        for offset, raw in enumerate(highlights):
            try:
                kind, lexical = _lexical(raw)
                candidates.append((str(offset), kind, lexical))
            except ValueError as exc:
                block(str(exc), ["sentence", item["id"], offset])
        # Legacy without lexical evidence remains a whole-sentence target. Known
        # lexical evidence is NOT removed to manufacture a sentence fallback.
        if {"sentence_unclear", "explicit_sentence"}.intersection(reasons) or (
            not highlights and "legacy" in reasons
        ):
            candidates.append(("sentence", "sentence", ""))
        if not candidates:
            block("sentence_without_target", ["sentence", item["id"]])
        for key, kind, lexical in candidates:
            try:
                add(
                    item,
                    "sentence",
                    f"sentence:{item['id']}:{key}",
                    item["sentence_index"],
                    item["sentence_text"],
                    kind,
                    lexical,
                )
            except ValueError as exc:
                block(str(exc), ["sentence", item["id"], key])
    reading_items = {item["id"]: item for item in data["reading_review_items"]}
    evidence_by_id = {row["id"]: row for row in data["reading_review_evidence"]}
    for row in data["reading_review_evidence"]:
        item = reading_items.get(row["review_item_id"])
        try:
            if item is None:
                raise ValueError("evidence_without_item")
            kind, lexical, source, resolved = reading_position(
                item, row, "evidence_key"
            )
            target_id = add(
                item,
                "reading",
                f"reading:{row['id']}",
                row["sentence_index"],
                row["sentence_text"],
                kind,
                lexical,
                evidence=row,
                resolved=resolved,
                original_source=source,
            )
            evidence_targets[row["id"]] = target_id
        except ValueError as exc:
            block(str(exc), ["reading", row["id"]])

    signal_targets = {}
    for item in data["reading_review_items"]:
        if not by_item[("reading", item["id"])]:
            block("reading_without_target", ["reading_item", item["id"]])
        for session in sessions[item["id"]]:
            counts[f"{session['status']}_sessions"] += 1
            counts[f"{session['status']}_signals_preserved"] += len(
                signals[session["id"]]
            )
            for signal in signals[session["id"]]:
                try:
                    _, _, original_source, resolved = reading_position(
                        item, signal, "signal_key"
                    )
                    counts[f"{session['status']}_signal_source_drift"] += (
                        original_source != item["unit_source_id"]
                    )
                    evidence = evidence_by_id.get(signal["evidence_id"])
                    target_id = evidence_targets.get(signal["evidence_id"])
                    if (
                        evidence is None
                        or evidence["review_item_id"] != item["id"]
                        or target_id is None
                    ):
                        raise ValueError("signal_owner_mismatch")
                    target = targets[target_id]
                    if (
                        resolved[0],
                        resolved[1],
                        signal["query_type"],
                        _lexical(signal["normalized_query"])[1],
                        signal["sentence_text"],
                    ) != (
                        target.values["source_id"],
                        target.values["sentence_index"],
                        target.values["kind"],
                        target.values["lexical_key"],
                        target.values["sentence_text"],
                    ):
                        raise ValueError("signal_snapshot_mismatch")
                    signal_targets[signal["id"]] = target_id
                    if session["status"] == "unfinished":
                        target.historical_signals.append(
                            {
                                "session_id": session["id"],
                                "signal_id": signal["id"],
                                "observed_at": signal["observed_at"],
                                "started_at": session["started_at"],
                            }
                        )
                except ValueError as exc:
                    block(str(exc), ["signal", signal["id"]])
            if session["status"] == "unfinished":
                progress = _decode(session["progress_state"], None)
                counts["unfinished_sessions_retained_historical_only"] += 1
                if progress is not None:
                    counts["unfinished_progress_retained_historical_only"] += 1
                    try:
                        if (
                            not isinstance(progress, dict)
                            or type(progress.get("sentence_index")) is not int
                        ):
                            raise ValueError("unfinished_progress_not_target_addressed")
                        source, index, _, _ = position(
                            item["unit_source_id"], progress["sentence_index"]
                        )
                        original_sources = {
                            origin["resolution"]["original_source_id"]
                            for origin in item_origins[("reading", item["id"])]
                        }
                        if any(
                            position(old_source, progress["sentence_index"])[:2]
                            != (source, index)
                            for old_source in original_sources
                        ):
                            raise ValueError("unfinished_progress_source_disagreement")
                        candidates = [
                            targets[target_id]
                            for target_id in by_item[("reading", item["id"])]
                            if (
                                targets[target_id].values["source_id"],
                                targets[target_id].values["sentence_index"],
                            )
                            == (source, index)
                        ]
                        if len(candidates) == 1:
                            candidates[0].historical_progress.append(
                                {
                                    "session_id": session["id"],
                                    "started_at": session["started_at"],
                                    "source_id": source,
                                    "sentence_index": index,
                                }
                            )
                            counts[
                                "unfinished_progress_exact_historical_reference"
                            ] += 1
                        else:
                            counts["unfinished_progress_ambiguous_retained_only"] += 1
                    except ValueError:
                        # Navigation is retained verbatim; never guess a focus or
                        # create a success merely because the reader was open.
                        counts["unfinished_progress_unresolved_retained_only"] += 1
                if not signals[session["id"]]:
                    counts["unfinished_without_legacy_signals"] += 1

    def classification(kind, item):
        schedule = schedules[item["schedule_id"]]
        history = transitions[schedule["id"]]
        completed = (
            [s for s in sessions[item["id"]] if s["status"] == "completed"]
            if kind == "reading"
            else []
        )
        initial = (
            not history
            and not completed
            and schedule["last_review_at"] is None
            and schedule["fsrs_state"] == "learning"
            and schedule["fsrs_step"] == 0
            and schedule["fsrs_stability"] is None
            and schedule["fsrs_difficulty"] is None
        )
        if initial:
            return "genuinely_unreviewed_initial_state"
        if kind == "reading" and len(by_item[(kind, item["id"])]) == 1 and history:
            # All original evidence, not merely today's non-Known projection.
            target_id = next(iter(by_item[(kind, item["id"])]))
            one_to_one = len(completed) == len(history) and {
                s["transition_id"] for s in completed
            } == {t["id"] for t in history}
            for transition in history:
                matching = [
                    s for s in completed if s["transition_id"] == transition["id"]
                ]
                if len(matching) != 1:
                    one_to_one = False
                    continue
                session = matching[0]
                actual = signals[session["id"]]
                response = _decode(session["completed_response"], {})
                if not isinstance(response, dict):
                    one_to_one = False
                    continue
                expected_rating = "Hard" if len(actual) <= 2 else "Again"
                one_to_one = (
                    one_to_one
                    and bool(actual)
                    and all(signal_targets.get(s["id"]) == target_id for s in actual)
                    and session["signal_count"] == len(actual)
                    and session["rating"] == expected_rating == transition["rating"]
                    and response.get("transition_id") == transition["id"]
                    and response.get("signal_count") == len(actual)
                    and response.get("rating") == expected_rating
                    and response.get("item_id") == item["id"]
                    and response.get("session_id") == session["id"]
                    and session["rating_mapper_version"]
                    == transition["rating_mapper_version"]
                    == "reading-rating-v1"
                    and transition["corrected_at"] is None
                )
                try:
                    one_to_one = (
                        one_to_one
                        and _instant(session["completed_at"])
                        == _instant(transition["answered_at"])
                        == _instant(response.get("answered_at"))
                        and all(
                            _instant(s["observed_at"])
                            <= _instant(session["completed_at"])
                            for s in actual
                        )
                    )
                except (ValueError, TypeError):
                    one_to_one = False
            latest = max(
                history, key=lambda row: (_instant(row["answered_at"]), row["id"])
            )
            try:
                # Reactivation can legitimately defer due_at without changing
                # attribution or FSRS memory. Preserve that original deferral.
                one_to_one = (
                    one_to_one
                    and schedule["last_review_at"] is not None
                    and _instant(schedule["last_review_at"])
                    == _instant(latest["answered_at"])
                )
            except (ValueError, TypeError):
                one_to_one = False
            if one_to_one:
                return "reading_single_target_history_proven"
        return f"{kind}_trained_history_unattributed"

    schedule_users = defaultdict(set)
    for kind, rows in (
        ("sentence", data["sentence_review_items"]),
        ("reading", data["reading_review_items"]),
    ):
        for item in rows:
            schedule_users[item["schedule_id"]].add((kind, item["id"]))
            if item["schedule_id"] not in schedules:
                continue
            disposition = classification(kind, item)
            counts[disposition] += 1
            for origin in item_origins[(kind, item["id"])]:
                origin["history_disposition"] = disposition
                origin["resolution"]["legacy_transition_ids"] = [
                    row["id"] for row in transitions[item["schedule_id"]]
                ]
    for schedule_id, owners in schedule_users.items():
        if len(owners) > 1:
            block("shared_legacy_schedule", ["schedule", schedule_id])
    if "podcast_review_items" in names:
        podcast_schedules = set(
            connection.scalars(sa.text("SELECT schedule_id FROM podcast_review_items"))
        )
        for schedule_id in podcast_schedules.intersection(schedule_users):
            block("schedule_shared_with_podcast", ["schedule", schedule_id])

    counts["reading_context_targets"] = len(set(evidence_targets.values()))
    counts["reading_extra_same_target_evidence_rows"] = (
        len(evidence_targets) - counts["reading_context_targets"]
    )
    counts["reading_context_targets_not_known"] = sum(
        (
            targets[target_id].values["user_id"],
            targets[target_id].values["kind"],
            targets[target_id].values["lexical_key"],
        )
        not in known
        for target_id in set(evidence_targets.values())
    )
    for target in targets.values():
        origins = target.origins
        states = {
            origin["legacy_schedule_id"]: origin["schedule_snapshot"]
            for origin in origins
        }
        distinct_states = {
            _dump(
                {
                    key: state[key]
                    for key in (
                        "status",
                        "due_at",
                        "last_review_at",
                        "fsrs_state",
                        "fsrs_step",
                        "fsrs_stability",
                        "fsrs_difficulty",
                    )
                }
            )
            for state in states.values()
        }
        trained_unattributed = any(
            "unattributed" in origin["history_disposition"] for origin in origins
        )
        independent_histories = len(states) > 1 and any(
            transitions[schedule_id] for schedule_id in states
        )
        if independent_histories:
            counts["targets_with_independent_histories_no_merge"] += 1
        known_target = (
            target.values["user_id"],
            target.values["kind"],
            target.values["lexical_key"],
        ) in known
        paused = known_target or any(
            state["status"] == "paused" for state in states.values()
        )
        if (
            len(distinct_states) == 1
            and not trained_unattributed
            and not independent_histories
        ):
            chosen = next(iter(states.values()))
            target.schedule = {
                key: chosen[key]
                for key in (
                    "due_at",
                    "last_review_at",
                    "fsrs_state",
                    "fsrs_step",
                    "fsrs_stability",
                    "fsrs_difficulty",
                    "created_at",
                    "updated_at",
                )
            }
            policy = "inherit_proven_state_without_copying_transitions"
        else:
            # Due is a retained deferral, not a manufactured target-level answer.
            # Latest wins disagreements; never pull a paused/future target forward.
            chosen_due = max(_instant(state["due_at"]) for state in states.values())
            target.schedule = dict(
                due_at=chosen_due,
                last_review_at=None,
                fsrs_state="learning",
                fsrs_step=0,
                fsrs_stability=None,
                fsrs_difficulty=None,
                created_at=target.values["enrolled_at"],
                updated_at=max(
                    _instant(state["updated_at"]) for state in states.values()
                ),
            )
            policy = (
                UNATTRIBUTED_POLICY
                if trained_unattributed or independent_histories
                else "unreviewed_initial_states_latest_due_pause_wins"
            )
            counts[
                "targets_proposed_unattributed_initialization"
                if trained_unattributed or independent_histories
                else "unreviewed_initial_state_disagreements"
            ] += 1
        if len(distinct_states) > 1:
            counts["targets_with_schedule_disagreement"] += 1
        target.schedule["status"] = "paused" if paused else "active"
        counts["known_targets_paused"] += int(known_target)
        counts["paused_targets"] += int(paused)
        counts["target_origins"] += len(origins)
        counts["duplicate_origins_same_target"] += len(origins) - 1
        counts["pending_signals_retained_historical_only"] += len(
            target.historical_signals
        )
        counts["targets_with_retained_pending_history"] += bool(
            target.historical_signals or target.historical_progress
        )
        for origin in origins:
            origin["resolution"]["target_schedule_policy"] = policy
            origin["resolution"]["known_override"] = known_target
            origin["resolution"]["schedule_disagreement"] = len(distinct_states) > 1
            if target.historical_progress:
                origin["resolution"]["unfinished_progress"] = json.loads(
                    _dump(target.historical_progress)
                )
            if target.historical_signals:
                origin["resolution"]["unfinished_signal_ids"] = sorted(
                    p["signal_id"] for p in target.historical_signals
                )
            if target.historical_signals or target.historical_progress:
                origin["resolution"]["unfinished_history_policy"] = (
                    PENDING_HISTORY_POLICY
                )
                origin["resolution"]["unfinished_session_ids"] = sorted(
                    {
                        p["session_id"]
                        for p in [
                            *target.historical_signals,
                            *target.historical_progress,
                        ]
                    }
                )
    erased = set()
    if "users" in names:
        erased = {
            str(value)
            for value in connection.scalars(
                sa.text("SELECT id FROM users WHERE deleted_at IS NOT NULL")
            )
        }
    for target in targets.values():
        if target.values["user_id"] in erased:
            block("legacy_rows_for_erased_account", target.values["id"])
    counts["targets"] = len(targets)
    counts["material_snapshots_require_exact_canonical_validation"] = len(targets)
    counts["target_attempts_created"] = 0
    counts["target_help_events_created"] = 0
    report = {
        "version": VERSION,
        "counts": dict(sorted(counts.items())),
        "legacy_row_counts": {
            **{name: len(rows) for name, rows in data.items()},
            **(
                {
                    "local_command_receipts": connection.scalar(
                        sa.text("SELECT count(*) FROM local_command_receipts")
                    )
                }
                if "local_command_receipts" in names
                else {}
            ),
        },
        "blockers": sorted(blockers, key=lambda row: (row["reason"], row["id"])),
        "proposed_unattributed_policy": UNATTRIBUTED_POLICY,
        "unfinished_policy": PENDING_HISTORY_POLICY,
        "requires_operator_approval": bool(targets or blockers),
        "targets": [
            {
                "id": target.values["id"],
                "origin_count": len(target.origins),
                "history_dispositions": sorted(
                    {o["history_disposition"] for o in target.origins}
                ),
                "schedule_policy": target.origins[0]["resolution"][
                    "target_schedule_policy"
                ],
                "status": target.schedule["status"],
                "retained_pending_signal_references": len(target.historical_signals),
                "retained_pending_progress_references": len(target.historical_progress),
            }
            for target in sorted(targets.values(), key=lambda t: t.values["id"])
        ],
    }
    # The report includes the historical-only pending policy: approval of an older
    # inferred-attempt proposal cannot match this fingerprint. Keep target UUIDs
    # independent of that policy. Publish only a digest of private input state.
    report["fingerprint"] = _hash(
        _dump([VERSION, data, source_rows, alias_rows, report])
    )
    # Keep the original base hash domain frozen: source_rows already binds the
    # SourceItem lineage. New presentation/counts and dispositions go AFTER it.
    base_fingerprint = report["fingerprint"]
    report["base_fingerprint"] = base_fingerprint
    for target in targets.values():
        target.values["material_status"] = "canonical"
        for origin in target.origins:
            origin["resolution"]["original_snapshot_sha256"] = _hash(
                target.values["sentence_text"]
            )
    if material_resolutions is not None:
        try:
            policy_sha256 = _apply_material_resolutions(
                targets, units, material_resolutions, base_fingerprint
            )
        except ValueError as exc:
            block(str(exc), ["material_policy"])
            report["counts"] = dict(sorted(counts.items()))
            report["blockers"] = sorted(
                blockers, key=lambda row: (row["reason"], row["id"])
            )
            raise ReadingTargetMigrationBlocked(report) from None
        report["material_policy_sha256"] = policy_sha256
        report["fingerprint"] = _hash(
            _dump([VERSION, base_fingerprint, material_resolutions])
        )
    counts["unresolved_targets"] = sum(
        target.values["material_status"] == "unresolved" for target in targets.values()
    )
    counts["canonical_targets"] = len(targets) - counts["unresolved_targets"]
    counts["projected_targets"] = (
        len(material_resolutions["projections"])
        if material_resolutions is not None
        else 0
    )
    counts["exact_canonical_targets"] = (
        counts["canonical_targets"] - counts["projected_targets"]
    )
    counts["material_snapshots_require_exact_canonical_validation"] = counts[
        "canonical_targets"
    ]
    report["counts"] = dict(sorted(counts.items()))
    for row in report["targets"]:
        target = targets[row["id"]]
        row["material_status"] = target.values["material_status"]
        for origin in target.origins:
            origin["resolution"]["material_status"] = target.values["material_status"]
            if target.values["material_status"] == "canonical":
                origin["resolution"]["canonical_sentence_sha256"] = _hash(
                    target.values["sentence_text"]
                )
    return MigrationPlan(sorted(targets.values(), key=lambda t: t.values["id"]), report)


def _approval_from_file():
    filename = os.environ.get("READING_TARGET_REVIEW_V1_APPROVAL_FILE")
    if not filename:
        return None
    try:
        with Path(filename).open("rb") as handle:
            raw = handle.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            raise ValueError
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError
        return value
    except (OSError, ValueError):
        raise RuntimeError("Invalid Reading target migration approval file") from None


def upgrade_reading_target_review_v1(connection, *, approval=None) -> dict[str, Any]:
    """Caller owns transaction. Preflight/approval precede every DDL/data write."""
    names = set(sa.inspect(connection).get_table_names())
    for name in set(TARGET_TABLES) & names:
        if connection.scalar(sa.text(f'SELECT count(*) FROM "{name}"')):
            raise RuntimeError(
                "Reading target migration refuses an already populated target owner"
            )
    if connection.dialect.name == "postgresql":
        # Freeze the exact snapshot accepted by preflight, including account/source
        # barriers. Normal deployment must already have stopped all old writers.
        locked = sorted(
            set(LEGACY_TABLES)
            | {"source_items", "source_item_units", "users", "podcast_review_items"}
        )
        connection.execute(
            sa.text(
                "LOCK TABLE "
                + ", ".join(f'"{name}"' for name in locked)
                + " IN SHARE ROW EXCLUSIVE MODE"
            )
        )
    approval = approval if approval is not None else _approval_from_file()
    if approval is not None and not isinstance(approval, dict):
        raise RuntimeError("Invalid Reading target migration approval")
    # Read the policy before preflight, not after hashing the unprojected plan.
    if (
        approval is not None
        and "material_resolutions" in approval
        and approval["material_resolutions"] is None
    ):
        raise RuntimeError("Invalid Reading target material resolutions")
    plan = preflight_reading_target_review_v1(
        connection,
        material_resolutions=approval.get("material_resolutions")
        if approval is not None
        else None,
    )
    if plan.report["blockers"]:
        raise ReadingTargetMigrationBlocked(plan.report)
    if plan.targets or approval is not None:
        expected = {
            target.values["id"]: _hash(target.values["sentence_text"])
            for target in plan.targets
            if target.values["material_status"] == "canonical"
        }
        if (
            not isinstance(approval, dict)
            or not _is_sha256(approval.get("fingerprint"))
            or approval["fingerprint"] != plan.report["fingerprint"]
            or not isinstance(approval.get("material_sha256"), dict)
            or any(
                not _is_canonical_uuid(target_id) or not _is_sha256(digest)
                for target_id, digest in approval["material_sha256"].items()
            )
            or approval["material_sha256"] != expected
        ):
            raise ReadingTargetMigrationBlocked(plan.report)
    tables = target_tables()
    target_table, origin_table = tables[:2]
    # Attempt/help schema is installed for future admitted runtime work, but this
    # conversion only inserts targets, schedules and immutable origin references.
    for table in tables:
        table.create(connection, checkfirst=True)
    schedule_table = sa.Table(
        "review_schedules", sa.MetaData(), autoload_with=connection
    )

    def dates(values):
        result = dict(values)
        for key in (
            "due_at",
            "last_review_at",
            "created_at",
            "updated_at",
            "enrolled_at",
        ):
            if key in result and result[key] is not None:
                result[key] = _instant(result[key])
                if connection.dialect.name == "sqlite":
                    result[key] = result[key].replace(tzinfo=None)
        return result

    for target in plan.targets:
        schedule_id = connection.execute(
            sa.insert(schedule_table)
            .values(**dates(target.schedule))
            .returning(schedule_table.c.id)
        ).scalar_one()
        connection.execute(
            sa.insert(target_table).values(
                **dates(
                    {
                        **target.values,
                        "schedule_id": schedule_id,
                        "created_at": target.values["enrolled_at"],
                    }
                )
            )
        )
        for origin in target.origins:
            connection.execute(sa.insert(origin_table).values(**origin))
    install_account_write_fences(connection)
    return plan.report


def downgrade_reading_target_review_v1(connection) -> None:
    # Re-enabling old aggregate writers after target activity is never a rollback.
    # Even origins without attempts represent an accepted identity/data conversion.
    for name in TARGET_TABLES:
        if connection.scalar(sa.text(f'SELECT count(*) FROM "{name}"')):
            raise RuntimeError(
                "Reading target history requires coordinated backup recovery; downgrade refused"
            )
    for table in reversed(target_tables()):
        table.drop(connection)
