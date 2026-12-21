"""Explicit indexed-source metadata projections, separate from content payloads.

The stored catalog is database-maintained from detail_json. Consumers that need
additional metadata or resources select those fields explicitly for their own
response profile; this summary never represents a complete SourceItem.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, fields
from datetime import datetime
from types import SimpleNamespace
from typing import Any

from app.language_core import resolve_language_context
from app.models.content.content_orm import SourceItem
from app.models.content.source_subscription_schemas import (
    CoverResource,
    LearningMode,
    ModeCapabilityState,
    OpenItemResponse,
)
from app.services.content.core.cover_resource_service import (
    build_list_cover_url,
    build_payload_cover_url,
    build_shelf_cover_resource,
)


@dataclass(frozen=True, slots=True)
class SourceItemSummary:
    id: int
    source_db_id: int
    item_id: str
    title: str
    item_type: str
    cover_url: str | None
    summary: str | None
    size_bytes: int | None
    checksum: str | None
    active_epub_artifact_key: str | None
    capabilities_json: dict[str, Any]
    source_format: str | None
    index_status: str | None
    local_book_id: str | None
    library_folder_key: str | None
    catalog_metadata: dict[str, Any]
    created_at: datetime
    updated_at: datetime

    @property
    def cover(self) -> CoverResource | None:
        return build_shelf_cover_resource(_cover_policy_input(self), include_cover=True)

    @property
    def payload_cover_url(self) -> str | None:
        return build_payload_cover_url(self)

    @property
    def cover_image_url(self) -> str | None:
        return build_list_cover_url(_cover_policy_input(self))

    @property
    def content_revision(self) -> str | None:
        from app.services.content.subscription.source_subscription_service import (
            source_item_content_revision,
        )

        return source_item_content_revision(self)

    @property
    def open_targets(self) -> dict[str, OpenItemResponse]:
        if self.item_type == "book" and self.source_format is None:
            return {}
        from app.services.content.subscription.source_subscription_service import (
            build_local_open_targets,
        )

        return build_local_open_targets(_open_target_policy_input(self))


def source_item_summary_columns(*, for_navigation: bool = False) -> tuple[Any, ...]:
    """Labels stay unambiguous alongside unit/item titles and ORM entities."""
    columns = tuple(
        (
            SourceItem.catalog_metadata_json
            if field.name == "catalog_metadata"
            else getattr(SourceItem, field.name)
        ).label(f"source_item__{field.name}")
        for field in fields(SourceItemSummary)
    )
    if for_navigation:
        return (
            *columns,
            SourceItem.detail_json["content_language"].label(
                "source_item__content_language"
            ),
        )
    return columns


def source_item_summary_from_row(row: Mapping[str, Any]) -> SourceItemSummary:
    """Consume one result.mappings() row, without retaining an ORM entity."""
    values = {
        field.name: row[f"source_item__{field.name}"]
        for field in fields(SourceItemSummary)
    }
    for name in ("catalog_metadata", "capabilities_json"):
        value = values[name]
        values[name] = dict(value) if isinstance(value, dict) else {}
    # Older indexes can advertise Study even when the book language rules it out.
    # Restrict the copied modes once for both shelf actions and open targets.
    language = row.get("source_item__content_language")
    modes = values["capabilities_json"]
    if (
        values["item_type"] == "book"
        and LearningMode.SENTENCE_STUDY.value in modes
        and isinstance(language, str)
        and not resolve_language_context(language).learning_language
    ):
        modes[LearningMode.SENTENCE_STUDY.value] = ModeCapabilityState.UNSUPPORTED.value
    # Text generated columns support predicates, but coerce numeric/bool JSON to
    # strings. Presentation/classification must retain the catalog's JSON types.
    # Keep real strings unchanged; each existing policy owns trim/case handling.
    for name in ("source_format", "index_status", "local_book_id"):
        value = values["catalog_metadata"].get(name)
        values[name] = value if isinstance(value, str) else None
    return SourceItemSummary(**values)


def _cover_policy_input(item: SourceItemSummary) -> SimpleNamespace:
    # Only the cover policy's catalog inputs are exposed as detail_json. This
    # private adapter is not a partial SourceItem passed to arbitrary readers.
    catalog = item.catalog_metadata
    return SimpleNamespace(
        id=item.id,
        item_id=item.item_id,
        item_type=item.item_type,
        cover_url=item.cover_url,
        checksum=item.checksum,
        active_epub_artifact_key=item.active_epub_artifact_key,
        detail_json={
            "cover": catalog.get("cover"),
            "storage_mode": catalog.get("storage_mode"),
            "document_revision": catalog.get("document_revision"),
            "source_format": item.source_format,
            "local_book_id": item.local_book_id,
        },
    )


def _open_target_policy_input(item: SourceItemSummary) -> SimpleNamespace:
    # Local shelves contain books/comics/audiobooks, not podcast episodes. All
    # navigation inputs for these item types are stored scalars/catalog fields.
    return SimpleNamespace(
        item_id=item.item_id,
        item_type=item.item_type,
        checksum=item.checksum,
        active_epub_artifact_key=item.active_epub_artifact_key,
        capabilities_json=item.capabilities_json,
        detail_json={
            "source_format": item.source_format,
            "index_status": item.index_status,
            "local_book_id": item.local_book_id,
            "epub_filename": item.catalog_metadata.get("epub_filename"),
        },
    )
