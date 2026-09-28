"""Small, fail-open projection used while a Reading screen starts."""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.orm import SourceItemUnit


def _flatten_navigable_toc(items: object) -> list[dict[str, str]]:
    if not isinstance(items, list):
        return []

    flattened: list[dict[str, str]] = []
    seen_source_ids: set[str] = set()

    def visit(raw_items: object) -> None:
        if not isinstance(raw_items, list):
            return
        for raw_item in raw_items:
            if not isinstance(raw_item, dict):
                continue
            source_id = str(raw_item.get("source_id") or "").strip()
            title = str(raw_item.get("title") or "").strip()
            if source_id and source_id not in seen_source_ids:
                seen_source_ids.add(source_id)
                flattened.append(
                    {
                        "source_id": source_id,
                        "title": title or "Untitled",
                    }
                )
            visit(raw_item.get("children"))

    visit(items)
    return flattened


def indexed_reader_navigation_statement(source_id: str):
    """Keep one neighbor-selection policy for ordinary and byte-admitted reads."""

    normalized_source_id = str(source_id or "").strip()
    if not normalized_source_id:
        return None

    current = aliased(SourceItemUnit, name="reader_current_unit")
    previous = aliased(SourceItemUnit, name="reader_previous_unit")
    following = aliased(SourceItemUnit, name="reader_next_unit")

    def neighbor_value(unit, column, *, previous_direction: bool):
        ordering = (
            unit.unit_index.desc() if previous_direction else unit.unit_index.asc()
        )
        comparison = (
            unit.unit_index < current.unit_index
            if previous_direction
            else unit.unit_index > current.unit_index
        )
        return (
            select(column)
            .where(
                unit.source_item_id == current.source_item_id,
                unit.source_type == current.source_type,
                unit.status == "active",
                comparison,
            )
            .order_by(ordering)
            .limit(1)
            .correlate(current)
            .scalar_subquery()
        )

    statement = (
        select(
            neighbor_value(previous, previous.source_id, previous_direction=True).label(
                "previous_source_id"
            ),
            neighbor_value(previous, previous.title, previous_direction=True).label(
                "previous_title"
            ),
            neighbor_value(
                following, following.source_id, previous_direction=False
            ).label("next_source_id"),
            neighbor_value(following, following.title, previous_direction=False).label(
                "next_title"
            ),
        )
        .select_from(current)
        .where(
            current.source_id == normalized_source_id,
            current.source_type == "epub",
            current.status == "active",
        )
        .limit(1)
    )
    return statement


def project_indexed_reader_navigation(row) -> dict[str, dict[str, str] | None] | None:
    if row is None:
        return None

    def project(source_value: object, title_value: object):
        neighbor_source_id = str(source_value or "").strip()
        if not neighbor_source_id:
            return None
        title = str(title_value or "").strip()
        return {
            "source_id": neighbor_source_id,
            "title": title or "Untitled",
        }

    return {
        "previous": project(row[0], row[1]),
        "next": project(row[2], row[3]),
    }


async def fetch_indexed_reader_navigation(
    db: AsyncSession,
    source_id: str,
) -> dict[str, dict[str, str] | None] | None:
    """Fetch exact active-unit neighbors in one indexed DB round trip."""
    statement = indexed_reader_navigation_statement(source_id)
    row = (await db.execute(statement)).one_or_none() if statement is not None else None
    return project_indexed_reader_navigation(
        (row.previous_source_id, row.previous_title, row.next_source_id, row.next_title)
        if row is not None
        else None
    )


def build_reader_bootstrap(
    *,
    payload: dict[str, Any],
    source_id: str,
    core_revision: str,
    study_revision: str,
    lookup_count: int,
    lookup_count_capped: bool,
    indexed_navigation: dict[str, dict[str, str] | None] | None = None,
) -> dict[str, Any]:
    """Build bounded navigation and lookup metadata without another query."""

    navigation = indexed_navigation
    if navigation is None:
        # Indexed neighbors are already authoritative and bounded. Do not walk
        # or hydrate a potentially giant TOC merely to discard that projection.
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
        navigation = {
            "previous": navigable[active_index - 1] if active_index > 0 else None,
            "next": (
                navigable[active_index + 1]
                if active_index >= 0 and active_index + 1 < len(navigable)
                else None
            ),
        }

    return {
        "schema_version": 1,
        "navigation": navigation,
        "lookup": {
            "count": max(int(lookup_count), 0),
            "capped": bool(lookup_count_capped),
        },
        "revisions": {
            "core": str(core_revision),
            "study": str(study_revision),
        },
    }
