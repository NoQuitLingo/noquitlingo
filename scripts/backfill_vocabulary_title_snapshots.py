"""Backfill title snapshots for compatible historical vocabulary rows.

The Alembic migration fills active indexed unit ids. This script handles
metadata-backed sources such as podcasts; it never parses legacy EPUB files.
Incompatible EPUB rows must be removed with
``remove_incompatible_epub_learning_data.py`` first.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Optional

from sqlalchemy import and_, or_, select

# Support the documented ``uv run python scripts/...`` invocation.
sys.path.insert(0, str(Path(__file__).parent.parent))

from app.core.db import AsyncSessionLocal, engine
from app.models.orm import VocabLearningLog
from app.services.content.subscription import source_title_service
from app.services.learning.vocabulary_title_backfill_service import (
    resolve_title_info_for_backfill,
)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Backfill vocabulary source/chapter title snapshots",
    )
    parser.add_argument("--yes", action="store_true", help="Persist updates")
    parser.add_argument("--batch-size", type=int, default=200)
    parser.add_argument("--limit", type=int, default=0)
    return parser


async def _run(args: argparse.Namespace) -> dict[str, int | bool]:
    batch_size = max(1, int(args.batch_size))
    remaining = max(0, int(args.limit))
    cursor = 0
    cache: dict[
        tuple[str, str, Optional[str]], source_title_service.SourceTitleInfo
    ] = {}
    stats: dict[str, int | bool] = {
        "apply": bool(args.yes),
        "rows_scanned": 0,
        "rows_resolved": 0,
        "rows_updated": 0,
        "unique_sources": 0,
    }

    async with AsyncSessionLocal() as db:
        while True:
            page_size = batch_size if remaining <= 0 else min(batch_size, remaining)
            stmt = (
                select(VocabLearningLog)
                .where(VocabLearningLog.id > cursor)
                .where(VocabLearningLog.source_id.isnot(None))
                .where(
                    or_(
                        VocabLearningLog.source_title_snapshot.is_(None),
                        and_(
                            VocabLearningLog.source_type.in_(("epub", "podcast")),
                            VocabLearningLog.chapter_title_snapshot.is_(None),
                        ),
                    )
                )
                .order_by(VocabLearningLog.id.asc())
                .limit(page_size)
            )
            rows = (await db.execute(stmt)).scalars().all()
            if not rows:
                break

            cursor = rows[-1].id
            stats["rows_scanned"] = int(stats["rows_scanned"]) + len(rows)
            indexed_map_by_user: dict[
                str, dict[tuple[str, str], source_title_service.SourceTitleInfo]
            ] = {}
            for user_id in {row.user_id for row in rows}:
                source_keys = {
                    (row.source_type, row.source_id)
                    for row in rows
                    if row.user_id == user_id and row.source_type and row.source_id
                }
                indexed_map_by_user[
                    user_id
                ] = await source_title_service.build_source_title_info_map(
                    db,
                    user_id=user_id,
                    source_keys=source_keys,
                )

            for row in rows:
                cache_key = (row.user_id, row.source_type, row.source_id)
                info = cache.get(cache_key)
                if info is None:
                    info = await resolve_title_info_for_backfill(
                        db,
                        user_id=row.user_id,
                        source_type=row.source_type,
                        source_id=row.source_id,
                        indexed_info=indexed_map_by_user.get(row.user_id, {}).get(
                            (row.source_type, row.source_id)
                        ),
                    )
                    cache[cache_key] = info

                changed = False
                if not row.source_title_snapshot and info.source_title:
                    row.source_title_snapshot = info.source_title
                    changed = True
                if not row.chapter_title_snapshot and info.chapter_title:
                    row.chapter_title_snapshot = info.chapter_title
                    changed = True
                if info.display_title:
                    stats["rows_resolved"] = int(stats["rows_resolved"]) + 1
                if changed:
                    stats["rows_updated"] = int(stats["rows_updated"]) + 1

            if args.yes:
                await db.commit()
            else:
                await db.rollback()

            if remaining > 0:
                remaining -= len(rows)
                if remaining <= 0:
                    break

    stats["unique_sources"] = len(cache)
    return stats


async def _main() -> None:
    args = _parser().parse_args()
    try:
        stats = await _run(args)
        print(json.dumps(stats, ensure_ascii=False, sort_keys=True))
        if not args.yes:
            print("Dry run only. Re-run with --yes to persist updates.")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
