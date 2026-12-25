from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from noquitlingo_dictionary.compilers.local_discovery import build_import_plan_report


DEFAULT_OUTPUT = Path("tmp/dictionary-import-plan.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Discover local dictionary sources and write an import plan"
    )
    parser.add_argument(
        "--root",
        action="append",
        type=Path,
        required=True,
        help="Dictionary root to scan. May be provided multiple times.",
    )
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--fail-on-issues",
        action="store_true",
        help="Return a non-zero exit code when the import plan has blocking issues.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = build_import_plan_report(args.root)
    report["generated_at"] = datetime.now(timezone.utc).isoformat()
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(
        json.dumps(report, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    summary = report["summary"]
    print(f"Wrote JSON report to {args.output_json}")
    print(
        "Discovered "
        f"{summary['source_count']} MDX sources, "
        f"{summary['source_with_multiple_mdds_count']} with multiple MDD files, "
        f"total planned size {summary['total_size_bytes']} bytes"
    )
    validation = report.get("validation", {})
    print(
        "Validation "
        f"issues={validation.get('issue_count', 0)} "
        f"warnings={validation.get('warning_count', 0)}"
    )
    if args.fail_on_issues and not validation.get("passed", False):
        for issue in validation.get("issues", []):
            print(f"  - {issue}")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
