"""Explicit DB-targeted maintenance, never filesystem discovery or startup recovery."""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Sequence


REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.services.content.index.content_index_coordinator import content_index_counts  # noqa: E402
from app.services.core.storage_work import drain_task  # noqa: E402


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Rebuild the persistent content index for existing managed database items. "
            "No filesystem import, orphan pruning, or startup recovery is performed."
        )
    )
    parser.add_argument(
        "--scope",
        choices=("reading", "pdf", "visual-reading", "audiobook", "all"),
        default="all",
        help="Managed content scope to rebuild synchronously.",
    )
    parser.add_argument(
        "--item-id",
        type=int,
        help="Target one existing SourceItem database ID (a positive integer).",
    )
    parser.add_argument(
        "--retry-failed",
        action="store_true",
        help="Explicitly retry the targeted failed item; requires --item-id.",
    )
    args, unsupported = parser.parse_known_args(argv)
    if "--wait" in unsupported:
        parser.error("--wait is retired; rebuilds always run synchronously.")
    if unsupported:
        parser.error(
            "Unsupported rebuild option. Only --scope, --item-id and --retry-failed "
            "are supported; filesystem import and orphan pruning are not available."
        )
    if args.item_id is not None and args.item_id <= 0:
        parser.error("--item-id must be a positive database ID.")
    if args.retry_failed and args.item_id is None:
        parser.error("--retry-failed requires an explicit --item-id.")
    return args


async def _create_runtime():
    # Keep --help/argument validation independent of application construction.
    from app.config import settings
    from app.core.db import AsyncSessionLocal
    from app.services.content.runtime import ContentRuntime

    return await ContentRuntime.create(settings, AsyncSessionLocal)


async def run(args: argparse.Namespace) -> int:
    counts: dict[str, int] = {}
    try:
        runtime = await _create_runtime()
        try:
            counts = content_index_counts(
                await runtime.rebuilds.run(
                    scope=args.scope,
                    item_id=args.item_id,
                    retry_failed=args.retry_failed,
                )
            )
        finally:
            await drain_task(asyncio.create_task(runtime.aclose()))
        status = "completed_with_failures" if counts.get("failed") else "completed"
    except Exception:
        status = "failed"
    print(
        json.dumps(
            {
                "schema_version": "1.0",
                "scope": args.scope,
                "status": status,
                "stats": counts,
            },
            ensure_ascii=False,
            indent=2,
            sort_keys=True,
        )
    )
    return 0 if status == "completed" else 1


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
