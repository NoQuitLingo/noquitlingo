import csv
import io
import re
from typing import Iterable, Sequence

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.orm import (
    UserReadingWordbookSettings,
    UserWordbook,
    UserWordbookEntry,
)


_TOKEN_PATTERN = re.compile(r"[a-zA-Z'-]+")
_CLEAN_PATTERN = re.compile(r"[^a-zA-Z'-]")


class WordbookSettingsService:
    def __init__(self, max_words_per_book: int, max_books_per_user: int) -> None:
        self.max_words_per_book = max_words_per_book
        self.max_books_per_user = max_books_per_user

    def _normalize_token(self, raw: str) -> str:
        return _CLEAN_PATTERN.sub("", raw).strip().lower()

    def _normalize_many(self, values: Iterable[str]) -> list[str]:
        words: list[str] = []
        seen: set[str] = set()
        for value in values:
            for token in _TOKEN_PATTERN.findall(value):
                normalized = self._normalize_token(token)
                if len(normalized) < 2 or normalized in seen:
                    continue
                seen.add(normalized)
                words.append(normalized)
        return words

    def parse_words_from_upload(self, filename: str, content: bytes) -> list[str]:
        if not filename:
            raise ValueError("Missing file name")

        suffix = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
        if suffix not in {"txt", "csv"}:
            raise ValueError("Unsupported file type. Please upload .txt or .csv")

        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("Invalid file encoding. Please use UTF-8") from exc

        if suffix == "txt":
            return self._normalize_many(text.splitlines())

        reader = csv.reader(io.StringIO(text))
        cells: list[str] = []
        for row in reader:
            cells.extend(row)
        return self._normalize_many(cells)

    async def _ensure_legacy_migrated(self, db: AsyncSession, user_id: str) -> None:
        count_stmt = select(func.count(UserWordbook.id)).where(
            UserWordbook.user_id == user_id
        )
        count_result = await db.execute(count_stmt)
        if int(count_result.scalar_one() or 0) > 0:
            return

        legacy_stmt = select(UserReadingWordbookSettings).where(
            UserReadingWordbookSettings.user_id == user_id
        )
        legacy_result = await db.execute(legacy_stmt)
        legacy_state = legacy_result.scalar_one_or_none()
        if legacy_state is None:
            return

        normalized_words = self._normalize_many(legacy_state.words or [])
        if not normalized_words:
            return

        book = UserWordbook(
            user_id=user_id,
            name="Legacy Imported",
            is_active=True,
        )
        db.add(book)
        await db.flush()

        cap_words = normalized_words[: self.max_words_per_book]
        db.add_all(
            [
                UserWordbookEntry(user_id=user_id, book_id=book.id, word=word)
                for word in cap_words
            ]
        )
        await db.commit()

    async def list_wordbooks_with_counts(
        self,
        db: AsyncSession,
        user_id: str,
    ) -> list[tuple[UserWordbook, int]]:
        await self._ensure_legacy_migrated(db, user_id)

        count_subquery = (
            select(
                UserWordbookEntry.book_id,
                func.count(UserWordbookEntry.id).label("word_count"),
            )
            .where(UserWordbookEntry.user_id == user_id)
            .group_by(UserWordbookEntry.book_id)
            .subquery()
        )

        stmt = (
            select(UserWordbook, func.coalesce(count_subquery.c.word_count, 0))
            .outerjoin(count_subquery, count_subquery.c.book_id == UserWordbook.id)
            .where(UserWordbook.user_id == user_id)
            .order_by(UserWordbook.created_at.asc(), UserWordbook.id.asc())
        )
        result = await db.execute(stmt)
        rows = result.all()
        return [(book, int(word_count)) for book, word_count in rows]

    async def create_wordbook(
        self,
        db: AsyncSession,
        user_id: str,
        name: str,
    ) -> UserWordbook:
        normalized_name = name.strip()
        if not normalized_name:
            raise ValueError("Wordbook name cannot be empty")

        count_stmt = select(func.count(UserWordbook.id)).where(
            UserWordbook.user_id == user_id
        )
        count_result = await db.execute(count_stmt)
        existing_count = int(count_result.scalar_one() or 0)
        if existing_count >= self.max_books_per_user:
            raise ValueError(
                f"You can create at most {self.max_books_per_user} wordbooks"
            )

        existing_stmt = select(UserWordbook.id).where(
            UserWordbook.user_id == user_id,
            UserWordbook.name == normalized_name,
        )
        existing_result = await db.execute(existing_stmt)
        if existing_result.scalar_one_or_none() is not None:
            raise ValueError("A wordbook with the same name already exists")

        book = UserWordbook(user_id=user_id, name=normalized_name, is_active=True)
        db.add(book)
        await db.commit()
        await db.refresh(book)
        return book

    async def _get_wordbook_or_raise(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
    ) -> UserWordbook:
        stmt = select(UserWordbook).where(
            UserWordbook.id == book_id,
            UserWordbook.user_id == user_id,
        )
        result = await db.execute(stmt)
        book = result.scalar_one_or_none()
        if book is None:
            raise LookupError("Wordbook not found")
        return book

    async def import_words_into_book(
        self,
        db: AsyncSession,
        user_id: str,
        book_id: int,
        filename: str,
        content: bytes,
    ) -> tuple[int, int]:
        await self._get_wordbook_or_raise(db, user_id, book_id)
        incoming_words = self.parse_words_from_upload(filename, content)

        existing_stmt = select(UserWordbookEntry.word).where(
            UserWordbookEntry.user_id == user_id,
            UserWordbookEntry.book_id == book_id,
        )
        existing_result = await db.execute(existing_stmt)
        existing_words = set(existing_result.scalars().all())

        new_words = [word for word in incoming_words if word not in existing_words]
        next_total = len(existing_words) + len(new_words)
        if next_total > self.max_words_per_book:
            raise ValueError(
                f"Wordbook exceeds max size {self.max_words_per_book}. "
                f"Current={len(existing_words)}, incoming_new={len(new_words)}"
            )

        if new_words:
            db.add_all(
                [
                    UserWordbookEntry(user_id=user_id, book_id=book_id, word=word)
                    for word in new_words
                ]
            )
            await db.commit()

        return len(new_words), next_total

    async def set_active_wordbooks(
        self,
        db: AsyncSession,
        user_id: str,
        book_ids: Sequence[int],
    ) -> list[int]:
        ids = sorted({int(book_id) for book_id in book_ids})

        all_stmt = select(UserWordbook.id).where(UserWordbook.user_id == user_id)
        all_result = await db.execute(all_stmt)
        all_ids = {int(value) for value in all_result.scalars().all()}

        if not set(ids).issubset(all_ids):
            raise ValueError("Some wordbooks do not exist")

        await db.execute(
            update(UserWordbook)
            .where(UserWordbook.user_id == user_id)
            .values(is_active=False)
        )
        if ids:
            await db.execute(
                update(UserWordbook)
                .where(UserWordbook.user_id == user_id, UserWordbook.id.in_(ids))
                .values(is_active=True)
            )

        await db.commit()
        return ids

    async def delete_wordbook(
        self, db: AsyncSession, user_id: str, book_id: int
    ) -> None:
        await self._get_wordbook_or_raise(db, user_id, book_id)

        await db.execute(
            delete(UserWordbookEntry).where(
                UserWordbookEntry.user_id == user_id,
                UserWordbookEntry.book_id == book_id,
            )
        )
        await db.execute(
            delete(UserWordbook).where(
                UserWordbook.user_id == user_id,
                UserWordbook.id == book_id,
            )
        )
        await db.commit()

    async def get_active_words(self, db: AsyncSession, user_id: str) -> list[str]:
        await self._ensure_legacy_migrated(db, user_id)

        stmt = (
            select(UserWordbookEntry.word)
            .distinct()
            .join(UserWordbook, UserWordbookEntry.book_id == UserWordbook.id)
            .where(
                UserWordbookEntry.user_id == user_id,
                UserWordbook.user_id == user_id,
                UserWordbook.is_active.is_(True),
            )
            .order_by(UserWordbookEntry.word.asc())
        )
        result = await db.execute(stmt)
        return list(result.scalars().all())


wordbook_settings_service = WordbookSettingsService(
    max_words_per_book=settings.WORD_BOOK_MAX_WORDS_PER_BOOK,
    max_books_per_user=settings.WORD_BOOK_MAX_BOOKS_PER_USER,
)
