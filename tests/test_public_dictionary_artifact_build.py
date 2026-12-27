from __future__ import annotations

import json
import hashlib
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from noquitlingo_dictionary.artifacts import DictionarySourceRegistry
import scripts.build_public_dictionary_artifacts as public_build
from scripts.audit_public_dictionary_release import audit_public_release
from scripts.build_public_dictionary_artifacts import (
    build_public_artifacts,
    inspect_public_artifact_root,
    main,
)


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _write_ecdict_source(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.execute(
        """
        CREATE TABLE stardict (
            id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL UNIQUE,
            word VARCHAR(64) COLLATE NOCASE NOT NULL UNIQUE,
            sw VARCHAR(64) COLLATE NOCASE NOT NULL,
            phonetic VARCHAR(64),
            definition TEXT,
            translation TEXT,
            pos VARCHAR(16),
            collins INTEGER DEFAULT(0),
            oxford INTEGER DEFAULT(0),
            tag VARCHAR(64),
            bnc INTEGER DEFAULT(NULL),
            frq INTEGER DEFAULT(NULL),
            exchange TEXT,
            detail TEXT,
            audio TEXT
        )
        """
    )
    conn.execute("CREATE INDEX sd_1 ON stardict (word collate nocase)")
    conn.execute("CREATE INDEX stardict_3 ON stardict (sw, word collate nocase)")
    conn.execute(
        """
        INSERT INTO stardict
        (id, word, sw, phonetic, definition, translation, pos, collins, oxford,
         tag, bnc, frq, exchange, detail, audio)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            1,
            "run",
            "run",
            "run",
            "v. move quickly on foot",
            "to move quickly",
            "v:100",
            5,
            1,
            "zk",
            208,
            202,
            "p:ran/i:running/3:runs",
            None,
            "",
        ),
    )
    conn.commit()
    conn.close()


def _write_wiktextract_jsonl(path: Path) -> None:
    records = [
        {
            "word": "beautiful",
            "lang_code": "en",
            "pos": "adj",
            "forms": [{"form": "more beautiful", "tags": ["comparative"]}],
            "senses": [{"glosses": ["Possessing beauty."]}],
        },
        {
            "word": "run",
            "lang_code": "en",
            "pos": "verb",
            "forms": [{"form": "running", "tags": ["participle"]}],
            "sounds": [{"ipa": "/run/"}],
            "senses": [
                {
                    "glosses": ["To move quickly."],
                    "examples": [{"text": "Run fast."}],
                    "synonyms": [{"word": "sprint"}],
                }
            ],
            "translations": [{"lang_code": "cmn", "word": "run-cn"}],
        },
    ]
    path.write_text(
        "\n".join(json.dumps(record) for record in records),
        encoding="utf-8",
    )


def _build_args(tmp_path: Path, **overrides):
    values = {
        "output_root": tmp_path / "public-free",
        "source": ["free_ecdict"],
        "ecdict_source_db": None,
        "wiktextract_jsonl": None,
        "word": None,
        "ecdict_limit": None,
        "wiktextract_limit_records": None,
        "wiktextract_limit_entries": None,
        "translation_lang_code": ["cmn"],
        "progress_every": None,
        "preflight_only": False,
        "reuse_existing": False,
        "release_candidate": False,
        "min_free_disk_bytes": 0,
        "skip_compile": False,
        "skip_validation": True,
        "skip_benchmark": True,
        "fail_on_coverage": False,
        "fail_on_validation_completeness": False,
        "fail_on_benchmark_corpus_diversity": False,
        "use_artifact_sample_words": False,
        "artifact_word_sample_size": 8,
        "artifact_miss_word": "nonexistentwordzz",
        "benchmark_repeat": 1,
        "benchmark_concurrency": 1,
        "report_json": tmp_path / "public-report.json",
        "validation_json": tmp_path / "validation.json",
        "benchmark_json": tmp_path / "benchmark.json",
        "deployment_manifest_json": None,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


async def _build_ecdict_public_release_fixture(tmp_path: Path) -> tuple[Path, dict]:
    ecdict_source = tmp_path / "stardict.db"
    _write_ecdict_source(ecdict_source)
    args = _build_args(
        tmp_path,
        ecdict_source_db=ecdict_source,
        skip_validation=False,
        skip_benchmark=False,
        fail_on_coverage=True,
        fail_on_validation_completeness=True,
        fail_on_benchmark_corpus_diversity=True,
    )
    report = await build_public_artifacts(args)
    return args.output_root, report


@pytest.mark.asyncio
async def test_build_public_dictionary_artifacts_smoke(tmp_path: Path):
    ecdict_source = tmp_path / "stardict.db"
    wiktextract_jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "public-free"
    _write_ecdict_source(ecdict_source)
    _write_wiktextract_jsonl(wiktextract_jsonl)

    report = await build_public_artifacts(
        SimpleNamespace(
            output_root=output_root,
            source=["free_ecdict", "free_wiktextract_en"],
            ecdict_source_db=ecdict_source,
            wiktextract_jsonl=wiktextract_jsonl,
            word=None,
            ecdict_limit=None,
            wiktextract_limit_records=None,
            wiktextract_limit_entries=None,
            translation_lang_code=["cmn"],
            progress_every=None,
            skip_compile=False,
            skip_validation=False,
            skip_benchmark=False,
            fail_on_coverage=True,
            use_artifact_sample_words=False,
            artifact_word_sample_size=8,
            artifact_miss_word="nonexistentwordzz",
            benchmark_repeat=1,
            benchmark_concurrency=2,
            report_json=tmp_path / "public-report.json",
            validation_json=tmp_path / "validation.json",
            benchmark_json=tmp_path / "benchmark.json",
            deployment_manifest_json=None,
            fail_on_benchmark_corpus_diversity=False,
        )
    )

    registry_json = json.loads((output_root / "registry.json").read_text("utf-8"))
    deployment_manifest_path = output_root / "deployment-manifest.json"
    deployment_manifest = json.loads(deployment_manifest_path.read_text("utf-8"))
    registry = DictionarySourceRegistry(output_root)
    ecdict_hit = await registry.lookup("free_ecdict", "run")
    wiki_hit = await registry.lookup("free_wiktextract_en", "beautiful")

    assert report["status"] == "ok"
    assert report["selected_sources"] == ["free_ecdict", "free_wiktextract_en"]
    assert {item["source_id"] for item in report["public_checks"]} == {
        "free_ecdict",
        "free_wiktextract_en",
    }
    assert all(item["checks_passed"] for item in report["public_checks"])
    assert report["validation"]["coverage_failed"] is False
    assert report["validation"]["completeness_failed"] is False
    assert report["benchmark"]["corpus_diversity_failed"] is False
    assert report["benchmark"]["corpus_diversity"]["passed"] is True
    assert set(report["benchmark"]["sources"]) == {
        "free_ecdict",
        "free_wiktextract_en",
    }
    assert [item["source_id"] for item in registry_json["sources"]] == [
        "free_ecdict",
        "free_wiktextract_en",
    ]
    assert report["deployment_manifest_json"] == str(deployment_manifest_path)
    assert deployment_manifest["build_status"] == "ok"
    assert deployment_manifest["public_contract"] == {
        "source_kinds": ["free"],
        "required_capabilities": ["entry"],
        "forbidden_capabilities": ["html"],
        "entry_only": True,
        "no_public_html": True,
        "no_raw_sources": True,
        "redistributable_only": True,
        "per_source_lookup": True,
        "expected_source_versions": {
            "free_ecdict": {
                "compiler_version": "ecdict.v3",
                "parser_version": "ecdict.v3",
            },
            "free_wiktextract_en": {
                "compiler_version": "wiktextract.v4",
                "parser_version": "wiktextract.v4",
            },
        },
    }
    deployable_files = {
        item["path"]: item for item in deployment_manifest["deployable_files"]
    }
    assert set(deployable_files) == {
        "free_ecdict/dictionary.db",
        "free_ecdict/manifest.json",
        "free_ecdict/LICENSE.md",
        "free_ecdict/NOTICE.md",
        "free_wiktextract_en/dictionary.db",
        "free_wiktextract_en/manifest.json",
        "free_wiktextract_en/LICENSE.md",
        "free_wiktextract_en/NOTICE.md",
        "registry.json",
    }
    for relative_path, item in deployable_files.items():
        file_path = output_root / relative_path
        assert item["size_bytes"] == file_path.stat().st_size
        assert item["sha256"] == _sha256_file(file_path)
    assert deployment_manifest["total_deployable_size_bytes"] == sum(
        item["size_bytes"] for item in deployable_files.values()
    )
    assert ecdict_hit.found is True
    assert wiki_hit.found is True


@pytest.mark.asyncio
async def test_public_release_audit_passes_for_public_build(tmp_path: Path):
    output_root, build_report = await _build_ecdict_public_release_fixture(tmp_path)

    audit_report = audit_public_release(
        SimpleNamespace(
            artifact_root=output_root,
            deployment_manifest_json=None,
            build_report_json=None,
            validation_json=None,
            benchmark_json=None,
            source=None,
            output_json=tmp_path / "release-audit.json",
        )
    )

    stored_audit = json.loads((tmp_path / "release-audit.json").read_text("utf-8"))

    assert build_report["status"] == "ok"
    assert audit_report["status"] == "ok"
    assert audit_report["issues"] == []
    assert stored_audit["status"] == "ok"
    assert audit_report["deployable_file_count"] == 5


@pytest.mark.asyncio
async def test_public_release_audit_rejects_tampered_artifact(
    tmp_path: Path,
):
    output_root, _ = await _build_ecdict_public_release_fixture(tmp_path)
    with (output_root / "free_ecdict" / "dictionary.db").open("ab") as handle:
        handle.write(b"tampered")

    audit_report = audit_public_release(
        SimpleNamespace(
            artifact_root=output_root,
            deployment_manifest_json=None,
            build_report_json=None,
            validation_json=None,
            benchmark_json=None,
            source=None,
            output_json=tmp_path / "release-audit.json",
        )
    )
    issue_codes = {issue["code"] for issue in audit_report["issues"]}

    assert audit_report["status"] == "failed"
    assert "deployment_manifest_deployable_size_mismatch" in issue_codes
    assert "deployment_manifest_deployable_sha256_mismatch" in issue_codes


@pytest.mark.asyncio
async def test_public_release_audit_rejects_raw_file_in_artifact_root(
    tmp_path: Path,
):
    output_root, _ = await _build_ecdict_public_release_fixture(tmp_path)
    (output_root / "free_ecdict" / "raw.jsonl").write_text("{}", encoding="utf-8")

    audit_report = audit_public_release(
        SimpleNamespace(
            artifact_root=output_root,
            deployment_manifest_json=None,
            build_report_json=None,
            validation_json=None,
            benchmark_json=None,
            source=None,
            output_json=tmp_path / "release-audit.json",
        )
    )
    issue_codes = {issue["code"] for issue in audit_report["issues"]}

    assert audit_report["status"] == "failed"
    assert "artifact_tree_raw_file_forbidden" in issue_codes
    assert "artifact_tree_unexpected_file" in issue_codes
    assert any(
        issue["code"] == "public_source_check_failed"
        and issue["issue"] == "forbidden_raw_file:raw.jsonl"
        for issue in audit_report["issues"]
    )


@pytest.mark.asyncio
async def test_build_public_wiktextract_limited_smoke_uses_artifact_words(
    tmp_path: Path,
):
    wiktextract_jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "public-free"
    _write_wiktextract_jsonl(wiktextract_jsonl)

    report = await build_public_artifacts(
        SimpleNamespace(
            output_root=output_root,
            source=["free_wiktextract_en"],
            ecdict_source_db=None,
            wiktextract_jsonl=wiktextract_jsonl,
            word=None,
            ecdict_limit=None,
            wiktextract_limit_records=None,
            wiktextract_limit_entries=1,
            translation_lang_code=["cmn"],
            progress_every=None,
            skip_compile=False,
            skip_validation=False,
            skip_benchmark=False,
            fail_on_coverage=True,
            use_artifact_sample_words=True,
            artifact_word_sample_size=2,
            artifact_miss_word="nonexistentwordzz",
            benchmark_repeat=1,
            benchmark_concurrency=2,
            report_json=tmp_path / "public-report.json",
            validation_json=tmp_path / "validation.json",
            benchmark_json=tmp_path / "benchmark.json",
            deployment_manifest_json=None,
            fail_on_benchmark_corpus_diversity=False,
        )
    )

    registry = DictionarySourceRegistry(output_root)
    sampled_hit = await registry.lookup("free_wiktextract_en", report["words"][0])

    assert report["status"] == "ok"
    assert report["selected_sources"] == ["free_wiktextract_en"]
    assert report["words"][-1] == "nonexistentwordzz"
    assert len(report["words"]) == 2
    assert report["public_checks"][0]["entry_count"] == 1
    assert report["validation"]["coverage_failed"] is False
    assert report["validation"]["completeness_failed"] is False
    assert report["benchmark"]["corpus_diversity_failed"] is True
    assert sampled_hit.found is True


@pytest.mark.asyncio
async def test_build_public_artifacts_can_fail_on_narrow_benchmark_corpus(
    tmp_path: Path,
):
    wiktextract_jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "public-free"
    _write_wiktextract_jsonl(wiktextract_jsonl)

    report = await build_public_artifacts(
        SimpleNamespace(
            output_root=output_root,
            source=["free_wiktextract_en"],
            ecdict_source_db=None,
            wiktextract_jsonl=wiktextract_jsonl,
            word=None,
            ecdict_limit=None,
            wiktextract_limit_records=None,
            wiktextract_limit_entries=1,
            translation_lang_code=["cmn"],
            progress_every=None,
            skip_compile=False,
            skip_validation=False,
            skip_benchmark=False,
            fail_on_coverage=True,
            use_artifact_sample_words=True,
            artifact_word_sample_size=1,
            artifact_miss_word="nonexistentwordzz",
            benchmark_repeat=1,
            benchmark_concurrency=1,
            report_json=tmp_path / "public-report.json",
            validation_json=tmp_path / "validation.json",
            benchmark_json=tmp_path / "benchmark.json",
            deployment_manifest_json=None,
            fail_on_benchmark_corpus_diversity=True,
        )
    )

    assert report["status"] == "failed"
    assert report["benchmark"]["corpus_diversity_failed"] is True
    assert (
        "short_simple_words"
        in (report["benchmark"]["corpus_diversity"]["missing_categories"])
    )


@pytest.mark.asyncio
async def test_build_public_artifacts_can_fail_on_validation_completeness(
    tmp_path: Path,
):
    ecdict_source = tmp_path / "stardict.db"
    output_root = tmp_path / "public-free"
    _write_ecdict_source(ecdict_source)

    report = await build_public_artifacts(
        SimpleNamespace(
            output_root=output_root,
            source=["free_ecdict"],
            ecdict_source_db=ecdict_source,
            wiktextract_jsonl=None,
            word=["missing"],
            ecdict_limit=None,
            wiktextract_limit_records=None,
            wiktextract_limit_entries=None,
            translation_lang_code=["cmn"],
            progress_every=None,
            skip_compile=False,
            skip_validation=False,
            skip_benchmark=True,
            fail_on_coverage=True,
            use_artifact_sample_words=False,
            artifact_word_sample_size=8,
            artifact_miss_word="nonexistentwordzz",
            benchmark_repeat=1,
            benchmark_concurrency=1,
            report_json=tmp_path / "public-report.json",
            validation_json=tmp_path / "validation.json",
            benchmark_json=tmp_path / "benchmark.json",
            deployment_manifest_json=None,
            fail_on_benchmark_corpus_diversity=False,
            fail_on_validation_completeness=True,
        )
    )

    assert report["status"] == "failed"
    assert report["validation"]["coverage_failed"] is False
    assert report["validation"]["completeness_failed"] is True
    assert report["validation"]["completeness_failures"] == [
        {"source_id": "free_ecdict", "type": "no_entry_hits_validated"}
    ]


def test_public_artifact_inspection_rejects_html_and_raw_source(tmp_path: Path):
    source_dir = tmp_path / "free_ecdict"
    source_dir.mkdir()
    (source_dir / "dictionary.db").write_bytes(b"sqlite")
    (source_dir / "raw.jsonl").write_text("{}", encoding="utf-8")
    (source_dir / "manifest.json").write_text(
        json.dumps(
            {
                "source_id": "free_ecdict",
                "display_name": "ECDICT",
                "kind": "free",
                "format": "fixture",
                "artifact_file": "dictionary.db",
                "capabilities": ["entry", "html"],
                "license": {"name": "Fixture", "redistributable": True},
            }
        ),
        encoding="utf-8",
    )

    [inspection] = inspect_public_artifact_root(tmp_path, ["free_ecdict"])

    assert inspection.checks_passed is False
    assert "html_capability_not_public" in inspection.issues
    assert "unexpected_file:raw.jsonl" in inspection.issues
    assert "forbidden_raw_file:raw.jsonl" in inspection.issues


@pytest.mark.asyncio
async def test_public_build_preflight_only_reports_missing_source(
    tmp_path: Path,
):
    report = await build_public_artifacts(
        _build_args(
            tmp_path,
            ecdict_source_db=tmp_path / "missing-stardict.db",
            preflight_only=True,
        )
    )

    report_json = json.loads((tmp_path / "public-report.json").read_text("utf-8"))

    assert report["status"] == "failed"
    assert report["registry_path"] is None
    assert report["compile"] == {}
    assert report["public_checks"] == []
    assert "free_ecdict:source_input_missing:" in report["preflight"]["issues"][0]
    assert report_json["preflight"]["failed"] is True


def test_public_build_cli_preflight_only_success_exit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    ecdict_source = tmp_path / "stardict.db"
    _write_ecdict_source(ecdict_source)

    monkeypatch.setattr(
        public_build,
        "parse_args",
        lambda: _build_args(
            tmp_path,
            ecdict_source_db=ecdict_source,
            preflight_only=True,
            release_candidate=True,
            skip_validation=False,
            skip_benchmark=False,
            fail_on_coverage=True,
            fail_on_validation_completeness=True,
            fail_on_benchmark_corpus_diversity=True,
        ),
    )

    assert main() == 0


@pytest.mark.asyncio
async def test_public_build_release_candidate_rejects_incomplete_gates(
    tmp_path: Path,
):
    ecdict_source = tmp_path / "stardict.db"
    _write_ecdict_source(ecdict_source)

    report = await build_public_artifacts(
        _build_args(
            tmp_path,
            ecdict_source_db=ecdict_source,
            ecdict_limit=1,
            word=["run"],
            release_candidate=True,
        )
    )

    issues = report["preflight"]["release_candidate_issues"]

    assert report["status"] == "failed"
    assert report["registry_path"] is None
    assert "ecdict_limit_not_allowed_for_release_candidate" in issues
    assert "word_filter_not_allowed_for_release_candidate" in issues
    assert "fail_on_coverage_required_for_release_candidate" in issues
    assert "fail_on_validation_completeness_required_for_release_candidate" in issues
    assert "fail_on_benchmark_corpus_diversity_required_for_release_candidate" in issues


@pytest.mark.asyncio
async def test_public_build_can_reuse_matching_existing_artifact(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    ecdict_source = tmp_path / "stardict.db"
    _write_ecdict_source(ecdict_source)

    first_report = await build_public_artifacts(
        _build_args(tmp_path, ecdict_source_db=ecdict_source)
    )

    from scripts import build_dictionary_entry_v2

    def fail_compile(*args, **kwargs):
        raise AssertionError("compile should not run when artifact is reusable")

    monkeypatch.setattr(
        build_dictionary_entry_v2, "build_source_artifacts", fail_compile
    )

    second_report = await build_public_artifacts(
        _build_args(
            tmp_path,
            ecdict_source_db=ecdict_source,
            reuse_existing=True,
        )
    )

    assert first_report["status"] == "ok"
    assert second_report["status"] == "ok"
    assert (
        second_report["preflight"]["sources"]["free_ecdict"][
            "existing_artifact_reusable"
        ]
        is True
    )
    assert second_report["compile"]["free_ecdict"]["reused_existing"] is True
    assert second_report["compile"]["free_ecdict"]["entry_count"] == 1


@pytest.mark.asyncio
async def test_public_build_does_not_reuse_stale_compiler_version(
    tmp_path: Path,
):
    ecdict_source = tmp_path / "stardict.db"
    _write_ecdict_source(ecdict_source)

    first_report = await build_public_artifacts(
        _build_args(tmp_path, ecdict_source_db=ecdict_source)
    )
    manifest_path = tmp_path / "public-free" / "free_ecdict" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["compiler_version"] = "ecdict.legacy"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    second_report = await build_public_artifacts(
        _build_args(
            tmp_path,
            ecdict_source_db=ecdict_source,
            reuse_existing=True,
        )
    )
    second_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    source_preflight = second_report["preflight"]["sources"]["free_ecdict"]

    assert first_report["status"] == "ok"
    assert second_report["status"] == "ok"
    assert source_preflight["existing_artifact_reusable"] is False
    assert source_preflight["existing_artifact_reuse_blockers"] == [
        "existing_compiler_version_mismatch:ecdict.legacy!=ecdict.v3"
    ]
    assert "reused_existing" not in second_report["compile"]["free_ecdict"]
    assert second_manifest["compiler_version"] == "ecdict.v3"
