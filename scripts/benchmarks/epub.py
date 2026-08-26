from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from _core import alternating_order, python_command, run_command
from _epub_compare import _comparison_outcome
from _epub_runner import _iter_inputs


class EpubAdapter:
    suite = "epub"
    input_config_key = "content_root"
    input_description = "real content_root containing EPUB inputs"

    def __init__(self) -> None:
        self.completion_status = "completed"
        self.exit_code = 0

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--content-root", type=Path)
        parser.add_argument("--suite-timeout-seconds", type=float, default=7200.0)
        parser.add_argument("--performance-rounds", type=int, default=4)
        parser.add_argument("--performance-samples", type=int, default=5)
        parser.add_argument("--performance-file", action="append", default=[])
        parser.add_argument(
            "--assert-no-regressions",
            action="store_true",
            help="Return non-zero when protected correctness regressions are found.",
        )

    def explicit_input_root(self, args: argparse.Namespace) -> Path | None:
        return args.content_root

    def discover_inputs(self, root: Path) -> list[tuple[str, Path]]:
        inputs = _iter_inputs(root)
        if not inputs:
            raise RuntimeError(
                "No EPUB inputs were found below the configured content_root. "
                "Ask the user to confirm the real content_root."
            )
        return inputs

    def options(self, args: argparse.Namespace) -> dict[str, Any]:
        return {
            "suite_timeout_seconds": args.suite_timeout_seconds,
            "performance_rounds": args.performance_rounds,
            "performance_samples": args.performance_samples,
            "performance_files": list(args.performance_file),
            "assert_no_regressions": bool(args.assert_no_regressions),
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
        outputs = {
            "baseline": run_directory / "baseline.jsonl",
            "candidate": run_directory / "candidate.jsonl",
        }
        refs = {"baseline": baseline_ref, "candidate": candidate_ref}
        timeout = float(options["suite_timeout_seconds"])
        for label in alternating_order(("baseline", "candidate"), 0):
            outcome = run_command(
                python_command(
                    "_epub_runner.py",
                    "--revision",
                    refs[label],
                    "--content-root",
                    str(input_root),
                    "--output",
                    str(outputs[label]),
                ),
                timeout_seconds=timeout,
            )
            (run_directory / f"{label}.stdout.log").write_text(
                outcome.stdout, encoding="utf-8", newline="\n"
            )
            (run_directory / f"{label}.stderr.log").write_text(
                outcome.stderr, encoding="utf-8", newline="\n"
            )
            if outcome.timed_out:
                raise TimeoutError(f"EPUB {label} run exceeded {timeout} seconds")
            if outcome.returncode not in {0, 2}:
                raise RuntimeError(
                    f"EPUB {label} runner failed with exit code {outcome.returncode}"
                )

        report = run_directory / "comparison.json"
        markdown = run_directory / "comparison.md"
        compare = run_command(
            python_command(
                "_epub_compare.py",
                "--old",
                str(outputs["baseline"]),
                "--new",
                str(outputs["candidate"]),
                "--report",
                str(report),
                "--markdown",
                str(markdown),
                "--baseline-label",
                baseline_ref,
                "--candidate-label",
                candidate_ref,
                *(
                    ["--assert-no-regressions"]
                    if options.get("assert_no_regressions")
                    else []
                ),
            ),
            timeout_seconds=300.0,
        )
        if compare.timed_out or compare.returncode not in {0, 1}:
            raise RuntimeError(
                "EPUB comparison failed; inspect the local run logs for details"
            )
        comparison_payload = json.loads(report.read_text(encoding="utf-8"))
        self.completion_status, self.exit_code = _comparison_outcome(
            comparison_payload["summary"],
            assert_no_regressions=bool(options.get("assert_no_regressions")),
        )
        if compare.returncode != self.exit_code:
            raise RuntimeError("EPUB comparison exit status did not match its report")

        migration = run_directory / "migration-coverage.json"
        migration_result = run_command(
            python_command(
                "_epub_migration.py",
                "--old",
                str(outputs["baseline"]),
                "--new",
                str(outputs["candidate"]),
                "--output",
                str(migration),
            ),
            timeout_seconds=300.0,
        )
        if migration_result.timed_out or migration_result.returncode != 0:
            raise RuntimeError("EPUB migration coverage analysis failed")

        artifacts = {
            "baseline": outputs["baseline"].name,
            "candidate": outputs["candidate"].name,
            "comparison": report.name,
            "comparison_markdown": markdown.name,
            "migration_coverage": migration.name,
        }
        rounds = int(options["performance_rounds"])
        if rounds > 0:
            performance = run_directory / "performance.json"
            command = python_command(
                "_epub_performance.py",
                "--content-root",
                str(input_root),
                "--baseline-ref",
                baseline_ref,
                "--candidate-ref",
                candidate_ref,
                "--comparison",
                str(report),
                "--output",
                str(performance),
                "--rounds",
                str(rounds),
                "--sample-count",
                str(options["performance_samples"]),
            )
            for filename in options["performance_files"]:
                command.extend(["--file", str(filename)])
            performance_result = run_command(
                command,
                timeout_seconds=timeout,
            )
            (run_directory / "performance.stdout.log").write_text(
                performance_result.stdout, encoding="utf-8", newline="\n"
            )
            (run_directory / "performance.stderr.log").write_text(
                performance_result.stderr, encoding="utf-8", newline="\n"
            )
            if performance_result.timed_out or performance_result.returncode != 0:
                raise RuntimeError("EPUB interleaved performance run failed")
            artifacts["performance"] = performance.name
        return artifacts
