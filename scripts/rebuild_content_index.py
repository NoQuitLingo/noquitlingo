import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Sequence


REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.services.content.index.content_index_service import refresh_content_index  # noqa: E402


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
    try:
        payload = await refresh_content_index(
            scope=args.scope,
            wait=True,
            reason="manual-script",
        )
        failures: dict[str, str] = {}
    except Exception as exc:
        payload = {
            "schema_version": "1.0",
            "scope": args.scope,
            "scopes": [],
            "wait": True,
            "results": {},
            "failures": {args.scope: str(exc)},
        }
        failures = payload["failures"]
    print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))
    return 1 if failures else 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
