from __future__ import annotations

import importlib
import json
import re
import subprocess
import sys
import tomllib
from concurrent.futures import Future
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
def epub_compare_module():
    sys.path.insert(0, str(BENCHMARK_ROOT))
    try:
        yield importlib.import_module("_epub_compare")
    finally:
        sys.path.remove(str(BENCHMARK_ROOT))
        sys.modules.pop("_epub_compare", None)


@pytest.fixture(scope="module")
def epub_reference_module():
    sys.path.insert(0, str(BENCHMARK_ROOT))
    try:
        yield importlib.import_module("epub_reference")
    finally:
        sys.path.remove(str(BENCHMARK_ROOT))
        sys.modules.pop("epub_reference", None)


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


def test_epub_compare_treats_index_collapse_and_new_errors_as_regressions(
    epub_compare_module,
):
    def unit(index: int) -> dict:
        return {
            "source_id": f"epub:book@u6:{index}",
            "unit_index": index,
            "title": f"Unit {index}",
            "detail_json": {"document_path": f"Text/{index}.xhtml"},
        }

    def book(filename: str, count: int, quality: str = "ready") -> dict:
        return {
            "kind": "book",
            "filename": filename,
            "sha256": filename,
            "article_count": 1,
            "parse_seconds": 1.0,
            "parse_report": {"quality_status": quality},
            "articles": [],
            "index_entries": [unit(index) for index in range(count)],
            "toc": [],
            "assets": {},
        }

    old_books = {
        "fourteen.epub": book("fourteen.epub", 14),
        "one-sixty-one.epub": book("one-sixty-one.epub", 161),
        "new-error.epub": book("new-error.epub", 1),
    }
    new_books = {
        "fourteen.epub": book("fourteen.epub", 0, "degraded"),
        "one-sixty-one.epub": book("one-sixty-one.epub", 0),
        "new-error.epub": {
            **book("new-error.epub", 0),
            "error_type": "RuntimeError",
            "error": "candidate failed",
        },
    }
    old_run = {
        "summary": {"input_count": 3},
        "completed": {},
        "books": old_books,
    }
    new_run = {
        "summary": {"input_count": 3},
        "completed": {},
        "books": new_books,
    }

    report = epub_compare_module._build_report(old_run, new_run)
    markdown = epub_compare_module._markdown(
        report, baseline_label="old", candidate_label="new"
    )

    assert report["books"][0]["changed"] is True
    assert report["summary"]["old_index_entry_count"] == 176
    assert report["summary"]["new_index_entry_count"] == 0
    assert report["summary"]["index_count_drop_book_count"] == 2
    assert report["summary"]["index_unmatched_old_count"] == 175
    assert report["summary"]["zero_index_regression_count"] == 2
    assert report["summary"]["new_error_regression_count"] == 1
    assert report["summary"]["quality_regression_count"] == 1
    assert report["summary"]["regression_book_count"] == 3
    assert epub_compare_module._comparison_outcome(
        report["summary"], assert_no_regressions=False
    ) == ("completed_with_failures", 0)
    assert epub_compare_module._comparison_outcome(
        report["summary"], assert_no_regressions=True
    ) == ("failed", 1)
    assert "14→0" in markdown
    assert "161→0" in markdown
    assert "new-error.epub" in markdown


def test_epub_compare_requires_model_bump_for_durable_identity_change(
    epub_compare_module,
):
    def unit(source_id: str, version: int) -> dict:
        return {
            "source_id": source_id,
            "unit_index": 0,
            "title": "Chapter",
            "detail_json": {
                "document_path": "Text/chapter.xhtml",
                "unit_model_version": version,
                "physical_sentence_start": 0,
                "physical_sentence_end": 3,
            },
        }

    def run(entry: dict) -> dict:
        book = {
            "kind": "book",
            "filename": "book.epub",
            "sha256": "same",
            "article_count": 1,
            "parse_seconds": 1.0,
            "parse_report": {"quality_status": "ready"},
            "articles": [],
            "index_entries": [entry],
            "toc": [],
            "assets": {},
        }
        return {
            "summary": {"input_count": 1},
            "completed": {},
            "books": {"book.epub": book},
        }

    same_version = epub_compare_module._build_report(
        run(unit("epub:old-book@u6:0", 6)),
        run(unit("epub:new-book@u6:0", 6)),
    )
    bumped_version = epub_compare_module._build_report(
        run(unit("epub:book@u6:0", 6)),
        run(unit("epub:book@u7:0", 7)),
    )

    assert same_version["summary"]["durable_identity_change_book_count"] == 1
    assert same_version["summary"]["unversioned_identity_change_book_count"] == 1
    assert same_version["books"][0]["index"]["model_version_bumped"] is False
    assert (
        "durable_identity_change_without_model_version_bump"
        in same_version["books"][0]["regression_reasons"]
    )
    assert same_version["summary"]["regression_book_count"] == 1

    assert bumped_version["summary"]["durable_identity_change_book_count"] == 1
    assert bumped_version["summary"]["unversioned_identity_change_book_count"] == 0
    assert bumped_version["books"][0]["index"]["model_version_bumped"] is True
    assert bumped_version["summary"]["regression_book_count"] == 0


def test_epub_compare_matches_heading_splits_by_physical_range(epub_compare_module):
    import copy

    units = [
        {
            "source_id": f"epub:book@u8:{index}",
            "detail_json": {
                "document_path": "chapter.xhtml",
                "physical_sentence_start": index * 10,
                "physical_sentence_end": (index + 1) * 10,
                "unit_model_version": 8,
            },
        }
        for index in range(3)
    ]
    unchanged = epub_compare_module._compare_units(units, copy.deepcopy(units))
    assert unchanged["unchanged_count"] == 3
    assert not unchanged["durable_identity_changed"]
    changed = copy.deepcopy(units)
    changed[1]["detail_json"]["physical_sentence_end"] = 21
    assert epub_compare_module._compare_units(units, changed)[
        "durable_identity_changed"
    ]
    changed = copy.deepcopy(units)
    changed[1]["source_id"] = "epub:different@u8:1"
    assert epub_compare_module._compare_units(units, changed)["source_id_changed"]


def test_epub_reference_summary_surfaces_quality_and_zero_index_books(
    epub_reference_module,
):
    books = [
        {
            "aliases": ["corpus/degraded.epub"],
            "execution_status": "completed",
            "fidelity_status": "fail",
            "unit_count": 1,
            "elapsed_seconds": 1.0,
            "calibre_prepare_seconds": 0.5,
            "parse_quality": {
                "quality_status": "degraded",
                "metrics": {"useful_unit_count": 0},
            },
            "comparison": {
                "gates": {"parsed_articles_without_index_entries": 1},
                "lost_semantics": {},
                "source_text_similarity": {
                    "matching_token_count": 1,
                    "reference_token_count": 1,
                    "reference_coverage": 1.0,
                },
                "calibre_text_similarity": {
                    "matching_token_count": 1,
                    "reference_token_count": 1,
                    "reference_coverage": 1.0,
                },
                "production_projection": {
                    "article_count": 1,
                    "index_entry_count": 0,
                    "raw_image_count": 0,
                },
            },
        },
        {
            "aliases": ["corpus/calibre-failed.epub"],
            "execution_status": "calibre_failed",
            "fidelity_status": "not_run",
            "elapsed_seconds": 0.25,
            "error_type": "CalibreRenderError",
            "error": "failed",
        },
    ]

    summary = epub_reference_module._summary(
        inputs=[("first", Path("first.epub")), ("second", Path("second.epub"))],
        inventory=[{"aliases": ["first"]}, {"aliases": ["second"]}],
        selected=[{"aliases": ["first"]}, {"aliases": ["second"]}],
        books=books,
        elapsed_seconds=2.0,
    )
    markdown = epub_reference_module._markdown(
        summary, books, calibre_version="calibre 1"
    )

    assert summary["quality_status_counts"] == {"degraded": 1}
    assert summary["zero_useful_count"] == 1
    assert summary["zero_index_candidate_count"] == 1
    assert summary["execution_failure_count"] == 1
    assert summary["hard_failure_count"] == 2
    assert "## Parse quality" in markdown
    assert "## Zero-useful or zero-index books" in markdown
    assert "corpus/degraded.epub" in markdown
    assert "Articles" in markdown
    assert "Index entries" in markdown


def test_epub_reference_strict_and_exploratory_outcomes(epub_reference_module):
    clean = {"hard_failure_count": 0}
    red = {"hard_failure_count": 2}

    assert epub_reference_module._reference_run_outcome(clean, assert_gates=False) == (
        "completed",
        0,
    )
    assert epub_reference_module._reference_run_outcome(red, assert_gates=False) == (
        "completed_with_failures",
        0,
    )
    assert epub_reference_module._reference_run_outcome(red, assert_gates=True) == (
        "failed",
        1,
    )


def test_epub_reference_archived_comparison_accepts_matching_exceptions_and_rejects_index_change(
    epub_reference_module,
    tmp_path: Path,
) -> None:
    baseline = tmp_path / "baseline"
    candidate = tmp_path / "candidate"
    baseline.mkdir()
    candidate.mkdir()

    compatibility = {
        "schema_version": 1,
        "content_block_projection_sha256": "a" * 64,
        "article_projection_sha256": "b" * 64,
        "production_index_projection_sha256": "c" * 64,
        "indexed_text_sha256": "d" * 64,
        "indexed_unit_text_hashes": [
            {"source_id": "epub:book@u7:0", "sha256": "e" * 64}
        ],
        "indexed_image_sequence_sha256": "f" * 64,
        "legacy_migration_sha256": "1" * 64,
        "category_labels": ["profile:prose"],
        "category_labels_sha256": "2" * 64,
        "counts": {"article_count": 1, "index_entry_count": 1},
    }
    resource_baseline = {
        "wall_seconds": 80.0,
        "peak_rss_bytes": 900 * 1024 * 1024,
        "artifact_envelope_bytes": 200 * 1024 * 1024,
    }
    resource_candidate = {
        "wall_seconds": 40.0,
        "peak_rss_bytes": 400 * 1024 * 1024,
        "artifact_envelope_bytes": 30 * 1024 * 1024,
    }
    passing = {
        "sha256": "a" * 64,
        "aliases": ["corpus/book.epub"],
        "execution_status": "completed",
        "fidelity_status": "pass",
        "source": {"digest": "source"},
        "calibre": {"digest": "calibre"},
        "noquitlingo": {"digest": "provenance-can-change"},
        "compatibility": compatibility,
    }
    exception = {
        "sha256": "b" * 64,
        "aliases": ["corpus/broken.epub"],
        "execution_status": "calibre_failed",
        "fidelity_status": "not_run",
        "error_type": "CalibreRenderError",
    }

    def write_run(path: Path, books: list[dict]) -> None:
        (path / "comparison.json").write_text(
            json.dumps(
                {
                    "ledger_schema_version": 4,
                    "normalization_schema_version": 5,
                    "calibre_version": "calibre 9",
                }
            ),
            encoding="utf-8",
        )
        (path / "books.jsonl").write_text(
            "".join(json.dumps(book, sort_keys=True) + "\n" for book in books),
            encoding="utf-8",
        )

    write_run(
        baseline,
        [{**passing, "candidate_resources": resource_baseline}, exception],
    )
    write_run(
        candidate,
        [
            {
                **passing,
                "noquitlingo": {"digest": "different-neutral-provenance"},
                "candidate_resources": resource_candidate,
            },
            exception,
        ],
    )

    clean = epub_reference_module.compare_archived_reference_runs(baseline, candidate)

    assert clean["status"] == "pass"
    assert clean["summary"]["unchanged_count"] == 1
    assert clean["summary"]["matching_exception_count"] == 1
    assert clean["summary"]["regression_count"] == 0
    assert (candidate / "baseline-comparison.md").is_file()

    changed_compatibility = {
        **compatibility,
        "production_index_projection_sha256": "9" * 64,
    }
    write_run(
        candidate,
        [
            {
                **passing,
                "compatibility": changed_compatibility,
                "candidate_resources": resource_candidate,
            },
            exception,
        ],
    )

    changed = epub_reference_module.compare_archived_reference_runs(baseline, candidate)

    assert changed["status"] == "fail"
    assert changed["summary"]["regression_count"] == 1
    assert changed["summary"]["component_change_counts"] == {
        "production_index_projection_sha256": 1
    }
    assert changed["regressions"][0]["reasons"] == [
        "production_index_projection_sha256"
    ]


def test_epub_reference_parallel_runner_uses_spawn_processes_and_file_handoff(
    epub_reference_module,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_directory = tmp_path / "run"
    run_directory.mkdir()
    selected = [
        {
            "sha256": "a" * 64,
            "size": 1,
            "aliases": ["corpus/a.epub"],
            "path": tmp_path / "a.epub",
        },
        {
            "sha256": "b" * 64,
            "size": 2,
            "aliases": ["corpus/b.epub"],
            "path": tmp_path / "b.epub",
        },
    ]
    receipts: list[dict] = []
    executor_options: dict = {}

    def fake_run_book(item, **kwargs):
        assert kwargs == {"probe": "value"}
        return {
            "sha256": item["sha256"],
            "size": item["size"],
            "aliases": item["aliases"],
            "execution_status": "completed",
            "fidelity_status": "pass",
            "elapsed_seconds": float(item["size"]),
            "comparison": {"large": "payload"},
        }

    class FakeProcessPoolExecutor:
        def __init__(self, *, max_workers, mp_context):
            executor_options.update(
                max_workers=max_workers,
                start_method=mp_context.get_start_method(),
            )

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, traceback):
            return False

        def submit(self, func, *args, **kwargs):
            future = Future()
            try:
                receipt = func(*args, **kwargs)
            except BaseException as exc:  # pragma: no cover - Future plumbing
                future.set_exception(exc)
            else:
                receipts.append(receipt)
                future.set_result(receipt)
            return future

    monkeypatch.setattr(epub_reference_module, "_run_book", fake_run_book)
    monkeypatch.setattr(
        epub_reference_module,
        "ProcessPoolExecutor",
        FakeProcessPoolExecutor,
    )

    books = epub_reference_module._run_books_in_processes(
        selected=selected,
        run_directory=run_directory,
        jobs=2,
        worker_kwargs={"probe": "value"},
    )

    assert executor_options == {"max_workers": 2, "start_method": "spawn"}
    assert [book["sha256"] for book in books] == ["a" * 64, "b" * 64]
    assert all("comparison" not in receipt for receipt in receipts)
    assert all(
        set(receipt) == epub_reference_module._WORKER_RECEIPT_FIELDS
        for receipt in receipts
    )
    assert not (run_directory / "worker-results").exists()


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
    assert "--assert-gates" in result.stdout
    assert "--baseline-ref" not in result.stdout


def test_cli_exposes_epub_no_regression_assertion() -> None:
    result = subprocess.run(
        [sys.executable, str(BENCHMARK_ROOT / "run_ab.py"), "epub", "--help"],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )

    assert "--assert-no-regressions" in result.stdout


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
