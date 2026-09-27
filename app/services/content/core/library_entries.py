"""Private imported-content membership, independent of bytes and learning.

The query predicate is suitable for counts and narrow projections: permissions
must be applied in SQL, not after loading another account's content. Mutations
run in a caller-owned short transaction and lock the stable SourceItem first;
publication/liveness mutations must use the same order before object row locks.
There is deliberately no public grant-by-hash or grant-by-item-id API.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import hashlib

from sqlalchemy import and_, false, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.library_entry_orm import LibraryEntry


class LibraryEntryError(ValueError):
    def __init__(self, code: str = "library.not_found"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class LibraryMembership:
    user_id: str
    source_item_id: int
    status: str
    created_at: datetime
    updated_at: datetime
    removed_at: datetime | None


def active_library_entry_clause(
    user_id: str | None,
    *,
    item_id=SourceItem.id,
) -> ColumnElement[bool]:
    """Correlated admission; aliases/units can supply their item-id expression.

    Item/source readiness is the caller's separate projection concern. This
    helper has no anonymous, null-owner, operator-folder or digest fallback.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        return false()
    return (
        select(LibraryEntry.source_item_id)
        .where(
            LibraryEntry.source_item_id == item_id,
            LibraryEntry.user_id == user_id,
            LibraryEntry.status == "active",
        )
        .correlate_except(LibraryEntry)
        .exists()
    )


def imported_content_clause(*, source=ContentSource, item=SourceItem):
    """Classify imported book/comic/audio rows, never grant access by itself."""
    return or_(
        and_(
            source.source_id == "builtin:reading:local",
            source.source_type == "reading",
            item.item_type == "book",
            func.lower(func.coalesce(item.detail_json["source_format"].as_string(), ""))
            != "plain_text",
        ),
        and_(
            source.source_id == "builtin:visual-reading:local",
            source.source_type == "visual-reading",
            item.item_type == "comic_book",
        ),
        and_(
            source.source_id == "builtin:audiobook:local",
            source.source_type == "audiobook",
            item.item_type == "audiobook_book",
        ),
    )


def accessible_indexed_item_clause(
    user_id: str | None, *, source=ContentSource, item=SourceItem
) -> ColumnElement[bool]:
    """Imported entries plus existing private plain text, not RSS subscriptions.

    Classification alone is not permission. Use this before hydrating metadata,
    selecting aliases, counting units or resolving files. Source/item readiness
    remains explicit in the calling query.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        return false()
    return or_(
        and_(
            imported_content_clause(source=source, item=item),
            active_library_entry_clause(user_id, item_id=item.id),
        ),
        and_(
            source.source_id == "builtin:reading:local",
            source.source_type == "reading",
            item.item_type == "book",
            func.lower(item.detail_json["source_format"].as_string()) == "plain_text",
            item.detail_json["owner_user_id"].as_string() == user_id,
        ),
    )


async def library_membership_cache_token(db: AsyncSession, *, user_id: str) -> str:
    """Live durable membership fingerprint for account-scoped shelf projections.

    Read this on every request, including cache hits. It is not a permission
    cache: token changes on withdrawal, revival and source/item unavailability,
    even if another process has not received a local cache-version bump. The
    projection itself must still use SQL admission. Content revisions and personal
    state have their own cache identity/version components.
    """
    rows = await db.execute(
        select(LibraryEntry.source_item_id, LibraryEntry.updated_at)
        .join(SourceItem, SourceItem.id == LibraryEntry.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            LibraryEntry.user_id == user_id,
            LibraryEntry.status == "active",
            SourceItem.status == "active",
            ContentSource.status == "active",
            imported_content_clause(),
        )
        .order_by(LibraryEntry.source_item_id)
    )
    digest = hashlib.sha256()
    for item_id, updated_at in rows:
        digest.update(f"{item_id}:{updated_at.isoformat()};".encode("ascii"))
    return digest.hexdigest()


async def lock_imported_item(db: AsyncSession, item_id: int) -> SourceItem:
    """Common lock order for entry, publication and last-reference changes."""
    item = await db.scalar(
        with_for_update_if_supported(
            select(SourceItem)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(SourceItem.id == item_id, imported_content_clause())
            .execution_options(populate_existing=True),
            db,
            of=SourceItem,
        )
    )
    if item is None:
        raise LibraryEntryError()
    return item


async def _membership(
    db: AsyncSession, user_id: str, item_id: int
) -> LibraryMembership:
    row = (
        await db.execute(
            select(
                LibraryEntry.user_id,
                LibraryEntry.source_item_id,
                LibraryEntry.status,
                LibraryEntry.created_at,
                LibraryEntry.updated_at,
                LibraryEntry.removed_at,
            ).where(
                LibraryEntry.user_id == user_id,
                LibraryEntry.source_item_id == item_id,
            )
        )
    ).one_or_none()
    if row is None:
        raise LibraryEntryError()
    return LibraryMembership(**row._mapping)


async def include_verified_item(
    db: AsyncSession, *, user_id: str, item_id: int, now: datetime | None = None
) -> LibraryMembership:
    """Internal activation/adoption only, after verified intake or approved import.

    Never call this because a client knows an item/digest. The domain owner must
    attach required live bytes and commit its publication in this transaction.
    Re-import revives the same account entry; it does not merge distinct items,
    replace their canonical identity or touch another account/learning records.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        raise LibraryEntryError("library.account_required")
    await lock_imported_item(db, item_id)
    instant = now or utc_now()
    statement = insert_for_session(db, LibraryEntry).values(
        user_id=user_id,
        source_item_id=item_id,
        status="active",
        removed_at=None,
        created_at=instant,
        updated_at=instant,
    )
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[LibraryEntry.user_id, LibraryEntry.source_item_id],
            set_={"status": "active", "removed_at": None, "updated_at": instant},
            where=LibraryEntry.status == "removed",
        )
    )
    return await _membership(db, user_id, item_id)


async def remove_library_entry(
    db: AsyncSession, *, user_id: str, item_id: int, now: datetime | None = None
) -> LibraryMembership:
    """Remove only this account's inclusion; retain history and stable linkage.

    Domain removal also detaches its byte liveness when the last active entry
    disappears, in this same transaction. This helper is not a global delete.
    Repeated removal returns the original removal instant without extending it.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        raise LibraryEntryError()
    await lock_imported_item(db, item_id)
    instant = now or utc_now()
    await db.execute(
        update(LibraryEntry)
        .where(
            LibraryEntry.user_id == user_id,
            LibraryEntry.source_item_id == item_id,
            LibraryEntry.status == "active",
        )
        .values(status="removed", removed_at=instant, updated_at=instant)
    )
    return await _membership(db, user_id, item_id)
