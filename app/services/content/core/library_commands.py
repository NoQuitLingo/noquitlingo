"""Short account-only library mutations; shared bytes/history are not deleted."""

import logging

from sqlalchemy import select, update

from app.core.db import AsyncSessionFactory
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.models.content.library_entry_orm import LibraryEntry
from app.models.content.library_entry_schemas import (
    ImportedLibraryKind,
    LibraryEntryRemovalResponse,
)
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.continue_visibility import clear_continue_visibility
from app.services.content.core.library_entries import (
    LibraryEntryError,
    imported_content_clause,
    lock_imported_item,
)
from app.services.core.cache_invalidation import invalidate_content


_SOURCES = {
    "reading": "builtin:reading:local",
    "comic": "builtin:visual-reading:local",
    "audiobook": "builtin:audiobook:local",
}


async def remove_imported_library_entry(
    session_factory: AsyncSessionFactory,
    *,
    user_id: str,
    kind: ImportedLibraryKind,
    item_id: str,
) -> LibraryEntryRemovalResponse:
    async with session_factory() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        # Include removed/inactive rows for idempotency, but never another
        # account's record, unassigned folders, plain text or an RSS subscription.
        database_id = await db.scalar(
            select(SourceItem.id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .join(LibraryEntry, LibraryEntry.source_item_id == SourceItem.id)
            .where(
                ContentSource.source_id == _SOURCES.get(kind),
                SourceItem.item_id == item_id,
                LibraryEntry.user_id == user_id,
                imported_content_clause(),
            )
        )
        if database_id is None:
            raise LibraryEntryError()
        await lock_imported_item(db, database_id)
        # Same item -> asset -> claim order as ready intake. Withdrawal also
        # cancels this account's unconsumed re-import intent, never another's.
        asset_ids = list(
            await db.scalars(
                with_for_update_if_supported(
                    select(ContentUploadAsset.id)
                    .where(
                        ContentUploadAsset.source_item_id == database_id,
                    )
                    .order_by(ContentUploadAsset.id),
                    db,
                )
            )
        )
        if asset_ids:
            await db.execute(
                update(ContentUploadClaim)
                .where(
                    ContentUploadClaim.asset_id.in_(asset_ids),
                    ContentUploadClaim.user_id == user_id,
                )
                .values(inclusion_pending=False)
            )
        membership = await withdraw_content_entry(
            db, item_id=database_id, user_id=user_id
        )
        if kind == "reading":
            await clear_continue_visibility(
                db, user_id=user_id, source_item_id=database_id
            )
        await db.commit()
    # Membership is checked on every read/cache hit, independent of this local
    # projection invalidation. No provider call or byte deletion runs here.
    try:
        await invalidate_content(user_id)
    except Exception:
        # Current permission/cache identity is durable; do not turn a committed
        # removal into a misleading failure because an optional local bump failed.
        logging.getLogger(__name__).warning("Library projection invalidation failed")
    return LibraryEntryRemovalResponse(
        kind=kind,
        item_id=item_id,
        removed_at=membership.removed_at,
    )
