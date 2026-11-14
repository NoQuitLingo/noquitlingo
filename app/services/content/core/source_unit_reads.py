"""Indexed unit metadata, with explicit projections for progress locators.

Cards and learning admission never hydrate the unit body. Progress may also need
physical document spans; only that caller opts into the consumed locator keys.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.models.content.content_orm import SourceItemUnit


_UNIT_FIELDS = (
    "id",
    "source_item_id",
    "source_id",
    "source_type",
    "unit_index",
    "title",
    "progress_unit",
    "progress_total",
    "indexed_generation",
    "indexed_at",
    "updated_at",
)
_LOCATOR_FIELDS = (
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
    "physical_sentence_start",
    "document_spans",
)


@dataclass(frozen=True)
class SourceUnitSummary:
    id: int
    source_item_id: int
    source_id: str
    source_type: str
    unit_index: int
    title: str
    progress_unit: str
    progress_total: int
    indexed_generation: int
    indexed_at: datetime | None
    updated_at: datetime | None
    artifact_key: Any
    document_revision: Any
    locator_fields: Mapping[str, Any]


def source_unit_summary_columns(
    *, include_locator: bool = False, include_revision: bool = False
):
    columns = [
        getattr(SourceItemUnit, field).label(f"unit__{field}") for field in _UNIT_FIELDS
    ]
    if include_revision:
        columns.extend(
            SourceItemUnit.detail_json[field].label(f"unit__{field}")
            for field in ("artifact_key", "document_revision")
        )
    if include_locator:
        columns.extend(
            SourceItemUnit.detail_json[field].label(f"unit_locator__{field}")
            for field in _LOCATOR_FIELDS
        )
    return tuple(columns)


def source_unit_summary_from_row(row: Mapping[str, Any]) -> SourceUnitSummary:
    return SourceUnitSummary(
        **{field: row[f"unit__{field}"] for field in _UNIT_FIELDS},
        artifact_key=row.get("unit__artifact_key"),
        document_revision=row.get("unit__document_revision"),
        locator_fields={
            field: row[f"unit_locator__{field}"]
            for field in _LOCATOR_FIELDS
            if f"unit_locator__{field}" in row
        },
    )
