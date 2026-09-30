"""Explicit avatar-only relocation, dry-run by default. Never deletes originals.

First review a dry-run's counts/fingerprint. Stop all app processes and avatar
writers, then use --apply --expected-fingerprint SHA256 --acknowledge-offline.
After partial progress, review a NEW dry-run of remaining key-only accounts.
Failed PUT journals remain terminal; this command never silently retries them.
To deliberately try again, choose a new canonical lowercase UUID and pass the
same --attempt-id UUID to a NEW dry-run and its approved apply. This creates new
operations; it never resets old journals. Reusing a failed attempt cannot PUT again.
Requires the avatar/managed-file schema and a separate backup rehearsal before
production use. Does not upgrade schemas or migrate any other file domain.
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
        # argparse's default errors echo arbitrary operator-supplied values.
        self.exit(2, "avatar_migration.invalid_arguments\n")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = _Parser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Default: inventory only")
    mode.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-fingerprint")
    parser.add_argument(
        "--attempt-id",
        help="Operator-chosen canonical lowercase UUID for new operations; use the same ID for review and apply",
    )
    parser.add_argument(
        "--acknowledge-offline",
        action="store_true",
        help="Confirm all app processes/avatar writers are stopped",
    )
    parser.add_argument(
        "--legacy-root",
        type=Path,
        help="Explicitly approve a root instead of settings.home_dir/avatars",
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
            parser.error("apply requires fingerprint and offline approval")
    elif args.expected_fingerprint or args.acknowledge_offline:
        parser.error("approvals require apply")
    return args


async def run(args: argparse.Namespace) -> int:
    # Ordinary settings import is intentional. No dotenv inspection/printing and
    # no App lifespan: startup recovery must not sweep this operator's journals.
    from sqlalchemy import inspect
    from sqlalchemy.engine import make_url
    from app.config import settings
    from app.core.db import engine, get_async_session_factory
    from app.services.core.avatar_migration import (
        AvatarMigrationError,
        UserAvatarMigration,
    )
    from app.services.core.configured_managed_files import create_managed_files
    from app.services.core.storage_work import drain_task

    engine.echo = False
    files = None
    try:
        url = make_url(settings.DATABASE_URL)
        if url.get_backend_name() == "sqlite" and (
            not url.database
            or url.database == ":memory:"
            or not await asyncio.to_thread(Path(url.database).is_file)
        ):
            raise AvatarMigrationError("avatar_migration.database_not_initialized")

        def schema_ready(connection):
            schema = inspect(connection)
            tables = set(schema.get_table_names())
            return {
                "users",
                "managed_objects",
                "managed_object_publications",
                "managed_object_references",
            } <= tables and {
                "avatar_key",
                "avatar_object_id",
            } <= {column["name"] for column in schema.get_columns("users")}

        async def check_schema():
            async with engine.connect() as connection:
                if not await connection.run_sync(schema_ready):
                    raise AvatarMigrationError(
                        "avatar_migration.schema_upgrade_required"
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
            root = await asyncio.to_thread(lambda: settings.home_dir / "avatars")
        report = await UserAvatarMigration(
            files, sessions, root, page_size=args.page_size, attempt_id=args.attempt_id
        ).run(
            apply=args.apply,
            expected_fingerprint=args.expected_fingerprint,
            acknowledge_offline=args.acknowledge_offline,
        )
        result = report.to_dict()
        exit_code = (
            0 if (report.complete if args.apply else not report.counts.blocked) else 1
        )
    except AvatarMigrationError as exc:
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


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    logging.disable(logging.CRITICAL)
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        print(json.dumps({"code": "avatar_migration.interrupted"}))
    except Exception:
        # Settings validation itself can fail before application modules import.
        # Do not re-import them here or expose their possibly secret input values.
        print(json.dumps({"code": "avatar_migration.operation_failed"}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
