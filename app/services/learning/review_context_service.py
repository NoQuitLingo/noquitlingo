"""Read neighboring sentences from the exact indexed review source."""

import logging

from sqlalchemy import select

from app.core.db import AsyncSessionFactory, open_async_session
from app.models.content.content_schemas import BlockType, SourceType
from app.models.learning.review_schemas import ReviewContextResponse
from app.models.orm import SentenceReviewItem
from app.services.content.core.content_service import content_service
from app.services.content.index.content_index_query_service import (
    resolve_indexed_epub_unit_resource,
)
from app.services.core.observability import ApplicationError, report_exception
from app.services.core.source_id import parse_epub_source_id
from app.services.learning.review_command_service import SentenceReviewItemNotFoundError

logger = logging.getLogger(__name__)


async def get_sentence_review_context(
    *, item_id: int, user_id: str, session_factory: AsyncSessionFactory
) -> ReviewContextResponse:
    async with open_async_session(session_factory) as db:
        row = (
            await db.execute(
                select(
                    SentenceReviewItem.source_id,
                    SentenceReviewItem.sentence_index,
                    SentenceReviewItem.sentence_text,
                )
                .where(SentenceReviewItem.id == item_id)
                .where(SentenceReviewItem.user_id == user_id)
            )
        ).one_or_none()
        if row is None:
            raise SentenceReviewItemNotFoundError("Sentence Review item not found")
        source_id, sentence_index, sentence_text = row
        resource = (
            await resolve_indexed_epub_unit_resource(db, source_id, user_id=user_id)
            if parse_epub_source_id(source_id)
            else None
        )

    # Only immutable values cross the chapter file/CPU boundary. Do not resolve
    # a missing unit by ordinal or let an unpinned provider build a new candidate.
    if resource is None:
        return ReviewContextResponse(target_sentence=sentence_text)

    try:
        bundle = await content_service.get_content(
            source_type=SourceType.EPUB,
            filename=resource.filename,
            chapter_index=resource.chapter_index,
            expected_artifact_key=resource.artifact_key,
        )
        if (
            bundle.id != source_id
            or bundle.metadata.get("artifact_key") != resource.artifact_key
        ):
            raise ValueError("Review source artifact mismatch")
    except Exception as exc:
        report_exception(
            logger,
            "review.context_resolution.failed",
            exc,
            level=logging.WARNING,
            fields={"review_item_id": item_id},
        )
        raise ApplicationError(
            code="review.context.unavailable",
            status_code=503,
            safe_message="Sentence context could not be loaded. Try again.",
            retryable=True,
        ) from exc

    sentences = [
        sentence
        for block in bundle.blocks
        if block.type == BlockType.PARAGRAPH
        for sentence in block.sentences
    ]
    target_index = sentence_index
    if not (
        0 <= target_index < len(sentences) and sentences[target_index] == sentence_text
    ):
        matches = [
            index for index, text in enumerate(sentences) if text == sentence_text
        ]
        target_index = matches[0] if len(matches) == 1 else -1

    return ReviewContextResponse(
        target_sentence=sentence_text,
        previous_sentence=sentences[target_index - 1] if target_index > 0 else None,
        next_sentence=(
            sentences[target_index + 1]
            if 0 <= target_index < len(sentences) - 1
            else None
        ),
        source_title=resource.source_title,
        chapter_title=resource.chapter_title,
    )
