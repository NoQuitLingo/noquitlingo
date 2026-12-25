from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.compilers.html_artifact import (
    HtmlArtifactCompileProgress,
    MDXHtmlArtifactCompiler,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile a local MDX/MDD dictionary into an HTML-capable artifact"
    )
    parser.add_argument("--mdx", type=Path, default=None)
    parser.add_argument("--mdd", action="append", type=Path, default=None)
    parser.add_argument("--sidecar", action="append", type=Path, default=None)
    parser.add_argument("--plan-json", type=Path, default=None)
    parser.add_argument("--plan-source-id", default=None)
    parser.add_argument(
        "--output-root", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source-id", default=None)
    parser.add_argument("--display-name", default=None)
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--progress-every", type=int, default=None)
    parser.add_argument(
        "--skip-resources",
        action="store_true",
        help="Do not import the matching MDD resources into the artifact.",
    )
    parser.add_argument("--report-json", type=Path, default=None)
    return parser.parse_args()


def _print_progress(progress: HtmlArtifactCompileProgress) -> None:
    print(
        f"[{progress.source_id}] entries={progress.entry_count} "
        f"resources={progress.resource_count} errors={progress.import_error_count} "
        f"elapsed={progress.elapsed_seconds:.1f}s "
        f"entries_per_second={progress.entries_per_second:.1f}"
    )


def main() -> int:
    args = parse_args()
    config = _resolve_compile_config(args)
    result = MDXHtmlArtifactCompiler(
        mdx_path=config["mdx_path"],
        mdd_paths=config["mdd_paths"],
        sidecar_paths=config["sidecar_paths"],
        output_root=args.output_root,
        source_id=config["source_id"],
        display_name=config["display_name"],
    ).compile(
        limit=args.limit,
        words=args.word,
        progress_every=args.progress_every,
        progress_callback=_print_progress if args.progress_every else None,
        include_resources=not args.skip_resources,
    )
    print(
        f"Compiled {result.entry_count} HTML entries and {result.resource_count} "
        f"resources for {result.source_id} to {result.output_dir} with "
        f"{result.import_error_count} import errors in {result.elapsed_seconds:.1f}s "
        f"({result.entries_per_second:.1f} entries/s)"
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
                    "resource_count": result.resource_count,
                    "import_error_count": result.import_error_count,
                    "elapsed_seconds": result.elapsed_seconds,
                    "entries_per_second": result.entries_per_second,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    return 0


def _resolve_compile_config(args: argparse.Namespace) -> dict[str, object]:
    if args.plan_json:
        if not args.plan_source_id:
            raise SystemExit("--plan-source-id is required when --plan-json is used")
        plan = _load_plan_source(args.plan_json, args.plan_source_id)
        return {
            "mdx_path": Path(str(plan["mdx_path"])),
            "mdd_paths": [Path(str(path)) for path in plan.get("mdd_paths", [])],
            "sidecar_paths": [
                Path(str(path)) for path in plan.get("sidecar_paths", [])
            ],
            "source_id": str(args.source_id or plan["source_id"]),
            "display_name": args.display_name or str(plan["display_name"]),
        }
    if args.mdx is None or args.source_id is None:
        raise SystemExit(
            "Either --plan-json/--plan-source-id or --mdx/--source-id is required"
        )
    return {
        "mdx_path": args.mdx,
        "mdd_paths": args.mdd or None,
        "sidecar_paths": args.sidecar or None,
        "source_id": args.source_id,
        "display_name": args.display_name,
    }


def _load_plan_source(plan_path: Path, source_id: str) -> dict[str, object]:
    data = json.loads(plan_path.read_text(encoding="utf-8"))
    sources = data.get("sources", [])
    if not isinstance(sources, list):
        raise SystemExit("import plan JSON must contain a sources list")
    for item in sources:
        if isinstance(item, dict) and item.get("source_id") == source_id:
            return item
    raise SystemExit(f"source_id not found in import plan: {source_id}")


if __name__ == "__main__":
    raise SystemExit(main())
