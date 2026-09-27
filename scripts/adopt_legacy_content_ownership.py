"""Record legacy local inventory ownership; dry-run unless explicitly approved.

Does not upload/delete files, reindex content, change visibility, or upgrade the
schema. Never run against production without its separate backup/rehearsal gate.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from pathlib import Path
import sys
from typing import Sequence

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--owner-user-id", type=int, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Default: preview only")
    mode.add_argument(
        "--apply", action="store_true", help="Apply the exact approved preview"
    )
    parser.add_argument("--expected-fingerprint")
    args = parser.parse_args(argv)
    if args.owner_user_id < 1:
        parser.error("--owner-user-id must be a positive account ID")
    if args.apply and not args.expected_fingerprint:
        parser.error("--apply requires --expected-fingerprint from a reviewed dry-run")
    if args.expected_fingerprint and not args.apply:
        parser.error("--expected-fingerprint is only used with --apply")
    return args


async def run(args: argparse.Namespace) -> int:
    from sqlalchemy import inspect
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import SQLAlchemyError
    from app.config import settings
    from app.core.db import engine, get_async_session_factory
    from app.services.content.core.legacy_ownership import (
        LegacyOwnershipAdoption,
        OwnershipAdoptionError,
    )

    engine.echo = False
    try:
        url = make_url(settings.DATABASE_URL)
        if url.get_backend_name() == "sqlite":
            if (
                not url.database
                or url.database == ":memory:"
                or not Path(url.database).is_file()
            ):
                raise OwnershipAdoptionError("ownership.database_not_initialized")
        async with engine.connect() as connection:
            ready = await connection.run_sync(
                lambda conn: (
                    inspect(conn).has_table("source_items")
                    and "owner_user_id"
                    in {
                        column["name"]
                        for column in inspect(conn).get_columns("source_items")
                    }
                )
            )
        if not ready:
            raise OwnershipAdoptionError("ownership.schema_upgrade_required")
        report = await LegacyOwnershipAdoption(get_async_session_factory()).run(
            owner_user_id=args.owner_user_id,
            apply=args.apply,
            expected_fingerprint=args.expected_fingerprint,
        )
        blocked = bool(report.counts.conflicts)
        result = {
            "success": not blocked,
            "mode": "apply" if args.apply else "dry-run",
            "report": report.to_dict(),
            "notice": "Ownership preparation only; current product access is unchanged.",
        }
        if blocked:
            result["code"] = "ownership.conflict"
    except OwnershipAdoptionError as exc:
        result = {"success": False, "code": exc.code}
        if exc.report is not None:
            result["report"] = exc.report.to_dict()
    except SQLAlchemyError:
        result = {"success": False, "code": "ownership.database_failed"}
    finally:
        await engine.dispose()
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["success"] else 1


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    # SQL/driver errors can include credentials, local paths and private values.
    logging.disable(logging.CRITICAL)
    try:
        return asyncio.run(run(args))
    except Exception:
        print(json.dumps({"success": False, "code": "ownership.operation_failed"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
