from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.learning.lexical_item import (
    LexicalItemKey,
    canonicalize_unique_lexical_items,
)
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)

ENROLLMENT_REASON_ORDER = (
    "lookup",
    "sentence_unclear",
    "explicit_sentence",
    "legacy",
)
ENROLLMENT_REASON_SET = frozenset(ENROLLMENT_REASON_ORDER)
PERSISTENT_ENROLLMENT_REASONS = frozenset(
    {"sentence_unclear", "explicit_sentence", "legacy"}
)


@dataclass(frozen=True, slots=True)
class ReviewItemProjection:
    highlighted_items: list[str]
    queue_eligible: bool


def normalize_enrollment_reasons(values: Iterable[object] | None) -> list[str]:
    selected = {
        value
        for value in values or ()
        if isinstance(value, str) and value in ENROLLMENT_REASON_SET
    }
    return [reason for reason in ENROLLMENT_REASON_ORDER if reason in selected]


def merge_enrollment_reasons(
    current: Iterable[object] | None,
    incoming: Iterable[object] | None,
) -> list[str]:
    return normalize_enrollment_reasons([*(current or ()), *(incoming or ())])


def effective_review_targets(
    highlighted_items: Iterable[object] | None,
    mastered_keys: set[LexicalItemKey],
    learning_language: str,
) -> list[str]:
    return [
        identity.canonical_text
        for identity in canonicalize_unique_lexical_items(
            highlighted_items, learning_language
        )
        if identity.key not in mastered_keys
    ]


def project_review_item(
    item,
    mastered_keys: set[LexicalItemKey],
) -> ReviewItemProjection:
    targets = effective_review_targets(
        item.highlighted_items, mastered_keys, item.learning_language
    )
    reasons = normalize_enrollment_reasons(item.enrollment_reasons)
    queue_eligible = bool(targets) or bool(
        PERSISTENT_ENROLLMENT_REASONS.intersection(reasons)
    )
    return ReviewItemProjection(
        highlighted_items=targets,
        queue_eligible=queue_eligible,
    )


async def project_review_items_for_user(
    db: AsyncSession,
    user_id: str,
    items: Iterable[object],
) -> list[tuple[object, ReviewItemProjection]]:
    items = list(items)
    by_language = {
        language: await get_mastered_lexical_item_keys(db, user_id, language)
        for language in {item.learning_language for item in items}
    }
    return [
        (item, project_review_item(item, by_language[item.learning_language]))
        for item in items
    ]
