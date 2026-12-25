from __future__ import annotations

import argparse
import json
import multiprocessing
import shutil
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Mapping
from zipfile import BadZipFile

from _core import (
    BenchmarkConfigurationError,
    run_command,
    sha256_file,
    stable_sha256,
    write_json,
)
from _epub_reference_ledger import (
    LEDGER_SCHEMA_VERSION,
    NORMALIZATION_SCHEMA_VERSION,
    build_calibre_ledger,
    build_noquitlingo_ledger,
    build_source_ledger,
    compare_ledgers,
    write_gzip_json,
)


_SPAWN_CONTEXT = multiprocessing.get_context("spawn")
_WORKER_RESULT_DIRECTORY = "worker-results"
_WORKER_RECEIPT_FIELDS = frozenset(
    {
        "sha256",
        "aliases",
        "execution_status",
        "fidelity_status",
        "elapsed_seconds",
        "result_filename",
    }
)
_COMPATIBILITY_COMPONENT_FIELDS = (
    "content_block_projection_sha256",
    "article_projection_sha256",
    "production_index_projection_sha256",
    "indexed_text_sha256",
    "indexed_unit_text_hashes",
    "indexed_image_sequence_sha256",
    "legacy_migration_sha256",
    "category_labels",
    "category_labels_sha256",
    "counts",
)
_PATHOLOGICAL_MAX_PEAK_RSS_BYTES = 512 * 1024 * 1024
_PATHOLOGICAL_MAX_ARTIFACT_BYTES = 40 * 1024 * 1024


def _reference_run_outcome(
    summary: Mapping[str, Any], *, assert_gates: bool
) -> tuple[str, int]:
    has_failures = int(summary.get("hard_failure_count") or 0) > 0
    if not has_failures:
        return "completed", 0
    if assert_gates:
        return "failed", 1
    return "completed_with_failures", 0


def _run_directory(path: Path) -> Path:
    resolved = path.expanduser().resolve()
    if resolved.is_file():
        resolved = resolved.parent
    required = ("comparison.json", "books.jsonl")
    missing = [name for name in required if not (resolved / name).is_file()]
    if missing:
        raise BenchmarkConfigurationError(
            f"EPUB reference run {resolved} is missing: {', '.join(missing)}"
        )
    return resolved


def _compact_archived_book(book: Mapping[str, Any]) -> dict[str, Any]:
    source = book.get("source")
    calibre = book.get("calibre")
    css_oracle = book.get("css_oracle")
    return {
        "sha256": str(book.get("sha256") or ""),
        "aliases": list(book.get("aliases") or []),
        "execution_status": str(book.get("execution_status") or "unknown"),
        "fidelity_status": str(book.get("fidelity_status") or "not_run"),
        "error_type": str(book.get("error_type") or ""),
        "source_digest": source.get("digest") if isinstance(source, Mapping) else None,
        "calibre_digest": (
            calibre.get("digest") if isinstance(calibre, Mapping) else None
        ),
        "css_oracle_digest": (
            css_oracle.get("digest") if isinstance(css_oracle, Mapping) else None
        ),
        "compatibility": dict(book.get("compatibility") or {}),
        "candidate_resources": dict(book.get("candidate_resources") or {}),
    }


def _read_archived_books(run_directory: Path) -> dict[str, dict[str, Any]]:
    books: dict[str, dict[str, Any]] = {}
    with (run_directory / "books.jsonl").open("r", encoding="utf-8") as stream:
        for line_number, raw_line in enumerate(stream, start=1):
            if not raw_line.strip():
                continue
            compact = _compact_archived_book(json.loads(raw_line))
            checksum = compact["sha256"]
            if not checksum:
                raise ValueError(
                    f"missing checksum in {run_directory}/books.jsonl:{line_number}"
                )
            if checksum in books:
                raise ValueError(f"duplicate checksum in archived run: {checksum}")
            books[checksum] = compact
    return books


def _archived_run_metadata(run_directory: Path) -> dict[str, Any]:
    return json.loads((run_directory / "comparison.json").read_text(encoding="utf-8"))


def _resource_regression_reasons(
    baseline: Mapping[str, Any], candidate: Mapping[str, Any]
) -> list[str]:
    if not candidate:
        return []
    reasons: list[str] = []
    peak_rss = int(candidate.get("peak_rss_bytes") or 0)
    artifact_bytes = int(candidate.get("artifact_envelope_bytes") or 0)
    if peak_rss <= 0:
        reasons.append("candidate_peak_rss_missing")
    elif peak_rss > _PATHOLOGICAL_MAX_PEAK_RSS_BYTES:
        reasons.append("candidate_peak_rss_limit")
    if artifact_bytes <= 0:
        reasons.append("candidate_artifact_size_missing")
    elif artifact_bytes > _PATHOLOGICAL_MAX_ARTIFACT_BYTES:
        reasons.append("candidate_artifact_size_limit")
    baseline_seconds = float(baseline.get("wall_seconds") or 0)
    candidate_seconds = float(candidate.get("wall_seconds") or 0)
    if baseline_seconds > 0 and candidate_seconds >= baseline_seconds:
        reasons.append("candidate_wall_time_not_improved")
    return reasons


def _archived_comparison_markdown(report: Mapping[str, Any]) -> str:
    summary = report["summary"]
    lines = [
        "# EPUB Archived Baseline Comparison",
        "",
        f"- Baseline: `{report['baseline_run']}`",
        f"- Candidate: `{report['candidate_run']}`",
        f"- Compared checksums: {summary['compared_checksum_count']}",
        f"- Unchanged: {summary['unchanged_count']}",
        f"- Matching baseline exceptions: {summary['matching_exception_count']}",
        f"- Regressions: {summary['regression_count']}",
        "",
        "## Component changes",
        "",
    ]
    component_counts = summary.get("component_change_counts") or {}
    if component_counts:
        lines.extend(
            f"- `{component}`: {count}"
            for component, count in sorted(component_counts.items())
        )
    else:
        lines.append("None.")
    lines.extend(["", "## Regressions", ""])
    regressions = report.get("regressions") or []
    if regressions:
        for item in regressions:
            alias = (item.get("aliases") or [item["sha256"]])[0]
            lines.append(f"- `{alias}`: {', '.join(item['reasons'])}")
    else:
        lines.append("None.")
    probes = report.get("resource_comparisons") or []
    lines.extend(
        [
            "",
            "## Production candidate resources",
            "",
            "| Book | Baseline time | Candidate time | Candidate peak RSS | Candidate artifact |",
            "| --- | ---: | ---: | ---: | ---: |",
        ]
    )
    if not probes:
        lines.append("| Not measured |  |  |  |  |")
    else:
        for probe in probes:
            baseline = probe.get("baseline") or {}
            candidate = probe.get("candidate") or {}
            alias = str((probe.get("aliases") or [probe["sha256"]])[0]).replace(
                "|", "\\|"
            )
            lines.append(
                f"| {alias} | {float(baseline.get('wall_seconds') or 0):.2f}s | "
                f"{float(candidate.get('wall_seconds') or 0):.2f}s | "
                f"{int(candidate.get('peak_rss_bytes') or 0) / 1024 / 1024:.2f} MiB | "
                f"{int(candidate.get('artifact_envelope_bytes') or 0) / 1024 / 1024:.2f} MiB |"
            )
    lines.append("")
    return "\n".join(lines)


def compare_archived_reference_runs(
    baseline_run: Path,
    candidate_run: Path,
) -> dict[str, Any]:
    baseline_directory = _run_directory(baseline_run)
    candidate_directory = _run_directory(candidate_run)
    baseline_metadata = _archived_run_metadata(baseline_directory)
    candidate_metadata = _archived_run_metadata(candidate_directory)
    for field in (
        "ledger_schema_version",
        "normalization_schema_version",
        "calibre_version",
    ):
        if baseline_metadata.get(field) != candidate_metadata.get(field):
            raise BenchmarkConfigurationError(
                f"EPUB archived runs have different {field}: "
                f"{baseline_metadata.get(field)!r} != {candidate_metadata.get(field)!r}"
            )

    baseline_books = _read_archived_books(baseline_directory)
    candidate_books = _read_archived_books(candidate_directory)
    if set(baseline_books) != set(candidate_books):
        missing = sorted(set(baseline_books) - set(candidate_books))
        added = sorted(set(candidate_books) - set(baseline_books))
        raise BenchmarkConfigurationError(
            "EPUB archived runs selected different checksums: "
            f"missing={missing[:10]} added={added[:10]}"
        )

    regressions: list[dict[str, Any]] = []
    matching_exceptions: list[dict[str, Any]] = []
    resource_comparisons: list[dict[str, Any]] = []
    component_change_counts: Counter[str] = Counter()
    unchanged_count = 0
    for checksum in sorted(baseline_books):
        baseline = baseline_books[checksum]
        candidate = candidate_books[checksum]
        reasons: list[str] = []
        baseline_outcome = (
            baseline["execution_status"],
            baseline["fidelity_status"],
            baseline["error_type"],
        )
        candidate_outcome = (
            candidate["execution_status"],
            candidate["fidelity_status"],
            candidate["error_type"],
        )
        if baseline_outcome != candidate_outcome:
            reasons.append("outcome_changed")

        for field in ("source_digest", "calibre_digest", "css_oracle_digest"):
            if baseline.get(field) != candidate.get(field):
                reasons.append(field)
                component_change_counts[field] += 1

        baseline_compatibility = baseline.get("compatibility") or {}
        candidate_compatibility = candidate.get("compatibility") or {}
        if baseline_compatibility or candidate_compatibility:
            if not baseline_compatibility or not candidate_compatibility:
                reasons.append("compatibility_snapshot_missing")
                component_change_counts["compatibility_snapshot_missing"] += 1
            else:
                for field in _COMPATIBILITY_COMPONENT_FIELDS:
                    if baseline_compatibility.get(field) != candidate_compatibility.get(
                        field
                    ):
                        reasons.append(field)
                        component_change_counts[field] += 1

        baseline_resources = baseline.get("candidate_resources") or {}
        candidate_resources = candidate.get("candidate_resources") or {}
        if baseline_resources or candidate_resources:
            resource_comparisons.append(
                {
                    "sha256": checksum,
                    "aliases": candidate["aliases"],
                    "baseline": baseline_resources,
                    "candidate": candidate_resources,
                }
            )
            if not baseline_resources or not candidate_resources:
                reasons.append("candidate_resource_probe_missing")
                component_change_counts["candidate_resource_probe_missing"] += 1
            else:
                resource_reasons = _resource_regression_reasons(
                    baseline_resources, candidate_resources
                )
                reasons.extend(resource_reasons)
                component_change_counts.update(resource_reasons)

        is_baseline_exception = baseline_outcome[:2] != ("completed", "pass")
        item = {
            "sha256": checksum,
            "aliases": candidate["aliases"],
            "baseline_outcome": list(baseline_outcome),
            "candidate_outcome": list(candidate_outcome),
        }
        if reasons:
            item["reasons"] = sorted(set(reasons))
            regressions.append(item)
        elif is_baseline_exception:
            matching_exceptions.append(item)
        else:
            unchanged_count += 1

    summary = {
        "compared_checksum_count": len(baseline_books),
        "unchanged_count": unchanged_count,
        "matching_exception_count": len(matching_exceptions),
        "regression_count": len(regressions),
        "component_change_counts": dict(sorted(component_change_counts.items())),
    }
    report = {
        "schema_version": 1,
        "status": "pass" if not regressions else "fail",
        "baseline_run": str(baseline_directory),
        "candidate_run": str(candidate_directory),
        "summary": summary,
        "regressions": regressions,
        "matching_exceptions": matching_exceptions,
        "resource_comparisons": resource_comparisons,
    }
    write_json(candidate_directory / "baseline-comparison.json", report)
    (candidate_directory / "baseline-comparison.md").write_text(
        _archived_comparison_markdown(report),
        encoding="utf-8",
        newline="\n",
    )
    return report


class EpubReferenceAdapter:
    suite = "epub-reference"
    input_config_key = "content_root"
    input_description = "real EPUB corpus root"
    requires_revisions = False

    def __init__(self) -> None:
        self._configured_tools: Mapping[str, Any] = {}
        self._configured_inputs: Mapping[str, Any] = {}
        self._extra_roots: list[Path] = []
        self._inputs: list[tuple[str, Path]] = []
        self._calibre_debug: Path | None = None
        self._calibre_version = ""
        self._selection_tokens: tuple[str, ...] = ()
        self._baseline_run: Path | None = None
        self.completion_status = "completed"
        self.exit_code = 0

    def configure(self, config: Mapping[str, Any], args: argparse.Namespace) -> None:
        self._configured_tools = config.get("tools") or {}
        self._configured_inputs = config.get("inputs") or {}
        configured_extra = (
            self._configured_inputs.get("epub_reference_extra_roots") or []
        )
        explicit_extra = list(args.extra_root or [])
        roots = [*configured_extra, *explicit_extra]
        self._extra_roots = [Path(str(root)).expanduser().resolve() for root in roots]
        for root in self._extra_roots:
            if not root.is_dir():
                raise BenchmarkConfigurationError(
                    "An EPUB reference extra root is not accessible; correct "
                    "inputs.epub_reference_extra_roots or --extra-root."
                )
        configured_tool = self._configured_tools.get("calibre_debug")
        selected_tool = args.calibre_debug or (
            Path(str(configured_tool)) if configured_tool else None
        )
        if selected_tool is None:
            raise BenchmarkConfigurationError(
                "Missing Calibre calibre-debug executable. Set tools.calibre_debug "
                "in ignored .local/benchmarks/config.toml or pass --calibre-debug."
            )
        self._calibre_debug = selected_tool.expanduser().resolve()
        if not self._calibre_debug.is_file():
            raise BenchmarkConfigurationError(
                "Configured calibre-debug executable is not an accessible file."
            )
        version = subprocess.run(
            [str(self._calibre_debug), "--version"],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if version.returncode != 0:
            raise BenchmarkConfigurationError(
                "Unable to query the configured Calibre version."
            )
        self._calibre_version = (
            (version.stdout or version.stderr).strip().splitlines()[0]
        )
        self._selection_tokens = self._read_selection_tokens(args.sample_manifest)
        self._baseline_run = (
            _run_directory(args.baseline_run) if args.baseline_run else None
        )

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--content-root", type=Path)
        parser.add_argument("--extra-root", type=Path, action="append", default=[])
        parser.add_argument("--calibre-debug", type=Path)
        parser.add_argument("--sample-manifest", type=Path)
        parser.add_argument(
            "--baseline-run",
            type=Path,
            help="Compare this run with one archived EPUB reference run.",
        )
        parser.add_argument(
            "--measure-candidate-resources",
            action="store_true",
            help="Measure one production candidate in a dedicated fresh process.",
        )
        parser.add_argument("--file", action="append", default=[])
        parser.add_argument("--sha256", action="append", default=[])
        parser.add_argument("--limit", type=int, default=0)
        parser.add_argument("--jobs", type=int, default=1)
        parser.add_argument("--calibre-timeout-seconds", type=float, default=300.0)
        parser.add_argument(
            "--assert-gates",
            action="store_true",
            help="Return non-zero when any selected execution or fidelity gate fails.",
        )
        parser.add_argument(
            "--retain-ledgers",
            choices=("all", "failures", "none"),
            default="all",
        )

    def explicit_input_root(self, args: argparse.Namespace) -> Path | None:
        return args.content_root

    def discover_inputs(self, root: Path) -> list[tuple[str, Path]]:
        roots = [root.resolve(), *self._extra_roots]
        inputs: list[tuple[str, Path]] = []
        for root_index, corpus_root in enumerate(roots):
            prefix = f"corpus-{root_index}"
            for path in sorted(
                corpus_root.rglob("*.epub"),
                key=lambda value: value.as_posix().casefold(),
            ):
                inputs.append(
                    (f"{prefix}/{path.relative_to(corpus_root).as_posix()}", path)
                )
        if not inputs:
            raise RuntimeError(
                "No EPUB inputs were found below the configured corpus roots."
            )
        self._inputs = inputs
        return inputs

    def options(self, args: argparse.Namespace) -> dict[str, Any]:
        if args.jobs < 1:
            raise BenchmarkConfigurationError("--jobs must be at least 1")
        if args.limit < 0:
            raise BenchmarkConfigurationError("--limit must not be negative")
        if args.calibre_timeout_seconds <= 0:
            raise BenchmarkConfigurationError(
                "--calibre-timeout-seconds must be positive"
            )
        return {
            "ledger_schema_version": LEDGER_SCHEMA_VERSION,
            "normalization_schema_version": NORMALIZATION_SCHEMA_VERSION,
            "calibre_version": self._calibre_version,
            "calibre_executable_name": self._calibre_debug.name
            if self._calibre_debug
            else None,
            "sample_manifest_sha256": stable_sha256(self._selection_tokens)
            if self._selection_tokens
            else None,
            "files": sorted(str(value) for value in args.file),
            "sha256": sorted(str(value).lower() for value in args.sha256),
            "limit": int(args.limit),
            "jobs": int(args.jobs),
            "worker_model": "spawn_process" if args.jobs > 1 else "inline",
            "calibre_timeout_seconds": float(args.calibre_timeout_seconds),
            "retain_ledgers": str(args.retain_ledgers),
            "assert_gates": bool(args.assert_gates),
            "baseline_run": str(self._baseline_run) if self._baseline_run else None,
            "measure_candidate_resources": bool(args.measure_candidate_resources),
        }

    def run(
        self,
        *,
        run_directory: Path,
        input_root: Path,
        baseline_ref: str,
        candidate_ref: str,
        options: dict[str, Any],
    ) -> dict[str, str]:
        del input_root, baseline_ref, candidate_ref
        if self._calibre_debug is None:
            raise RuntimeError("Calibre adapter was not configured")
        artifacts = run_reference_corpus(
            run_directory=run_directory,
            inputs=self._inputs,
            calibre_debug=self._calibre_debug,
            calibre_version=self._calibre_version,
            options=options,
            sample_tokens=self._selection_tokens,
        )
        report = json.loads(
            (run_directory / "comparison.json").read_text(encoding="utf-8")
        )
        if self._baseline_run is not None:
            baseline_comparison = compare_archived_reference_runs(
                self._baseline_run,
                run_directory,
            )
            artifacts.update(
                {
                    "baseline_comparison": "baseline-comparison.json",
                    "baseline_comparison_markdown": "baseline-comparison.md",
                }
            )
            has_regressions = (
                int(baseline_comparison["summary"]["regression_count"]) > 0
            )
            self.completion_status = "failed" if has_regressions else "completed"
            self.exit_code = 1 if has_regressions else 0
        else:
            self.completion_status, self.exit_code = _reference_run_outcome(
                report["summary"],
                assert_gates=bool(options.get("assert_gates")),
            )
        return artifacts

    @staticmethod
    def _read_selection_tokens(path: Path | None) -> tuple[str, ...]:
        if path is None:
            return ()
        payload = json.loads(path.expanduser().resolve().read_text(encoding="utf-8"))
        values: list[Any]
        if isinstance(payload, list):
            values = payload
        elif isinstance(payload, dict):
            values = []
            for key in ("files", "paths", "sha256", "books"):
                item = payload.get(key)
                if isinstance(item, list):
                    values.extend(item)
        else:
            raise BenchmarkConfigurationError(
                "EPUB sample manifest must be a list or object"
            )
        tokens: list[str] = []
        for value in values:
            if isinstance(value, dict):
                token = (
                    value.get("sha256")
                    or value.get("relative_path")
                    or value.get("path")
                )
            else:
                token = value
            if token:
                tokens.append(str(token))
        if not tokens:
            raise BenchmarkConfigurationError(
                "EPUB sample manifest did not select any books"
            )
        return tuple(sorted(set(tokens)))


def _inventory(inputs: list[tuple[str, Path]]) -> list[dict[str, Any]]:
    grouped: dict[str, dict[str, Any]] = {}
    for logical_name, path in inputs:
        checksum = sha256_file(path)
        item = grouped.setdefault(
            checksum,
            {
                "sha256": checksum,
                "size": path.stat().st_size,
                "path": path,
                "aliases": [],
            },
        )
        item["aliases"].append(logical_name.replace("\\", "/"))
    result = list(grouped.values())
    for item in result:
        item["aliases"] = sorted(set(item["aliases"]), key=str.casefold)
    return sorted(
        result, key=lambda item: (item["aliases"][0].casefold(), item["sha256"])
    )


def _selected_inventory(
    inventory: list[dict[str, Any]],
    *,
    options: dict[str, Any],
    sample_tokens: tuple[str, ...],
) -> list[dict[str, Any]]:
    file_filters = [str(value).casefold() for value in options.get("files") or []]
    checksum_filters = {str(value).lower() for value in options.get("sha256") or []}
    manifest_filters = {value.casefold() for value in sample_tokens}

    def selected(item: dict[str, Any]) -> bool:
        aliases = [str(alias).casefold() for alias in item["aliases"]]
        checksum = str(item["sha256"]).lower()
        filters_present = bool(file_filters or checksum_filters or manifest_filters)
        if not filters_present:
            return True
        if checksum in checksum_filters or checksum.casefold() in manifest_filters:
            return True
        if any(any(token in alias for alias in aliases) for token in file_filters):
            return True
        return any(
            any(token == alias or token in alias for alias in aliases)
            for token in manifest_filters
        )

    result = [item for item in inventory if selected(item)]
    limit = int(options.get("limit") or 0)
    if limit:
        result = result[:limit]
    if not result:
        raise BenchmarkConfigurationError(
            "The EPUB reference selection matched no inputs"
        )
    return result


def _calibre_command(
    *,
    calibre_debug: Path,
    source: Path,
    prepared: Path,
    checksum: str,
) -> list[str]:
    worker = Path(__file__).with_name("_calibre_reference_worker.py")
    return [
        str(calibre_debug),
        "-e",
        str(worker),
        "--",
        "--input",
        str(source),
        "--output",
        str(prepared),
        "--source-sha256",
        checksum,
    ]


def _css_oracle_command(
    *,
    prepared: Path,
    source_documents: Path,
    output: Path,
) -> list[str]:
    node = shutil.which("node")
    if node is None:
        raise BenchmarkConfigurationError(
            "The EPUB CSS oracle requires Node.js and the repository Playwright "
            "Chromium installation."
        )
    worker = Path(__file__).with_name("_css_semantics_browser_worker.mjs")
    return [
        node,
        str(worker),
        "--prepared-root",
        str(prepared),
        "--source-documents",
        str(source_documents),
        "--output",
        str(output),
    ]


def _run_candidate_resource_probe(
    epub_path: Path,
    *,
    output_path: Path,
    expected_sha256: str,
    timeout_seconds: float,
) -> dict[str, Any]:
    worker = Path(__file__).with_name("_epub_candidate_probe.py")
    command = [
        sys.executable,
        str(worker),
        "--input",
        str(epub_path),
        "--output",
        str(output_path),
    ]
    result = run_command(command, timeout_seconds=timeout_seconds)
    if result.timed_out:
        raise TimeoutError(
            f"production candidate probe exceeded {timeout_seconds} seconds"
        )
    if result.returncode != 0:
        raise RuntimeError(
            "production candidate probe failed: "
            f"{(result.stderr or result.stdout)[-2000:]}"
        )
    payload = json.loads(output_path.read_text(encoding="utf-8"))
    if str(payload.get("source_sha256") or "") != expected_sha256:
        raise RuntimeError("production candidate probe checksum mismatch")
    return payload


def _run_book(
    item: dict[str, Any],
    *,
    run_directory: Path,
    calibre_debug: Path,
    calibre_version: str,
    timeout_seconds: float,
    retain_ledgers: str,
    measure_candidate_resources: bool,
) -> dict[str, Any]:
    checksum = str(item["sha256"])
    source_path = Path(item["path"])
    started = time.perf_counter()
    result: dict[str, Any] = {
        "sha256": checksum,
        "size": int(item["size"]),
        "aliases": item["aliases"],
        "execution_status": "running",
    }
    work_root = run_directory / "work" / checksum
    prepared = work_root / "prepared"
    shutil.rmtree(work_root, ignore_errors=True)
    work_root.mkdir(parents=True, exist_ok=True)
    try:
        try:
            source = build_source_ledger(source_path)
        except (BadZipFile, KeyError, ValueError, OSError) as exc:
            result.update(
                {
                    "execution_status": "invalid_input",
                    "fidelity_status": "not_run",
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:2000],
                }
            )
            return result

        calibre_run = run_command(
            _calibre_command(
                calibre_debug=calibre_debug,
                source=source_path,
                prepared=prepared,
                checksum=checksum,
            ),
            timeout_seconds=timeout_seconds,
        )
        result["calibre_prepare_seconds"] = calibre_run.elapsed_seconds
        if calibre_run.timed_out:
            result.update(
                {
                    "execution_status": "calibre_timeout",
                    "fidelity_status": "not_run",
                    "error_type": "TimeoutError",
                    "error": f"Calibre preparation exceeded {timeout_seconds} seconds",
                }
            )
            return result
        if calibre_run.returncode != 0:
            result.update(
                {
                    "execution_status": "calibre_failed",
                    "fidelity_status": "not_run",
                    "error_type": "CalibreRenderError",
                    "error": (calibre_run.stderr or calibre_run.stdout)[-2000:],
                }
            )
            return result
        source_documents = {
            str(document.get("document") or "")
            for document in source.get("documents") or []
            if document.get("document")
        }
        calibre = build_calibre_ledger(
            prepared,
            calibre_version=calibre_version,
            source_documents=source_documents,
        )
        css_source_documents_path = work_root / "css-source-documents.json"
        css_oracle_path = work_root / "calibre-css-oracle.json"
        css_source_documents_path.write_text(
            json.dumps(sorted(source_documents), ensure_ascii=False),
            encoding="utf-8",
            newline="\n",
        )
        try:
            css_oracle_run = run_command(
                _css_oracle_command(
                    prepared=prepared,
                    source_documents=css_source_documents_path,
                    output=css_oracle_path,
                ),
                timeout_seconds=timeout_seconds,
            )
        except Exception as exc:
            result.update(
                {
                    "execution_status": "css_oracle_failed",
                    "fidelity_status": "not_run",
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:2000],
                    "source": source["summary"],
                    "calibre": calibre["summary"],
                }
            )
            return result
        result["css_oracle_seconds"] = css_oracle_run.elapsed_seconds
        if css_oracle_run.timed_out or css_oracle_run.returncode != 0:
            result.update(
                {
                    "execution_status": "css_oracle_failed",
                    "fidelity_status": "not_run",
                    "error_type": (
                        "TimeoutError" if css_oracle_run.timed_out else "CssOracleError"
                    ),
                    "error": (
                        "Chromium CSS oracle exceeded the benchmark timeout"
                        if css_oracle_run.timed_out
                        else (css_oracle_run.stderr or css_oracle_run.stdout)[-2000:]
                    ),
                    "source": source["summary"],
                    "calibre": calibre["summary"],
                }
            )
            return result
        css_oracle = json.loads(css_oracle_path.read_text(encoding="utf-8"))
        if int(css_oracle.get("schema_version") or 0) != 1:
            result.update(
                {
                    "execution_status": "css_oracle_failed",
                    "fidelity_status": "not_run",
                    "error_type": "CssOracleSchemaError",
                    "error": "Chromium CSS oracle returned an unsupported schema",
                    "source": source["summary"],
                    "calibre": calibre["summary"],
                }
            )
            return result
        candidate_resources: dict[str, Any] | None = None
        if measure_candidate_resources:
            try:
                candidate_resources = _run_candidate_resource_probe(
                    source_path,
                    output_path=work_root / "candidate-resources.json",
                    expected_sha256=checksum,
                    timeout_seconds=timeout_seconds,
                )
            except Exception as exc:
                result.update(
                    {
                        "execution_status": "candidate_probe_failed",
                        "fidelity_status": "not_run",
                        "error_type": type(exc).__name__,
                        "error": str(exc)[:2000],
                        "source": source["summary"],
                        "calibre": calibre["summary"],
                    }
                )
                return result
        try:
            noquitlingo = build_noquitlingo_ledger(source_path)
        except Exception as exc:
            result.update(
                {
                    "execution_status": "noquitlingo_failed",
                    "fidelity_status": "not_run",
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:2000],
                    "source": source["summary"],
                    "calibre": calibre["summary"],
                }
            )
            return result
        comparison = compare_ledgers(
            source,
            calibre,
            noquitlingo,
            css_oracle=css_oracle,
        )
        result.update(
            {
                "execution_status": "completed",
                "fidelity_status": comparison["fidelity_status"],
                "source": {
                    **source["summary"],
                    "digest": source["digest"],
                    "elapsed_seconds": source.get("elapsed_seconds"),
                },
                "calibre": {
                    **calibre["summary"],
                    "digest": calibre["digest"],
                    "elapsed_seconds": calibre.get("elapsed_seconds"),
                },
                "noquitlingo": {
                    **noquitlingo["summary"],
                    "digest": noquitlingo["digest"],
                    "elapsed_seconds": noquitlingo.get("elapsed_seconds"),
                },
                "css_oracle": {
                    "schema_version": css_oracle.get("schema_version"),
                    "browser_engine": css_oracle.get("browser_engine"),
                    "browser_version": css_oracle.get("browser_version"),
                    "document_count": len(css_oracle.get("documents") or []),
                    "semantic_counts": css_oracle.get("semantic_counts") or {},
                    "digest": stable_sha256(css_oracle),
                },
                "comparison": comparison,
                "parse_quality": (noquitlingo.get("metadata") or {}).get(
                    "parse_report"
                ),
                "unit_count": int(
                    (noquitlingo.get("metadata") or {}).get("unit_count") or 0
                ),
                "compatibility": dict(
                    (noquitlingo.get("metadata") or {}).get("compatibility") or {}
                ),
                "candidate_resources": candidate_resources,
            }
        )
        if retain_ledgers == "all" or (
            retain_ledgers == "failures" and result["fidelity_status"] != "pass"
        ):
            ledger_dir = run_directory / "ledgers" / checksum
            write_gzip_json(ledger_dir / "source.json.gz", source)
            write_gzip_json(ledger_dir / "calibre.json.gz", calibre)
            write_gzip_json(ledger_dir / "noquitlingo.json.gz", noquitlingo)
            write_gzip_json(ledger_dir / "calibre-css-oracle.json.gz", css_oracle)
            result["ledger_directory"] = f"ledgers/{checksum}"
        return result
    finally:
        result["elapsed_seconds"] = time.perf_counter() - started
        shutil.rmtree(work_root, ignore_errors=True)


def _run_book_worker(
    item: dict[str, Any],
    *,
    result_path: Path,
    worker_kwargs: dict[str, Any],
) -> dict[str, Any]:
    """Run one book in a child process and return only a small IPC receipt."""

    book = _run_book(item, **worker_kwargs)
    temporary_path = result_path.with_suffix(f"{result_path.suffix}.tmp")
    with temporary_path.open("w", encoding="utf-8", newline="\n") as stream:
        json.dump(
            book,
            stream,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        stream.write("\n")
    temporary_path.replace(result_path)
    return {
        "sha256": book["sha256"],
        "aliases": book["aliases"],
        "execution_status": book["execution_status"],
        "fidelity_status": book.get("fidelity_status", "not_run"),
        "elapsed_seconds": float(book["elapsed_seconds"]),
        "result_filename": result_path.name,
    }


def _load_worker_book(result_path: Path, *, expected_sha256: str) -> dict[str, Any]:
    with result_path.open("r", encoding="utf-8") as stream:
        book = json.load(stream)
    if str(book.get("sha256") or "") != expected_sha256:
        raise RuntimeError("EPUB reference worker result checksum mismatch")
    return book


def _run_books_in_processes(
    *,
    selected: list[dict[str, Any]],
    run_directory: Path,
    jobs: int,
    worker_kwargs: dict[str, Any],
) -> list[dict[str, Any]]:
    """Run CPU-heavy books in spawned processes without large result IPC."""

    if not selected:
        return []
    result_root = run_directory / _WORKER_RESULT_DIRECTORY
    shutil.rmtree(result_root, ignore_errors=True)
    result_root.mkdir(parents=True, exist_ok=False)
    result_paths = {
        str(item["sha256"]): result_root / f"{item['sha256']}.json" for item in selected
    }
    try:
        with ProcessPoolExecutor(
            max_workers=min(jobs, len(selected)),
            mp_context=_SPAWN_CONTEXT,
        ) as executor:
            futures = {
                executor.submit(
                    _run_book_worker,
                    item,
                    result_path=result_paths[str(item["sha256"])],
                    worker_kwargs=worker_kwargs,
                ): item
                for item in selected
            }
            completed_count = 0
            for future in as_completed(futures):
                item = futures[future]
                receipt = future.result()
                if set(receipt) != _WORKER_RECEIPT_FIELDS:
                    raise RuntimeError(
                        "EPUB reference worker returned an invalid receipt"
                    )
                if str(receipt["sha256"]) != str(item["sha256"]):
                    raise RuntimeError(
                        "EPUB reference worker receipt checksum mismatch"
                    )
                completed_count += 1
                print(
                    f"[{completed_count}/{len(selected)}] "
                    f"{receipt['execution_status']}/"
                    f"{receipt['fidelity_status']} "
                    f"seconds={float(receipt['elapsed_seconds']):.2f} "
                    f"{item['aliases'][0]}",
                    flush=True,
                )
        return [
            _load_worker_book(
                result_paths[str(item["sha256"])],
                expected_sha256=str(item["sha256"]),
            )
            for item in selected
        ]
    finally:
        shutil.rmtree(result_root, ignore_errors=True)


def _summary(
    *,
    inputs: list[tuple[str, Path]],
    inventory: list[dict[str, Any]],
    selected: list[dict[str, Any]],
    books: list[dict[str, Any]],
    elapsed_seconds: float,
) -> dict[str, Any]:
    completed = [book for book in books if book.get("execution_status") == "completed"]
    fidelity_failures = [
        book for book in completed if book.get("fidelity_status") == "fail"
    ]
    fidelity_passes = [
        book for book in completed if book.get("fidelity_status") == "pass"
    ]
    execution_counts = Counter(str(book.get("execution_status")) for book in books)
    gate_totals: Counter[str] = Counter()
    lost_semantics: Counter[str] = Counter()
    quality_status_counts: Counter[str] = Counter()
    zero_useful_count = 0
    zero_index_candidate_count = 0
    source_matching = 0
    source_tokens = 0
    calibre_matching = 0
    calibre_tokens = 0
    css_browser_versions: Counter[str] = Counter()
    for book in completed:
        comparison = book["comparison"]
        css_oracle = book.get("css_oracle") or {}
        css_browser_versions[str(css_oracle.get("browser_version") or "unknown")] += 1
        gate_totals.update(
            {key: int(value) for key, value in comparison["gates"].items()}
        )
        lost_semantics.update(
            {
                key: int(value)
                for key, value in comparison.get("lost_semantics", {}).items()
            }
        )
        source_similarity = comparison["source_text_similarity"]
        calibre_similarity = comparison["calibre_text_similarity"]
        source_matching += int(source_similarity["matching_token_count"])
        source_tokens += int(source_similarity["reference_token_count"])
        calibre_matching += int(calibre_similarity["matching_token_count"])
        calibre_tokens += int(calibre_similarity["reference_token_count"])
        parse_quality = book.get("parse_quality") or {}
        quality_status_counts[
            str(parse_quality.get("quality_status") or "unknown")
        ] += 1
        metrics = parse_quality.get("metrics") or {}
        if isinstance(metrics, dict) and metrics.get("useful_unit_count") == 0:
            zero_useful_count += 1
        projection = comparison.get("production_projection") or {}
        if (
            int(projection.get("article_count") or 0) > 0
            and int(projection.get("index_entry_count") or 0) == 0
        ):
            zero_index_candidate_count += 1
    execution_failure_count = len(books) - len(completed)
    hard_failure_count = execution_failure_count + len(fidelity_failures)
    return {
        "input_path_count": len(inputs),
        "unique_checksum_count": len(inventory),
        "duplicate_path_count": len(inputs) - len(inventory),
        "selected_checksum_count": len(selected),
        "selected_alias_count": sum(len(item["aliases"]) for item in selected),
        "execution_status_counts": dict(sorted(execution_counts.items())),
        "completed_count": len(completed),
        "fidelity_pass_count": len(fidelity_passes),
        "fidelity_fail_count": len(fidelity_failures),
        "execution_failure_count": execution_failure_count,
        "hard_failure_count": hard_failure_count,
        "quality_status_counts": dict(sorted(quality_status_counts.items())),
        "zero_useful_count": zero_useful_count,
        "zero_index_candidate_count": zero_index_candidate_count,
        "gate_totals": dict(sorted(gate_totals.items())),
        "lost_semantic_totals": dict(sorted(lost_semantics.items())),
        "source_reference_token_coverage": source_matching / max(source_tokens, 1),
        "calibre_reference_token_coverage": calibre_matching / max(calibre_tokens, 1),
        "source_reference_token_count": source_tokens,
        "calibre_reference_token_count": calibre_tokens,
        "total_elapsed_seconds": elapsed_seconds,
        "book_elapsed_seconds": sum(
            float(book.get("elapsed_seconds") or 0) for book in books
        ),
        "calibre_prepare_seconds": sum(
            float(book.get("calibre_prepare_seconds") or 0) for book in books
        ),
        "css_oracle_seconds": sum(
            float(book.get("css_oracle_seconds") or 0) for book in books
        ),
        "css_browser_versions": dict(sorted(css_browser_versions.items())),
    }


def _markdown(
    summary: dict[str, Any], books: list[dict[str, Any]], *, calibre_version: str
) -> str:
    lines = [
        "# EPUB Calibre Reference Comparison",
        "",
        f"- Calibre: `{calibre_version}`",
        "- CSS oracle: Chromium `"
        + ", ".join(summary.get("css_browser_versions") or {"unknown": 0})
        + "`",
        f"- Worker model / jobs: `{summary.get('worker_model', 'unknown')}` / {summary.get('jobs', 'unknown')}",
        f"- Input paths / unique checksums / duplicates: {summary['input_path_count']} / {summary['unique_checksum_count']} / {summary['duplicate_path_count']}",
        f"- Selected / completed: {summary['selected_checksum_count']} / {summary['completed_count']}",
        f"- Fidelity pass / fail: {summary['fidelity_pass_count']} / {summary['fidelity_fail_count']}",
        f"- Execution / hard failures: {summary['execution_failure_count']} / {summary['hard_failure_count']}",
        f"- Zero-useful / zero-index candidates: {summary['zero_useful_count']} / {summary['zero_index_candidate_count']}",
        f"- Source token coverage: {summary['source_reference_token_coverage']:.4%}",
        f"- Calibre token coverage: {summary['calibre_reference_token_coverage']:.4%}",
        f"- Wall time: {summary['total_elapsed_seconds']:.2f}s",
        "",
        "## Execution outcomes",
        "",
    ]
    lines.extend(
        f"- `{status}`: {count}"
        for status, count in summary["execution_status_counts"].items()
    )
    lines.extend(["", "## Parse quality", ""])
    if summary["quality_status_counts"]:
        lines.extend(
            f"- `{status}`: {count}"
            for status, count in summary["quality_status_counts"].items()
        )
    else:
        lines.append("None.")
    lines.extend(["", "## Gate totals", ""])
    lines.extend(
        f"- `{gate}`: {count}" for gate, count in summary["gate_totals"].items()
    )
    lines.extend(["", "## Lost supported semantics", ""])
    if summary["lost_semantic_totals"]:
        lines.extend(
            f"- `{semantic}`: {count}"
            for semantic, count in summary["lost_semantic_totals"].items()
        )
    else:
        lines.append("None.")
    risky = sorted(
        [book for book in books if book.get("execution_status") == "completed"],
        key=lambda book: (
            -sum(int(value) for value in book["comparison"]["gates"].values()),
            book["aliases"][0].casefold(),
        ),
    )[:30]
    lines.extend(
        [
            "",
            "## Highest-gap books",
            "",
            "| Book | Units | Calibre token coverage | Missing source blocks | Lost semantics | Unselected spine docs | Protected boundaries |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for book in risky:
        comparison = book["comparison"]
        gates = comparison["gates"]
        alias = str(book["aliases"][0]).replace("|", "\\|")
        lines.append(
            f"| {alias} | {book.get('unit_count', 0)} | "
            f"{comparison['calibre_text_similarity']['reference_coverage']:.2%} | "
            f"{gates.get('unexplained_missing_source_blocks', 0)} | "
            f"{gates.get('lost_supported_semantic_events', 0)} | "
            f"{gates.get('unexplained_linear_spine_documents', 0)} | "
            f"{gates.get('protected_sentence_boundary_failures', 0)} |"
        )
    zero_books = []
    for book in books:
        if book.get("execution_status") != "completed":
            continue
        parse_quality = book.get("parse_quality") or {}
        metrics = parse_quality.get("metrics") or {}
        projection = (book.get("comparison") or {}).get("production_projection") or {}
        useful_units = (
            metrics.get("useful_unit_count") if isinstance(metrics, dict) else None
        )
        article_count = int(projection.get("article_count") or 0)
        index_entry_count = int(projection.get("index_entry_count") or 0)
        if useful_units == 0 or (article_count > 0 and index_entry_count == 0):
            zero_books.append((book, parse_quality, projection, useful_units))
    lines.extend(
        [
            "",
            "## Zero-useful or zero-index books",
            "",
            "| Book | Quality | Articles | Index entries | Raw images | Useful units |",
            "| --- | --- | ---: | ---: | ---: | ---: |",
        ]
    )
    if not zero_books:
        lines.append("| None |  |  |  |  |  |")
    else:
        for book, parse_quality, projection, useful_units in zero_books:
            alias = str(book["aliases"][0]).replace("|", "\\|")
            lines.append(
                f"| {alias} | {parse_quality.get('quality_status') or 'unknown'} | "
                f"{int(projection.get('article_count') or 0)} | "
                f"{int(projection.get('index_entry_count') or 0)} | "
                f"{int(projection.get('raw_image_count') or 0)} | "
                f"{useful_units if useful_units is not None else 'unknown'} |"
            )
    errors = [book for book in books if book.get("execution_status") != "completed"]
    lines.extend(["", "## Execution failures", ""])
    if not errors:
        lines.append("None.")
    else:
        for book in errors:
            lines.append(
                f"- `{book['execution_status']}` — `{book['aliases'][0]}` — "
                f"{book.get('error_type', '')}: {str(book.get('error', '')).splitlines()[-1][:240]}"
            )
    lines.append("")
    return "\n".join(lines)


def run_reference_corpus(
    *,
    run_directory: Path,
    inputs: list[tuple[str, Path]],
    calibre_debug: Path,
    calibre_version: str,
    options: dict[str, Any],
    sample_tokens: tuple[str, ...],
) -> dict[str, str]:
    started = time.perf_counter()
    inventory = _inventory(inputs)
    selected = _selected_inventory(
        inventory, options=options, sample_tokens=sample_tokens
    )
    if options.get("measure_candidate_resources") and len(selected) != 1:
        raise BenchmarkConfigurationError(
            "--measure-candidate-resources requires exactly one selected checksum"
        )
    sanitized_inventory = [
        {
            "sha256": item["sha256"],
            "size": item["size"],
            "aliases": item["aliases"],
            "selected": item in selected,
        }
        for item in inventory
    ]
    write_json(run_directory / "checksum-inventory.json", sanitized_inventory)

    books: list[dict[str, Any]] = []
    jobs = int(options.get("jobs") or 1)
    worker_kwargs = {
        "run_directory": run_directory,
        "calibre_debug": calibre_debug,
        "calibre_version": calibre_version,
        "timeout_seconds": float(options["calibre_timeout_seconds"]),
        "retain_ledgers": str(options["retain_ledgers"]),
        "measure_candidate_resources": bool(options.get("measure_candidate_resources")),
    }
    if jobs == 1:
        for index, item in enumerate(selected, start=1):
            book = _run_book(item, **worker_kwargs)
            books.append(book)
            print(
                f"[{index}/{len(selected)}] {book['execution_status']}/"
                f"{book.get('fidelity_status', 'not_run')} "
                f"seconds={book['elapsed_seconds']:.2f} {item['aliases'][0]}",
                flush=True,
            )
    else:
        books = _run_books_in_processes(
            selected=selected,
            run_directory=run_directory,
            jobs=jobs,
            worker_kwargs=worker_kwargs,
        )
    books.sort(key=lambda book: str(book["aliases"][0]).casefold())
    elapsed = time.perf_counter() - started
    summary = _summary(
        inputs=inputs,
        inventory=inventory,
        selected=selected,
        books=books,
        elapsed_seconds=elapsed,
    )
    summary["worker_model"] = "spawn_process" if jobs > 1 else "inline"
    summary["jobs"] = jobs
    report = {
        "schema_version": 1,
        "status": _reference_run_outcome(summary, assert_gates=False)[0],
        "ledger_schema_version": LEDGER_SCHEMA_VERSION,
        "normalization_schema_version": NORMALIZATION_SCHEMA_VERSION,
        "calibre_version": calibre_version,
        "options": options,
        "summary": summary,
        "books": books,
    }
    write_json(run_directory / "comparison.json", report)
    (run_directory / "comparison.md").write_text(
        _markdown(summary, books, calibre_version=calibre_version),
        encoding="utf-8",
        newline="\n",
    )
    with (run_directory / "books.jsonl").open(
        "w", encoding="utf-8", newline="\n"
    ) as stream:
        for book in books:
            stream.write(json.dumps(book, ensure_ascii=False, sort_keys=True) + "\n")
    return {
        "checksum_inventory": "checksum-inventory.json",
        "books": "books.jsonl",
        "comparison": "comparison.json",
        "comparison_markdown": "comparison.md",
        "ledgers": "ledgers" if options["retain_ledgers"] != "none" else "not-retained",
    }
