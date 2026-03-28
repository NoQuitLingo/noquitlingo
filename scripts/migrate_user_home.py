"""Migrate legacy ~/.english_tense_practice data into the active USER_HOME."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.config import Settings


def _has_entries(path: Path) -> bool:
    return path.exists() and any(path.iterdir())


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate legacy user-home data")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Execute migration (default: print planned paths only)",
    )
    args = parser.parse_args()

    settings = Settings()
    target = settings.USER_HOME.expanduser().resolve(strict=False)
    legacy_candidates = settings._legacy_user_home_candidates()

    print(f"[migration] target USER_HOME: {target}")
    for idx, legacy in enumerate(legacy_candidates, start=1):
        status = "exists" if _has_entries(legacy) else "empty-or-missing"
        print(f"[migration] legacy[{idx}]: {legacy} ({status})")

    if not args.apply:
        print("[migration] dry-run complete (use --apply to migrate)")
        return 0

    resolved = settings.home_dir
    print(f"[migration] migration applied. active USER_HOME: {resolved}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
