# ruff: noqa: E402
from __future__ import annotations

import argparse
import asyncio
from dataclasses import asdict
import json
from pathlib import Path
import re
import sys
from typing import Any, Sequence

from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.config import settings
from app.core.db import AsyncSessionLocal
from app.models.orm import SourceItemUnit
from app.services.content.reading.epub_review_backfill import (
    backfill_epub_review_references,
    build_epub_review_alias_chain,
    load_epub_index_snapshot,
    validate_epub_review_backfill,
)
from app.services.core.source_id import parse_source_id


_DATABASE_NAME_RE = re.compile(r"[A-Za-z][A-Za-z0-9_]*\Z")


def _non_negative_int(value: str) -> int:
    parsed = int(value)
    if parsed < 0:
        raise argparse.ArgumentTypeError("value must be non-negative")
    return parsed


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Backfill Sentence and Reading Review EPUB references through ordered "
            "historical index snapshots. The default mode always rolls back."
        )
    )
    parser.add_argument(
        "--legacy-database-name",
        required=True,
        help="Restored pre-reindex database in the same PostgreSQL cluster.",
    )
    parser.add_argument(
        "--snapshot",
        dest="snapshots",
        action="append",
        required=True,
        type=Path,
        help="Historical EPUB benchmark JSONL, oldest first; repeat as needed.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--dry-run",
        action="store_true",
        help="Execute the migration in a transaction and roll it back (default).",
    )
    mode.add_argument(
        "--apply",
        action="store_true",
        help="Commit only when all exact safety expectations pass.",
    )
    parser.add_argument(
        "--expected-unresolved-review-items",
        type=_non_negative_int,
        default=0,
    )
    parser.add_argument(
        "--expected-unresolved-content-review-items",
        type=_non_negative_int,
        default=0,
    )
    parser.add_argument(
        "--merge-pristine-content-review-conflicts",
        action="store_true",
        help=(
            "Merge duplicate Reading Review rows only when every row is active, "
            "stage 0, never reviewed, and has no signals or sessions."
        ),
    )
    return parser.parse_args(argv)


def validate_legacy_database_name(
    value: str,
    *,
    current_database_name: str,
) -> str:
    if not _DATABASE_NAME_RE.fullmatch(value):
        raise ValueError(
            "legacy database name may contain only letters, digits, and underscores"
        )
    if value.casefold() == current_database_name.casefold():
        raise ValueError("legacy database name must differ from the current database")
    return value


def _snapshot_item_ids(units: Sequence[dict[str, Any]]) -> set[str]:
    item_ids = {
        parsed.item_id
        for unit in units
        if (parsed := parse_source_id(str(unit.get("source_id") or ""))) is not None
        and parsed.source_type == "epub"
    }
    if not item_ids:
        raise ValueError("snapshot contains no EPUB item IDs")
    return item_ids


def _unit_matches_items(unit: SourceItemUnit, item_ids: set[str]) -> bool:
    parsed = parse_source_id(unit.source_id)
    return (
        parsed is not None
        and parsed.source_type == "epub"
        and parsed.item_id in item_ids
    )


async def run(args: argparse.Namespace) -> int:
    current_url = make_url(settings.DATABASE_URL)
    current_database_name = str(current_url.database or "")
    if not current_database_name:
        raise ValueError("current DATABASE_URL has no database name")
    legacy_database_name = validate_legacy_database_name(
        args.legacy_database_name,
        current_database_name=current_database_name,
    )

    snapshots = [load_epub_index_snapshot(path) for path in args.snapshots]
    item_ids = _snapshot_item_ids(snapshots[0])
    for index, snapshot in enumerate(snapshots[1:], start=1):
        snapshot_ids = _snapshot_item_ids(snapshot)
        if snapshot_ids != item_ids:
            raise ValueError(
                f"snapshot {index} does not contain the same EPUB item set"
            )

    legacy_engine = create_async_engine(
        current_url.set(database=legacy_database_name),
        pool_pre_ping=True,
    )
    LegacySession = async_sessionmaker(legacy_engine, expire_on_commit=False)
    try:
        async with AsyncSessionLocal() as current_db, LegacySession() as legacy_db:
            legacy_units = [
                unit
                for unit in (
                    await legacy_db.scalars(
                        select(SourceItemUnit).where(
                            SourceItemUnit.source_type == "epub"
                        )
                    )
                ).all()
                if _unit_matches_items(unit, item_ids)
            ]
            current_units = [
                unit
                for unit in (
                    await current_db.scalars(
                        select(SourceItemUnit).where(
                            SourceItemUnit.source_type == "epub",
                            SourceItemUnit.status == "active",
                            SourceItemUnit.progress_unit == "sentence",
                            SourceItemUnit.progress_total > 0,
                        )
                    )
                ).all()
                if _unit_matches_items(unit, item_ids)
            ]
            alias_payloads = build_epub_review_alias_chain(
                [legacy_units, *snapshots, current_units],
                item_ids=item_ids,
            )
            current_source_ids = {unit.source_id for unit in current_units}
            summary = await backfill_epub_review_references(
                current_db,
                alias_payloads=alias_payloads,
                current_source_ids=current_source_ids,
                merge_pristine_content_review_conflicts=(
                    args.merge_pristine_content_review_conflicts
                ),
            )

            validation_error: str | None = None
            try:
                validate_epub_review_backfill(
                    summary,
                    expected_unresolved_review_items=(
                        args.expected_unresolved_review_items
                    ),
                    expected_unresolved_content_review_items=(
                        args.expected_unresolved_content_review_items
                    ),
                )
            except ValueError as exc:
                validation_error = str(exc)

            safe_to_apply = validation_error is None
            committed = bool(args.apply and safe_to_apply)
            if committed:
                await current_db.commit()
            else:
                await current_db.rollback()

            payload = {
                "schema_version": "1.0",
                "mode": "apply" if args.apply else "dry-run",
                "committed": committed,
                "safe_to_apply": safe_to_apply,
                "item_count": len(item_ids),
                "snapshot_count": len(snapshots),
                "merge_pristine_content_review_conflicts": (
                    args.merge_pristine_content_review_conflicts
                ),
                "summary": asdict(summary),
                "validation_error": validation_error,
            }
            print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))
            return 0 if safe_to_apply else 2
    finally:
        await legacy_engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
