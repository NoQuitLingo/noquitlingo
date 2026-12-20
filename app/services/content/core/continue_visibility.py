"""Account-owned EPUB visibility, independent of progress and settings sync."""

from dataclasses import dataclass, field
from typing import NotRequired, TypedDict

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.continue_schemas import (
    ContinueVisibility,
    ContinueVisibilityCommand,
    ContinueVisibilityReceipt,
)
from app.models.core.preferences_orm import UserPreference
from app.services.content.core.library_entries import (
    active_library_entry_clause,
    imported_content_clause,
)
from app.services.core.local_command_receipts import claim_local_command
from app.services.core.source_id import build_epub_source_id, parse_strict_source_id

_NAMESPACE = "continue_visibility"
# Keep at most one recency hint per book, up to the largest Continue response.
_MAX_REOPENED = 20


class _Book(TypedDict):
    source_item_id: int
    hidden_by: NotRequired[str]
    reopened_at: NotRequired[str]


@dataclass(frozen=True)
class ContinueVisibilityState:
    revision: int = 0
    books: dict[str, _Book] = field(default_factory=dict)

    def public(self) -> ContinueVisibility:
        return ContinueVisibility(
            revision=self.revision,
            hidden={
                key: book["hidden_by"]
                for key, book in self.books.items()
                if "hidden_by" in book
            },
        )


def _preferences(user_id: str):
    return select(UserPreference).where(
        UserPreference.user_id == user_id, UserPreference.namespace == _NAMESPACE
    )


async def read_continue_visibility(
    db: AsyncSession, user_id: str
) -> ContinueVisibilityState:
    row = await db.scalar(
        _preferences(user_id).execution_options(populate_existing=True)
    )
    if row is None:
        return ContinueVisibilityState()
    return ContinueVisibilityState(row.revision, row.preferences_json)


async def _lock_preferences(db: AsyncSession, user_id: str) -> UserPreference | None:
    return await db.scalar(
        _preferences(user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _admit_book(
    db: AsyncSession, user_id: str, source_id: str
) -> tuple[str, int]:
    parsed = parse_strict_source_id(source_id)
    if (
        parsed is None
        or parsed.source_type != "epub"
        or not 0 <= parsed.unit_index < 2**31
        or "\x00" in source_id
        or parsed.unit_model_version is None
        or not parsed.item_id.strip()
        or build_epub_source_id(
            parsed.item_id,
            parsed.unit_index,
            unit_model_version=parsed.unit_model_version,
        )
        != source_id
    ):
        raise HTTPException(status_code=422, detail="Invalid EPUB chapter")

    # Same item -> account preference lock order as Library removal. Recheck
    # membership after the item lock: withdrawal may have won while we waited.
    query = (
        select(SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
        .where(
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.source_id == source_id,
            SourceItemUnit.unit_index == parsed.unit_index,
            SourceItemUnit.status == "active",
            SourceItem.status == "active",
            ContentSource.status == "active",
            ContentSource.source_type == "reading",
            imported_content_clause(),
            active_library_entry_clause(user_id),
        )
        .order_by(SourceItem.id)
        .limit(1)
    )
    item_id = await db.scalar(with_for_update_if_supported(query, db, of=SourceItem))
    if item_id is None or not await db.scalar(query.where(SourceItem.id == item_id)):
        raise HTTPException(status_code=404, detail="Reading unit not found")
    return f"epub:{parsed.item_id}", item_id


async def apply_continue_visibility(
    db: AsyncSession, user_id: str, command: ContinueVisibilityCommand
) -> ContinueVisibilityReceipt:
    receipt, fresh = await claim_local_command(
        db,
        user_id=user_id,
        operation_id=command.operation_id,
        domain=_NAMESPACE,
        payload=command.model_dump(mode="json"),
    )
    if not fresh:
        return ContinueVisibilityReceipt.model_validate(receipt.result)

    book_id, item_id = await _admit_book(db, user_id, command.source_id)
    # Do not use default preference sync or commit an empty row mid-command.
    await db.execute(
        insert_for_session(db, UserPreference)
        .values(user_id=user_id, namespace=_NAMESPACE)
        .on_conflict_do_nothing(index_elements=["user_id", "namespace"])
    )
    row = await _lock_preferences(db, user_id)
    assert row is not None
    books: dict[str, _Book] = dict(row.preferences_json)
    book = books.get(book_id)
    if command.action == "hide":
        books[book_id] = {"source_item_id": item_id, "hidden_by": command.operation_id}
    elif book is not None and book.get("hidden_by") == command.hide_id:
        books[book_id] = {
            "source_item_id": item_id,
            "reopened_at": utc_now().isoformat(),
        }
        recent = sorted(
            (entry["reopened_at"], key)
            for key, entry in books.items()
            if "reopened_at" in entry
        )
        for _, key in recent[:-_MAX_REOPENED]:
            del books[key]

    # A stale reopen still gets a durable receipt for the observed state, not
    # a new revision or a recency bump.
    if books != row.preferences_json:
        row.preferences_json = books
        row.revision += 1

    book = books.get(book_id)
    result = ContinueVisibilityReceipt(
        operation_id=command.operation_id,
        book_id=book_id,
        revision=row.revision,
        hidden_by=book.get("hidden_by") if book else None,
        reopened_at=book.get("reopened_at") if book else None,
    )
    receipt.result = result.model_dump(mode="json")
    await db.commit()
    return result


async def clear_continue_visibility(
    db: AsyncSession, *, user_id: str, source_item_id: int
) -> None:
    """Library removal owns the item lock and commit, including this change."""
    row = await _lock_preferences(db, user_id)
    if row is None:
        return
    books = {
        key: book
        for key, book in row.preferences_json.items()
        if book["source_item_id"] != source_item_id
    }
    if len(books) != len(row.preferences_json):
        row.preferences_json = books
        row.revision += 1
