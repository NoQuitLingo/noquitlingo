from typing import List, Optional
from sqlalchemy import select, func, and_
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.language_core import DEFAULT_LEARNING_LANGUAGE, canonicalize_text, tokenize

from app.models.orm import UserMasteredLexicalItem, WordBook, WordBookEntry


def wordbook_entries_statement(
    book_id,
    user_id,
    *,
    learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    min_sequence=None,
    max_sequence=None,
    tokens=None,
):
    """Shared exact-match/mastery/sequence policy; callers own byte admission."""
    mastered = select(UserMasteredLexicalItem.canonical_text).where(
        UserMasteredLexicalItem.user_id == user_id,
        UserMasteredLexicalItem.learning_language == learning_language,
        UserMasteredLexicalItem.item_type == "word",
    )
    filters = [
        WordBookEntry.book_id == book_id,
        WordBook.learning_language == learning_language,
        WordBookEntry.word.not_in(mastered),
    ]
    if tokens is not None:
        filters.append(WordBookEntry.word.in_(tokens))
    if min_sequence is not None:
        filters.append(WordBookEntry.sequence >= min_sequence)
    if max_sequence is not None:
        filters.append(WordBookEntry.sequence <= max_sequence)
    return (
        select(WordBookEntry.word)
        .join(WordBook, WordBook.id == WordBookEntry.book_id)
        .where(and_(*filters))
    )


class WordListService:
    def __init__(self):
        pass

    async def get_books(
        self,
        db_session: Optional[AsyncSession] = None,
        *,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> List[WordBook]:
        """
        Get all available word books.
        """
        if db_session:
            result = await db_session.execute(
                select(WordBook).where(WordBook.learning_language == learning_language)
            )
            return result.scalars().all()

        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(WordBook).where(WordBook.learning_language == learning_language)
            )
            return result.scalars().all()

    async def get_book_by_code(
        self,
        code: str,
        db_session: Optional[AsyncSession] = None,
        *,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> Optional[WordBook]:
        """
        Get a word book by its code.
        """
        stmt = select(WordBook).where(
            WordBook.code == code, WordBook.learning_language == learning_language
        )

        if db_session:
            result = await db_session.execute(stmt)
            return result.scalars().first()

        async with AsyncSessionLocal() as session:
            result = await session.execute(stmt)
            return result.scalars().first()

    async def get_next_word(
        self,
        book_code: str,
        user_id: str = "default_user",
        db_session: Optional[AsyncSession] = None,
        min_sequence: Optional[int] = None,
        max_sequence: Optional[int] = None,
        exclude_word: Optional[str] = None,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> Optional[str]:
        """
        Get the next recommended word from a book for a user.
        Prioritizes words without an explicit mastery override.
        Uses random selection for better variety.

        Args:
            exclude_word: Optional word to exclude from results (for SKIP functionality)
        """
        if db_session:
            return await self._get_next_word_logic(
                db_session,
                book_code,
                user_id,
                min_sequence,
                max_sequence,
                exclude_word,
                learning_language,
            )

        async with AsyncSessionLocal() as session:
            return await self._get_next_word_logic(
                session,
                book_code,
                user_id,
                min_sequence,
                max_sequence,
                exclude_word,
                learning_language,
            )

    async def _get_next_word_logic(
        self,
        session: AsyncSession,
        book_code: str,
        user_id: str,
        min_sequence: Optional[int] = None,
        max_sequence: Optional[int] = None,
        exclude_word: Optional[str] = None,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> Optional[str]:
        # 1. Get the book ID
        book_res = await session.execute(
            select(WordBook).where(
                WordBook.code == book_code,
                WordBook.learning_language == learning_language,
            )
        )
        book = book_res.scalars().first()
        if not book:
            return None

        stmt = wordbook_entries_statement(
            book.id,
            user_id,
            learning_language=learning_language,
            min_sequence=min_sequence,
            max_sequence=max_sequence,
        )
        if exclude_word:
            stmt = stmt.where(WordBookEntry.word != exclude_word)
        stmt = stmt.order_by(func.random()).limit(1)

        result = await session.execute(stmt)
        word = result.scalars().first()

        return word

    async def identify_words_in_text(
        self,
        text: str,
        book_code: str,
        user_id: str = "default_user",
        db_session: Optional[AsyncSession] = None,
        min_sequence: Optional[int] = None,
        max_sequence: Optional[int] = None,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> List[str]:
        """
        Identify which words from a specific book appear in the given text.
        Returns a list of matching words found in the text, excluding words mastered by the user.
        """
        if not text or not book_code:
            return []

        if db_session:
            return await self._identify_words_logic(
                db_session,
                text,
                book_code,
                user_id,
                min_sequence,
                max_sequence,
                learning_language,
            )

        async with AsyncSessionLocal() as session:
            return await self._identify_words_logic(
                session,
                text,
                book_code,
                user_id,
                min_sequence,
                max_sequence,
                learning_language,
            )

    async def _identify_words_logic(
        self,
        session: AsyncSession,
        text: str,
        book_code: str,
        user_id: str,
        min_sequence: Optional[int] = None,
        max_sequence: Optional[int] = None,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> List[str]:
        tokens = {
            canonicalize_text(token.text, learning_language)
            for token in tokenize(text, learning_language)
        }

        if not tokens:
            return []

        # 2. Get book ID
        book_res = await session.execute(
            select(WordBook).where(
                WordBook.code == book_code,
                WordBook.learning_language == learning_language,
            )
        )
        book = book_res.scalars().first()
        if not book:
            return []

        stmt = wordbook_entries_statement(
            book.id,
            user_id,
            tokens=tokens,
            learning_language=learning_language,
            min_sequence=min_sequence,
            max_sequence=max_sequence,
        )

        result = await session.execute(stmt)
        found_words = result.scalars().all()

        return list(found_words)


word_list_service = WordListService()
