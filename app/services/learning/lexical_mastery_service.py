from __future__ import annotations

from sqlalchemy import delete, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.language_core import DEFAULT_LEARNING_LANGUAGE
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.models.learning.lexical_mastery_schemas import ReadingMasteryTarget
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.learning.lexical_item import (
    LexicalItemIdentity,
    LexicalItemType,
    LexicalItemKey,
    canonicalize_lexical_item,
)


def mastered_lexical_keys_statement(
    user_id: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE, *, keys=None
):
    """Exact persisted keys; an optional candidate set never broadens an empty set.

    Callers bound parameter batches and result bytes. Do not normalize database
    values here: mastery identity already compares these exact canonical keys.
    """
    statement = select(
        UserMasteredLexicalItem.item_type,
        UserMasteredLexicalItem.canonical_text,
    ).where(
        UserMasteredLexicalItem.user_id == user_id,
        UserMasteredLexicalItem.learning_language == learning_language,
    )
    if keys is not None:
        statement = statement.where(
            tuple_(
                UserMasteredLexicalItem.item_type,
                UserMasteredLexicalItem.canonical_text,
            ).in_(keys)
        )
    return statement


def project_mastered_lexical_keys(rows) -> set[LexicalItemKey]:
    return {
        (item_type, canonical_text)
        for item_type, canonical_text in rows
        if item_type in {"word", "phrase"} and canonical_text
    }


async def get_mastered_lexical_item_keys(
    db: AsyncSession,
    user_id: str,
    learning_language: str = DEFAULT_LEARNING_LANGUAGE,
) -> set[LexicalItemKey]:
    result = await db.execute(
        mastered_lexical_keys_statement(user_id, learning_language)
    )
    return project_mastered_lexical_keys(result.all())


async def get_mastered_lexical_items(
    db: AsyncSession,
    user_id: str,
    learning_language: str = DEFAULT_LEARNING_LANGUAGE,
) -> list[UserMasteredLexicalItem]:
    result = await db.execute(
        select(UserMasteredLexicalItem)
        .where(
            UserMasteredLexicalItem.user_id == user_id,
            UserMasteredLexicalItem.learning_language == learning_language,
        )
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
            UserMasteredLexicalItem.learning_language == identity.learning_language,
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
    learning_language: str,
    item_type: LexicalItemType,
    mastered: bool,
    reading_target: ReadingMasteryTarget | None = None,
    commit: bool = True,
    invalidate: bool = True,
) -> LexicalItemIdentity:
    from app.services.learning.reading_target_review_service import (
        lock_target_account,
        reactivate_existing_lexical_target,
        reconcile_target_mastery,
    )

    identity = canonicalize_lexical_item(text, learning_language, item_type=item_type)
    if not mastered and reading_target is not None:
        # Source publication must be locked before account and target. Both
        # effects commit together; stale material only clears lexical mastery.
        await reactivate_existing_lexical_target(
            db=db, user_id=user_id, identity=identity, selection=reading_target
        )
    await lock_target_account(db, user_id)
    identity_filters = (
        UserMasteredLexicalItem.user_id == user_id,
        UserMasteredLexicalItem.learning_language == identity.learning_language,
        UserMasteredLexicalItem.item_type == identity.item_type,
        UserMasteredLexicalItem.canonical_text == identity.canonical_text,
    )

    if mastered:
        existing = await db.scalar(
            select(UserMasteredLexicalItem).where(*identity_filters)
        )
        now = utc_now()
        if existing is None:
            try:
                async with db.begin_nested():
                    db.add(
                        UserMasteredLexicalItem(
                            user_id=user_id,
                            learning_language=identity.learning_language,
                            item_type=identity.item_type,
                            canonical_text=identity.canonical_text,
                            created_at=now,
                            updated_at=now,
                        )
                    )
                    await db.flush()
            except IntegrityError:
                existing_after_conflict = await db.scalar(
                    select(UserMasteredLexicalItem).where(*identity_filters)
                )
                if existing_after_conflict is None:
                    raise
                existing_after_conflict.updated_at = now
        else:
            existing.updated_at = now
        await db.flush()
        await reconcile_target_mastery(
            db=db,
            user_id=user_id,
            learning_language=identity.learning_language,
            kind=identity.item_type,
            text=identity.canonical_text,
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
    else:
        await db.execute(delete(UserMasteredLexicalItem).where(*identity_filters))
        if commit:
            await db.commit()
        else:
            await db.flush()

    if invalidate:
        await invalidate_vocab_review_content(user_id)
    return identity
