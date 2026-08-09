from __future__ import annotations

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.learning.lexical_item import (
    LexicalItemIdentity,
    LexicalItemKey,
    canonicalize_lexical_item,
)


async def get_mastered_lexical_item_keys(
    db: AsyncSession,
    user_id: str,
) -> set[LexicalItemKey]:
    result = await db.execute(
        select(
            UserMasteredLexicalItem.item_type,
            UserMasteredLexicalItem.canonical_text,
        ).where(UserMasteredLexicalItem.user_id == user_id)
    )
    return {
        (item_type, canonical_text)
        for item_type, canonical_text in result.all()
        if item_type in {"word", "phrase"} and canonical_text
    }


async def get_mastered_lexical_items(
    db: AsyncSession,
    user_id: str,
) -> list[UserMasteredLexicalItem]:
    result = await db.execute(
        select(UserMasteredLexicalItem)
        .where(UserMasteredLexicalItem.user_id == user_id)
        .order_by(UserMasteredLexicalItem.id)
    )
    return list(result.scalars().all())


async def is_lexical_item_mastered(
    db: AsyncSession,
    user_id: str,
    identity: LexicalItemIdentity,
) -> bool:
    row_id = await db.scalar(
        select(UserMasteredLexicalItem.id).where(
            UserMasteredLexicalItem.user_id == user_id,
            UserMasteredLexicalItem.item_type == identity.item_type,
            UserMasteredLexicalItem.canonical_text == identity.canonical_text,
        )
    )
    return row_id is not None


async def set_lexical_mastery(
    *,
    db: AsyncSession,
    user_id: str,
    text: str,
    mastered: bool,
) -> LexicalItemIdentity:
    identity = canonicalize_lexical_item(text)
    identity_filters = (
        UserMasteredLexicalItem.user_id == user_id,
        UserMasteredLexicalItem.item_type == identity.item_type,
        UserMasteredLexicalItem.canonical_text == identity.canonical_text,
    )

    if mastered:
        existing = await db.scalar(
            select(UserMasteredLexicalItem).where(*identity_filters)
        )
        now = utc_now()
        if existing is None:
            db.add(
                UserMasteredLexicalItem(
                    user_id=user_id,
                    item_type=identity.item_type,
                    canonical_text=identity.canonical_text,
                    created_at=now,
                    updated_at=now,
                )
            )
        else:
            existing.updated_at = now

        try:
            await db.commit()
        except IntegrityError:
            # A same-identity request may have inserted between select and commit.
            # The contract requires idempotence, not an ordering winner.
            await db.rollback()
            existing_after_conflict = await db.scalar(
                select(UserMasteredLexicalItem).where(*identity_filters)
            )
            if existing_after_conflict is None:
                raise
            existing_after_conflict.updated_at = now
            await db.commit()
    else:
        await db.execute(delete(UserMasteredLexicalItem).where(*identity_filters))
        await db.commit()

    await invalidate_vocab_review_content(user_id)
    return identity
