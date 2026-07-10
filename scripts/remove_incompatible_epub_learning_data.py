"""Remove learning data whose EPUB unit id is absent from the active index."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

# Support ``uv run python scripts/...`` from the repository root.
sys.path.insert(0, str(Path(__file__).parent.parent))

from app.core.db import AsyncSessionLocal, engine
from app.services.learning.incompatible_learning_data_cleanup import (
    audit_incompatible_epub_data,
    remove_incompatible_epub_data,
)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Delete EPUB learning rows whose unit source_id is not present in "
            "the active source_item_units index"
        )
    )
    parser.add_argument("--yes", action="store_true", help="Persist deletions")
    parser.add_argument(
        "--expect-stale-rows",
        type=int,
        default=None,
        help="Abort unless the primary stale-row total exactly matches this value",
    )
    return parser


async def _run(args: argparse.Namespace) -> dict:
    async with AsyncSessionLocal() as db:
        before = await audit_incompatible_epub_data(db)
        if (
            args.expect_stale_rows is not None
            and before.stale_row_count != args.expect_stale_rows
        ):
            raise RuntimeError(
                "Stale-row count changed: "
                f"expected {args.expect_stale_rows}, found {before.stale_row_count}"
            )

        result = {"apply": bool(args.yes), "before": before.as_dict()}
        if not args.yes:
            await db.rollback()
            return result

        deleted = await remove_incompatible_epub_data(db)
        after = await audit_incompatible_epub_data(db)
        if after.stale_row_count or after.dependent_row_count:
            raise RuntimeError(
                "Cleanup verification failed; transaction will be rolled back: "
                f"{after.as_dict()}"
            )

        await db.commit()
        result["deleted"] = deleted.as_dict()
        result["after"] = after.as_dict()
        return result


async def _main() -> None:
    args = _parser().parse_args()
    try:
        result = await _run(args)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        if not args.yes:
            print("Dry run only. Re-run with --yes to persist deletions.")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
