from __future__ import annotations

import importlib
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[1]
BENCHMARK_ROOT = REPO_ROOT / "scripts" / "benchmarks"
PUBLIC_BENCHMARK_FILES = (
    *BENCHMARK_ROOT.glob("*.py"),
    BENCHMARK_ROOT / "README.md",
    REPO_ROOT / "docs" / "playbooks" / "content-import-benchmarking.md",
)


@pytest.fixture(scope="module")
def core():
    sys.path.insert(0, str(BENCHMARK_ROOT))
    try:
        yield importlib.import_module("_core")
    finally:
        sys.path.remove(str(BENCHMARK_ROOT))
        sys.modules.pop("_core", None)


def test_input_manifest_is_stable_and_does_not_store_root(core, tmp_path: Path) -> None:
    root = tmp_path / "private-inputs"
    root.mkdir()
    first = root / "first.epub"
    second = root / "second.epub"
    first.write_bytes(b"first")
    second.write_bytes(b"second")

    manifest = core.build_input_manifest(
        [("reading/second.epub", second), ("reading/first.epub", first)]
    )

    assert manifest["file_count"] == 2
    assert [item["relative_path"] for item in manifest["files"]] == [
        "reading/first.epub",
        "reading/second.epub",
    ]
    assert all("path" not in item for item in manifest["files"])
    assert str(root) not in json.dumps(manifest)
    assert (
        manifest["fingerprint"]
        == core.build_input_manifest(
            [("reading/first.epub", first), ("reading/second.epub", second)]
        )["fingerprint"]
    )


def test_alternating_order_and_median_are_shared(core) -> None:
    assert core.alternating_order(("baseline", "candidate"), 0) == (
        "baseline",
        "candidate",
    )
    assert core.alternating_order(("baseline", "candidate"), 1) == (
        "candidate",
        "baseline",
    )
    assert core.median([4.0, 1.0, 2.0, 3.0]) == 2.5


def test_missing_real_input_tells_agent_to_ask_user(core) -> None:
    with pytest.raises(core.BenchmarkConfigurationError) as exc_info:
        core.require_local_directory(
            explicit=None,
            config={},
            config_key="dictionary_root",
            description="real dictionary root",
        )

    message = str(exc_info.value)
    assert "Ask the user" in message
    assert "inputs.dictionary_root" in message


def test_timed_command_is_bounded(core) -> None:
    result = core.run_command(
        [sys.executable, "-c", "import time; time.sleep(2)"],
        timeout_seconds=0.05,
    )

    assert result.timed_out is True
    assert result.returncode is None
    assert result.elapsed_seconds < 1.5


def test_completed_run_can_be_found_by_cache_key(core, tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    manifest = archive / "runs" / "epub" / "run-id" / "run.json"
    core.write_json(manifest, {"status": "completed"})
    core.register_run(
        archive,
        suite="epub",
        run_id="run-id",
        cache_key="cache-key",
        status="completed",
        manifest_path=manifest,
    )

    found = core.find_reusable_run(archive, suite="epub", cache_key="cache-key")

    assert found is not None
    assert found["run_id"] == "run-id"


def test_mdict_adapter_interleaves_implementations_per_file(
    core, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mdict_adapter = importlib.import_module("_mdict_adapter")
    assert sys.modules.get("mdict") is not mdict_adapter
    input_root = tmp_path / "dictionaries"
    input_root.mkdir()
    first = input_root / "first.mdx"
    second = input_root / "second.mdx"
    first.write_bytes(b"a")
    second.write_bytes(b"bb")
    run_directory = tmp_path / "run"
    run_directory.mkdir()
    core.write_json(
        run_directory / "input-manifest.json",
        core.build_input_manifest([(path.name, path) for path in (first, second)]),
    )
    calls: list[tuple[str, str]] = []

    def fake_worker_result(**kwargs):
        path = kwargs["path"]
        label = kwargs["label"]
        calls.append((path.name, label))
        stat = path.stat()
        return {
            "status": "ok",
            "implementation": label,
            "revision": kwargs["revision"],
            "relative_path": path.relative_to(input_root).as_posix(),
            "suffix": path.suffix.lower(),
            "size": stat.st_size,
            "mtime_ns": stat.st_mtime_ns,
            "record_count": 1,
            "total_seconds": 1.0,
        }

    monkeypatch.setattr(mdict_adapter, "_worker_result", fake_worker_result)

    artifacts = mdict_adapter.MdictAdapter().run(
        run_directory=run_directory,
        input_root=input_root,
        baseline_ref="baseline",
        candidate_ref="candidate",
        options={"file_timeout_seconds": 1.0, "reference_readmdict": False},
    )

    assert calls == [
        ("first.mdx", "baseline"),
        ("first.mdx", "candidate"),
        ("second.mdx", "candidate"),
        ("second.mdx", "baseline"),
    ]
    assert artifacts["comparison"] == "comparison.json"
    assert (run_directory / "comparison.json").is_file()


def test_cli_lists_empty_local_archive(tmp_path: Path) -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_ROOT / "run_ab.py"),
            "--archive-root",
            str(tmp_path),
            "list",
        ],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )

    assert json.loads(result.stdout) == {"schema_version": 1, "runs": []}


def test_cli_exposes_epub_reference_without_git_baseline() -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_ROOT / "run_ab.py"),
            "epub-reference",
            "--help",
        ],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )

    assert "--calibre-debug" in result.stdout
    assert "--sample-manifest" in result.stdout
    assert "--baseline-ref" not in result.stdout


def test_cli_requests_missing_real_dictionary_root(tmp_path: Path) -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_ROOT / "run_ab.py"),
            "--archive-root",
            str(tmp_path),
            "mdict",
            "--baseline-ref",
            "HEAD",
        ],
        cwd=REPO_ROOT,
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )

    assert result.returncode == 2
    assert "Ask the user" in result.stderr
    assert "dictionary_root" in result.stderr


def test_public_benchmark_material_has_no_machine_specific_literals() -> None:
    absolute_windows_path = re.compile(r"[A-Za-z]:\\")
    absolute_posix_home = re.compile(r"/(?:Users|home)/[^/<\s]+", re.IGNORECASE)
    fixed_revision = re.compile(
        r"(?:baseline|candidate)[^\n]{0,80}[\"'][0-9a-f]{7,40}[\"']",
        re.IGNORECASE,
    )
    private_literals: set[str] = set()
    local_root = REPO_ROOT / ".local" / "benchmarks"
    config_path = local_root / "config.toml"
    if config_path.is_file():
        with config_path.open("rb") as stream:
            config = tomllib.load(stream)
        for section in ("inputs", "baselines", "candidates"):
            for value in (config.get(section) or {}).values():
                text = str(value)
                if text not in {"current", "worktree"}:
                    private_literals.add(text)
                    private_literals.add(Path(text).name)
    for manifest_path in (local_root / "runs").glob("**/run.json"):
        private_literals.update(
            re.findall(r"\b[0-9a-f]{40}\b", manifest_path.read_text(encoding="utf-8"))
        )

    for path in PUBLIC_BENCHMARK_FILES:
        content = path.read_text(encoding="utf-8")
        assert not absolute_windows_path.search(content), path
        assert not absolute_posix_home.search(content), path
        assert not fixed_revision.search(content), path
        for literal in private_literals:
            assert literal not in content, f"{literal!r} leaked into {path}"
