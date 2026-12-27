from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from noquitlingo_dictionary.compilers.ldoce_incremental import (
    rebuild_ldoce_runtime_artifact,
)


DEFAULT_OUTPUT = Path("tmp/local-ldoce-incremental-build.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Recompute all LDOCE runtime payloads, patch only differences, and "
            "write a complete deployable artifact root"
        )
    )
    parser.add_argument("--source-db", type=Path, required=True)
    parser.add_argument("--base-artifact-dir", type=Path, required=True)
    parser.add_argument(
        "--output-root",
        type=Path,
        default=Path("tmp/local-ldoce-incremental-release"),
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=min(6, max(1, (os.cpu_count() or 2) - 1)),
    )
    parser.add_argument("--progress-every", type=int, default=1000)
    parser.add_argument("--build-revision")
    parser.add_argument(
        "--allow-source-timestamp-drift",
        action="store_true",
        help=(
            "Allow same-size source mtime drift only after redirect and resource "
            "content attestation; structured entries are still checked individually."
        ),
    )
    parser.add_argument("--report-json", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    def report_progress(
        processed: int,
        total: int,
        changed: int,
        elapsed_seconds: float,
    ) -> None:
        rate = processed / elapsed_seconds if elapsed_seconds > 0 else 0.0
        print(
            f"Processed {processed}/{total} entries; changed={changed}; "
            f"rate={rate:.2f}/s"
        )

    result = rebuild_ldoce_runtime_artifact(
        source_db_path=args.source_db,
        base_artifact_dir=args.base_artifact_dir,
        output_root=args.output_root,
        workers=args.workers,
        build_revision=args.build_revision,
        allow_source_timestamp_drift=args.allow_source_timestamp_drift,
        progress_every=args.progress_every,
        progress_callback=report_progress,
    )
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(
        json.dumps(result.to_report(), indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"Wrote JSON report to {args.report_json}")
    print(
        f"Scanned {result.scanned_entry_count} entries, "
        f"changed={result.changed_entry_count}, resources={result.resource_count}, "
        f"elapsed={result.elapsed_seconds:.2f}s"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
