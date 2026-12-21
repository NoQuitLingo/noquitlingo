"""Shared indexed-source admission for local learning and review queues.

Callers join Unit -> Item -> ContentSource. Readiness never grants membership;
queue exclusion leaves retained learning evidence and schedules untouched.
"""

import re
from typing import get_args

from fastapi import HTTPException
from sqlalchemy import case, func, select

from app.language_core import resolve_language_context
from app.models.core.language_schemas import DEFAULT_LEARNING_LANGUAGE, LearningLanguage
from app.models.core.preferences_orm import UserPreference

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.library_entries import accessible_indexed_item_clause


def review_languages(learning_language: str | None) -> tuple[str, ...]:
    """Unfiltered queues may list the user's tasks in every enabled language."""
    return (learning_language,) if learning_language else get_args(LearningLanguage)


def accessible_learning_source_clauses(user_id: str):
    return (
        SourceItemUnit.status == "active",
        SourceItem.status == "active",
        ContentSource.status == "active",
        accessible_indexed_item_clause(user_id),
    )


def learning_book_id(source_id: str) -> int | None:
    match = re.fullmatch(r"book:([1-9][0-9]{0,9})", source_id)
    if match:
        item_id = int(match[1])
        if item_id <= 2_147_483_647:
            return item_id
    return None


def learning_source_revision():
    return case(
        (SourceItemUnit.source_type == "epub", SourceItem.active_epub_artifact_key),
        (
            SourceItemUnit.source_type == "comic",
            SourceItem.catalog_metadata_json["document_revision"].as_string(),
        ),
        else_=SourceItem.checksum,
    )


def learning_source_language():
    """Project only the language decision, never load a book or unit payload."""
    # A multi-article feed may have different decisions per unit. A retired
    # unit decision cannot override the current publication's language.
    unit = SourceItemUnit.detail_json
    return func.coalesce(
        case(
            (
                unit["language_revision"].as_string() == learning_source_revision(),
                unit["content_language"].as_string(),
            )
        ),
        SourceItem.detail_json["content_language"].as_string(),
    )


def check_source_language(content_language: str | None, learning_language: str) -> None:
    """Unknown material retains the captured default, not today's preference."""
    if content_language is not None:
        context = resolve_language_context(content_language, learning_language)
        if context.learning_language != learning_language:
            raise HTTPException(409, "learning_source_language_conflict")


async def prepare_study_language(db, user_id: str, content_language: str | None) -> str:
    default = await db.scalar(
        select(UserPreference.preferences_json["learningLanguage"].as_string()).where(
            UserPreference.user_id == user_id,
            UserPreference.namespace == "default",
        )
    )
    context = resolve_language_context(
        content_language, default or DEFAULT_LEARNING_LANGUAGE
    )
    if context.learning_language is None:
        raise HTTPException(422, "learning_language_unsupported")
    return context.learning_language


def prepared_learning_source_clauses(user_id: str):
    return (
        *accessible_learning_source_clauses(user_id),
        SourceItemUnit.progress_unit == "sentence",
        # SQL NULL and the empty string both fail prepare's revision requirement.
        learning_source_revision() != "",
    )
