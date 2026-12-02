"""Explicit offline Podcast review Asset byte conversion; dry-run by default.

Review --dry-run counts/fingerprint, stop every App and review-audio writer, then
use --apply --expected-fingerprint SHA256 --acknowledge-offline. The assertion is
not a distributed lock. Preserve originals and rehearse against a current backup
before production use. This command never upgrades schemas, reencodes, deletes
originals, infers ownership, prunes Assets or modifies Clip/review history.

After partial progress, review a NEW dry-run of remaining Assets. Failed journals
never retry PUT. An operator-chosen canonical lowercase --attempt-id UUID, shared
by a new dry-run and its approved apply, authorizes new operations without resetting
old journals. No attempt ID is generated automatically.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from pathlib import Path
import re
import sys
from typing import Sequence

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # Default argparse errors echo arbitrary private paths/operator values.
        self.exit(2, "podcast_review_migration.invalid_arguments\n")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = _Parser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Default: inventory only")
    mode.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-fingerprint")
    parser.add_argument(
        "--acknowledge-offline",
        action="store_true",
        help="Assert every App process and review-audio writer is stopped",
    )
    parser.add_argument(
        "--attempt-id",
        help="Operator-chosen canonical lowercase UUID; use the same ID for review and apply",
    )
    parser.add_argument(
        "--legacy-root",
        type=Path,
        help="Explicit source instead of configured ContentResourcePaths.podcast_review_assets",
    )
    parser.add_argument("--page-size", type=int, default=128)
    args = parser.parse_args(argv)
    if not 1 <= args.page_size <= 256:
        parser.error("invalid page size")
    if args.attempt_id is not None and not re.fullmatch(
        r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", args.attempt_id
    ):
        parser.error("invalid attempt ID")
    if args.apply:
        if not args.acknowledge_offline or not re.fullmatch(
            r"[0-9a-f]{64}", args.expected_fingerprint or ""
        ):
            parser.error("apply requires both approvals")
    elif args.expected_fingerprint is not None or args.acknowledge_offline:
        parser.error("approvals require apply")
    return args


async def run(args: argparse.Namespace, *, local_profile_only: bool = False) -> int:
    # Ordinary settings only; no secret-file inspection/printing or App lifespan.
    from sqlalchemy import inspect
    from sqlalchemy.engine import make_url

    from app.config import settings

    url = make_url(settings.DATABASE_URL)
    if local_profile_only:
        db_path = Path(settings.LUMORALINGO_LOCAL_DATABASE_PATH)
        content_root = Path(settings.CONTENT_ROOT)
        if (
            url.drivername != "sqlite+aiosqlite"
            or url.query
            or not url.database
            or Path(url.database) != db_path
            or not db_path.is_absolute()
            or db_path.parts[-2:] != ("local", "lumoralingo.sqlite")
            or not db_path.is_file()
            or db_path.resolve() != db_path
            or not content_root.is_absolute()
            or not content_root.is_dir()
            or content_root.resolve() != content_root
            or settings.CONTENT_STORAGE_BACKEND != "local"
            or settings.AWS_BUCKET_NAME
            or args.legacy_root is not None
        ):
            print(
                json.dumps({"code": "podcast_review_migration.local_profile_required"})
            )
            return 1

    from app.core.db import engine, get_async_session_factory
    from app.services.core.configured_managed_files import create_managed_files
    from app.services.core.storage_work import drain_task
    from app.services.learning.podcast_review_asset_migration import (
        PodcastReviewAssetMigration,
        PodcastReviewAssetMigrationError,
    )

    engine.echo = False
    files = None
    try:
        if url.get_backend_name() == "sqlite" and (
            not url.database
            or url.database == ":memory:"
            or not await asyncio.to_thread(Path(url.database).is_file)
        ):
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.database_not_initialized"
            )

        def schema_ready(connection):
            schema = inspect(connection)
            tables = set(schema.get_table_names())
            return {
                "podcast_review_clip_assets",
                "managed_objects",
                "managed_object_publications",
                "managed_object_references",
            } <= tables and {
                "id",
                "owner_user_id",
                "source_sha256",
                "sha256",
                "relative_path",
                "managed_object_id",
                "mime_type",
                "byte_size",
                "duration_seconds",
                "created_at",
            } <= {
                column["name"]
                for column in schema.get_columns("podcast_review_clip_assets")
            }

        async def check_schema():
            async with engine.connect() as connection:
                if not await connection.run_sync(schema_ready):
                    raise PodcastReviewAssetMigrationError(
                        "podcast_review_migration.schema_upgrade_required"
                    )

        checking = asyncio.create_task(check_schema())
        try:
            await asyncio.shield(checking)
        except asyncio.CancelledError:
            await drain_task(checking)
            raise
        sessions = get_async_session_factory()
        files = await create_managed_files(settings, sessions)
        root = args.legacy_root
        if root is None:

            def configured_root():
                from app.services.content.core.resource_paths import (
                    ContentResourcePaths,
                )

                return ContentResourcePaths.from_root(
                    settings.content_root
                ).podcast_review_assets

            root = await asyncio.to_thread(configured_root)
        report = await PodcastReviewAssetMigration(
            files,
            sessions,
            root,
            page_size=args.page_size,
            attempt_id=args.attempt_id,
        ).run(
            apply=args.apply,
            expected_fingerprint=args.expected_fingerprint,
            acknowledge_offline=args.acknowledge_offline,
        )
        result = report.to_dict()
        exit_code = (
            0 if (report.complete if args.apply else not report.counts.blocked) else 1
        )
    except PodcastReviewAssetMigrationError as exc:
        result, exit_code = {"code": exc.code}, 1
    finally:

        async def close():
            try:
                if files is not None:
                    await files.aclose()
            finally:
                await engine.dispose()

        closing = asyncio.create_task(close())
        try:
            await asyncio.shield(closing)
        except asyncio.CancelledError:
            await drain_task(closing)
            raise
    print(json.dumps(result, sort_keys=True))
    return exit_code


def main(
    argv: Sequence[str] | None = None, *, local_profile_only: bool = False
) -> int:
    args = parse_args(argv)
    logging.disable(logging.CRITICAL)
    try:
        return asyncio.run(run(args, local_profile_only=local_profile_only))
    except KeyboardInterrupt:
        print(json.dumps({"code": "podcast_review_migration.interrupted"}))
    except Exception:
        # Settings can fail before service imports. Never import them again here,
        # or expose validation input values, provider URLs or native messages.
        print(json.dumps({"code": "podcast_review_migration.operation_failed"}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
