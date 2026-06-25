from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

from lumoralingo_dictionary.schemas.artifact import validate_source_id


SIDECAR_RESOURCE_SUFFIXES = {
    ".css",
    ".js",
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".bmp",
    ".svg",
    ".ttf",
    ".otf",
    ".woff",
    ".woff2",
}


@dataclass(frozen=True)
class LocalDictionaryImportPlan:
    source_id: str
    display_name: str
    root_path: Path
    source_dir: Path
    mdx_path: Path
    mdd_paths: tuple[Path, ...]
    sidecar_paths: tuple[Path, ...]
    relative_dir: str
    mdx_size_bytes: int
    mdd_size_bytes: int
    sidecar_size_bytes: int
    warnings: tuple[str, ...] = ()

    @property
    def total_size_bytes(self) -> int:
        return self.mdx_size_bytes + self.mdd_size_bytes + self.sidecar_size_bytes

    def to_dict(self) -> dict[str, object]:
        return {
            "source_id": self.source_id,
            "display_name": self.display_name,
            "root_path": str(self.root_path),
            "source_dir": str(self.source_dir),
            "relative_dir": self.relative_dir,
            "mdx_path": str(self.mdx_path),
            "mdd_paths": [str(path) for path in self.mdd_paths],
            "sidecar_paths": [str(path) for path in self.sidecar_paths],
            "mdx_size_bytes": self.mdx_size_bytes,
            "mdd_size_bytes": self.mdd_size_bytes,
            "sidecar_size_bytes": self.sidecar_size_bytes,
            "total_size_bytes": self.total_size_bytes,
            "warnings": list(self.warnings),
        }


def discover_local_dictionary_sources(
    roots: Iterable[str | Path],
) -> list[LocalDictionaryImportPlan]:
    plans: list[LocalDictionaryImportPlan] = []
    used_source_ids: set[str] = set()
    for root_value in roots:
        root = Path(root_value).resolve()
        if not root.exists() or not root.is_dir():
            continue
        for mdx_path in sorted(root.rglob("*.mdx")):
            if mdx_path.name.lower().endswith(".cache.pkl"):
                continue
            if not mdx_path.is_file():
                continue
            plan = build_local_dictionary_import_plan(
                mdx_path=mdx_path,
                root_path=root,
                used_source_ids=used_source_ids,
            )
            used_source_ids.add(plan.source_id)
            plans.append(plan)
    return plans


def build_import_plan_report(
    roots: Iterable[str | Path],
) -> dict[str, object]:
    root_values = list(roots)
    root_statuses = _build_root_statuses(root_values)
    plans = discover_local_dictionary_sources(root_values)
    plan_dicts = [plan.to_dict() for plan in plans]
    for status in root_statuses:
        root_path = Path(str(status["root"]))
        status["source_count"] = sum(
            1 for plan in plans if plan.root_path == root_path
        )
    return {
        "roots": [str(Path(root).resolve()) for root in root_values],
        "root_statuses": root_statuses,
        "summary": {
            "source_count": len(plans),
            "mdx_size_bytes": sum(plan.mdx_size_bytes for plan in plans),
            "mdd_size_bytes": sum(plan.mdd_size_bytes for plan in plans),
            "sidecar_size_bytes": sum(plan.sidecar_size_bytes for plan in plans),
            "total_size_bytes": sum(plan.total_size_bytes for plan in plans),
            "source_with_multiple_mdds_count": sum(
                1 for plan in plans if len(plan.mdd_paths) > 1
            ),
            "source_without_mdd_count": sum(1 for plan in plans if not plan.mdd_paths),
        },
        "validation": build_import_plan_validation(
            root_statuses=root_statuses,
            sources=plan_dicts,
        ),
        "sources": plan_dicts,
    }


def build_import_plan_validation(
    *,
    root_statuses: list[dict[str, object]],
    sources: list[dict[str, object]],
) -> dict[str, object]:
    issues: list[dict[str, object]] = []
    warnings: list[dict[str, object]] = []
    warning_counts: dict[str, int] = {}

    if not root_statuses:
        issues.append({"type": "no_roots_configured"})

    for root in root_statuses:
        root_path = str(root.get("root") or "")
        if not root.get("exists"):
            issues.append({"type": "root_missing", "root": root_path})
        elif not root.get("is_dir"):
            issues.append({"type": "root_not_directory", "root": root_path})

    if root_statuses and not sources:
        issues.append({"type": "no_dictionary_sources_discovered"})

    seen_source_ids: set[str] = set()
    duplicate_source_ids: set[str] = set()
    for source in sources:
        source_id = str(source.get("source_id") or "")
        if source_id in seen_source_ids:
            duplicate_source_ids.add(source_id)
        else:
            seen_source_ids.add(source_id)

        mdx_path = Path(str(source.get("mdx_path") or ""))
        if not mdx_path.exists() or not mdx_path.is_file():
            issues.append(
                {
                    "type": "source_mdx_missing",
                    "source_id": source_id,
                    "mdx_path": str(mdx_path),
                }
            )

        for warning in source.get("warnings", []):
            warning_text = str(warning)
            warning_counts[warning_text] = warning_counts.get(warning_text, 0) + 1
            warnings.append(
                {
                    "type": warning_text,
                    "source_id": source_id,
                    "display_name": source.get("display_name"),
                }
            )

    for source_id in sorted(duplicate_source_ids):
        issues.append({"type": "duplicate_source_id", "source_id": source_id})

    return {
        "passed": not issues,
        "issue_count": len(issues),
        "warning_count": len(warnings),
        "warning_counts": dict(sorted(warning_counts.items())),
        "issues": issues,
        "warnings": warnings,
    }


def build_local_dictionary_import_plan(
    *,
    mdx_path: str | Path,
    root_path: str | Path,
    used_source_ids: set[str] | None = None,
) -> LocalDictionaryImportPlan:
    mdx = Path(mdx_path).resolve()
    root = Path(root_path).resolve()
    source_dir = mdx.parent
    relative_dir = _safe_relative_dir(source_dir, root)
    source_id = make_local_source_id(mdx, root=root)
    if used_source_ids:
        source_id = _dedupe_source_id(source_id, used_source_ids)
    validate_source_id(source_id)
    mdd_paths = tuple(find_mdd_paths_for_mdx(mdx))
    sidecar_paths = tuple(find_sidecar_resource_paths(mdx))
    warnings = []
    if len(mdd_paths) > 1:
        warnings.append("multiple_mdd_resources")
    if not mdd_paths:
        warnings.append("no_mdd_resources")
    return LocalDictionaryImportPlan(
        source_id=source_id,
        display_name=mdx.stem,
        root_path=root,
        source_dir=source_dir,
        mdx_path=mdx,
        mdd_paths=mdd_paths,
        sidecar_paths=sidecar_paths,
        relative_dir=relative_dir,
        mdx_size_bytes=_file_size(mdx),
        mdd_size_bytes=sum(_file_size(path) for path in mdd_paths),
        sidecar_size_bytes=sum(_file_size(path) for path in sidecar_paths),
        warnings=tuple(warnings),
    )


def find_mdd_paths_for_mdx(mdx_path: str | Path) -> list[Path]:
    mdx = Path(mdx_path).resolve()
    source_dir = mdx.parent
    stem_lower = mdx.stem.lower()
    candidates = []
    for path in source_dir.glob("*.mdd"):
        suffix_stem = path.stem.lower()
        if suffix_stem == stem_lower or suffix_stem.startswith(f"{stem_lower}."):
            candidates.append(path.resolve())
    return sorted(candidates)


def find_sidecar_resource_paths(mdx_path: str | Path) -> list[Path]:
    mdx = Path(mdx_path).resolve()
    source_dir = mdx.parent
    result = []
    for path in source_dir.iterdir():
        if not path.is_file():
            continue
        suffix = path.suffix.lower()
        if suffix in SIDECAR_RESOURCE_SUFFIXES:
            result.append(path.resolve())
    return sorted(result)


def make_local_source_id(mdx_path: str | Path, *, root: str | Path) -> str:
    mdx = Path(mdx_path).resolve()
    root_path = Path(root).resolve()
    relative = _safe_relative_path(mdx, root_path).replace("\\", "/")
    digest_source = f"{root_path.name}/{relative}".lower()
    digest = hashlib.sha1(digest_source.encode("utf-8")).hexdigest()[:8]
    token = _ascii_slug(mdx.stem) or "dict"
    max_token_len = 80 - len("local__") - len(digest)
    token = token[:max_token_len].strip("_") or "dict"
    return f"local_{token}_{digest}"


def _ascii_slug(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "_", ascii_text.lower()).strip("_")


def _dedupe_source_id(source_id: str, used_source_ids: set[str]) -> str:
    if source_id not in used_source_ids:
        return source_id
    for index in range(2, 1000):
        suffix = f"_{index}"
        candidate = f"{source_id[:80 - len(suffix)]}{suffix}"
        if candidate not in used_source_ids:
            return candidate
    raise ValueError(f"unable to generate unique source_id for {source_id}")


def _safe_relative_path(path: Path, root: Path) -> str:
    try:
        return str(path.relative_to(root))
    except ValueError:
        return path.name


def _safe_relative_dir(path: Path, root: Path) -> str:
    relative = _safe_relative_path(path, root)
    return "" if relative == "." else relative.replace("\\", "/")


def _file_size(path: Path) -> int:
    return path.stat().st_size if path.exists() else 0


def _build_root_statuses(roots: Iterable[str | Path]) -> list[dict[str, object]]:
    statuses = []
    for root_value in roots:
        root = Path(root_value).resolve()
        statuses.append(
            {
                "root": str(root),
                "exists": root.exists(),
                "is_dir": root.is_dir(),
                "source_count": 0,
            }
        )
    return statuses
