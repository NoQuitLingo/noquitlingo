"""Convert explicitly reviewed legacy Audiobook/RSS transcript files, offline.

Default dry-run: --manifest inventory.json --source-root ROOT --journal NEW_DIR.
Review the private journal and fingerprint before --apply --expected-fingerprint
SHA256 --acknowledge-offline. Use --rollback with the same approval to detach only
unchanged links added by this run. Stop the App and other migration commands first.
No discovery, latest/default inference, ASR, audio/provider work or original-file
cleanup. Run this before retained-book cutover if selected path-only history exists.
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
        self.exit(2, "transcript_migration.invalid_arguments\n")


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
            parser.error("reviewed journal and offline approval required")
    elif (
        args.manifest is None
        or args.source_root is None
        or args.manifest.suffix.lower() != ".json"
        or args.expected_fingerprint
        or args.acknowledge_offline
    ):
        parser.error("explicit inventory required")
    return args


async def run(args):
    # Only the normal settings loader handles credentials. Do not start App
    # recovery/background jobs, scan paths, or print private inventory/SQL/URLs.
    from sqlalchemy import inspect
    from sqlalchemy.engine import make_url

    from app.config import settings
    from app.core.db import engine, get_async_session_factory
    from app.services.content.audiobook.transcript_migration import (
        TranscriptMigration,
        TranscriptMigrationError,
        TranscriptMigrationManifest,
    )
    from app.services.content.core.book_migration_journal import BookMigrationJournal
    from app.services.core.configured_managed_files import create_managed_files
    from app.services.core.storage_work import drain_task

    def manifest():
        with args.manifest.open("rb") as source:
            payload = source.read(1024**2 + 1)
        if len(payload) > 1024**2:
            raise TranscriptMigrationError("inventory_too_large")
        return TranscriptMigrationManifest.model_validate_json(payload)

    def schema_ready(connection):
        schema = inspect(connection)
        return {
            "users",
            "content_sources",
            "source_items",
            "source_item_units",
            "library_entries",
            "audiobook_feeds",
            "audiobook_subscriptions",
            "audiobook_prepared_transcripts",
            "audiobook_transcript_documents",
            "audiobook_transcript_staging_parts",
            "audiobook_transcript_selections",
        } <= set(schema.get_table_names()) and "document_id" in {
            column["name"]
            for column in schema.get_columns("audiobook_prepared_transcripts")
        }

    files = None
    engine.echo = False
    try:
        url = make_url(settings.DATABASE_URL)
        if url.get_backend_name() == "sqlite" and (
            not url.database
            or url.database == ":memory:"
            or not await asyncio.to_thread(Path(url.database).is_file)
        ):
            raise TranscriptMigrationError("database_not_initialized")
        async with engine.connect() as connection:
            if not await connection.run_sync(schema_ready):
                raise TranscriptMigrationError("schema_upgrade_required")
        sessions = get_async_session_factory()
        files = await create_managed_files(settings, sessions)
        migration = TranscriptMigration(files, sessions)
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
        code = "transcript_migration.interrupted"
    except Exception:
        code = "transcript_migration.operation_failed"
    print(json.dumps({"code": code}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
