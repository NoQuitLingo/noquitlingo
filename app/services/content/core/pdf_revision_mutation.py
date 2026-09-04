from __future__ import annotations

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.capabilities import capabilities_for_session
from app.db.upsert import with_for_update_if_supported
from app.models.orm import SourceItem


async def lock_pdf_source_item(
    db: AsyncSession,
    *,
    source_item_id: int,
) -> SourceItem | None:
    """Serialize a short PDF revision mutation against source replacement.

    PostgreSQL uses a row lock. SQLite has no ``SELECT ... FOR UPDATE``, so a
    no-op write acquires its transaction-scoped writer reservation before the
    source row is reloaded. Callers must commit or roll back promptly and must
    not perform filesystem, provider, OCR, or other slow work while holding the
    lock.
    """

    capabilities = capabilities_for_session(db)
    if capabilities.dialect == "sqlite":
        result = await db.execute(
            update(SourceItem)
            .where(SourceItem.id == source_item_id)
            .values(
                checksum=SourceItem.checksum,
                updated_at=SourceItem.updated_at,
            )
            .execution_options(synchronize_session=False)
        )
        if not result.rowcount:
            return None

    statement = (
        select(SourceItem)
        .where(SourceItem.id == source_item_id)
        .execution_options(populate_existing=True)
    )
    result = await db.execute(with_for_update_if_supported(statement, db))
    return result.scalar_one_or_none()
