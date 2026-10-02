"""Run increasing source builds; stop on the first failed content/resource gate."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import threading
from pathlib import Path
from types import SimpleNamespace

import psutil

from build_dictionary_entry_v2 import build_source_artifacts
from prepare_dictionary_entry_v2_samples import write_scope
from benchmark_dictionary_source_parity import run_benchmark as source_parity
from verify_dictionary_entry_v2 import verify_source, lookups, compare_export
from lumoralingo_dictionary.artifacts.runtime_export import export_runtime_artifact
from lumoralingo_dictionary.compilers.wordnet import WordNetSource
from lumoralingo_dictionary.compilers.opengloss import OpenGlossSource
from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest


class MemorySampler:
    def __init__(self):
        self.peak_rss_bytes = 0
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.sample, daemon=True)

    def sample(self):
        owner = psutil.Process()
        while not self.stopped.is_set():
            total = 0
            for process in [owner, *owner.children(recursive=True)]:
                try:
                    total += process.memory_info().rss
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
            self.peak_rss_bytes = max(self.peak_rss_bytes, total)
            self.stopped.wait(0.25)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stopped.set()
        self.thread.join()


def prepare_scopes(source: str, input_path: Path, samples: Path):
    samples.mkdir(parents=True, exist_ok=True)
    if (samples / "stage-c.txt").exists():
        return
    if source == "wordnet":
        available = list(WordNetSource(input_path).words)
    elif source == "opengloss":
        original = OpenGlossSource(input_path)
        # Include positions across all eight shards in the first fixed sample.
        available = [
            *original.words[:: max(len(original.words) // 32, 1)],
            *original.words,
        ]
    else:
        raise ValueError("Source requires prepared complete-headword sample lists")
    report = write_scope(samples, available, 50000)
    (samples / "scope.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def run_public(args, stage, directory):
    scoped = stage != "full"
    input_path = args.sample_input if scoped and args.sample_input else args.input
    return build_source_artifacts(
        SimpleNamespace(
            source=args.source,
            input=input_path,
            output=directory / "audit",
            word=None,
            words_file=args.samples / f"stage-{stage}.txt" if scoped else None,
            limit=None,
            code_identity=args.code_identity,
            inventory=None,
            report=directory / "compile.json",
        )
    )


def run_private(args, stage, directory):
    command = [
        sys.executable,
        str(Path(__file__).with_name("build_private_dictionary_entry_v2.py")),
        "--source",
        args.source,
        "--mdx",
        str(args.input),
        "--mdd",
        str(args.mdd),
        "--index",
        str(args.index),
        "--samples",
        str(args.samples),
        "--output",
        str(directory / "audit"),
        "--code-identity",
        args.code_identity,
        "--report",
        str(directory / "compile.json"),
        "--workers",
        str(args.workers),
    ]
    if stage != "full":
        command.extend(["--words-file", str(args.samples / f"stage-{stage}.txt")])
    subprocess.run(command, check=True)
    return [
        DictionaryArtifactManifest.model_validate_json(path.read_text("utf-8"))
        for path in (directory / "audit").glob("*/manifest.json")
    ]


def register(root: Path, manifests):
    (root / "registry.json").write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "source_id": m.source_id,
                        "manifest_path": f"{m.source_id}/manifest.json",
                    }
                    for m in manifests
                ]
            },
            indent=2,
        ),
        encoding="utf-8",
    )


async def gate(args, stage, directory, manifests):
    verification = [
        verify_source(directory / "audit" / m.source_id, lean=False) for m in manifests
    ]
    if not all(item["passed"] for item in verification):
        (directory / "verification.json").write_text(
            json.dumps(verification, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        raise ValueError("audit schema/content/resource gate failed")
    sample_words = (
        args.samples / f"stage-{stage}.txt"
        if stage != "full"
        else args.samples / "stage-a.txt"
    )
    words = sample_words.read_text("utf-8").splitlines()[:50]
    audit_lookups = await lookups(directory / "audit", words)
    parity_args = SimpleNamespace(
        artifact_dir=directory / "audit",
        source="all",
        word=None,
        word_profile=None,
        sample_size=50,
        seed=20261002,
        ecdict_source_db=args.input if args.source == "ecdict" else None,
        wiktextract_jsonl=(
            args.sample_input if stage != "full" and args.sample_input else args.input
        )
        if args.source == "wiktextract"
        else None,
        wordnet_xml=args.input if args.source == "wordnet" else None,
        opengloss_path=args.input if args.source == "opengloss" else None,
        translation_lang_code=None,
        max_jsonl_records=None,
        jsonl_full_scan=False,
        html_from_artifact=args.source in {"collins", "ldoce"},
    )
    parity = await source_parity(parity_args)
    (directory / "source-parity.json").write_text(
        json.dumps(parity, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    if parity["parity_failed"]:
        raise ValueError("original-source parity gate failed")
    exports = []
    for manifest in manifests:
        exports.append(
            export_runtime_artifact(
                source_dir=directory / "audit" / manifest.source_id,
                output_root=directory / "runtime",
            )
        )
    register(directory / "runtime", manifests)
    lean = [
        verify_source(directory / "runtime" / m.source_id, lean=True) for m in manifests
    ]
    if not all(item["passed"] for item in lean):
        raise ValueError("runtime gate failed")
    runtime_lookups = await lookups(directory / "runtime", words)
    comparisons = {
        m.source_id: compare_export(
            directory / "audit" / m.source_id, directory / "runtime" / m.source_id
        )
        for m in manifests
    }
    result = {
        "passed": True,
        "audit": verification,
        "runtime": lean,
        "audit_lookups": audit_lookups,
        "runtime_lookups": runtime_lookups,
        "parity_failed": False,
        "export_content_comparisons": comparisons,
        "export_sizes": {e.source_id: e.runtime_db_size_bytes for e in exports},
    }
    (directory / "verification.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        choices=["wordnet", "opengloss", "ecdict", "wiktextract", "collins", "ldoce"],
        required=True,
    )
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--sample-input", type=Path)
    parser.add_argument("--samples", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--mdd", type=Path)
    parser.add_argument("--index", type=Path)
    parser.add_argument(
        "--workers",
        type=int,
        default=1,
        help="Bounded private HTML parser processes; SQLite keeps a single writer.",
    )
    parser.add_argument("--code-identity", required=True)
    parser.add_argument("--through", choices=["a", "b", "c", "d", "full"], default="c")
    parser.add_argument(
        "--from-stage", choices=["a", "b", "c", "d", "full"], default="a"
    )
    parser.add_argument("--minimum-free-gib", type=int, default=20)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    args.work.mkdir(parents=True, exist_ok=True)
    prepare_scopes(args.source, args.input, args.samples)
    stages = (
        ["a", "b", "c"]
        + (
            ["d"]
            if args.source in {"ecdict", "wiktextract", "wordnet", "opengloss"}
            else []
        )
        + ["full"]
    )
    start = stages.index(args.from_stage)
    stop = stages.index(args.through)
    if start > 0:
        previous = args.work / f"stage-{stages[start - 1]}" / "stage.json"
        if (
            not previous.exists()
            or json.loads(previous.read_text("utf-8")).get("passed") is not True
        ):
            raise ValueError("previous stage must have passed on this machine")
        if (
            json.loads(previous.read_text("utf-8"))["code_identity"]
            != args.code_identity
        ):
            raise ValueError("previous stage used different code")
    for stage in stages[start : stop + 1]:
        directory = args.work / f"stage-{stage}"
        if directory.exists():
            raise FileExistsError(
                f"stage already exists; inspect its failure before retrying: {directory}"
            )
        if shutil.disk_usage(args.work).free < args.minimum_free_gib * 1024**3:
            raise ValueError("disk budget safety margin unavailable")
        directory.mkdir()
        started = time.perf_counter()
        process = psutil.Process()
        host = {
            "system": platform.system(),
            "architecture": platform.machine(),
            "python": platform.python_version(),
            "cpu_count": os.cpu_count(),
            "ram_bytes": psutil.virtual_memory().total,
            "free_before_bytes": shutil.disk_usage(args.work).free,
        }
        print(
            json.dumps({"source": args.source, "stage": stage, "state": "building"}),
            flush=True,
        )
        sampler = MemorySampler()
        sampler.start()
        build_started = time.perf_counter()
        try:
            manifests = (
                run_private(args, stage, directory)
                if args.source in {"collins", "ldoce"}
                else run_public(args, stage, directory)
            )
            build_seconds = time.perf_counter() - build_started
            checks = asyncio.run(gate(args, stage, directory, manifests))
        except Exception as exc:
            (directory / "stage.json").write_text(
                json.dumps(
                    {
                        "source": args.source,
                        "stage": stage,
                        "passed": False,
                        "code_identity": args.code_identity,
                        "error": str(exc),
                        "elapsed_seconds": time.perf_counter() - started,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            raise
        finally:
            sampler.stop()
        summary = {
            "source": args.source,
            "stage": stage,
            "passed": checks["passed"],
            "code_identity": args.code_identity,
            "elapsed_seconds": time.perf_counter() - started,
            "rss_bytes": process.memory_info().rss,
            "peak_rss_bytes": sampler.peak_rss_bytes,
            "build_seconds": build_seconds,
            "validation_export_seconds": time.perf_counter()
            - build_started
            - build_seconds,
            "host": host,
            "free_after_bytes": shutil.disk_usage(args.work).free,
            "source_counts": {m.source_id: m.entry_count for m in manifests},
        }
        (directory / "stage.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(json.dumps(summary, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
