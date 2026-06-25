from __future__ import annotations

import argparse
import json
from pathlib import Path

from lumoralingo_dictionary.compilers.import_plan import (
    choose_resource_paths,
    load_import_plan,
    run_import_plan,
    select_plan_sources,
    write_registry,
)


DEFAULT_OUTPUT = Path("tmp/dictionary-import-compile-report.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile selected sources from a local dictionary import plan"
    )
    parser.add_argument("--plan-json", type=Path, required=True)
    parser.add_argument("--output-root", type=Path, default=Path("dictionary-artifacts"))
    parser.add_argument(
        "--source-id",
        action="append",
        default=None,
        help="Source ID to compile. May be provided multiple times. Defaults to all sources.",
    )
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--max-sources", type=int, default=None)
    parser.add_argument("--progress-every", type=int, default=None)
    parser.add_argument(
        "--resource-policy",
        choices=("skip", "sidecar", "mdd-under-limit", "all"),
        default="skip",
        help=(
            "Resource import policy. 'skip' imports no resources; 'sidecar' imports "
            "CSS/JS/images/fonts only; 'mdd-under-limit' imports MDD files only when "
            "their total size is <= --max-mdd-bytes; 'all' imports every planned resource."
        ),
    )
    parser.add_argument(
        "--max-mdd-bytes",
        type=int,
        default=50 * 1024 * 1024,
        help="Maximum total MDD bytes for --resource-policy mdd-under-limit.",
    )
    parser.add_argument(
        "--write-registry",
        action="store_true",
        help="Write registry.json containing the compiled sources from this run.",
    )
    parser.add_argument(
        "--merge-registry",
        action="store_true",
        help="Merge compiled sources into an existing registry.json instead of replacing it.",
    )
    parser.add_argument("--report-json", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = run_import_plan(args)
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(
        json.dumps(report, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    summary = report["summary"]
    print(f"Wrote JSON report to {args.report_json}")
    print(
        f"Compiled {summary['compiled_source_count']}/"
        f"{summary['selected_source_count']} sources, "
        f"entries={summary['entry_count']} resources={summary['resource_count']} "
        f"errors={summary['import_error_count']}"
    )
    return (
        0
        if summary["skipped_source_count"] == 0
        and summary["selected_source_count"] > 0
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
