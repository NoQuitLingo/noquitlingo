from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.artifacts.runtime_export import export_runtime_artifact


DEFAULT_OUTPUT = Path("tmp/dictionary-runtime-export-report.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Export full/audit dictionary artifacts into lean runtime artifacts"
    )
    parser.add_argument(
        "--artifact-dir", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source", default="all")
    parser.add_argument(
        "--output-root",
        type=Path,
        default=Path("tmp/dictionary-runtime-export"),
    )
    parser.add_argument(
        "--resource-policy",
        choices=["referenced", "all", "skip"],
        default="referenced",
    )
    parser.add_argument("--report-json", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args()


def _source_dirs(artifact_dir: Path, source: str) -> list[Path]:
    if source != "all":
        return [artifact_dir / source]
    return sorted(
        path
        for path in artifact_dir.iterdir()
        if path.is_dir() and (path / "manifest.json").exists()
    )


def main() -> int:
    args = parse_args()
    results = []
    for source_dir in _source_dirs(args.artifact_dir, args.source):
        result = export_runtime_artifact(
            source_dir=source_dir,
            output_root=args.output_root,
            resource_policy=args.resource_policy,
        )
        results.append(
            {
                "source_id": result.source_id,
                "output_dir": str(result.output_dir),
                "db_path": str(result.db_path),
                "manifest_path": str(result.manifest_path),
                "entry_count": result.entry_count,
                "payload_count": result.payload_count,
                "resource_count": result.resource_count,
                "referenced_resource_count": result.referenced_resource_count,
                "source_db_size_bytes": result.source_db_size_bytes,
                "runtime_db_size_bytes": result.runtime_db_size_bytes,
                "removed_html_rows": result.removed_html_rows,
                "stripped_coverage_rows": result.stripped_coverage_rows,
                "stripped_supplement_rows": result.stripped_supplement_rows,
                "resource_policy": result.resource_policy,
                "size_reduction_bytes": (
                    result.source_db_size_bytes - result.runtime_db_size_bytes
                ),
            }
        )
        print(
            f"[{result.source_id}] runtime artifact {result.runtime_db_size_bytes} bytes "
            f"from {result.source_db_size_bytes} bytes; "
            f"resources={result.resource_count}; html_rows_removed={result.removed_html_rows}"
        )

    report = {
        "artifact_dir": str(args.artifact_dir),
        "output_root": str(args.output_root),
        "source": args.source,
        "resource_policy": args.resource_policy,
        "sources": results,
    }
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(
        json.dumps(report, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"Wrote JSON report to {args.report_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
