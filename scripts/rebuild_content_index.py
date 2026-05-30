import argparse
import asyncio
import json
from typing import Sequence

from app.services.content.index.content_index_service import (
    content_index_coordinator,
    expand_content_index_scope,
)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Rebuild the persistent content index for local content scopes."
    )
    parser.add_argument(
        "--scope",
        choices=("reading", "visual-reading", "audiobook", "all"),
        default="all",
        help="Content index scope to rebuild.",
    )
    parser.add_argument(
        "--wait",
        action="store_true",
        help="Run synchronously and wait for completion. The rebuild script does this by default.",
    )
    return parser.parse_args(argv)


async def run(args: argparse.Namespace) -> int:
    scopes = expand_content_index_scope(args.scope)
    results: dict[str, dict] = {}
    failures: dict[str, str] = {}

    for scope in scopes:
        try:
            results[scope] = await content_index_coordinator.run_now(
                scope,
                reason="manual-script",
            )
        except Exception as exc:
            failures[scope] = str(exc)

    payload = {
        "schema_version": "1.0",
        "scope": args.scope,
        "scopes": scopes,
        "wait": True,
        "results": results,
        "failures": failures,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))
    return 1 if failures else 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
