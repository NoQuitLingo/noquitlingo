"""Explicit opt-ins for complete indexed-content payloads.

Metadata readers select scalar/stored catalog projections instead. These loaders
are for content processing and immutable snapshots, not a general query facade.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Load

from app.models.content.content_orm import SourceItem, SourceItemUnit

SOURCE_ITEM_CONTENT_GROUP = "source_item_content"
SOURCE_UNIT_CONTENT_GROUP = "source_unit_content"


def source_item_content_options() -> Load:
    return Load(SourceItem).undefer_group(SOURCE_ITEM_CONTENT_GROUP)


def source_unit_content_options() -> Load:
    return Load(SourceItemUnit).undefer_group(SOURCE_UNIT_CONTENT_GROUP)


async def get_source_item_content(
    db: AsyncSession, source_item_id: int
) -> SourceItem | None:
    # A SELECT also fills deferred fields on an identity-map hit. Session.get
    # can return a metadata-only instance without applying its loader options.
    return await db.scalar(
        select(SourceItem)
        .where(SourceItem.id == source_item_id)
        .options(source_item_content_options())
    )
