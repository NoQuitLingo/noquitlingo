from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

try:
    from scripts.build_public_dictionary_artifacts import (
        PUBLIC_ARTIFACT_ALLOWED_FILES,
        PUBLIC_EXPECTED_SOURCE_VERSIONS,
        PUBLIC_FORBIDDEN_SUFFIXES,
        PUBLIC_SOURCE_IDS,
        inspect_public_artifact_root,
    )
except ModuleNotFoundError:
    from build_public_dictionary_artifacts import (
        PUBLIC_ARTIFACT_ALLOWED_FILES,
        PUBLIC_EXPECTED_SOURCE_VERSIONS,
        PUBLIC_FORBIDDEN_SUFFIXES,
        PUBLIC_SOURCE_IDS,
        inspect_public_artifact_root,
    )


BASE_REQUIRED_PUBLIC_CONTRACT = {
    "source_kinds": ["free"],
    "required_capabilities": ["entry"],
    "forbidden_capabilities": ["html"],
    "entry_only": True,
    "no_public_html": True,
    "no_raw_sources": True,
    "redistributable_only": True,
    "per_source_lookup": True,
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Audit a built public dictionary artifact root before publishing it."
        )
    )
    parser.add_argument(
        "--artifact-root",
        type=Path,
        default=Path("dictionary-artifacts/public-free"),
    )
    parser.add_argument(
        "--deployment-manifest-json",
        type=Path,
        default=None,
        help="Defaults to <artifact-root>/deployment-manifest.json.",
    )
    parser.add_argument(
        "--build-report-json",
        type=Path,
        default=None,
        help="Overrides the build report path recorded in the deployment manifest.",
    )
    parser.add_argument(
        "--validation-json",
        type=Path,
        default=None,
        help="Overrides the validation report path recorded in the deployment manifest.",
    )
    parser.add_argument(
        "--benchmark-json",
        type=Path,
        default=None,
        help="Overrides the benchmark report path recorded in the deployment manifest.",
    )
    parser.add_argument("--source", action="append", choices=PUBLIC_SOURCE_IDS)
    parser.add_argument(
        "--output-json",
        type=Path,
        default=Path("tmp/public-dictionary-release-audit.json"),
    )
    return parser.parse_args()


def audit_public_release(args: argparse.Namespace) -> dict[str, Any]:
    artifact_root = args.artifact_root
    deployment_manifest_path = (
        args.deployment_manifest_json
        if args.deployment_manifest_json is not None
        else artifact_root / "deployment-manifest.json"
    )
    issues: list[dict[str, Any]] = []
    deployment_manifest = _read_json_report(
        deployment_manifest_path,
        issues,
        report_name="deployment_manifest",
        required=True,
    )

    selected_sources = _selected_sources(args, deployment_manifest, issues)
    if not artifact_root.exists() or not artifact_root.is_dir():
        _add_issue(
            issues,
            "artifact_root_missing",
            path=str(artifact_root),
        )

    _audit_deployment_manifest(
        artifact_root=artifact_root,
        deployment_manifest_path=deployment_manifest_path,
        deployment_manifest=deployment_manifest,
        selected_sources=selected_sources,
        issues=issues,
    )
    _audit_registry(
        artifact_root=artifact_root,
        selected_sources=selected_sources,
        issues=issues,
    )
    _audit_public_sources(
        artifact_root=artifact_root,
        selected_sources=selected_sources,
        issues=issues,
    )
    _audit_artifact_tree(
        artifact_root=artifact_root,
        deployment_manifest_path=deployment_manifest_path,
        selected_sources=selected_sources,
        issues=issues,
    )
    _audit_recorded_reports(
        args=args,
        deployment_manifest=deployment_manifest,
        selected_sources=selected_sources,
        issues=issues,
    )

    deployable_files = (
        deployment_manifest.get("deployable_files", [])
        if isinstance(deployment_manifest, dict)
        else []
    )
    deployable_size = sum(
        int(item.get("size_bytes") or 0)
        for item in deployable_files
        if isinstance(item, dict)
    )
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "schema_version": 1,
        "status": "failed" if issues else "ok",
        "artifact_root": str(artifact_root),
        "deployment_manifest_json": str(deployment_manifest_path),
        "selected_sources": selected_sources,
        "deployable_file_count": len(deployable_files)
        if isinstance(deployable_files, list)
        else 0,
        "total_deployable_size_bytes": deployable_size,
        "issues": issues,
    }
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def _audit_deployment_manifest(
    *,
    artifact_root: Path,
    deployment_manifest_path: Path,
    deployment_manifest: dict[str, Any] | None,
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    if deployment_manifest is None:
        return
    if deployment_manifest.get("schema_version") != 1:
        _add_issue(
            issues,
            "deployment_manifest_schema_version_invalid",
            value=deployment_manifest.get("schema_version"),
        )
    if deployment_manifest.get("build_status") != "ok":
        _add_issue(
            issues,
            "deployment_manifest_build_status_not_ok",
            value=deployment_manifest.get("build_status"),
        )
    if deployment_manifest.get("artifact_root") != str(artifact_root):
        _add_issue(
            issues,
            "deployment_manifest_artifact_root_mismatch",
            expected=str(artifact_root),
            actual=deployment_manifest.get("artifact_root"),
        )
    if deployment_manifest.get("selected_sources") != selected_sources:
        _add_issue(
            issues,
            "deployment_manifest_selected_sources_mismatch",
            expected=selected_sources,
            actual=deployment_manifest.get("selected_sources"),
        )
    required_public_contract = _required_public_contract(selected_sources)
    if deployment_manifest.get("public_contract") != required_public_contract:
        _add_issue(
            issues,
            "deployment_manifest_public_contract_mismatch",
            expected=required_public_contract,
            actual=deployment_manifest.get("public_contract"),
        )

    deployable_files = deployment_manifest.get("deployable_files")
    if not isinstance(deployable_files, list) or not deployable_files:
        _add_issue(issues, "deployment_manifest_deployable_files_missing")
        return

    seen_paths: set[str] = set()
    computed_total = 0
    for index, item in enumerate(deployable_files):
        if not isinstance(item, dict):
            _add_issue(
                issues,
                "deployment_manifest_deployable_file_invalid",
                index=index,
            )
            continue
        relative_path = str(item.get("path") or "")
        if relative_path in seen_paths:
            _add_issue(
                issues,
                "deployment_manifest_deployable_file_duplicate",
                path=relative_path,
            )
            continue
        seen_paths.add(relative_path)
        file_path = _resolve_manifest_relative_file(
            artifact_root,
            relative_path,
            issues,
            issue_prefix="deployment_manifest_deployable_file",
        )
        if file_path is None:
            continue
        computed_total += file_path.stat().st_size
        if item.get("size_bytes") != file_path.stat().st_size:
            _add_issue(
                issues,
                "deployment_manifest_deployable_size_mismatch",
                path=relative_path,
                expected=file_path.stat().st_size,
                actual=item.get("size_bytes"),
            )
        file_hash = _sha256_file(file_path)
        if item.get("sha256") != file_hash:
            _add_issue(
                issues,
                "deployment_manifest_deployable_sha256_mismatch",
                path=relative_path,
                expected=file_hash,
                actual=item.get("sha256"),
            )
        if file_path.suffix.lower() in PUBLIC_FORBIDDEN_SUFFIXES:
            _add_issue(
                issues,
                "deployment_manifest_deployable_raw_file_forbidden",
                path=relative_path,
            )

    if deployment_manifest.get("total_deployable_size_bytes") != computed_total:
        _add_issue(
            issues,
            "deployment_manifest_total_size_mismatch",
            expected=computed_total,
            actual=deployment_manifest.get("total_deployable_size_bytes"),
        )
    try:
        deployment_manifest_path.resolve().relative_to(artifact_root.resolve())
    except ValueError:
        return
    if deployment_manifest_path.name != "deployment-manifest.json":
        _add_issue(
            issues,
            "deployment_manifest_unexpected_name_inside_artifact_root",
            path=str(deployment_manifest_path),
        )


def _audit_registry(
    *,
    artifact_root: Path,
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    registry_path = artifact_root / "registry.json"
    registry = _read_json_report(
        registry_path,
        issues,
        report_name="registry",
        required=True,
    )
    if registry is None:
        return
    expected_sources = [
        {"source_id": source_id, "manifest_path": f"{source_id}/manifest.json"}
        for source_id in selected_sources
    ]
    if registry.get("sources") != expected_sources:
        _add_issue(
            issues,
            "registry_sources_mismatch",
            expected=expected_sources,
            actual=registry.get("sources"),
        )


def _audit_public_sources(
    *,
    artifact_root: Path,
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    for source_id in selected_sources:
        if source_id not in PUBLIC_SOURCE_IDS:
            _add_issue(
                issues,
                "selected_source_not_public",
                source_id=source_id,
            )

    for inspection in inspect_public_artifact_root(artifact_root, selected_sources):
        if inspection.checks_passed:
            continue
        for issue in inspection.issues:
            _add_issue(
                issues,
                "public_source_check_failed",
                source_id=inspection.source_id,
                issue=issue,
            )


def _audit_artifact_tree(
    *,
    artifact_root: Path,
    deployment_manifest_path: Path,
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    if not artifact_root.exists():
        return
    allowed_root_files = {"registry.json"}
    try:
        deployment_manifest_path.resolve().relative_to(artifact_root.resolve())
        allowed_root_files.add(deployment_manifest_path.name)
    except ValueError:
        pass

    for path in sorted(artifact_root.rglob("*")):
        if not path.is_file():
            continue
        relative_path = path.relative_to(artifact_root).as_posix()
        parts = PurePosixPath(relative_path).parts
        if path.suffix.lower() in PUBLIC_FORBIDDEN_SUFFIXES:
            _add_issue(
                issues,
                "artifact_tree_raw_file_forbidden",
                path=relative_path,
            )

        allowed = False
        if len(parts) == 1 and parts[0] in allowed_root_files:
            allowed = True
        elif (
            len(parts) == 2
            and parts[0] in selected_sources
            and parts[1] in PUBLIC_ARTIFACT_ALLOWED_FILES
        ):
            allowed = True
        if not allowed:
            _add_issue(
                issues,
                "artifact_tree_unexpected_file",
                path=relative_path,
            )


def _audit_recorded_reports(
    *,
    args: argparse.Namespace,
    deployment_manifest: dict[str, Any] | None,
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    reports = (
        deployment_manifest.get("reports", {})
        if isinstance(deployment_manifest, dict)
        else {}
    )
    build_report_path = args.build_report_json or _optional_report_path(
        reports, "build_report_json"
    )
    validation_path = args.validation_json or _optional_report_path(
        reports, "validation_json"
    )
    benchmark_path = args.benchmark_json or _optional_report_path(
        reports, "benchmark_json"
    )

    build_report = _read_json_report(
        build_report_path,
        issues,
        report_name="build_report",
        required=True,
    )
    validation_report = _read_json_report(
        validation_path,
        issues,
        report_name="validation_report",
        required=True,
    )
    benchmark_report = _read_json_report(
        benchmark_path,
        issues,
        report_name="benchmark_report",
        required=True,
    )

    if build_report is not None:
        _audit_build_report(build_report, selected_sources, issues)
    if validation_report is not None:
        _audit_validation_report(validation_report, selected_sources, issues)
    if benchmark_report is not None:
        _audit_benchmark_report(benchmark_report, selected_sources, issues)


def _audit_build_report(
    build_report: dict[str, Any],
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    if build_report.get("status") != "ok":
        _add_issue(
            issues,
            "build_report_status_not_ok",
            value=build_report.get("status"),
        )
    if build_report.get("selected_sources") != selected_sources:
        _add_issue(
            issues,
            "build_report_selected_sources_mismatch",
            expected=selected_sources,
            actual=build_report.get("selected_sources"),
        )
    if build_report.get("validation", {}).get("skipped") is True:
        _add_issue(issues, "build_report_validation_skipped")
    if build_report.get("benchmark", {}).get("skipped") is True:
        _add_issue(issues, "build_report_benchmark_skipped")
    for check in build_report.get("public_checks", []):
        if not isinstance(check, dict):
            _add_issue(issues, "build_report_public_check_invalid")
            continue
        if check.get("checks_passed") is not True:
            _add_issue(
                issues,
                "build_report_public_check_failed",
                source_id=check.get("source_id"),
                check_issues=check.get("issues"),
            )


def _audit_validation_report(
    validation_report: dict[str, Any],
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    if validation_report.get("coverage_failed") is True:
        _add_issue(
            issues,
            "validation_report_coverage_failed",
            failures=validation_report.get("coverage_failures"),
        )
    if validation_report.get("completeness_failed") is True:
        _add_issue(
            issues,
            "validation_report_completeness_failed",
            failures=validation_report.get("completeness_failures"),
        )
    sources = validation_report.get("sources")
    if not isinstance(sources, dict):
        _add_issue(issues, "validation_report_sources_missing")
        return
    missing = sorted(set(selected_sources) - set(sources))
    if missing:
        _add_issue(issues, "validation_report_missing_sources", sources=missing)


def _audit_benchmark_report(
    benchmark_report: dict[str, Any],
    selected_sources: list[str],
    issues: list[dict[str, Any]],
) -> None:
    corpus_diversity = benchmark_report.get("corpus_diversity")
    if not isinstance(corpus_diversity, dict) or corpus_diversity.get("passed") is not True:
        _add_issue(
            issues,
            "benchmark_report_corpus_diversity_failed",
            corpus_diversity=corpus_diversity,
        )
    sources = benchmark_report.get("sources")
    if not isinstance(sources, dict):
        _add_issue(issues, "benchmark_report_sources_missing")
        return
    missing = sorted(set(selected_sources) - set(sources))
    if missing:
        _add_issue(issues, "benchmark_report_missing_sources", sources=missing)
    for source_id in selected_sources:
        result = sources.get(source_id)
        if not isinstance(result, dict):
            continue
        if result.get("skipped") is True:
            _add_issue(
                issues,
                "benchmark_report_source_skipped",
                source_id=source_id,
                reason=result.get("reason"),
            )


def _selected_sources(
    args: argparse.Namespace,
    deployment_manifest: dict[str, Any] | None,
    issues: list[dict[str, Any]],
) -> list[str]:
    if args.source:
        return list(dict.fromkeys(args.source))
    if isinstance(deployment_manifest, dict):
        selected = deployment_manifest.get("selected_sources")
        if isinstance(selected, list) and all(isinstance(item, str) for item in selected):
            return list(dict.fromkeys(selected))
        _add_issue(issues, "deployment_manifest_selected_sources_missing")
    return list(PUBLIC_SOURCE_IDS)


def _required_public_contract(selected_sources: list[str]) -> dict[str, Any]:
    contract = dict(BASE_REQUIRED_PUBLIC_CONTRACT)
    contract["expected_source_versions"] = {
        source_id: PUBLIC_EXPECTED_SOURCE_VERSIONS[source_id]
        for source_id in selected_sources
        if source_id in PUBLIC_EXPECTED_SOURCE_VERSIONS
    }
    return contract


def _read_json_report(
    path: Path | None,
    issues: list[dict[str, Any]],
    *,
    report_name: str,
    required: bool,
) -> dict[str, Any] | None:
    if path is None:
        if required:
            _add_issue(issues, f"{report_name}_path_missing")
        return None
    if not path.exists() or not path.is_file():
        if required:
            _add_issue(issues, f"{report_name}_missing", path=str(path))
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        _add_issue(issues, f"{report_name}_invalid_json", path=str(path), error=str(exc))
        return None
    if not isinstance(data, dict):
        _add_issue(issues, f"{report_name}_not_object", path=str(path))
        return None
    return data


def _optional_report_path(reports: Any, key: str) -> Path | None:
    if not isinstance(reports, dict):
        return None
    value = reports.get(key)
    return Path(value) if value else None


def _resolve_manifest_relative_file(
    artifact_root: Path,
    relative_path: str,
    issues: list[dict[str, Any]],
    *,
    issue_prefix: str,
) -> Path | None:
    if not relative_path:
        _add_issue(issues, f"{issue_prefix}_path_missing")
        return None
    normalized = relative_path.replace("\\", "/")
    pure_path = PurePosixPath(normalized)
    if (
        pure_path.is_absolute()
        or any(part in {"", ".", ".."} or ":" in part for part in pure_path.parts)
    ):
        _add_issue(issues, f"{issue_prefix}_path_unsafe", path=relative_path)
        return None
    path = artifact_root.joinpath(*pure_path.parts)
    try:
        path.resolve().relative_to(artifact_root.resolve())
    except ValueError:
        _add_issue(issues, f"{issue_prefix}_path_outside_root", path=relative_path)
        return None
    if not path.exists() or not path.is_file():
        _add_issue(issues, f"{issue_prefix}_missing", path=relative_path)
        return None
    return path


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _add_issue(
    issues: list[dict[str, Any]],
    code: str,
    **details: Any,
) -> None:
    issue = {"code": code}
    issue.update(details)
    issues.append(issue)


def main() -> int:
    args = parse_args()
    report = audit_public_release(args)
    print(f"Wrote public dictionary release audit to {args.output_json}")
    if report["status"] != "ok":
        for issue in report["issues"]:
            print(f"[release-audit] {issue['code']}: {issue}")
        return 2
    print(
        "Public dictionary release audit passed: "
        f"{report['deployable_file_count']} files, "
        f"{report['total_deployable_size_bytes']} bytes"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
