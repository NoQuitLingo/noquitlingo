from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.compilers.wiktextract import WiktextractCompiler


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile a Wiktextract JSONL source into a dictionary artifact"
    )
    parser.add_argument("--jsonl", type=Path, required=True)
    parser.add_argument(
        "--output-root", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source-id", default="free_wiktextract_en")
    parser.add_argument("--display-name", default="Wiktextract")
    parser.add_argument("--lang-code", default="en")
    parser.add_argument(
        "--translation-lang-code",
        action="append",
        default=None,
        help="Translation lang_code to keep. Defaults to cmn, zh, yue.",
    )
    parser.add_argument("--limit-records", type=int, default=None)
    parser.add_argument("--limit-entries", type=int, default=None)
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
    compiler = WiktextractCompiler(
        jsonl_path=args.jsonl,
        output_root=args.output_root,
        source_id=args.source_id,
        display_name=args.display_name,
        lang_code=args.lang_code,
        translation_lang_codes=args.translation_lang_code or ("cmn", "zh", "yue"),
    )

    def _progress(progress):
        print(
            f"[{progress.source_id}] entries={progress.entry_count} "
            f"records={progress.source_record_count} "
            f"skipped={progress.skipped_record_count} "
            f"errors={progress.import_error_count} "
            f"elapsed={progress.elapsed_seconds:.1f}s "
            f"records_per_second={progress.records_per_second:.1f}",
            flush=True,
        )

    result = compiler.compile(
        limit_records=args.limit_records,
        limit_entries=args.limit_entries,
        words=args.word,
        progress_every=args.progress_every,
        progress_callback=_progress,
    )
    print(
        f"Compiled {result.entry_count} entries for {result.source_id} "
        f"from {result.source_record_count} records to {result.output_dir} "
        f"with {result.import_error_count} import errors in "
        f"{result.elapsed_seconds:.1f}s "
        f"({result.records_per_second:.1f} records/s)"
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
                    "source_record_count": result.source_record_count,
                    "skipped_record_count": result.skipped_record_count,
                    "import_error_count": result.import_error_count,
                    "elapsed_seconds": result.elapsed_seconds,
                    "records_per_second": result.records_per_second,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
