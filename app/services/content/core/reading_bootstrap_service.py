"""Small, fail-open projection used while a Reading screen starts."""

from typing import Any


def _flatten_navigable_toc(items: object) -> list[dict[str, str]]:
    if not isinstance(items, list):
        return []

    flattened: list[dict[str, str]] = []
    for raw_item in items:
        if not isinstance(raw_item, dict):
            continue
        source_id = str(raw_item.get("source_id") or "").strip()
        title = str(raw_item.get("title") or "").strip()
        if source_id:
            flattened.append(
                {
                    "source_id": source_id,
                    "title": title or "Untitled",
                }
            )
        flattened.extend(_flatten_navigable_toc(raw_item.get("children")))
    return flattened


def build_reader_bootstrap(
    *,
    payload: dict[str, Any],
    source_id: str,
    core_revision: str,
    study_revision: str,
    lookup_count: int,
    lookup_count_capped: bool,
) -> dict[str, Any]:
    """Build bounded navigation and lookup metadata without another query."""

    metadata = payload.get("metadata")
    toc = metadata.get("toc") if isinstance(metadata, dict) else None
    navigable = _flatten_navigable_toc(toc)
    normalized_source_id = str(payload.get("id") or source_id).strip()
    active_index = next(
        (
            index
            for index, item in enumerate(navigable)
            if item["source_id"] == normalized_source_id
        ),
        -1,
    )
    previous_item = navigable[active_index - 1] if active_index > 0 else None
    next_item = (
        navigable[active_index + 1]
        if active_index >= 0 and active_index + 1 < len(navigable)
        else None
    )

    return {
        "schema_version": 1,
        "navigation": {
            "previous": previous_item,
            "next": next_item,
        },
        "lookup": {
            "count": max(int(lookup_count), 0),
            "capped": bool(lookup_count_capped),
        },
        "revisions": {
            "core": str(core_revision),
            "study": str(study_revision),
        },
    }
