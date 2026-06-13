from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Sequence

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.db import AsyncSessionLocal
from app.services.content.core.resource_paths import content_paths
from app.services.content.reading.remote_download_local_library_migration import (
    migrate_remote_downloads_to_local_library,
)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Import completed remote reading downloads into the local book library."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--dry-run",
        action="store_true",
        help="Plan migration without copying files or changing subscriptions.",
    )
    mode.add_argument(
        "--apply",
        action="store_true",
        help="Copy files and optionally disable old remote reading subscriptions.",
    )
    parser.add_argument(
        "--user-id",
        help="Restrict migration to one user_id.",
    )
    parser.add_argument(
        "--disable-remote-reading-subscriptions",
        action="store_true",
        help="Disable migrated remote reading subscriptions in apply mode.",
    )
    return parser.parse_args(argv)


async def run(args: argparse.Namespace) -> int:
    dry_run = not args.apply
    async with AsyncSessionLocal() as db:
        summary = await migrate_remote_downloads_to_local_library(
            db,
            local_books_root=content_paths.local_books,
            user_id=args.user_id,
            dry_run=dry_run,
            disable_remote_reading_subscriptions=(
                args.disable_remote_reading_subscriptions
            ),
        )

    payload = {
        "schema_version": "1.0",
        "mode": "dry-run" if dry_run else "apply",
        "local_books_root": str(content_paths.local_books),
        "summary": asdict(summary),
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))
    return 1 if summary.errors else 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
