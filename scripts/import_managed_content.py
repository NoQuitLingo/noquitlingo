"""Fresh owner-selected bulk intake. Dry-run first; never a legacy-ID migration.

Supply a version-1 JSON manifest and an explicit read-only acquisition root.
Stop the App before apply. Review its fingerprint, then repeat with --apply,
--expected-fingerprint and --acknowledge-offline. Existing ordinary upload
limits/validators apply. No input is deleted, no directory is implicitly scanned,
and a failure stops the batch without retrying terminal uploads.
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
        self.exit(2, "content_import.invalid_arguments\n")


def parse_args(argv=None):
    parser = _Parser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--source-root", required=True, type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--dry-run", action="store_true")
    modes.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-fingerprint")
    parser.add_argument("--acknowledge-offline", action="store_true")
    args = parser.parse_args(argv)
    if args.apply:
        if not args.acknowledge_offline or not re.fullmatch(
            r"[0-9a-f]{64}", args.expected_fingerprint or ""
        ):
            parser.error("apply requires approvals")
    elif args.expected_fingerprint or args.acknowledge_offline:
        parser.error("approvals require apply")
    if args.manifest.suffix.lower() != ".json":
        parser.error("JSON manifest required")
    return args


async def run(args):
    from app.services.policy.loader import open_policies

    if not args.apply:
        return await _run(args, None)
    async with open_policies() as policies:
        return await _run(args, policies)


async def _run(args, policies):
    from app.config import settings
    from app.core.db import engine, get_async_session_factory
    from app.services.content.core.resource_paths import ContentResourcePaths
    from app.services.content.upload.bulk_import import BulkImport, BulkManifest
    from app.services.content.upload.module import ContentUploadModule
    from app.services.content.upload.store import FilesystemContentUploadStore
    from app.services.core.configured_managed_files import create_managed_files
    from app.services.core.storage_work import drain_task

    # Read only this explicitly selected bounded operator document. It contains
    # no credentials and is not a public API. The normal settings loader remains
    # the only configuration path; nothing dumps environment/connection values.
    def load_manifest():
        with args.manifest.open("rb") as source:
            encoded = source.read(8 * 1024**2 + 1)
        if len(encoded) > 8 * 1024**2:
            raise ValueError("manifest too large")
        return BulkManifest.model_validate_json(encoded)

    manifest = await asyncio.to_thread(load_manifest)
    files = module = None
    engine.echo = False
    try:
        sessions = get_async_session_factory()
        files = await create_managed_files(settings, sessions)
        store = await files.work.run(
            FilesystemContentUploadStore,
            ContentResourcePaths.from_root(settings.content_root),
        )
        module = ContentUploadModule(
            session_factory=sessions,
            store=store,
            config=settings,
            managed_files=files,
            schedule_background=False,
            policies=policies,
        )
        result = await BulkImport(module, files, sessions).run(
            args.source_root,
            manifest,
            expected_fingerprint=args.expected_fingerprint if args.apply else None,
        )
        print(json.dumps(result, sort_keys=True))
        return 0 if not args.apply or result["complete"] else 1
    finally:

        async def close():
            try:
                if module is not None:
                    await module.shutdown()
            finally:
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
        code = "content_import.interrupted"
    except Exception:
        # Unknown parser/native/provider/SQL messages may include private input.
        code = "content_import.operation_failed"
    print(json.dumps({"code": code}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
