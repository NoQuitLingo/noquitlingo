from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol

from _core import (
    DEFAULT_ARCHIVE_ROOT,
    BenchmarkConfigurationError,
    benchmark_cache_key,
    build_input_manifest,
    create_run_directory,
    environment_fingerprint,
    find_reusable_run,
    harness_fingerprint,
    load_local_config,
    local_timestamp,
    read_index,
    register_run,
    require_local_directory,
    revision_state,
    write_json,
)
from epub import EpubAdapter
from epub_reference import EpubReferenceAdapter
from _mdict_adapter import MdictAdapter


class BenchmarkAdapter(Protocol):
    suite: str
    input_config_key: str
    input_description: str

    def add_arguments(self, parser: argparse.ArgumentParser) -> None: ...

    def explicit_input_root(self, args: argparse.Namespace) -> Path | None: ...

    def discover_inputs(self, root: Path) -> list[tuple[str, Path]]: ...

    def options(self, args: argparse.Namespace) -> dict[str, Any]: ...

    def run(
        self,
        *,
        run_directory: Path,
        input_root: Path,
        baseline_ref: str,
        candidate_ref: str,
        options: dict[str, Any],
    ) -> dict[str, str]: ...


ADAPTERS: dict[str, BenchmarkAdapter] = {
    adapter.suite: adapter
    for adapter in (EpubAdapter(), EpubReferenceAdapter(), MdictAdapter())
}


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run reproducible local EPUB or MDict corpus A/B benchmarks."
    )
    parser.add_argument("--archive-root", type=Path, default=DEFAULT_ARCHIVE_ROOT)
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("list", help="List locally archived benchmark runs.")
    for suite, adapter in ADAPTERS.items():
        run_parser = subparsers.add_parser(suite, help=f"Run the {suite} suite.")
        if getattr(adapter, "requires_revisions", True):
            run_parser.add_argument("--baseline-ref")
            run_parser.add_argument("--candidate-ref")
        run_parser.add_argument("--force", action="store_true")
        adapter.add_arguments(run_parser)
    return parser


def _configured_ref(
    config: Mapping[str, Any], *, section: str, suite: str
) -> str | None:
    value = (config.get(section) or {}).get(suite)
    return str(value) if value else None


def _required_baseline_ref(
    args: argparse.Namespace, config: Mapping[str, Any], suite: str
) -> str:
    revision = args.baseline_ref or _configured_ref(
        config, section="baselines", suite=suite
    )
    if revision:
        return str(revision)
    raise BenchmarkConfigurationError(
        "Missing baseline Git ref. Ask the user which commit/ref should be the "
        "baseline, then pass --baseline-ref or save it in the ignored local "
        f"configuration under baselines.{suite}."
    )


def _candidate_ref(
    args: argparse.Namespace, config: Mapping[str, Any], suite: str
) -> str:
    return str(
        args.candidate_ref
        or _configured_ref(config, section="candidates", suite=suite)
        or "current"
    )


def _run(args: argparse.Namespace) -> int:
    archive_root = args.archive_root.expanduser().resolve()
    if args.command == "list":
        print(json.dumps(read_index(archive_root), ensure_ascii=False, indent=2))
        return 0

    adapter = ADAPTERS[args.command]
    config = load_local_config(archive_root)
    configure = getattr(adapter, "configure", None)
    if configure is not None:
        configure(config, args)
    input_root = require_local_directory(
        explicit=adapter.explicit_input_root(args),
        config=config,
        config_key=adapter.input_config_key,
        description=adapter.input_description,
    )
    if getattr(adapter, "requires_revisions", True):
        baseline_ref = _required_baseline_ref(args, config, adapter.suite)
        candidate_ref = _candidate_ref(args, config, adapter.suite)
    else:
        baseline_ref = candidate_ref = "current"
    baseline = revision_state(baseline_ref)
    candidate = revision_state(candidate_ref)
    options = adapter.options(args)
    input_manifest = build_input_manifest(adapter.discover_inputs(input_root))
    cache_key = benchmark_cache_key(
        suite=adapter.suite,
        baseline=baseline,
        candidate=candidate,
        input_fingerprint=str(input_manifest["fingerprint"]),
        options=options,
    )
    if not args.force:
        reusable = find_reusable_run(
            archive_root, suite=adapter.suite, cache_key=cache_key
        )
        if reusable is not None:
            print(
                json.dumps(
                    {"reused": True, "run": reusable},
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return 0

    run_id, run_directory = create_run_directory(
        archive_root, suite=adapter.suite, cache_key=cache_key
    )
    input_manifest_path = run_directory / "input-manifest.json"
    run_manifest_path = run_directory / "run.json"
    write_json(input_manifest_path, input_manifest)
    run_manifest: dict[str, Any] = {
        "schema_version": 1,
        "run_id": run_id,
        "suite": adapter.suite,
        "status": "running",
        "cache_key": cache_key,
        "started_at": local_timestamp(),
        "baseline": baseline,
        "candidate": candidate,
        "input_manifest": input_manifest_path.name,
        "input_fingerprint": input_manifest["fingerprint"],
        "options": options,
        "harness_fingerprint": harness_fingerprint(),
        "environment": environment_fingerprint(),
    }
    write_json(run_manifest_path, run_manifest)
    register_run(
        archive_root,
        suite=adapter.suite,
        run_id=run_id,
        cache_key=cache_key,
        status="running",
        manifest_path=run_manifest_path,
    )
    try:
        artifacts = adapter.run(
            run_directory=run_directory,
            input_root=input_root,
            baseline_ref=baseline_ref,
            candidate_ref=candidate_ref,
            options=options,
        )
    except BaseException as exc:
        run_manifest.update(
            {
                "status": "failed",
                "completed_at": local_timestamp(),
                "error_type": type(exc).__name__,
                "error": str(exc),
            }
        )
        write_json(run_manifest_path, run_manifest)
        register_run(
            archive_root,
            suite=adapter.suite,
            run_id=run_id,
            cache_key=cache_key,
            status="failed",
            manifest_path=run_manifest_path,
        )
        raise

    completion_status = str(getattr(adapter, "completion_status", "completed"))
    exit_code = int(getattr(adapter, "exit_code", 0) or 0)
    run_manifest.update(
        {
            "status": completion_status,
            "completed_at": local_timestamp(),
            "artifacts": artifacts,
        }
    )
    if exit_code:
        run_manifest["failure_kind"] = "benchmark_gate"
    write_json(run_manifest_path, run_manifest)
    register_run(
        archive_root,
        suite=adapter.suite,
        run_id=run_id,
        cache_key=cache_key,
        status=completion_status,
        manifest_path=run_manifest_path,
    )
    print(
        json.dumps(
            {
                "reused": False,
                "suite": adapter.suite,
                "run_id": run_id,
                "manifest": run_manifest_path.relative_to(archive_root).as_posix(),
                "artifacts": artifacts,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return exit_code


def main() -> int:
    try:
        return _run(_parser().parse_args())
    except BenchmarkConfigurationError as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
