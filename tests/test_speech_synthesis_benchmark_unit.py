from __future__ import annotations

from datetime import date
import importlib.util
from pathlib import Path
import sys

import pytest


SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "apps"
    / "services"
    / "speech-synthesis"
    / "benchmark_workers.py"
)
SPEC = importlib.util.spec_from_file_location("speech_synthesis_benchmark", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
benchmark = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = benchmark
SPEC.loader.exec_module(benchmark)


def test_benchmark_environment_note_is_never_hard_coded():
    assert benchmark.environment_metadata(None) == {"note": None}
    assert benchmark.environment_metadata("RTX 2080 Ti; one request") == {
        "note": "RTX 2080 Ti; one request"
    }


def test_default_output_directory_uses_the_ignored_local_benchmark_tree():
    repository_root = Path(__file__).resolve().parents[1]

    assert benchmark.default_output_directory(
        "cosyvoice3", run_date=date(2026, 8, 12)
    ) == (
        repository_root
        / ".local"
        / "benchmarks"
        / "runs"
        / "speech-synthesis"
        / "2026-08-12"
        / "cosyvoice3"
    )


def test_benchmark_engine_id_rejects_path_segments():
    with pytest.raises(ValueError, match="Unsafe benchmark engine id"):
        benchmark.validate_engine_id("../outside")


def test_benchmark_case_id_rejects_path_segments():
    with pytest.raises(ValueError, match="Unsafe benchmark case id"):
        benchmark.validate_case_id("nested/outside")
