from __future__ import annotations

import argparse
import json
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from _core import alternating_order, python_command, run_command
from _mdict_runner import _worker_result


class MdictAdapter:
    suite = "mdict"
    input_config_key = "dictionary_root"
    input_description = "real dictionary root containing MDX/MDD inputs"

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--dictionary-root", type=Path)
        parser.add_argument("--file-timeout-seconds", type=float, default=900.0)
        parser.add_argument("--reference-readmdict", action="store_true")

    def explicit_input_root(self, args: argparse.Namespace) -> Path | None:
        return args.dictionary_root

    def discover_inputs(self, root: Path) -> list[tuple[str, Path]]:
        inputs = [
            (path.relative_to(root).as_posix(), path)
            for path in root.rglob("*")
            if path.is_file() and path.suffix.lower() in {".mdx", ".mdd"}
        ]
        if not inputs:
            raise RuntimeError(
                "No MDX or MDD inputs were found below the configured dictionary "
                "root. Ask the user to confirm the real dictionary root."
            )
        return sorted(inputs, key=lambda item: item[0].casefold())

    def options(self, args: argparse.Namespace) -> dict[str, Any]:
        return {
            "file_timeout_seconds": args.file_timeout_seconds,
            "reference_readmdict": bool(args.reference_readmdict),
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
        implementations: dict[str, tuple[str, str]] = {
            "baseline": ("project", baseline_ref),
            "candidate": ("project", candidate_ref),
        }
        if options["reference_readmdict"]:
            implementations["reference"] = ("readmdict", "reference")

        outputs: dict[str, dict[str, Path]] = {
            label: {
                kind: run_directory / f"{label}-{kind}.jsonl"
                for kind in ("mdx", "mdd")
            }
            for label in implementations
        }
        timeout = float(options["file_timeout_seconds"])
        labels = tuple(implementations)
        execution_log = run_directory / "execution.log"
        log_lines: list[str] = []
        for kind_index, kind in enumerate(("mdx", "mdd")):
            paths = sorted(
                (
                    path
                    for path in input_root.rglob("*")
                    if path.is_file() and path.suffix.lower() == f".{kind}"
                ),
                key=lambda path: (path.stat().st_size, str(path).casefold()),
            )
            with ExitStack() as stack:
                streams = {
                    label: stack.enter_context(
                        outputs[label][kind].open(
                            "w", encoding="utf-8", newline="\n"
                        )
                    )
                    for label in labels
                }
                for file_index, path in enumerate(paths):
                    for label in alternating_order(
                        labels, file_index + kind_index
                    ):
                        implementation, revision = implementations[label]
                        result = _worker_result(
                            implementation=implementation,
                            revision=revision,
                            label=label,
                            root=input_root,
                            path=path,
                            timeout_seconds=timeout,
                        )
                        streams[label].write(
                            json.dumps(result, ensure_ascii=False) + "\n"
                        )
                        streams[label].flush()
                        log_lines.append(
                            f"{kind} {path.relative_to(input_root).as_posix()} "
                            f"{label} {result.get('status')} "
                            f"{result.get('total_seconds', result.get('elapsed_seconds'))}"
                        )
        execution_log.write_text(
            "\n".join(log_lines) + "\n", encoding="utf-8", newline="\n"
        )

        report = run_directory / "comparison.json"
        markdown = run_directory / "comparison.md"
        command = python_command(
            "_mdict_compare.py",
            "--manifest",
            str(run_directory / "input-manifest.json"),
            "--baseline-mdx",
            str(outputs["baseline"]["mdx"]),
            "--baseline-mdd",
            str(outputs["baseline"]["mdd"]),
            "--candidate-mdx",
            str(outputs["candidate"]["mdx"]),
            "--candidate-mdd",
            str(outputs["candidate"]["mdd"]),
            "--baseline-label",
            baseline_ref,
            "--candidate-label",
            candidate_ref,
            "--output",
            str(report),
            "--markdown",
            str(markdown),
        )
        if "reference" in outputs:
            command.extend(
                [
                    "--reference-mdx",
                    str(outputs["reference"]["mdx"]),
                    "--reference-mdd",
                    str(outputs["reference"]["mdd"]),
                    "--reference-label",
                    "readmdict",
                ]
            )
        compare = run_command(command, timeout_seconds=300.0)
        if compare.timed_out or compare.returncode != 0:
            raise RuntimeError("MDict comparison failed")

        artifacts = {
            f"{label}_{kind}": path.name
            for label, by_kind in outputs.items()
            for kind, path in by_kind.items()
        }
        artifacts["comparison"] = report.name
        artifacts["comparison_markdown"] = markdown.name
        artifacts["execution_log"] = execution_log.name
        return artifacts
