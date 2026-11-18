"""Short transaction guard shared by indexed publication and position replay.

Acquire only after provider/file work. Never commit a caller-owned transaction.
SQLite's no-op write also supports callers with an already-open transaction;
PostgreSQL locks the book row, including when no user progress row exists yet.
"""

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.capabilities import capabilities_for_session
from app.models.orm import SourceItem


async def lock_content_publication(
    db: AsyncSession, source_item_id: int
) -> SourceItem | None:
    if capabilities_for_session(db).dialect == "sqlite":
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id == source_item_id)
            .values(id=SourceItem.id, updated_at=SourceItem.updated_at)
            .execution_options(synchronize_session=False)
        )
    statement = select(SourceItem).where(SourceItem.id == source_item_id)
    if capabilities_for_session(db).supports_for_update:
        statement = statement.with_for_update()
    return await db.scalar(statement.execution_options(populate_existing=True))
