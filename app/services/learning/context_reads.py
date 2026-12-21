"""Account-scoped projections of saved learning records."""

from datetime import datetime

from sqlalchemy import String, and_, cast, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.language_core import RULES, canonicalize_text, tokenize
from app.core.datetime_utils import ensure_utc_datetime
from app.models.assistant.learning import ChapterLocation, DueWord, Highlight
from app.models.content.content_orm import (
    ContentAnnotation,
    ContentNote,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.index.content_index_query_service import (
    resolve_indexed_pdf_resource,
)
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id
from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.services.learning.review_workspace_service import project_workspace
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_book_id,
    learning_source_revision,
    learning_source_language,
    prepare_study_language,
)


def location_statement(user_id):
    return (
        select(
            SourceItemUnit.source_id,
            SourceItemUnit.title.label("chapter_title"),
            SourceItemUnit.unit_index,
            SourceItem.id.label("book_id"),
            SourceItem.title.label("book_title"),
            learning_source_revision().label("revision"),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(*accessible_learning_source_clauses(user_id))
    )


def chapter_location(row, *, revision=None):
    return ChapterLocation(
        source_id=row.source_id,
        revision=revision or row.revision or None,
        book_id=f"book:{row.book_id}",
        book_title=(row.book_title or "Untitled")[:768],
        chapter_index=row.unit_index,
        chapter_title=(row.chapter_title or row.book_title or "Untitled")[:768],
    )


async def read_location(db: AsyncSession, user_id: str, source_id: str):
    row = (
        await db.execute(
            location_statement(user_id).where(SourceItemUnit.source_id == source_id)
        )
    ).one_or_none()
    return chapter_location(row) if row else None


def _matches(column, query):
    return column.icontains(query, autoescape=True)


def _offsets(kind: str, text: str, sentence: str, language: str):
    if kind == "sentence":
        return 0, len(sentence)
    # Canonical keys need not have the same length as the original quote.
    tokens = list(tokenize(sentence, language))
    width = len(list(tokenize(text, language)))
    if not width:
        return None, None
    found = None
    for left, right in zip(tokens, tokens[width - 1 :]):
        if canonicalize_text(sentence[left.start : right.end], language) != text:
            continue
        if found is not None:
            return None, None
        found = left.start, right.end
    return found or (None, None)


async def read_highlights(
    db: AsyncSession,
    user_id: str,
    *,
    learning_language: str,
    query: str,
    source_id: str | None,
    before: tuple[datetime, str] | None,
    limit: int,
):
    """Merge a page of each existing mark type using immutable timestamps and IDs."""
    bases = (
        (ReadingReviewTarget, "enrolled_at", "review"),
        (ContentNote, "created_at", "note"),
        (ContentAnnotation, "created_at", "pdf"),
    )
    book_id = learning_book_id(source_id) if source_id else None
    # A note/annotation belongs to the material rather than a lexical record.
    tags = [
        tag
        for tag, language in RULES["groups"].items()
        if language == learning_language
    ]
    material = learning_source_language()
    matches_material = material.in_(tags)
    if await prepare_study_language(db, user_id, None) == learning_language:
        matches_material = or_(matches_material, material.is_(None), material == "und")
    candidates = []
    for entity, timestamp, prefix in bases:
        saved = aliased(entity)
        created = getattr(saved, timestamp)
        # String keys provide a common ordering for UUIDs and PDF integer IDs.
        row_key = (
            (prefix + ":" + cast(saved.id, String)).collate("C")
            if db.get_bind().dialect.name == "postgresql"
            else prefix + ":" + cast(saved.id, String)
        )
        statement = (
            location_statement(user_id)
            .add_columns(saved, created.label("marked_at"), row_key.label("mark_key"))
            .join(saved, saved.source_id == SourceItemUnit.source_id)
            .where(saved.user_id == user_id, _mark_condition(saved, prefix))
        )
        statement = statement.where(
            saved.learning_language == learning_language
            if prefix == "review"
            else matches_material
        )
        if book_id is not None:
            statement = statement.where(SourceItem.id == book_id)
        elif source_id:
            statement = statement.where(SourceItemUnit.source_id == source_id)
        if query:
            text = (
                saved.quote
                if prefix == "note"
                else saved.text
                if prefix == "pdf"
                else saved.lexical_key
            )
            fields = [
                _matches(text, query),
                _matches(SourceItem.title, query),
                _matches(SourceItemUnit.title, query),
            ]
            if prefix == "review":
                fields.append(_matches(saved.sentence_text, query))
            statement = statement.where(or_(*fields))
        if before:
            when, key = before
            statement = statement.where(
                or_(created < when, and_(created == when, row_key < key))
            )
        rows = await db.execute(
            statement.order_by(created.desc(), row_key.desc()).limit(limit + 1)
        )
        candidates.extend((row.marked_at, row.mark_key, row, prefix) for row in rows)
    candidates.sort(key=lambda item: item[:2], reverse=True)
    results = []
    for when, key, row, prefix in candidates[:limit]:
        mark = row[6]
        revision = None
        sentence = sentence_index = start = end = page = None
        if prefix == "review":
            kind, text, sentence, sentence_index = (
                mark.kind,
                mark.text,
                mark.sentence_text,
                mark.sentence_index,
            )
            start, end = _offsets(kind, text, sentence, learning_language)
            if start is not None:
                text = sentence[start:end]
        elif prefix == "note":
            kind, text = "note_quote", mark.quote
            locator = mark.locator or {}
            sentence = locator.get("sentence_text")
            sentence_index = locator.get("sentence_index")
            start, end = locator.get("start_offset"), locator.get("end_offset")
        else:
            parsed = parse_strict_source_id(mark.source_id)
            if not parsed:
                continue
            try:
                resource = await resolve_indexed_pdf_resource(
                    db, user_id, parsed.item_id
                )
            except ApplicationError:
                continue
            if resource is None or resource.document_revision != mark.document_revision:
                continue
            kind, text, revision, page = (
                "pdf_highlight",
                mark.text,
                mark.document_revision,
                mark.page_index,
            )
        if not text or len(row.source_id) > 256:
            continue
        results.append(
            Highlight(
                id=key,
                kind=kind,
                text=text[:768],
                location=chapter_location(row, revision=revision),
                marked_at=ensure_utc_datetime(when).isoformat(),
                sentence_index=sentence_index,
                sentence=sentence[:768] if sentence else None,
                start_offset=start,
                end_offset=end,
                page_index=page,
            )
        )
    last = candidates[limit - 1][:2] if len(candidates) > limit else None
    return results, last


def _mark_condition(mark, prefix):
    if prefix == "review":
        return mark.material_status == "canonical"
    if prefix == "note":
        return and_(
            mark.deleted_at.is_(None), mark.quote.is_not(None), mark.quote != ""
        )
    return and_(
        mark.deleted_at.is_(None),
        mark.source_type == "pdf",
        mark.annotation_type == "highlight",
        mark.text != "",
    )


async def read_due_words(
    db: AsyncSession,
    user_id: str,
    source_id: str | None,
    before: tuple[datetime, str] | None,
    limit: int,
    *,
    learning_language: str,
):
    review = await project_workspace(db, user_id, "reading", learning_language)
    words = sorted(
        (
            entry
            for entry in review.entries
            if entry.kind == "word"
            and entry.material_status == "canonical"
            and entry.task.eligible
            and entry.task.due_at is not None
            and entry.sentence_index is not None
            and (
                not source_id or source_id in (entry.task.unit_id, entry.task.source_id)
            )
        ),
        key=lambda entry: (ensure_utc_datetime(entry.task.due_at), entry.id),
    )
    if before:
        words = [
            entry
            for entry in words
            if (ensure_utc_datetime(entry.task.due_at), entry.id) > before
        ]
    result = []
    for entry in words[:limit]:
        unit = review.units[entry.task.unit_id]
        result.append(
            DueWord(
                target_id=str(entry.task.item_id),
                word=entry.text[:256],
                due_at=ensure_utc_datetime(entry.task.due_at).isoformat(),
                location=ChapterLocation(
                    source_id=unit.id,
                    revision=entry.revision,
                    book_id=unit.source_id,
                    book_title=unit.source_title[:768],
                    chapter_title=unit.title[:768],
                    chapter_index=unit.unit_index,
                ),
                sentence_index=entry.sentence_index,
                sentence=entry.context[:768],
            )
        )
    last = (
        (ensure_utc_datetime(words[limit - 1].task.due_at), words[limit - 1].id)
        if len(words) > limit
        else None
    )
    return result, last
