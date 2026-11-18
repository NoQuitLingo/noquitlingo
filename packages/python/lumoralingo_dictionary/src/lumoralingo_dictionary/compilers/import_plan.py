from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

from lumoralingo_dictionary.compilers.html_artifact import (
    HtmlArtifactCompileProgress,
    MDXHtmlArtifactCompiler,
)


def run_import_plan(args: Any) -> dict[str, Any]:
    plan = load_import_plan(args.plan_json)
    selected_sources = select_plan_sources(
        plan,
        source_ids=args.source_id,
        max_sources=args.max_sources,
    )
    compiled_sources = []
    skipped_sources = []
    for source in selected_sources:
        selection = choose_resource_paths(
            source,
            resource_policy=args.resource_policy,
            max_mdd_bytes=args.max_mdd_bytes,
        )
        started_at = datetime.now(timezone.utc).isoformat()
        try:
            progress_callback = getattr(args, "progress_callback", None)
            if progress_callback is None and args.progress_every:
                progress_callback = print_progress
            result = MDXHtmlArtifactCompiler(
                mdx_path=source["mdx_path"],
                mdd_paths=selection["mdd_paths"],
                sidecar_paths=selection["sidecar_paths"],
                output_root=args.output_root,
                source_id=source["source_id"],
                display_name=source["display_name"],
            ).compile(
                limit=args.limit,
                words=args.word,
                progress_every=args.progress_every,
                progress_callback=progress_callback,
                include_resources=bool(
                    selection["mdd_paths"] or selection["sidecar_paths"]
                ),
            )
            compiled_sources.append(
                {
                    "source_id": result.source_id,
                    "display_name": source["display_name"],
                    "output_dir": str(result.output_dir),
                    "db_path": str(result.db_path),
                    "manifest_path": str(result.manifest_path),
                    "entry_count": result.entry_count,
                    "resource_count": result.resource_count,
                    "import_error_count": result.import_error_count,
                    "elapsed_seconds": result.elapsed_seconds,
                    "entries_per_second": result.entries_per_second,
                    "resource_selection": selection,
                    "started_at": started_at,
                    "completed_at": datetime.now(timezone.utc).isoformat(),
                }
            )
        except Exception as exc:
            skipped_sources.append(
                {
                    "source_id": source.get("source_id"),
                    "display_name": source.get("display_name"),
                    "reason": str(exc),
                    "resource_selection": selection,
                }
            )

    if args.write_registry:
        write_registry(
            args.output_root,
            compiled_sources,
            merge_existing=bool(getattr(args, "merge_registry", False)),
        )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "plan_json": str(args.plan_json),
        "output_root": str(args.output_root),
        "requested": {
            "source_ids": args.source_id or "all",
            "word": args.word,
            "limit": args.limit,
            "max_sources": args.max_sources,
            "resource_policy": args.resource_policy,
            "max_mdd_bytes": args.max_mdd_bytes,
            "write_registry": args.write_registry,
        },
        "summary": {
            "selected_source_count": len(selected_sources),
            "compiled_source_count": len(compiled_sources),
            "skipped_source_count": len(skipped_sources),
            "has_selected_sources": bool(selected_sources),
            "entry_count": sum(item["entry_count"] for item in compiled_sources),
            "resource_count": sum(item["resource_count"] for item in compiled_sources),
            "import_error_count": sum(
                item["import_error_count"] for item in compiled_sources
            ),
        },
        "compiled_sources": compiled_sources,
        "skipped_sources": skipped_sources,
    }


def load_import_plan(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("sources"), list):
        raise ValueError("import plan must contain a sources list")
    return data


def select_plan_sources(
    plan: dict[str, Any],
    *,
    source_ids: list[str] | None,
    max_sources: int | None = None,
) -> list[dict[str, Any]]:
    sources = [source for source in plan["sources"] if isinstance(source, dict)]
    if source_ids:
        wanted = set(source_ids)
        sources = [source for source in sources if source.get("source_id") in wanted]
        missing = sorted(wanted - {str(source.get("source_id")) for source in sources})
        if missing:
            raise ValueError(
                f"source_id not found in import plan: {', '.join(missing)}"
            )
    if max_sources is not None:
        sources = sources[:max_sources]
    return sources


def choose_resource_paths(
    source: dict[str, Any],
    *,
    resource_policy: str,
    max_mdd_bytes: int,
) -> dict[str, Any]:
    planned_mdd_paths = [str(path) for path in source.get("mdd_paths", [])]
    planned_sidecar_paths = [str(path) for path in source.get("sidecar_paths", [])]
    mdd_size_bytes = int(source.get("mdd_size_bytes") or 0)

    mdd_paths: list[str] = []
    sidecar_paths: list[str] = []
    skipped_reasons: list[str] = []

    if resource_policy == "skip":
        skipped_reasons.append("resource_policy_skip")
    elif resource_policy == "sidecar":
        sidecar_paths = planned_sidecar_paths
        if planned_mdd_paths:
            skipped_reasons.append("mdd_skipped_by_sidecar_policy")
    elif resource_policy == "mdd-under-limit":
        sidecar_paths = planned_sidecar_paths
        if mdd_size_bytes <= max_mdd_bytes:
            mdd_paths = planned_mdd_paths
        elif planned_mdd_paths:
            skipped_reasons.append(
                f"mdd_size_exceeds_limit:{mdd_size_bytes}>{max_mdd_bytes}"
            )
    elif resource_policy == "all":
        mdd_paths = planned_mdd_paths
        sidecar_paths = planned_sidecar_paths
    else:
        raise ValueError(f"unsupported resource policy: {resource_policy}")

    return {
        "policy": resource_policy,
        "mdd_paths": mdd_paths,
        "sidecar_paths": sidecar_paths,
        "planned_mdd_size_bytes": mdd_size_bytes,
        "planned_sidecar_size_bytes": int(source.get("sidecar_size_bytes") or 0),
        "skipped_reasons": skipped_reasons,
    }


def write_registry(
    output_root: Path,
    compiled_sources: list[dict[str, Any]],
    *,
    merge_existing: bool = False,
) -> Path:
    output_root.mkdir(parents=True, exist_ok=True)
    registry_path = output_root / "registry.json"
    registry_sources = []
    if merge_existing and registry_path.exists():
        registry_sources = _load_registry_sources(registry_path)

    existing_by_source_id = {
        str(item.get("source_id")): item
        for item in registry_sources
        if isinstance(item, dict) and item.get("source_id")
    }
    for source in compiled_sources:
        existing_by_source_id[source["source_id"]] = {
            "source_id": source["source_id"],
            "manifest_path": f"{source['source_id']}/manifest.json",
        }

    if merge_existing:
        sources = list(existing_by_source_id.values())
    else:
        sources = [
            {
                "source_id": source["source_id"],
                "manifest_path": f"{source['source_id']}/manifest.json",
            }
            for source in compiled_sources
        ]

    registry = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "sources": sorted(sources, key=lambda item: item["source_id"]),
    }
    registry_path.write_text(
        json.dumps(registry, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    return registry_path


def print_progress(progress: HtmlArtifactCompileProgress) -> None:
    print(
        f"[{progress.source_id}] entries={progress.entry_count} "
        f"resources={progress.resource_count} errors={progress.import_error_count} "
        f"elapsed={progress.elapsed_seconds:.1f}s "
        f"entries_per_second={progress.entries_per_second:.1f}"
    )


def _load_registry_sources(registry_path: Path) -> list[dict[str, Any]]:
    data = json.loads(registry_path.read_text(encoding="utf-8"))
    entries = data.get("sources", data) if isinstance(data, dict) else data
    if not isinstance(entries, list):
        raise ValueError("dictionary registry.json must contain a sources list")
    sources = []
    for item in entries:
        if isinstance(item, dict):
            sources.append(item)
        elif isinstance(item, str):
            manifest_path = PurePosixPath(item.replace("\\", "/"))
            source_id = manifest_path.parent.name or manifest_path.stem
            sources.append({"source_id": source_id, "manifest_path": item})
    return sources
