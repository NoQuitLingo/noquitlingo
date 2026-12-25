#!/usr/bin/env python3
"""Safely retire local production deployment artifacts after a verified deploy."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys

if __package__:
    from .self_host_metadata import (
        MetadataError,
        SEMVER_RE,
        validate_bootstrap,
        validate_release_manifest,
    )
else:
    from self_host_metadata import (  # type: ignore[import-not-found]
        MetadataError,
        SEMVER_RE,
        validate_bootstrap,
        validate_release_manifest,
    )


REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT_ROOT = REPO_ROOT / "dist" / "self-host"
DEFAULT_BUILD_CACHE_MAX = "20GB"
RELEASE_PREFIX = "noquitlingo-self-host-"
RELEASE_SUFFIX = "-linux-amd64"
IMAGE_REPOSITORIES = frozenset({"noquitlingo/app", "noquitlingo/gateway"})
BUILD_CACHE_SIZE_RE = re.compile(r"^[1-9][0-9]*(?:\.[0-9]+)?(?:KB|MB|GB|TB)$")


class CleanupError(RuntimeError):
    """Raised when local cleanup cannot be planned safely."""


@dataclass(frozen=True)
class CleanupPlan:
    output_root: Path
    keep_versions: frozenset[str]
    release_directories: tuple[Path, ...]
    image_refs: tuple[str, ...]
    warnings: tuple[str, ...]


def _is_link_or_junction(path: Path) -> bool:
    is_junction = getattr(path, "is_junction", None)
    return path.is_symlink() or bool(is_junction and is_junction())


def _release_version_from_name(name: str) -> str | None:
    if not name.startswith(RELEASE_PREFIX) or not name.endswith(RELEASE_SUFFIX):
        return None
    version = name[len(RELEASE_PREFIX) : -len(RELEASE_SUFFIX)]
    if SEMVER_RE.fullmatch(version) is None:
        return None
    return version


def _version_from_image_tag(tag: str) -> str | None:
    suffix = "-amd64"
    if not tag.endswith(suffix):
        return None
    version = tag[: -len(suffix)]
    if SEMVER_RE.fullmatch(version) is None:
        return None
    return version


def _absolute_without_resolving(path: Path) -> Path:
    return Path(os.path.abspath(path))


def discover_release_directories(
    output_root: Path,
    keep_versions: frozenset[str],
    *,
    keep_incomplete: bool = False,
) -> tuple[tuple[Path, ...], tuple[str, ...], frozenset[str], frozenset[str]]:
    """Classify directories, retained versions and referenced tags in one pass."""
    output_root = _absolute_without_resolving(output_root)
    if _is_link_or_junction(output_root):
        raise CleanupError(f"Release output root must not be a link: {output_root}")
    if not output_root.exists():
        return (), (), keep_versions, frozenset()
    if not output_root.is_dir():
        raise CleanupError(f"Release output root is not a directory: {output_root}")

    candidates: list[Path] = []
    warnings: list[str] = []
    retained = set(keep_versions)
    release_refs: dict[str, tuple[str, str]] = {}
    for entry in sorted(output_root.iterdir(), key=lambda path: path.name):
        version = _release_version_from_name(entry.name)
        if version is None:
            continue
        if keep_incomplete:
            # Protect the version until the builder's last output is validated.
            retained.add(version)
        if _is_link_or_junction(entry) or not entry.is_dir():
            warnings.append(f"Skipped non-directory or linked Release path: {entry}")
            continue

        manifest_path = entry / "release-manifest.json"
        if _is_link_or_junction(manifest_path):
            warnings.append(f"Skipped Release with linked manifest: {entry}")
            continue
        if manifest_path.exists():
            if not manifest_path.is_file():
                warnings.append(f"Skipped Release with non-file manifest: {entry}")
                continue
            try:
                manifest = validate_release_manifest(manifest_path)
            except MetadataError as exc:
                warnings.append(
                    f"Skipped Release with invalid manifest: {entry}: {exc}"
                )
                continue
            release = manifest["release"]
            if release["version"] != version or release["platform"] != "linux/amd64":
                warnings.append(
                    "Skipped Release whose manifest does not match its directory: "
                    f"{entry}"
                )
                continue

            # A backend-only Release may reuse a Gateway tagged for an older version.
            images = manifest["images"]
            release_refs[version] = (images["app"]["ref"], images["gateway"]["ref"])
            if version in keep_versions:
                continue
            if keep_incomplete:
                bootstrap = entry / "release-bootstrap.env"
                if _is_link_or_junction(bootstrap) or not bootstrap.is_file():
                    continue
                try:
                    validate_bootstrap(bootstrap, manifest)
                except MetadataError:
                    warnings.append(f"Skipped Release with invalid bootstrap: {entry}")
                    continue
        elif keep_incomplete or version in keep_versions:
            continue

        retained.discard(version)
        candidates.append(entry)

    # The local Docker listing omits the default registry from repository names.
    protected_refs = frozenset(
        re.sub(r"^(?:index\.)?docker\.io/", "", ref)
        for version in retained
        for ref in release_refs.get(version, ())
    )
    return tuple(candidates), tuple(warnings), frozenset(retained), protected_refs


def _run(
    command: list[str],
    *,
    capture_output: bool = False,
) -> subprocess.CompletedProcess[str]:
    print(f"  $ {shlex.join(command)}")
    return subprocess.run(
        command,
        check=True,
        capture_output=capture_output,
        encoding="utf-8",
        errors="replace",
    )


def discover_image_refs(keep_versions: frozenset[str]) -> tuple[str, ...]:
    result = _run(
        ["docker", "image", "ls", "--format", "{{.Repository}}\t{{.Tag}}"],
        capture_output=True,
    )
    refs: set[str] = set()
    for line in result.stdout.splitlines():
        try:
            repository, tag = line.split("\t", 1)
        except ValueError:
            continue
        version = _version_from_image_tag(tag)
        if repository in IMAGE_REPOSITORIES and version not in keep_versions:
            if version is not None:
                refs.add(f"{repository}:{tag}")
    return tuple(sorted(refs))


def build_cleanup_plan(
    output_root: Path,
    keep_versions: frozenset[str],
    *,
    keep_incomplete: bool = False,
) -> CleanupPlan:
    invalid_versions = sorted(
        version for version in keep_versions if SEMVER_RE.fullmatch(version) is None
    )
    if invalid_versions:
        raise CleanupError(f"Invalid keep version(s): {', '.join(invalid_versions)}")
    output_root = _absolute_without_resolving(output_root)
    release_directories, warnings, keep_versions, protected_refs = (
        discover_release_directories(
            output_root, keep_versions, keep_incomplete=keep_incomplete
        )
    )
    image_refs = tuple(
        ref for ref in discover_image_refs(keep_versions) if ref not in protected_refs
    )
    return CleanupPlan(
        output_root=output_root,
        keep_versions=keep_versions,
        release_directories=release_directories,
        image_refs=image_refs,
        warnings=warnings,
    )


def _describe_plan(plan: CleanupPlan, build_cache_max: str) -> None:
    retained = ", ".join(sorted(plan.keep_versions)) or "none"
    print(f"Keeping local Releases: {retained}")
    print(f"Release directories to remove: {len(plan.release_directories)}")
    for path in plan.release_directories:
        print(f"  - {path}")
    print(f"App/Gateway image tags to remove: {len(plan.image_refs)}")
    for ref in plan.image_refs:
        print(f"  - {ref}")
    print(f"BuildKit cache maximum after cleanup: {build_cache_max}")
    for warning in plan.warnings:
        print(f"WARNING: {warning}", file=sys.stderr)


def apply_cleanup(plan: CleanupPlan, build_cache_max: str) -> tuple[str, ...]:
    """Apply a prevalidated plan and return non-fatal operation failures."""
    failures: list[str] = []
    for path in plan.release_directories:
        try:
            if path.parent != plan.output_root:
                raise CleanupError(f"Release path escaped output root: {path}")
            if _release_version_from_name(path.name) is None:
                raise CleanupError(f"Release path changed after planning: {path}")
            if _is_link_or_junction(path) or not path.is_dir():
                raise CleanupError(
                    f"Release path is no longer a safe directory: {path}"
                )
            print(f"Removing local Release directory: {path}")
            shutil.rmtree(path)
        except (CleanupError, OSError) as exc:
            failures.append(str(exc))

    for ref in plan.image_refs:
        try:
            _run(["docker", "image", "rm", ref])
        except (OSError, subprocess.CalledProcessError) as exc:
            failures.append(f"Could not remove image tag {ref}: {exc}")

    try:
        _run(
            [
                "docker",
                "buildx",
                "prune",
                "--force",
                "--all",
                "--max-used-space",
                build_cache_max,
            ]
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        failures.append(f"Could not bound BuildKit cache: {exc}")
    return tuple(failures)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--keep-version",
        action="append",
        default=[],
        help="Optional v-prefixed SemVer to retain; repeatable (default: retain none)",
    )
    parser.add_argument(
        "--keep-incomplete",
        action="store_true",
        help="Keep builds without a valid manifest and bootstrap pair, including their image tags",
    )
    parser.add_argument(
        "--output-root",
        type=Path,
        default=DEFAULT_OUTPUT_ROOT,
        help="Local self-host Release output root",
    )
    parser.add_argument(
        "--build-cache-max",
        default=DEFAULT_BUILD_CACHE_MAX,
        help="Maximum BuildKit cache usage after cleanup (default: 20GB)",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Apply the plan; the default is a read-only dry run",
    )
    return parser


def main() -> int:
    args = _build_parser().parse_args()
    build_cache_max = args.build_cache_max.upper()
    if BUILD_CACHE_SIZE_RE.fullmatch(build_cache_max) is None:
        print(
            "ERROR: --build-cache-max must use a positive size such as 20GB.",
            file=sys.stderr,
        )
        return 2

    try:
        plan = build_cleanup_plan(
            args.output_root,
            frozenset(args.keep_version),
            keep_incomplete=args.keep_incomplete,
        )
    except (CleanupError, OSError, subprocess.CalledProcessError) as exc:
        print(f"ERROR: Unable to plan local cleanup: {exc}", file=sys.stderr)
        return 1

    _describe_plan(plan, build_cache_max)
    if not args.apply:
        print("Dry run only; pass --apply to remove the listed artifacts.")
        return 0

    failures = apply_cleanup(plan, build_cache_max)
    for failure in failures:
        print(f"WARNING: {failure}", file=sys.stderr)
    if failures:
        print(
            f"ERROR: Local cleanup completed with {len(failures)} failure(s).",
            file=sys.stderr,
        )
        return 1
    print("Local deployment artifact cleanup complete.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
