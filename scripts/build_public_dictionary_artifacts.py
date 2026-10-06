from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import shutil
import tempfile
import os
import sqlite3
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from lumoralingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION
from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest

try:
    from scripts.benchmark_dictionary_artifacts import run_benchmark
    from scripts.validate_dictionary_artifact import run_validation
except ModuleNotFoundError:
    from benchmark_dictionary_artifacts import run_benchmark
    from validate_dictionary_artifact import run_validation


PUBLIC_SOURCE_IDS = (
    "free_ecdict",
    "free_ecdict_zh",
    "free_wiktextract_en",
    "free_wiktextract_en_zh",
    "free_wordnet_en",
    "free_opengloss_en",
)
PUBLIC_ARTIFACT_ALLOWED_FILES = {
    "manifest.json",
    "dictionary.db",
    "LICENSE.md",
    "NOTICE.md",
}
PUBLIC_FORBIDDEN_SUFFIXES = {".jsonl", ".mdx", ".mdd", ".html", ".htm"}
PUBLIC_EXPECTED_SOURCE_VERSIONS = {
    "free_ecdict": {
        "compiler_version": "ecdict.v3",
        "parser_version": "ecdict.v3",
    },
    "free_wiktextract_en": {
        "compiler_version": "wiktextract.v4",
        "parser_version": "wiktextract.v4",
    },
    "free_ecdict_zh": {"compiler_version": "ecdict.v3", "parser_version": "ecdict.v3"},
    "free_wiktextract_en_zh": {
        "compiler_version": "wiktextract.v4",
        "parser_version": "wiktextract.v4",
    },
    "free_wordnet_en": {
        "compiler_version": "wordnet.v1",
        "parser_version": "wordnet.v1",
    },
    "free_opengloss_en": {
        "compiler_version": "opengloss.v1",
        "parser_version": "opengloss.v1",
    },
}
DEFAULT_PUBLIC_WORDS = [
    "hello",
    "Hello",
    "apple",
    "book",
    "run",
    "RUN",
    "go",
    "get",
    "make",
    "take",
    "set",
    "work",
    "beautiful",
    "quickly",
    "light",
    "point",
    "spring",
    "mother-in-law",
    "well-being",
    "give up",
    "look up",
    "take off",
    "present",
    "object",
    "record",
    "minute",
    "lead",
    "wind",
    "bow",
    "children",
    "mice",
    "went",
    "better",
    "best",
    "business",
    "question",
    "problem",
    "decision",
    "attention",
    "nonexistentwordzz",
]


@dataclass(frozen=True)
class PublicSourceInspection:
    source_id: str
    manifest_path: str
    artifact_file: str
    entry_count: int | None
    artifact_size_bytes: int
    checks_passed: bool
    issues: list[str]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build and verify redistributable public dictionary artifacts"
    )
    parser.add_argument(
        "--output-root",
        type=Path,
        default=Path("dictionary-artifacts/public-free"),
    )
    parser.add_argument("--source", action="append", choices=PUBLIC_SOURCE_IDS)
    parser.add_argument("--ecdict-source-db", type=Path, default=None)
    parser.add_argument("--wiktextract-jsonl", type=Path, default=None)
    parser.add_argument("--wordnet-xml", type=Path, default=None)
    parser.add_argument("--opengloss-path", type=Path, default=None)
    parser.add_argument("--code-identity", default=None)
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--ecdict-limit", type=int, default=None)
    parser.add_argument("--wiktextract-limit-records", type=int, default=None)
    parser.add_argument("--wiktextract-limit-entries", type=int, default=None)
    parser.add_argument("--translation-lang-code", action="append", default=None)
    parser.add_argument("--progress-every", type=int, default=100000)
    parser.add_argument(
        "--preflight-only",
        action="store_true",
        help="Only inspect source inputs, existing artifacts, and release gates.",
    )
    parser.add_argument(
        "--reuse-existing",
        action="store_true",
        help=(
            "Skip compiling a selected source when its existing artifact manifest "
            "matches the current source file fingerprint."
        ),
    )
    parser.add_argument(
        "--release-candidate",
        action="store_true",
        help=(
            "Apply stricter release gates before building public artifacts. "
            "This rejects limited compiles, artifact-sampled benchmark words, "
            "disabled validation/benchmark, and missing fail gates."
        ),
    )
    parser.add_argument(
        "--min-free-disk-bytes",
        type=int,
        default=0,
        help="Fail preflight when the output volume has less free space than this.",
    )
    parser.add_argument("--skip-compile", action="store_true")
    parser.add_argument("--skip-validation", action="store_true")
    parser.add_argument("--skip-benchmark", action="store_true")
    parser.add_argument("--fail-on-coverage", action="store_true")
    parser.add_argument(
        "--fail-on-validation-completeness",
        action="store_true",
        help=(
            "Fail the public build when validation reports release completeness "
            "issues such as missing entry payloads or missing coverage metadata."
        ),
    )
    parser.add_argument(
        "--use-artifact-sample-words",
        action="store_true",
        help=(
            "Use words sampled from compiled artifacts for validation and benchmark. "
            "This is intended for limited smoke builds, not full public benchmarks."
        ),
    )
    parser.add_argument("--artifact-word-sample-size", type=int, default=8)
    parser.add_argument("--artifact-miss-word", default="nonexistentwordzz")
    parser.add_argument("--benchmark-repeat", type=int, default=3)
    parser.add_argument("--benchmark-concurrency", type=int, default=8)
    parser.add_argument(
        "--fail-on-benchmark-corpus-diversity",
        action="store_true",
        help=(
            "Fail the public build when benchmark words do not cover the "
            "required diversity categories. Keep off for small smoke builds."
        ),
    )
    parser.add_argument(
        "--report-json",
        type=Path,
        default=Path("tmp/public-dictionary-artifacts-report.json"),
    )
    parser.add_argument(
        "--validation-json",
        type=Path,
        default=Path("tmp/public-dictionary-artifact-validation.json"),
    )
    parser.add_argument(
        "--benchmark-json",
        type=Path,
        default=Path("tmp/public-dictionary-artifact-benchmark.json"),
    )
    parser.add_argument(
        "--deployment-manifest-json",
        type=Path,
        default=None,
        help=(
            "Write a release-review manifest listing deployable files, sizes, "
            "hashes, source checks, and the public service contract. Defaults "
            "to <output-root>/deployment-manifest.json."
        ),
    )
    return parser.parse_args()


async def build_public_artifacts(args: argparse.Namespace) -> dict[str, Any]:
    selected_sources = _selected_sources(args)
    args.output_root.mkdir(parents=True, exist_ok=True)
    preflight = build_public_preflight_report(args, selected_sources)

    if getattr(args, "release_candidate", False):
        preflight["release_candidate_issues"] = _release_candidate_issues(
            args, preflight
        )

    if getattr(args, "preflight_only", False) or preflight.get(
        "release_candidate_issues"
    ):
        status = "failed" if preflight.get("failed") else "ok"
        if preflight.get("release_candidate_issues"):
            status = "failed"
        report = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "status": status,
            "output_root": str(args.output_root),
            "registry_path": None,
            "selected_sources": selected_sources,
            "preflight": preflight,
            "compile": {},
            "public_checks": [],
            "total_artifact_size_bytes": 0,
            "validation": {
                "skipped": True,
                "report_json": str(args.validation_json),
                "coverage_failed": False,
                "coverage_failures": [],
                "completeness_failed": False,
                "completeness_failures": [],
            },
            "benchmark": {
                "skipped": True,
                "report_json": str(args.benchmark_json),
                "corpus_diversity_failed": False,
                "corpus_diversity": None,
                "sources": [],
            },
            "deployment_manifest_json": None,
        }
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
        return report

    compile_report: dict[str, Any] = {}
    if not args.skip_compile:
        compile_report = _compile_selected_sources(args, selected_sources, preflight)

    inspections = inspect_public_artifact_root(args.output_root, selected_sources)
    registry_path = write_public_registry(args.output_root, selected_sources)
    words = _validation_and_benchmark_words(args, selected_sources)

    validation_report = None
    if not args.skip_validation:
        validation_report = await run_validation(
            SimpleNamespace(
                artifact_dir=args.output_root,
                source="all",
                word=words,
            )
        )
        args.validation_json.parent.mkdir(parents=True, exist_ok=True)
        args.validation_json.write_text(
            json.dumps(validation_report, indent=2),
            encoding="utf-8",
        )

    benchmark_report = None
    if not args.skip_benchmark:
        benchmark_report = await run_benchmark(
            SimpleNamespace(
                artifact_dir=args.output_root,
                source="all",
                word=words,
                repeat=args.benchmark_repeat,
                concurrency=args.benchmark_concurrency,
                cache_max_size=500,
            )
        )
        args.benchmark_json.parent.mkdir(parents=True, exist_ok=True)
        args.benchmark_json.write_text(
            json.dumps(benchmark_report, indent=2),
            encoding="utf-8",
        )

    checks_passed = all(item.checks_passed for item in inspections)
    coverage_failed = bool(
        validation_report and validation_report.get("coverage_failed")
    )
    completeness_failed = bool(
        validation_report and validation_report.get("completeness_failed")
    )
    benchmark_corpus_diversity = (
        benchmark_report.get("corpus_diversity") if benchmark_report else None
    )
    benchmark_corpus_failed = bool(
        benchmark_corpus_diversity and not benchmark_corpus_diversity.get("passed")
    )
    fail_on_benchmark_corpus_diversity = getattr(
        args, "fail_on_benchmark_corpus_diversity", False
    )
    fail_on_validation_completeness = getattr(
        args, "fail_on_validation_completeness", False
    )
    status = (
        "ok"
        if checks_passed
        and not coverage_failed
        and not (fail_on_validation_completeness and completeness_failed)
        and not (fail_on_benchmark_corpus_diversity and benchmark_corpus_failed)
        else "failed"
    )
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "status": status,
        "output_root": str(args.output_root),
        "registry_path": str(registry_path),
        "selected_sources": selected_sources,
        "preflight": preflight,
        "words": words,
        "compile": compile_report,
        "public_checks": [asdict(item) for item in inspections],
        "total_artifact_size_bytes": sum(
            item.artifact_size_bytes for item in inspections
        ),
        "validation": {
            "skipped": args.skip_validation,
            "report_json": str(args.validation_json),
            "coverage_failed": coverage_failed,
            "coverage_failures": (
                validation_report.get("coverage_failures", [])
                if validation_report
                else []
            ),
            "completeness_failed": completeness_failed,
            "completeness_failures": (
                validation_report.get("completeness_failures", [])
                if validation_report
                else []
            ),
        },
        "benchmark": {
            "skipped": args.skip_benchmark,
            "report_json": str(args.benchmark_json),
            "corpus_diversity_failed": benchmark_corpus_failed,
            "corpus_diversity": benchmark_corpus_diversity,
            "sources": (
                list(benchmark_report.get("sources", {}).keys())
                if benchmark_report
                else []
            ),
        },
    }
    deployment_manifest_path = write_deployment_manifest(
        args,
        registry_path=registry_path,
        inspections=inspections,
        build_status=report["status"],
    )
    report["deployment_manifest_json"] = str(deployment_manifest_path)
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def inspect_public_artifact_root(
    artifact_root: Path, selected_sources: list[str]
) -> list[PublicSourceInspection]:
    selected = set(selected_sources)
    inspections = [
        _inspect_public_source(artifact_root, source_id)
        for source_id in selected_sources
    ]

    for manifest_path in sorted(artifact_root.glob("*/manifest.json")):
        source_id = manifest_path.parent.name
        if source_id in selected:
            continue
        inspections.append(
            PublicSourceInspection(
                source_id=source_id,
                manifest_path=str(manifest_path),
                artifact_file="",
                entry_count=None,
                artifact_size_bytes=_directory_size_bytes(manifest_path.parent),
                checks_passed=False,
                issues=["unexpected_source_in_public_artifact_root"],
            )
        )
    return inspections


def write_public_registry(artifact_root: Path, selected_sources: list[str]) -> Path:
    registry_path = artifact_root / "registry.json"
    registry = {
        "sources": [
            {
                "source_id": source_id,
                "manifest_path": f"{source_id}/manifest.json",
            }
            for source_id in selected_sources
        ]
    }
    registry_path.write_text(json.dumps(registry, indent=2), encoding="utf-8")
    return registry_path


def build_public_preflight_report(
    args: argparse.Namespace,
    selected_sources: list[str],
) -> dict[str, Any]:
    output_parent = _nearest_existing_parent(args.output_root)
    disk_usage = shutil.disk_usage(output_parent)
    min_free_disk_bytes = int(getattr(args, "min_free_disk_bytes", 0) or 0)
    sources = {
        source_id: _preflight_source(args, source_id) for source_id in selected_sources
    }
    issues = []
    if min_free_disk_bytes and disk_usage.free < min_free_disk_bytes:
        issues.append(
            f"free_disk_below_minimum:{disk_usage.free}<{min_free_disk_bytes}"
        )
    for source_id, source in sources.items():
        for issue in source["issues"]:
            issues.append(f"{source_id}:{issue}")

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "failed": bool(issues),
        "issues": issues,
        "output_root": str(args.output_root),
        "output_volume": {
            "path": str(output_parent),
            "total_bytes": disk_usage.total,
            "used_bytes": disk_usage.used,
            "free_bytes": disk_usage.free,
            "min_free_disk_bytes": min_free_disk_bytes,
        },
        "compile_policy": {
            "skip_compile": bool(getattr(args, "skip_compile", False)),
            "reuse_existing": bool(getattr(args, "reuse_existing", False)),
            "release_candidate": bool(getattr(args, "release_candidate", False)),
            "ecdict_limit": getattr(args, "ecdict_limit", None),
            "wiktextract_limit_records": getattr(
                args, "wiktextract_limit_records", None
            ),
            "wiktextract_limit_entries": getattr(
                args, "wiktextract_limit_entries", None
            ),
            "word_count": len(getattr(args, "word", None) or []),
            "use_artifact_sample_words": bool(
                getattr(args, "use_artifact_sample_words", False)
            ),
        },
        "sources": sources,
    }


def _preflight_source(args: argparse.Namespace, source_id: str) -> dict[str, Any]:
    source_path = _source_input_path(args, source_id)
    output_dir = args.output_root / source_id
    manifest_path = output_dir / "manifest.json"
    artifact_path = output_dir / "dictionary.db"
    issues = []
    source_hash = None
    source_size = None

    if source_path is None:
        issues.append("source_input_not_configured")
    elif not source_path.exists():
        issues.append(f"source_input_missing:{source_path}")
    elif source_id == "free_opengloss_en" and source_path.is_dir():
        from lumoralingo_dictionary.compilers.build_utils import (
            input_inventory,
            inventory_hash,
        )

        shards = sorted(source_path.rglob("*.parquet"))
        if not shards:
            issues.append("source_input_no_parquet_shards")
        else:
            source_hash = inventory_hash(input_inventory(shards, root=source_path))
            source_size = sum(path.stat().st_size for path in shards)
    elif not source_path.is_file():
        issues.append(f"source_input_not_file:{source_path}")
    else:
        source_hash = _source_file_fingerprint(source_path)
        source_size = source_path.stat().st_size

    existing_manifest = None
    reuse_blockers: list[str] = []
    if manifest_path.exists():
        try:
            existing_manifest = DictionaryArtifactManifest.model_validate_json(
                manifest_path.read_text(encoding="utf-8")
            )
        except Exception as exc:
            issues.append(f"existing_manifest_invalid:{exc}")
    elif artifact_path.exists():
        issues.append("existing_artifact_without_manifest")

    reusable = False
    if existing_manifest is not None:
        if existing_manifest.source_id != source_id:
            issues.append("existing_manifest_source_id_mismatch")
        reuse_blockers = _manifest_compatibility_issues(
            existing_manifest,
            source_id=source_id,
            prefix="existing_",
        )
        wanted_words = set(getattr(args, "word", None) or [])
        limit = (
            getattr(
                args,
                "ecdict_limit"
                if source_id.startswith("free_ecdict")
                else "wiktextract_limit_entries",
                None,
            )
            if source_id.startswith(("free_ecdict", "free_wiktextract"))
            else None
        )
        expected_scope = {
            "kind": "words" if wanted_words else "limit" if limit else "full",
            "word_count": len(wanted_words) if wanted_words else None,
            "limit": limit,
            "words_sha256": hashlib.sha256(
                "\n".join(sorted(wanted_words)).encode()
            ).hexdigest()
            if wanted_words
            else None,
        }
        if existing_manifest.metadata.get("processing_scope") != expected_scope:
            reuse_blockers.append("existing_processing_scope_mismatch")
        if existing_manifest.metadata.get("code_identity") != (
            getattr(args, "code_identity", None) or _dictionary_code_identity()
        ):
            reuse_blockers.append("existing_code_identity_mismatch")
        if existing_manifest.translation_languages != (
            ["zh"] if source_id.endswith("_zh") else []
        ):
            reuse_blockers.append("existing_translation_languages_mismatch")
        if existing_manifest.source_hash and source_hash:
            reusable = (
                existing_manifest.source_hash == source_hash
                and artifact_path.exists()
                and artifact_path.is_file()
                and not reuse_blockers
            )
        elif source_hash and not existing_manifest.source_hash:
            issues.append("existing_manifest_missing_source_hash")
        if (
            existing_manifest.source_hash
            and source_hash
            and (existing_manifest.source_hash != source_hash)
        ):
            reuse_blockers.append("existing_source_hash_mismatch")
        if not artifact_path.exists() or not artifact_path.is_file():
            reuse_blockers.append("existing_artifact_file_missing")

    return {
        "source_id": source_id,
        "source_path": str(source_path) if source_path else None,
        "source_exists": bool(source_path and source_path.exists()),
        "source_size_bytes": source_size,
        "source_hash": source_hash,
        "output_dir": str(output_dir),
        "existing_manifest_path": str(manifest_path),
        "existing_artifact_path": str(artifact_path),
        "existing_artifact_size_bytes": (
            artifact_path.stat().st_size if artifact_path.exists() else None
        ),
        "existing_entry_count": (
            existing_manifest.entry_count if existing_manifest else None
        ),
        "existing_source_hash": (
            existing_manifest.source_hash if existing_manifest else None
        ),
        "existing_compiler_version": (
            existing_manifest.compiler_version if existing_manifest else None
        ),
        "existing_parser_version": (
            existing_manifest.parser_version if existing_manifest else None
        ),
        "expected_compiler_version": _expected_source_version(
            source_id, "compiler_version"
        ),
        "expected_parser_version": _expected_source_version(
            source_id, "parser_version"
        ),
        "existing_artifact_reusable": reusable,
        "existing_artifact_reuse_blockers": reuse_blockers,
        "issues": issues,
    }


def _release_candidate_issues(
    args: argparse.Namespace,
    preflight: dict[str, Any],
) -> list[str]:
    issues = []
    if getattr(args, "skip_compile", False):
        issues.append("skip_compile_not_allowed_for_release_candidate")
    if getattr(args, "ecdict_limit", None) is not None:
        issues.append("ecdict_limit_not_allowed_for_release_candidate")
    if getattr(args, "wiktextract_limit_records", None) is not None:
        issues.append("wiktextract_limit_records_not_allowed_for_release_candidate")
    if getattr(args, "wiktextract_limit_entries", None) is not None:
        issues.append("wiktextract_limit_entries_not_allowed_for_release_candidate")
    if getattr(args, "word", None):
        issues.append("word_filter_not_allowed_for_release_candidate")
    if getattr(args, "use_artifact_sample_words", False):
        issues.append("artifact_sample_words_not_allowed_for_release_candidate")
    if getattr(args, "skip_validation", False):
        issues.append("skip_validation_not_allowed_for_release_candidate")
    if getattr(args, "skip_benchmark", False):
        issues.append("skip_benchmark_not_allowed_for_release_candidate")
    if not getattr(args, "fail_on_coverage", False):
        issues.append("fail_on_coverage_required_for_release_candidate")
    if not getattr(args, "fail_on_validation_completeness", False):
        issues.append("fail_on_validation_completeness_required_for_release_candidate")
    if not getattr(args, "fail_on_benchmark_corpus_diversity", False):
        issues.append(
            "fail_on_benchmark_corpus_diversity_required_for_release_candidate"
        )
    if preflight.get("failed"):
        issues.extend(preflight.get("issues", []))
    return issues


def write_deployment_manifest(
    args: argparse.Namespace,
    *,
    registry_path: Path,
    inspections: list[PublicSourceInspection],
    build_status: str,
) -> Path:
    manifest_path = getattr(args, "deployment_manifest_json", None)
    if manifest_path is None:
        manifest_path = args.output_root / "deployment-manifest.json"

    manifest = build_deployment_manifest(
        artifact_root=args.output_root,
        registry_path=registry_path,
        selected_sources=_selected_sources(args),
        inspections=inspections,
        build_status=build_status,
        build_report_json=args.report_json,
        validation_json=args.validation_json,
        benchmark_json=args.benchmark_json,
    )
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest_path


def build_deployment_manifest(
    *,
    artifact_root: Path,
    registry_path: Path,
    selected_sources: list[str],
    inspections: list[PublicSourceInspection],
    build_status: str,
    build_report_json: Path,
    validation_json: Path,
    benchmark_json: Path,
) -> dict[str, Any]:
    deployable_files = _public_deployable_files(
        artifact_root=artifact_root,
        registry_path=registry_path,
        inspections=inspections,
    )
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "schema_version": 1,
        "build_status": build_status,
        "artifact_root": str(artifact_root),
        "selected_sources": selected_sources,
        "public_contract": {
            "source_kinds": ["free"],
            "required_capabilities": ["entry"],
            "forbidden_capabilities": ["html"],
            "entry_only": True,
            "no_public_html": True,
            "no_raw_sources": True,
            "redistributable_only": True,
            "per_source_lookup": True,
            "expected_source_versions": {
                source_id: PUBLIC_EXPECTED_SOURCE_VERSIONS[source_id]
                for source_id in selected_sources
                if source_id in PUBLIC_EXPECTED_SOURCE_VERSIONS
            },
        },
        "reports": {
            "build_report_json": str(build_report_json),
            "validation_json": str(validation_json),
            "benchmark_json": str(benchmark_json),
        },
        "source_checks": [asdict(item) for item in inspections],
        "deployable_files": deployable_files,
        "total_deployable_size_bytes": sum(
            item["size_bytes"] for item in deployable_files
        ),
    }


def _public_deployable_files(
    *,
    artifact_root: Path,
    registry_path: Path,
    inspections: list[PublicSourceInspection],
) -> list[dict[str, Any]]:
    files: list[Path] = []
    if _is_file_under_root(registry_path, artifact_root):
        files.append(registry_path)

    for inspection in inspections:
        source_dir = artifact_root / inspection.source_id
        manifest_path = source_dir / "manifest.json"
        artifact_path = source_dir / inspection.artifact_file
        if _is_file_under_root(manifest_path, artifact_root):
            files.append(manifest_path)
        if _is_file_under_root(artifact_path, artifact_root):
            files.append(artifact_path)
        for notice_name in ("LICENSE.md", "NOTICE.md"):
            notice = source_dir / notice_name
            if _is_file_under_root(notice, artifact_root):
                files.append(notice)

    deployable_files = []
    for path in sorted(
        set(files), key=lambda item: item.relative_to(artifact_root).as_posix()
    ):
        stat = path.stat()
        deployable_files.append(
            {
                "path": path.relative_to(artifact_root).as_posix(),
                "size_bytes": stat.st_size,
                "sha256": _sha256_file(path),
            }
        )
    return deployable_files


def _is_file_under_root(path: Path, root: Path) -> bool:
    if not path.is_file():
        return False
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def sample_artifact_words(
    artifact_root: Path,
    selected_sources: list[str],
    *,
    limit_per_source: int,
    miss_word: str | None = None,
) -> list[str]:
    words: list[str] = []
    for source_id in selected_sources:
        db_path = artifact_root / source_id / "dictionary.db"
        if not db_path.exists():
            continue
        conn = sqlite3.connect(db_path)
        try:
            rows = conn.execute(
                """
                SELECT word
                FROM entries
                WHERE word IS NOT NULL AND TRIM(word) != ''
                ORDER BY id
                LIMIT ?
                """,
                (max(limit_per_source, 0),),
            ).fetchall()
        finally:
            conn.close()
        words.extend(str(row[0]) for row in rows if row and row[0])

    if miss_word:
        words.append(miss_word)
    return list(dict.fromkeys(words))


def _compile_selected_sources(
    args: argparse.Namespace,
    selected_sources: list[str],
    preflight: dict[str, Any],
) -> dict[str, Any]:
    try:
        from scripts.build_dictionary_entry_v2 import build_source_artifacts
    except ModuleNotFoundError:
        from build_dictionary_entry_v2 import build_source_artifacts
    report = {}
    groups = {
        "ecdict": {"free_ecdict", "free_ecdict_zh"},
        "wiktextract": {"free_wiktextract_en", "free_wiktextract_en_zh"},
        "wordnet": {"free_wordnet_en"},
        "opengloss": {"free_opengloss_en"},
    }
    for source, identities in groups.items():
        selected = [identity for identity in selected_sources if identity in identities]
        pending = []
        for identity in selected:
            if _can_reuse_existing(args, preflight, identity):
                report[identity] = _reuse_result_dict(args, identity, preflight)
            else:
                pending.append(identity)
        if not pending:
            continue
        if source == "wiktextract" and getattr(args, "wiktextract_limit_records", None):
            raise ValueError(
                "Use complete-headword samples or --wiktextract-limit-entries; record limits can truncate senses"
            )
        limit = getattr(
            args,
            "ecdict_limit" if source == "ecdict" else "wiktextract_limit_entries",
            None,
        )
        staging = Path(
            tempfile.mkdtemp(prefix=f".{source}-entry-v2-", dir=args.output_root.parent)
        )
        completed = build_source_artifacts(
            SimpleNamespace(
                source=source,
                source_ids=pending,
                input=_source_input_path(args, pending[0]),
                output=staging,
                word=args.word,
                words_file=None,
                limit=limit if source in {"ecdict", "wiktextract"} else None,
                inventory=None,
                code_identity=getattr(args, "code_identity", None)
                or _dictionary_code_identity(),
                report=args.report_json.with_name(
                    args.report_json.stem + "-" + source + ".json"
                ),
            )
        )
        for manifest in completed:
            destination = args.output_root / manifest.source_id
            previous = staging / (manifest.source_id + ".previous")
            if destination.exists():
                os.replace(destination, previous)
            os.replace(staging / manifest.source_id, destination)
            report[manifest.source_id] = {
                "source_id": manifest.source_id,
                "entry_count": manifest.entry_count,
                "import_error_count": 0,
                "output_dir": str(args.output_root / manifest.source_id),
                "db_path": str(
                    args.output_root / manifest.source_id / manifest.artifact_file
                ),
                "manifest_path": str(
                    args.output_root / manifest.source_id / "manifest.json"
                ),
                "elapsed_seconds": manifest.metadata["build_stats"]["elapsed_seconds"],
            }
        shutil.rmtree(staging)
    return report


def _dictionary_code_identity() -> str:
    package = (
        Path(__file__).resolve().parents[1] / "packages/python/lumoralingo_dictionary"
    )
    digest = hashlib.sha256()
    for path in sorted(package.rglob("*.py")):
        digest.update(path.relative_to(package).as_posix().encode())
        digest.update(path.read_bytes().replace(b"\r\n", b"\n"))
    return digest.hexdigest()


def _inspect_public_source(
    artifact_root: Path, source_id: str
) -> PublicSourceInspection:
    source_dir = artifact_root / source_id
    manifest_path = source_dir / "manifest.json"
    issues: list[str] = []
    manifest: DictionaryArtifactManifest | None = None
    artifact_file = "dictionary.db"
    entry_count = None

    if not manifest_path.exists():
        issues.append("manifest_missing")
    else:
        try:
            manifest = DictionaryArtifactManifest.model_validate_json(
                manifest_path.read_text(encoding="utf-8")
            )
            artifact_file = manifest.artifact_file
            entry_count = manifest.entry_count
        except Exception as exc:
            issues.append(f"manifest_invalid:{exc}")

    if manifest is not None:
        if manifest.source_id != source_id:
            issues.append("manifest_source_id_mismatch")
        issues.extend(_manifest_compatibility_issues(manifest, source_id=source_id))
        if manifest.kind != "free":
            issues.append("source_kind_not_free")
        if "entry" not in manifest.capabilities:
            issues.append("entry_capability_missing")
        if "html" in manifest.capabilities:
            issues.append("html_capability_not_public")
        if not manifest.license or not manifest.license.redistributable:
            issues.append("license_not_redistributable")

    artifact_path = source_dir / artifact_file
    if not artifact_path.exists() or not artifact_path.is_file():
        issues.append("artifact_file_missing")

    for path in source_dir.rglob("*"):
        if not path.is_file():
            continue
        if path.name not in PUBLIC_ARTIFACT_ALLOWED_FILES:
            issues.append(f"unexpected_file:{path.relative_to(source_dir).as_posix()}")
        if path.suffix.lower() in PUBLIC_FORBIDDEN_SUFFIXES:
            issues.append(
                f"forbidden_raw_file:{path.relative_to(source_dir).as_posix()}"
            )

    return PublicSourceInspection(
        source_id=source_id,
        manifest_path=str(manifest_path),
        artifact_file=artifact_file,
        entry_count=entry_count,
        artifact_size_bytes=_directory_size_bytes(source_dir),
        checks_passed=not issues,
        issues=issues,
    )


def _compile_result_dict(result: Any) -> dict[str, Any]:
    data = {
        "source_id": result.source_id,
        "output_dir": str(result.output_dir),
        "db_path": str(result.db_path),
        "manifest_path": str(result.manifest_path),
        "entry_count": result.entry_count,
        "import_error_count": result.import_error_count,
        "elapsed_seconds": result.elapsed_seconds,
    }
    if hasattr(result, "rows_per_second"):
        data["rows_per_second"] = result.rows_per_second
    if hasattr(result, "records_per_second"):
        data["records_per_second"] = result.records_per_second
        data["source_record_count"] = result.source_record_count
        data["skipped_record_count"] = result.skipped_record_count
    return data


def _directory_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _selected_sources(args: argparse.Namespace) -> list[str]:
    return list(dict.fromkeys(args.source or PUBLIC_SOURCE_IDS))


def _source_input_path(args: argparse.Namespace, source_id: str) -> Path | None:
    value = None
    if source_id in {"free_ecdict", "free_ecdict_zh"}:
        value = getattr(args, "ecdict_source_db", None)
    elif source_id in {"free_wiktextract_en", "free_wiktextract_en_zh"}:
        value = getattr(args, "wiktextract_jsonl", None)
    elif source_id == "free_wordnet_en":
        value = getattr(args, "wordnet_xml", None)
    elif source_id == "free_opengloss_en":
        value = getattr(args, "opengloss_path", None)
    return Path(value) if value is not None else None


def _source_file_fingerprint(path: Path) -> str:
    from lumoralingo_dictionary.compilers.build_utils import sha256_file

    return "sha256:" + sha256_file(path)


def _nearest_existing_parent(path: Path) -> Path:
    current = path
    while not current.exists():
        parent = current.parent
        if parent == current:
            return current
        current = parent
    return current


def _can_reuse_existing(
    args: argparse.Namespace,
    preflight: dict[str, Any],
    source_id: str,
) -> bool:
    if not getattr(args, "reuse_existing", False):
        return False
    source = preflight.get("sources", {}).get(source_id, {})
    return bool(source.get("existing_artifact_reusable"))


def _reuse_result_dict(
    args: argparse.Namespace,
    source_id: str,
    preflight: dict[str, Any],
) -> dict[str, Any]:
    source = preflight["sources"][source_id]
    return {
        "source_id": source_id,
        "output_dir": str(args.output_root / source_id),
        "db_path": source["existing_artifact_path"],
        "manifest_path": source["existing_manifest_path"],
        "entry_count": source["existing_entry_count"],
        "import_error_count": 0,
        "elapsed_seconds": 0.0,
        "reused_existing": True,
        "artifact_size_bytes": source["existing_artifact_size_bytes"],
        "source_hash": source["existing_source_hash"],
        "compiler_version": source.get("existing_compiler_version"),
        "parser_version": source.get("existing_parser_version"),
    }


def _validation_and_benchmark_words(
    args: argparse.Namespace, selected_sources: list[str]
) -> list[str]:
    if args.word:
        return list(dict.fromkeys(args.word))
    if args.use_artifact_sample_words:
        sampled_words = sample_artifact_words(
            args.output_root,
            selected_sources,
            limit_per_source=args.artifact_word_sample_size,
            miss_word=args.artifact_miss_word,
        )
        if sampled_words:
            return sampled_words
    return list(DEFAULT_PUBLIC_WORDS)


def _print_ecdict_progress(progress: Any) -> None:
    print(
        f"[{progress.source_id}] entries={progress.entry_count} "
        f"errors={progress.import_error_count} "
        f"elapsed={progress.elapsed_seconds:.1f}s "
        f"rows_per_second={progress.rows_per_second:.1f}",
        flush=True,
    )


def _print_wiktextract_progress(progress: Any) -> None:
    print(
        f"[{progress.source_id}] entries={progress.entry_count} "
        f"records={progress.source_record_count} "
        f"skipped={progress.skipped_record_count} "
        f"errors={progress.import_error_count} "
        f"elapsed={progress.elapsed_seconds:.1f}s "
        f"records_per_second={progress.records_per_second:.1f}",
        flush=True,
    )


def _expected_source_version(source_id: str, key: str) -> str | None:
    value = PUBLIC_EXPECTED_SOURCE_VERSIONS.get(source_id, {}).get(key)
    return str(value) if value else None


def _manifest_compatibility_issues(
    manifest: DictionaryArtifactManifest,
    *,
    source_id: str,
    prefix: str = "",
) -> list[str]:
    issues: list[str] = []
    if manifest.metadata.get("entry_schema_version") != ENTRY_SCHEMA_VERSION:
        issues.append(f"{prefix}entry_schema_version_mismatch")
    expected_compiler_version = _expected_source_version(source_id, "compiler_version")
    expected_parser_version = _expected_source_version(source_id, "parser_version")
    if (
        expected_compiler_version
        and manifest.compiler_version != expected_compiler_version
    ):
        issues.append(
            f"{prefix}compiler_version_mismatch:"
            f"{manifest.compiler_version}!={expected_compiler_version}"
        )
    if expected_parser_version and manifest.parser_version != expected_parser_version:
        issues.append(
            f"{prefix}parser_version_mismatch:"
            f"{manifest.parser_version}!={expected_parser_version}"
        )
    return issues


def main() -> int:
    args = parse_args()
    try:
        report = asyncio.run(build_public_artifacts(args))
    except Exception as exc:
        print(f"Public dictionary artifact build failed: {exc}")
        return 1

    print(f"Wrote public artifact build report to {args.report_json}")
    if report.get("registry_path"):
        print(f"Wrote public registry to {report['registry_path']}")
    else:
        print("No public registry written")
    preflight = report.get("preflight", {})
    for issue in preflight.get("release_candidate_issues", []):
        print(f"[release-candidate] {issue}")
    for issue in preflight.get("issues", []):
        print(f"[preflight] {issue}")
    for check in report.get("public_checks", []):
        status = "ok" if check["checks_passed"] else "failed"
        print(f"[{check['source_id']}] {status} size={check['artifact_size_bytes']}")
        for issue in check["issues"]:
            print(f"  - {issue}")

    if report["status"] != "ok":
        return 2
    validation = report.get("validation", {})
    benchmark = report.get("benchmark", {})
    if args.fail_on_coverage and validation.get("coverage_failed"):
        return 2
    if args.fail_on_validation_completeness and validation.get("completeness_failed"):
        return 2
    if args.fail_on_benchmark_corpus_diversity and benchmark.get(
        "corpus_diversity_failed"
    ):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
