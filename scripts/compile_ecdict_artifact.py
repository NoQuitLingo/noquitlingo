from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.compilers.ecdict import ECDICTCompiler


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile an ECDICT stardict.db source into a dictionary artifact"
    )
    parser.add_argument("--source-db", type=Path, required=True)
    parser.add_argument(
        "--output-root", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source-id", default="free_ecdict")
    parser.add_argument("--display-name", default="ECDICT")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--progress-every", type=int, default=100000)
    parser.add_argument("--report-json", type=Path, default=None)
    parser.add_argument(
        "--word",
        action="append",
        default=None,
        help="Compile only selected words; can be passed multiple times.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    compiler = ECDICTCompiler(
        source_db_path=args.source_db,
        output_root=args.output_root,
        source_id=args.source_id,
        display_name=args.display_name,
    )

    def _progress(progress):
        print(
            f"[{progress.source_id}] entries={progress.entry_count} "
            f"errors={progress.import_error_count} "
            f"elapsed={progress.elapsed_seconds:.1f}s "
            f"rows_per_second={progress.rows_per_second:.1f}",
            flush=True,
        )

    result = compiler.compile(
        limit=args.limit,
        words=args.word,
        progress_every=args.progress_every,
        progress_callback=_progress,
    )
    print(
        f"Compiled {result.entry_count} entries for {result.source_id} "
        f"to {result.output_dir} with {result.import_error_count} import errors "
        f"in {result.elapsed_seconds:.1f}s ({result.rows_per_second:.1f} rows/s)"
    )
    if args.report_json:
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(
            json.dumps(
                {
                    "source_id": result.source_id,
                    "output_dir": str(result.output_dir),
                    "db_path": str(result.db_path),
                    "manifest_path": str(result.manifest_path),
                    "entry_count": result.entry_count,
                    "import_error_count": result.import_error_count,
                    "elapsed_seconds": result.elapsed_seconds,
                    "rows_per_second": result.rows_per_second,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
