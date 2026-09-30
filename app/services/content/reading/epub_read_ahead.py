"""SQL-only, forward-navigation planning for optional packed EPUB reads.

The caller supplies a freshly admitted demand and foreground navigation hints.
This module neither infers navigation from caches nor acquires bytes/leases.
A declined batch leaves the demand unchanged; it is never a legacy-read fallback.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_publication_orm import ContentPublicationUnit
from app.models.content.content_publication_schemas import GzipMemberDelivery
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.index.content_index_query_service import (
    resolve_indexed_epub_unit_identity,
)
from app.services.core.observability import ApplicationError

if TYPE_CHECKING:
    from app.services.content.reading.managed_epub_read import EpubRead

# Conservative qualification defaults, not limits on valid requested chapters.
_MAX_MEMBERS = 3
_MAX_SPAN_BYTES = 128 * 1024
_MAX_DECODED_BYTES = 1024 * 1024
_MAX_GAP_BYTES = 16 * 1024


def _chapter_member(resource: ContentResourceRead) -> GzipMemberDelivery | None:
    member = resource.resource.delivery
    if (
        resource.kind != "epub"
        or resource.resource.role != "chapter"
        or not isinstance(member, GzipMemberDelivery)
        or member.offset < 0
        or member.length <= 0
        or member.decoded_length <= 0
        or member.offset + member.length > resource.object_size
    ):
        return None
    return member


async def _resolve_optional_member(
    db: AsyncSession, *, user_id: str, read: EpubRead, source_id: str
) -> GzipMemberDelivery | None:
    demand = read.chapter
    try:
        resource = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=demand.item_id,
            source_id=source_id,
            expected_revision=read.indexed.artifact_key,
        )
    except ContentPublicationError:
        # Missing, inactive or corrupt optional maps are not demand failures.
        # SQL failures and cancellation deliberately propagate.
        return None
    if (
        resource.item_id,
        resource.publication_id,
        resource.revision,
        resource.resource.object_id,
        resource.object_size,
        resource.object_sha256,
    ) != (
        demand.item_id,
        demand.publication_id,
        demand.revision,
        demand.resource.object_id,
        demand.object_size,
        demand.object_sha256,
    ):
        return None
    return _chapter_member(resource)


async def resolve_forward_batch_end(
    db: AsyncSession,
    *,
    user_id: str,
    read: EpubRead,
    previous_source_id: str | None,
    previous_revision: str | None,
) -> int | None:
    """Return an inclusive optional range end, or None for an exact demand read.

    Only an exact prior canonical unit in the same active publication can prove
    a forward step. At most two following identities are selected, with no TOC,
    title or detail hydration. Each member is independently admitted by the live
    resource owner. Stop at the first invalid/over-budget neighbor, retaining any
    already admitted shorter prefix. The caller owns the short SQL phase and the
    later byte/cache admission; this result is not a retained permission grant.
    """
    member = _chapter_member(read.chapter)
    if (
        not previous_source_id
        or previous_revision != read.indexed.artifact_key
        or read.chapter.revision != read.indexed.artifact_key
        or read.indexed.managed_item_id is None
        or read.chapter.item_id != read.indexed.managed_item_id
        or member is None
        or member.length > _MAX_SPAN_BYTES
        or member.decoded_length > _MAX_DECODED_BYTES
    ):
        return None

    with db.no_autoflush:
        try:
            previous = await resolve_indexed_epub_unit_identity(
                db, previous_source_id, user_id=user_id
            )
        except ApplicationError as exc:
            if exc.code != "content.incomplete.publication":
                raise
            return None
        if (
            previous is None
            or previous.managed_item_id != read.indexed.managed_item_id
            or previous.artifact_key != read.indexed.artifact_key
            or previous.chapter_index + 1 != read.indexed.chapter_index
        ):
            return None
        if (
            await _resolve_optional_member(
                db, user_id=user_id, read=read, source_id=previous_source_id
            )
            is None
        ):
            return None

        neighbors = (
            await db.execute(
                select(
                    ContentPublicationUnit.source_id,
                    ContentPublicationUnit.unit_index,
                )
                .where(
                    ContentPublicationUnit.publication_id
                    == read.chapter.publication_id,
                    ContentPublicationUnit.unit_index > read.indexed.chapter_index,
                )
                .order_by(ContentPublicationUnit.unit_index)
                .limit(_MAX_MEMBERS - 1)
            )
        ).all()
        next_index = read.indexed.chapter_index + 1
        end = member.offset + member.length  # Exclusive while accumulating spans.
        decoded = member.decoded_length
        gaps = 0
        batch_end = None
        for source_id, unit_index in neighbors:
            if unit_index != next_index:
                break
            neighbor = await _resolve_optional_member(
                db, user_id=user_id, read=read, source_id=source_id
            )
            if neighbor is None:
                break
            candidate_end = neighbor.offset + neighbor.length
            gap = neighbor.offset - end
            if (
                gap < 0
                or candidate_end - member.offset > _MAX_SPAN_BYTES
                or decoded + neighbor.decoded_length > _MAX_DECODED_BYTES
                or gaps + gap > _MAX_GAP_BYTES
            ):
                break
            end = candidate_end
            decoded += neighbor.decoded_length
            gaps += gap
            next_index += 1
            batch_end = end - 1
        return batch_end
