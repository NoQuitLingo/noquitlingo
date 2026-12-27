"""Account-owned Continue visibility, independent of progress and settings sync."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import NotRequired, TypedDict

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import normalize_instant_for_ordering, utc_now
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.continue_schemas import (
    ContinueVisibility,
    ContinueVisibilityCommand,
    ContinueVisibilityReceipt,
)
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeedSubscription
from app.models.core.preferences_orm import UserPreference
from app.services.content.audiobook.audiobook_access import (
    indexed_audiobook_access_clause,
)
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
    source_item_id: int | None
    dismissed_through: NotRequired[str]
    hidden_by: NotRequired[str]
    reopened_at: NotRequired[str]


@dataclass(frozen=True)
class ContinueVisibilityState:
    revision: int = 0
    books: dict[str, _Book] = field(default_factory=dict)

    def dismissed(self, card_id: str, activity: datetime | None) -> bool:
        cutoff = self.books.get(card_id, {}).get("dismissed_through")
        return cutoff is not None and normalize_instant_for_ordering(
            activity
        ) <= datetime.fromisoformat(cutoff)

    def public(self) -> ContinueVisibility:
        # Only EPUB needs a client-visible token for explicit reopen. Older
        # clients also validate every key in this map as an EPUB book ID.
        return ContinueVisibility(
            revision=self.revision,
            hidden={
                key: book["hidden_by"]
                for key, book in self.books.items()
                if "hidden_by" in book and "dismissed_through" not in book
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


async def _admit_card(
    db: AsyncSession, user_id: str, source_id: str
) -> tuple[str, int | None]:
    kind, _, content_id = source_id.partition(":")
    if not content_id.strip() or "\x00" in source_id:
        raise HTTPException(status_code=422, detail="Invalid Continue card")
    if kind == "podcast":
        if (
            not content_id.isascii()
            or not content_id.isdecimal()
            or content_id.startswith("0")
            or int(content_id) >= 2**31
        ):
            raise HTTPException(status_code=422, detail="Invalid podcast episode")
        episode = await db.scalar(
            select(PodcastEpisode.id)
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastEpisode.feed_id,
            )
            .where(
                PodcastEpisode.id == int(content_id),
                PodcastFeedSubscription.user_id == user_id,
            )
        )
        if episode is None:
            raise HTTPException(status_code=404, detail="Podcast episode not found")
        return source_id, None

    query = (
        select(SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItem.status == "active", ContentSource.status == "active")
        .order_by(SourceItem.id)
        .limit(1)
    )
    if kind == "audiobook":
        query = query.where(
            SourceItem.item_id == content_id, indexed_audiobook_access_clause(user_id)
        )
        card_id = source_id
    else:
        card_id, unit_id, index = _reading_target(kind, source_id)
        query = query.join(
            SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id
        ).where(
            SourceItemUnit.source_type == kind,
            SourceItemUnit.source_id == unit_id,
            SourceItemUnit.unit_index == index,
            SourceItemUnit.status == "active",
            ContentSource.source_type
            == ("visual-reading" if kind == "comic" else "reading"),
            imported_content_clause(),
            active_library_entry_clause(user_id),
        )

    # Same item -> account preference lock order as Library removal. Recheck
    # membership after the item lock: withdrawal may have won while we waited.
    item_id = await db.scalar(with_for_update_if_supported(query, db, of=SourceItem))
    if item_id is None or not await db.scalar(query.where(SourceItem.id == item_id)):
        raise HTTPException(status_code=404, detail="Continue item not found")
    return card_id, item_id


def _reading_target(kind: str, source_id: str) -> tuple[str, str, int]:
    if kind in {"pdf", "comic"} and source_id.count(":") == 1:
        return source_id, f"{source_id}:0", 0
    parsed = parse_strict_source_id(source_id)
    if (
        parsed is None
        or parsed.source_type != "epub"
        or not 0 <= parsed.unit_index < 2**31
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

    return f"epub:{parsed.item_id}", source_id, parsed.unit_index


async def apply_continue_visibility(
    db: AsyncSession, user_id: str, command: ContinueVisibilityCommand
) -> ContinueVisibilityReceipt:
    receipt, fresh = await claim_local_command(
        db,
        user_id=user_id,
        operation_id=command.operation_id,
        domain=_NAMESPACE,
        # Preserve the digest of EPUB commands journaled before activity_at.
        payload=command.model_dump(
            mode="json",
            exclude={"activity_at"} if command.activity_at is None else set(),
        ),
    )
    if not fresh:
        return ContinueVisibilityReceipt.model_validate(receipt.result)

    book_id, item_id = await _admit_card(db, user_id, command.source_id)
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
        if not book_id.startswith("epub:"):
            # Dismiss the observed activity, not future listening/reading. A
            # delayed offline hide must not roll back a newer dismissal.
            now = utc_now()
            through = min(command.activity_at or now, now)
            if book and "dismissed_through" in book:
                through = max(
                    through, datetime.fromisoformat(book["dismissed_through"])
                )
            books[book_id]["dismissed_through"] = through.isoformat()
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
