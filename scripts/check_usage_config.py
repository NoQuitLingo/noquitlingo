"""Check usage JSON and preview fixed synthetic quantities; no app or network startup.

Run: python scripts/check_usage_config.py [--config-dir PATH] [--previous PATH]
"""

from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

# A direct script invocation must work without installing the application.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.usage.configuration import ConfigurationError, load_configuration  # noqa: E402
from app.services.usage.pricing import (
    PricingError,
    calculate_cost,
    decimal_display,
    snapshot_price,
)  # noqa: E402


def preview(config, profile, now):
    amounts = {
        "tokens": "10000",
        "characters": "100",
        "seconds": "60",
        "requests": "1",
        "images": "1",
        "pages": "1",
    }
    quantities = {meter.name: amounts[meter.unit] for meter in profile.meters}
    try:
        snapshot = snapshot_price(
            profile,
            config.fx,
            now=now,
            catalog_version=config.catalog.version,
            bundle_hash=config.content_hash,
            production=False,
        )
        cost = calculate_cost(snapshot, quantities)
        return f"{cost.native_currency} {decimal_display(cost.native_amount)}; {cost.micro_usd} micro-USD"
    except PricingError as exc:
        return f"unavailable ({exc})"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--config-dir",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "config/usage",
    )
    parser.add_argument(
        "--previous",
        type=Path,
        help="directory with the previous three configuration files",
    )
    args = parser.parse_args(argv)
    try:
        candidate = load_configuration(args.config_dir)
        previous = load_configuration(args.previous) if args.previous else None
    except ConfigurationError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 2
    print(f"VALID: {candidate.catalog.version}; bundle {candidate.content_hash[:12]}")
    print(
        "Synthetic preview per billing entity: each token meter=10000, characters=100, seconds=60, count=1."
    )
    print("Reference profiles are not production approval. No provider calls are made.")
    now = datetime.now(timezone.utc)
    old_profiles = {p.id: p for p in previous.catalog.profiles} if previous else {}
    for profile in candidate.catalog.profiles:
        current = preview(candidate, profile, now)
        if profile.id in old_profiles:
            current = f"{preview(previous, old_profiles[profile.id], now)} -> {current}"
        print(f"{profile.id} [{profile.status}]: {current}")
    for removed in old_profiles.keys() - {p.id for p in candidate.catalog.profiles}:
        print(f"{removed}: removed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
