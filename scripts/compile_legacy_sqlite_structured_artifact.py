from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.compilers.legacy_sqlite import (
    LegacySQLiteStructuredArtifactCompiler,
)


DEFAULT_OUTPUT = Path("tmp/legacy-sqlite-structured-compile-report.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile a legacy dictionary SQLite HTML DB into a structured artifact"
    )
    parser.add_argument("--source-db", type=Path, required=True)
    parser.add_argument(
        "--output-root", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source-id", required=True)
    parser.add_argument("--parser", choices=["collins", "ldoce"], required=True)
    parser.add_argument("--display-name")
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--skip-html", action="store_true")
    parser.add_argument("--skip-resources", action="store_true")
    parser.add_argument("--progress-every", type=int, default=None)
    parser.add_argument("--report-json", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=args.source_db,
        output_root=args.output_root,
        source_id=args.source_id,
        parser=args.parser,
        display_name=args.display_name,
        include_html=not args.skip_html,
    ).compile(
        limit=args.limit,
        words=args.word,
        progress_every=args.progress_every,
        include_resources=not args.skip_resources,
    )
    report = {
        "source_id": result.source_id,
        "output_dir": str(result.output_dir),
        "db_path": str(result.db_path),
        "manifest_path": str(result.manifest_path),
        "entry_count": result.entry_count,
        "structured_entry_count": result.structured_entry_count,
        "redirect_count": result.redirect_count,
        "resource_count": result.resource_count,
        "import_error_count": result.import_error_count,
        "elapsed_seconds": result.elapsed_seconds,
        "entries_per_second": result.entries_per_second,
        "requested": {
            "source_db": str(args.source_db),
            "output_root": str(args.output_root),
            "source_id": args.source_id,
            "parser": args.parser,
            "display_name": args.display_name,
            "word": args.word or [],
            "limit": args.limit,
            "include_html": not args.skip_html,
            "include_resources": not args.skip_resources,
        },
    }
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(
        json.dumps(report, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"Wrote JSON report to {args.report_json}")
    print(
        f"Compiled {result.entry_count} entries, "
        f"structured={result.structured_entry_count}, "
        f"redirects={result.redirect_count}, resources={result.resource_count}, "
        f"errors={result.import_error_count}"
    )
    return 0 if result.import_error_count == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
