"""Explicit private indexed-book fixtures; no automatic grant on ORM insertion."""

import hashlib

from sqlalchemy import select

from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)


async def seed_private_audiobook(
    db,
    *,
    book_id: str,
    owners: tuple[str, ...],
    title: str = "Book",
    track_ranges: tuple[tuple[float, float | None], ...] = ((0, None),),
    asset_id: str | None = None,
    asset_status: str = "ready",
) -> SourceItem:
    source = await db.scalar(
        select(ContentSource).where(
            ContentSource.source_id == "builtin:audiobook:local"
        )
    )
    if source is None:
        source = ContentSource(
            source_id="builtin:audiobook:local",
            source_type="audiobook",
            title="Audiobooks",
            status="active",
        )
        db.add(source)
        await db.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=book_id,
        title=title,
        item_type="audiobook_book",
        status="active",
        detail_json={
            "index_status": "indexed",
            "track_count": len(track_ranges),
            "has_subtitles": False,
            **({"ingest_origin": "user_upload"} if asset_id else {}),
        },
    )
    db.add(item)
    await db.flush()
    for owner in owners:
        db.add(LibraryEntry(user_id=owner, source_item_id=item.id))
    for index, (start, end) in enumerate(track_ranges):
        db.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id=build_audiobook_source_id(book_id, index),
                source_type="audiobook",
                unit_index=index,
                title=f"Track {index + 1}",
                progress_unit="time",
                progress_total=int((end or start) - start),
                status="active",
                detail_json={
                    "track_id": build_local_audiobook_track_id(book_id, index),
                    "start_time": start,
                    "end_time": end,
                    "has_subtitles": False,
                },
            )
        )
    if asset_id:
        db.add(
            ContentUploadAsset(
                id=asset_id,
                sha256=hashlib.sha256(book_id.encode()).hexdigest(),
                source_item_id=item.id,
                content_kind="audiobook",
                format="audiobook",
                media_type="application/vnd.noquitlingo.audiobook+json",
                size_bytes=1,
                status=asset_status,
            )
        )
    await db.flush()
    return item
