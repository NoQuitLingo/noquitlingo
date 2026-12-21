from __future__ import annotations

import asyncio
import hashlib
import json
from dataclasses import dataclass
from itertools import batched
from typing import Awaitable, Callable, TypeVar

from fastapi import HTTPException
from sqlalchemy import case, func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.db.capabilities import dialect_name_from_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import insert_for_session
from app.models.orm import UserWordbook, UserWordbookEntry
from app.services.desktop_local_mutation_service import (
    append_desktop_local_mutation_without_commit,
)
from app.services.learning.wordbook_parser import ParsedWordbookUpload
from app.services.policy.contract import WordbookLimits


class WordbookQuotaError(ValueError):
    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


class WordbookDatabaseBusyError(RuntimeError):
    pass


_T = TypeVar("_T")


async def run_wordbook_command(
    request_db: AsyncSession,
    command: Callable[[AsyncSession], Awaitable[_T]],
) -> _T:
    if dialect_name_from_session(request_db) != "sqlite":
        try:
            result = await command(request_db)
            await request_db.commit()
            return result
        except Exception:
            await request_db.rollback()
            raise

    if request_db.in_transaction():
        await request_db.rollback()
    session_factory = async_sessionmaker(
        bind=request_db.bind,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    for attempt in range(3):
        async with session_factory() as command_db:
            try:
                await begin_sqlite_write(command_db)
                result = await command(command_db)
                await command_db.commit()
                return result
            except OperationalError as exc:
                await command_db.rollback()
                message = str(exc).lower()
                if "locked" not in message and "busy" not in message:
                    raise
                if attempt == 2:
                    raise WordbookDatabaseBusyError from exc
        await asyncio.sleep(0.05 * (attempt + 1))
    raise RuntimeError("unreachable")


@dataclass(frozen=True)
class WordbookCounts:
    words: int
    phrases: int

    @property
    def total(self) -> int:
        return self.words + self.phrases


@dataclass(frozen=True)
class WordbookImportResult:
    book: UserWordbook
    counts: WordbookCounts
    created: bool
    imported_count: int
    duplicate_count: int
    skipped_count: int


def active_entries_etag(
    words: list[str], phrases: list[str], learning_language: str
) -> str:
    canonical = json.dumps(
        [learning_language, words, phrases], ensure_ascii=False, separators=(",", ":")
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return f'W/"wordbooks-{digest}"'


class WordbookSettingsService:
    def __init__(
        self,
        max_entries_per_book: int,
        max_books_per_user: int,
        max_entries_per_user: int,
    ) -> None:
        self.defaults = WordbookLimits(
            max_books_per_user=max_books_per_user,
            max_entries_per_book=max_entries_per_book,
            max_entries_per_user=max_entries_per_user,
        )

    async def _lock_user(self, db: AsyncSession, user_id: str) -> None:
        dialect = dialect_name_from_session(db)
        if dialect == "sqlite" and not db.in_transaction():
            await begin_sqlite_write(db)
        elif dialect == "postgresql":
            digest = hashlib.sha256(user_id.encode("utf-8")).digest()[:8]
            key = int.from_bytes(digest, byteorder="big", signed=True)
            await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})

    async def list_wordbooks_with_counts(
        self, db: AsyncSession, user_id: str, learning_language: str
    ) -> list[tuple[UserWordbook, WordbookCounts]]:
        counts = (
            select(
                UserWordbookEntry.book_id,
                func.sum(case((UserWordbookEntry.kind == "word", 1), else_=0)).label(
                    "words"
                ),
                func.sum(case((UserWordbookEntry.kind == "phrase", 1), else_=0)).label(
                    "phrases"
                ),
            )
            .group_by(UserWordbookEntry.book_id)
            .subquery()
        )
        rows = (
            await db.execute(
                select(
                    UserWordbook,
                    func.coalesce(counts.c.words, 0),
                    func.coalesce(counts.c.phrases, 0),
                )
                .outerjoin(counts, counts.c.book_id == UserWordbook.id)
                .where(
                    UserWordbook.user_id == user_id,
                    UserWordbook.learning_language == learning_language,
                )
                .order_by(UserWordbook.created_at.asc(), UserWordbook.id.asc())
            )
        ).all()
        return [
            (book, WordbookCounts(int(words), int(phrases)))
            for book, words, phrases in rows
        ]

    async def import_upload(
        self,
        db: AsyncSession,
        user_id: str,
        name: str,
        parsed: ParsedWordbookUpload,
        *,
        limits: WordbookLimits | None = None,
    ) -> WordbookImportResult:
        limits = limits or self.defaults
        display_name = name.strip()
        comparison_name = display_name.casefold()
        if not display_name:
            raise ValueError("The filename must contain a Wordbook name")
        await self._lock_user(db, user_id)
        book = await db.scalar(
            select(UserWordbook).where(
                UserWordbook.user_id == user_id,
                UserWordbook.learning_language == parsed.learning_language,
                UserWordbook.comparison_name == comparison_name,
            )
        )
        created = book is None
        if created:
            book_count = int(
                await db.scalar(
                    select(func.count(UserWordbook.id)).where(
                        UserWordbook.user_id == user_id
                    )
                )
                or 0
            )
            if book_count >= limits.max_books_per_user:
                raise WordbookQuotaError(
                    f"You can have at most {limits.max_books_per_user} Wordbooks",
                    "wordbook_count_limit",
                )
            book = UserWordbook(
                user_id=user_id,
                learning_language=parsed.learning_language,
                name=display_name,
                comparison_name=comparison_name,
                is_active=True,
            )
            db.add(book)
            await db.flush()

        existing = set(
            (
                await db.execute(
                    select(
                        UserWordbookEntry.kind, UserWordbookEntry.comparison_value
                    ).where(UserWordbookEntry.book_id == book.id)
                )
            ).all()
        )
        incoming = [
            entry
            for entry in parsed.entries
            if (entry.kind, entry.comparison_value) not in existing
        ]
        duplicate_count = parsed.duplicate_count + len(parsed.entries) - len(incoming)
        if len(existing) + len(incoming) > limits.max_entries_per_book:
            raise WordbookQuotaError(
                f"A Wordbook can contain at most {limits.max_entries_per_book} entries",
                "wordbook_entry_limit",
            )
        account_total = int(
            await db.scalar(
                select(func.count(UserWordbookEntry.id))
                .join(UserWordbook, UserWordbookEntry.book_id == UserWordbook.id)
                .where(UserWordbook.user_id == user_id)
            )
            or 0
        )
        if account_total + len(incoming) > limits.max_entries_per_user:
            raise WordbookQuotaError(
                f"Your account can contain at most {limits.max_entries_per_user} Wordbook entries",
                "account_wordbook_entry_limit",
            )
        inserted_count = 0
        if incoming:
            values = [
                {
                    "book_id": book.id,
                    "kind": entry.kind,
                    "display_text": entry.display_text,
                    "comparison_value": entry.comparison_value,
                }
                for entry in incoming
            ]
            if dialect_name_from_session(db) in {"postgresql", "sqlite"}:
                statement = insert_for_session(
                    db, UserWordbookEntry
                ).on_conflict_do_nothing(
                    index_elements=["book_id", "kind", "comparison_value"]
                )
                # Four binds per entry; asyncpg caps a statement at 32,767.
                # Keep one transaction and count only rows actually inserted.
                for batch in batched(values, 1000):
                    result = await db.execute(statement.values(list(batch)))
                    inserted_count += result.rowcount
            else:
                db.add_all([UserWordbookEntry(**value) for value in values])
                inserted_count = len(values)
            duplicate_count += len(incoming) - inserted_count
        activation_changed = not book.is_active
        book.is_active = True
        await db.flush()
        counts = await self._counts(db, book.id)
        if inserted_count or created or activation_changed:
            await self._append_outbox(
                db,
                user_id,
                book.id,
                book.lifetime_id,
                book.learning_language,
                "import_entries",
                {
                    "imported_count": inserted_count,
                    "entry_count": counts.total,
                    "is_active": True,
                },
            )
        await db.refresh(book)
        return WordbookImportResult(
            book, counts, created, inserted_count, duplicate_count, parsed.skipped_count
        )

    async def _get_wordbook(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
        lifetime_id: str,
        *,
        learning_language: str,
    ) -> UserWordbook:
        book = await db.scalar(
            select(UserWordbook).where(
                UserWordbook.id == book_id, UserWordbook.user_id == user_id
            )
        )
        if book is None:
            raise LookupError("Wordbook not found")
        if book.learning_language != learning_language:
            raise HTTPException(status_code=409, detail="wordbook_language_changed")
        if book.lifetime_id != lifetime_id:
            raise HTTPException(status_code=409, detail="wordbook_lifetime_changed")
        return book

    async def _counts(self, db: AsyncSession, book_id: int) -> WordbookCounts:
        words, phrases = (
            await db.execute(
                select(
                    func.sum(case((UserWordbookEntry.kind == "word", 1), else_=0)),
                    func.sum(case((UserWordbookEntry.kind == "phrase", 1), else_=0)),
                ).where(UserWordbookEntry.book_id == book_id)
            )
        ).one()
        return WordbookCounts(int(words or 0), int(phrases or 0))

    async def _append_outbox(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
        lifetime_id: str,
        learning_language: str,
        operation: str,
        payload: dict,
    ) -> None:
        await append_desktop_local_mutation_without_commit(
            db,
            user_id=user_id,
            mutation_class="versioned_user_authored_record",
            domain="learning",
            entity_type="wordbook",
            entity_id=str(book_id),
            operation=operation,
            payload={
                "book_id": book_id,
                "book_lifetime_id": lifetime_id,
                "learning_language": learning_language,
                **payload,
            },
        )

    async def set_wordbook_active(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
        lifetime_id: str,
        is_active: bool,
        *,
        learning_language: str,
    ) -> tuple[UserWordbook, WordbookCounts]:
        await self._lock_user(db, user_id)
        book = await self._get_wordbook(
            db, user_id, book_id, lifetime_id, learning_language=learning_language
        )
        changed = book.is_active != is_active
        book.is_active = is_active
        counts = await self._counts(db, book.id)
        if changed:
            await self._append_outbox(
                db,
                user_id,
                book.id,
                book.lifetime_id,
                book.learning_language,
                "set_active",
                {"is_active": is_active},
            )
        await db.flush()
        await db.refresh(book)
        return book, counts

    async def delete_wordbook(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
        lifetime_id: str,
        *,
        learning_language: str,
    ) -> None:
        await self._lock_user(db, user_id)
        book = await self._get_wordbook(
            db, user_id, book_id, lifetime_id, learning_language=learning_language
        )
        await db.delete(book)
        await self._append_outbox(
            db, user_id, book_id, lifetime_id, learning_language, "delete", {}
        )

    async def get_entries_page(
        self,
        db,
        user_id: str,
        book_id: int,
        lifetime_id: str,
        offset: int,
        limit: int,
        revision: str | None = None,
        *,
        learning_language: str,
    ):
        # Import, active and delete share this short transaction lock. A page is
        # bound to the same entry revision even with a concurrent import.

        await self._lock_user(db, user_id)
        await self._get_wordbook(
            db, user_id, book_id, lifetime_id, learning_language=learning_language
        )
        # Entries are append-only within a book; imports never rewrite existing
        # entry identity. Count/max therefore bind pages without loading the book.
        count, last_id = (
            await db.execute(
                select(
                    func.count(UserWordbookEntry.id), func.max(UserWordbookEntry.id)
                ).where(UserWordbookEntry.book_id == book_id)
            )
        ).one()
        current_revision = f"wordbook-v3:{learning_language}:{lifetime_id}:{book_id}:{count}:{last_id or 0}"
        if (offset or revision is not None) and revision != current_revision:
            raise HTTPException(status_code=409, detail="wordbook_revision_changed")
        rows = (
            await db.execute(
                select(UserWordbookEntry.kind, UserWordbookEntry.comparison_value)
                .where(UserWordbookEntry.book_id == book_id)
                .order_by(UserWordbookEntry.kind, UserWordbookEntry.comparison_value)
                .offset(offset)
                .limit(limit + 1)
            )
        ).all()
        return current_revision, rows

    async def replay_local_command(self, db, user_id: str, command):
        from app.services.core.local_command_receipts import claim_local_command
        from app.models.learning.wordbook_schemas import WordbookSummary

        receipt, fresh = await claim_local_command(
            db,
            user_id=user_id,
            operation_id=command.operation_id,
            domain="wordbooks",
            payload=command.model_dump(mode="json"),
        )
        if not fresh:
            return receipt.result
        # Receipt claims and lifetime checks share the caller's transaction.
        # An absent target is not evidence that this particular lifetime was deleted.

        lifetime_id = str(command.book_lifetime_id)
        await self._lock_user(db, user_id)
        try:
            await self._get_wordbook(
                db,
                user_id,
                command.book_id,
                lifetime_id,
                learning_language=command.learning_language,
            )
        except LookupError as exc:
            raise HTTPException(
                status_code=409, detail="wordbook_lifetime_unavailable"
            ) from exc
        if command.action == "active":
            book, counts = await self.set_wordbook_active(
                db,
                user_id,
                command.book_id,
                lifetime_id,
                command.is_active,
                learning_language=command.learning_language,
            )
            summary = WordbookSummary(
                id=book.id,
                lifetime_id=book.lifetime_id,
                learning_language=book.learning_language,
                name=book.name,
                is_active=book.is_active,
                word_count=counts.words,
                phrase_count=counts.phrases,
                entry_count=counts.total,
                created_at=book.created_at,
                updated_at=book.updated_at,
            )
            result = {
                "operation_id": command.operation_id,
                "learning_language": command.learning_language,
                "book_id": command.book_id,
                "book_lifetime_id": lifetime_id,
                "item": summary.model_dump(mode="json"),
                "deleted": False,
            }
        else:
            await self.delete_wordbook(
                db,
                user_id,
                command.book_id,
                lifetime_id,
                learning_language=command.learning_language,
            )
            result = {
                "operation_id": command.operation_id,
                "learning_language": command.learning_language,
                "book_id": command.book_id,
                "book_lifetime_id": lifetime_id,
                "item": None,
                "deleted": True,
            }
        receipt.result = result
        return result

    async def get_active_entries(
        self, db: AsyncSession, user_id: str, learning_language: str
    ) -> tuple[list[str], list[str]]:
        rows = (
            await db.execute(
                select(UserWordbookEntry.kind, UserWordbookEntry.comparison_value)
                .distinct()
                .join(UserWordbook, UserWordbookEntry.book_id == UserWordbook.id)
                .where(
                    UserWordbook.user_id == user_id,
                    UserWordbook.learning_language == learning_language,
                    UserWordbook.is_active.is_(True),
                )
                .order_by(UserWordbookEntry.kind, UserWordbookEntry.comparison_value)
            )
        ).all()
        return (
            [value for kind, value in rows if kind == "word"],
            [value for kind, value in rows if kind == "phrase"],
        )


wordbook_settings_service = WordbookSettingsService(
    max_entries_per_book=settings.WORD_BOOK_MAX_ENTRIES_PER_BOOK,
    max_books_per_user=settings.WORD_BOOK_MAX_BOOKS_PER_USER,
    max_entries_per_user=settings.WORD_BOOK_MAX_ENTRIES_PER_USER,
)
