"""Offline retained EPUB/PDF/Comic/Audiobook relocation. Dry-run first; retain originals.

Dry-run requires --manifest, --source-root and a NEW --journal directory. Review
its private state.json and public fingerprint. Apply/resume uses that same journal
with --apply --expected-fingerprint SHA256 --acknowledge-offline. --rollback
reverses only this run's physical cutover/grants under exact unchanged-row fences;
it does not downgrade the schema/runtime or replace a coordinated backup restore.
Inactive items retain complete prepared publications without changing their status.
Failures are terminal: explicitly roll back/review a new journal, never reset one.
EPUB/converted-EPUB retains its canonical; PDF retains exact original/page identity.
Comic requires an explicit retained page map, never inferred from current sorting.
Audiobook requires an explicit reviewed audio_map (components and indexed tracks).
It preserves supplied originals separately from the effective transcript default.
No scans, reindexing, EPUB re-parsing or fresh Audiobook validation.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "book_migration.invalid_arguments\n")


def parse_args(argv=None):
    parser = _Parser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--dry-run", action="store_true")
    modes.add_argument("--apply", action="store_true")
    modes.add_argument("--rollback", action="store_true")
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--source-root", type=Path)
    parser.add_argument("--journal", type=Path, required=True)
    parser.add_argument("--expected-fingerprint")
    parser.add_argument("--acknowledge-offline", action="store_true")
    args = parser.parse_args(argv)
    if args.apply or args.rollback:
        if (
            not args.acknowledge_offline
            or not re.fullmatch(r"[0-9a-f]{64}", args.expected_fingerprint or "")
            or args.manifest is not None
            or args.source_root is not None
        ):
            parser.error("apply/rollback requires the reviewed journal and approvals")
    elif (
        args.manifest is None
        or args.source_root is None
        or args.manifest.suffix.lower() != ".json"
        or args.expected_fingerprint
        or args.acknowledge_offline
    ):
        parser.error("dry-run requires explicit inventory")
    return args


async def run(args):
    # The normal settings loader alone handles secrets. No App lifespan/recovery
    # sweep, provider diagnostic logging, or printing paths/receipts/SQL contents.
    from sqlalchemy import inspect
    from sqlalchemy.engine import make_url
    from app.config import settings
    from app.core.db import engine, get_async_session_factory
    from app.services.content.core.book_migration import (
        BookMigration,
        BookMigrationError,
        BookMigrationManifest,
    )
    from app.services.content.core.book_migration_journal import BookMigrationJournal
    from app.services.core.configured_managed_files import create_managed_files
    from app.services.core.storage_work import drain_task

    def manifest():
        with args.manifest.open("rb") as source:
            payload = source.read(1024 * 1024 + 1)
        if len(payload) > 1024 * 1024:
            raise BookMigrationError("inventory_too_large")
        return BookMigrationManifest.model_validate_json(payload)

    def schema_ready(connection):
        schema = inspect(connection)
        return {
            "users",
            "source_items",
            "source_item_units",
            "library_entries",
            "managed_objects",
            "managed_object_publications",
            "managed_object_references",
            "content_publications",
            "content_publication_resources",
            "content_publication_units",
        } <= set(schema.get_table_names())

    files = None
    engine.echo = False
    try:
        url = make_url(settings.DATABASE_URL)
        if url.get_backend_name() == "sqlite" and (
            not url.database
            or url.database == ":memory:"
            or not await asyncio.to_thread(Path(url.database).is_file)
        ):
            raise BookMigrationError("database_not_initialized")
        async with engine.connect() as connection:
            if not await connection.run_sync(schema_ready):
                raise BookMigrationError("schema_upgrade_required")
        sessions = get_async_session_factory()
        files = await create_managed_files(settings, sessions)
        migration = BookMigration(files, sessions)
        create = not (args.apply or args.rollback)

        def acquire():
            return BookMigrationJournal(args.journal, create=create).__enter__()

        async with files.work.resource(
            acquire, close=lambda journal: journal.__exit__(None, None, None)
        ) as journal:
            if create:
                selected = await files.work.run(manifest)
                report = await migration.inventory(args.source_root, selected, journal)
            else:
                report = await migration.run(
                    journal,
                    expected_fingerprint=args.expected_fingerprint,
                    acknowledge_offline=args.acknowledge_offline,
                    rollback=args.rollback,
                )
        print(json.dumps(report, sort_keys=True))
        return 0
    finally:

        async def close():
            try:
                if files is not None:
                    await files.aclose()
            finally:
                await engine.dispose()

        await drain_task(asyncio.create_task(close()))


def main(argv=None):
    args = parse_args(argv)
    logging.disable(logging.CRITICAL)
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        code = "book_migration.interrupted"
    except Exception:
        code = "book_migration.operation_failed"
    print(json.dumps({"code": code}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
