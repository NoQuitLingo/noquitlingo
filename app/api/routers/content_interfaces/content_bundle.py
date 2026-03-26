from typing import Optional
import copy

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.api.security.auth_deps import get_current_user_id_with_access_or_refresh
from app.core.db import get_db
from app.models.content.content_schemas import SourceType
from app.models.orm import ContentProgressCursor, SentenceLearningRecord
from app.services.content import source_subscription_service
from app.services.content.content_service import content_service
from app.services.core.log_collector import (
    LogCategory,
    LogLevel,
    LogSource,
    log_collector,
)
from app.services.core.cache_service import cache_service
from app.services.core.source_id import parse_epub_source_id, parse_source_id

router = APIRouter()


def _build_core_bundle_payload(bundle, include_sentences: bool) -> dict:
    payload = {
        "id": bundle.id,
        "source_type": bundle.source_type.value
        if hasattr(bundle.source_type, "value")
        else str(bundle.source_type),
        "title": bundle.title,
        "full_text": bundle.full_text,
        "metadata": bundle.metadata,
        "highlights": [],
        "study_highlights": [],
        "blocks": [
            {
                "type": block.type.value,
                "text": block.text,
                "sentences": block.sentences,
                "image_path": block.image_path,
                "alt": block.alt,
                "caption": block.caption,
                "level": block.level,
            }
            for block in bundle.blocks
        ],
    }

    if include_sentences:
        if bundle.blocks:
            sentences = []
            for block in bundle.blocks:
                if block.type.value == "paragraph" and block.sentences:
                    sentences.extend(
                        [
                            {"index": len(sentences) + i, "text": sentence}
                            for i, sentence in enumerate(block.sentences)
                        ]
                    )
            payload["sentences"] = sentences
            payload["sentence_count"] = len(sentences)
        else:
            fallback_sentences = []
            for i, sentence in enumerate(getattr(bundle, "sentences", []) or []):
                text = (
                    sentence
                    if isinstance(sentence, str)
                    else getattr(sentence, "text", "")
                )
                fallback_sentences.append({"index": i, "text": text})
            payload["sentences"] = fallback_sentences
            payload["sentence_count"] = len(fallback_sentences)

    return payload


@router.get("/api/content/bundle")
async def get_content_bundle(
    source_id: str,
    include_sentences: bool = True,
    book_code: Optional[str] = None,
    min_sequence: Optional[int] = None,
    max_sequence: Optional[int] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return normalized content bundle with learning overlays."""
    parsed = parse_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid source_id format")

    if parsed.source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported source_type for bundle endpoint: {parsed.source_type}",
        )

    return await get_article_content(
        source_id=source_id,
        include_sentences=include_sentences,
        book_code=book_code,
        min_sequence=min_sequence,
        max_sequence=max_sequence,
        user_id=user_id,
        db=db,
    )


@router.get("/api/content/asset")
async def get_content_asset(
    source_id: str,
    path: str,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    """Return asset bytes for a source item (image/audio dependent on provider)."""
    parsed = parse_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid source_id format")

    if parsed.source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported source_type for asset endpoint: {parsed.source_type}",
        )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=parsed.item_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    return get_epub_image(filename=resolved, image_path=path)


async def get_article_content(
    source_id: str,
    include_sentences: bool = True,
    book_code: Optional[str] = None,
    min_sequence: Optional[int] = None,
    max_sequence: Optional[int] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get full article content by source_id."""
    try:
        parsed = parse_epub_source_id(source_id)
        if not parsed:
            raise HTTPException(
                status_code=400,
                detail="Invalid source_id format. Expected: epub:{item_id}:{index}",
            )

        filename, chapter_index = parsed

        resolved = (
            await source_subscription_service.resolve_user_accessible_epub_filename(
                db,
                user_id=user_id,
                item_reference=filename,
            )
        )
        if not resolved:
            raise HTTPException(
                status_code=404, detail="EPUB not found or not accessible"
            )

        canonical_source_id = f"epub:{resolved}:{chapter_index}"
        core_cache_key = cache_service.namespaced(
            "content",
            "bundle_core",
            "sid",
            canonical_source_id,
            "inc",
            "1" if include_sentences else "0",
        )
        core_cached = await cache_service.get(core_cache_key)
        if core_cached is None:
            bundle = await content_service.get_content(
                SourceType.EPUB, filename=resolved, chapter_index=chapter_index
            )
            core_cached = _build_core_bundle_payload(
                bundle, include_sentences=include_sentences
            )
            await cache_service.set(core_cache_key, core_cached, ttl_seconds=1200)

        result = copy.deepcopy(core_cached)

        if book_code:
            try:
                from app.services.learning.word_list_service import word_list_service

                highlights = await word_list_service.identify_words_in_text(
                    text=result.get("full_text") or "",
                    book_code=book_code,
                    user_id=user_id,
                    min_sequence=min_sequence,
                    max_sequence=max_sequence,
                )
                result["highlights"] = highlights
            except Exception as exc:
                log_collector.log(
                    f"Highlight identification failed: {exc}",
                    level=LogLevel.WARN,
                    category=LogCategory.GENERAL,
                    source=LogSource.BACKEND,
                )

        content_ver = await cache_service.get_version("content", user_id)
        overlay_cache_key = cache_service.namespaced(
            "content",
            "bundle_overlay",
            "u",
            user_id,
            "ver",
            str(content_ver),
            "sid",
            source_id,
        )
        overlay_cached = await cache_service.get(overlay_cache_key)
        if overlay_cached is None:
            try:
                from app.models.orm import WordProficiency

                max_scan_rows = 3000

                global_words_stmt = select(
                    SentenceLearningRecord.word_clicks,
                    SentenceLearningRecord.phrase_clicks,
                ).where(SentenceLearningRecord.user_id == user_id)
                global_words_stmt = global_words_stmt.order_by(
                    SentenceLearningRecord.updated_at.desc()
                ).limit(max_scan_rows)
                global_records = await db.execute(global_words_stmt)

                all_words = set()
                all_phrases = set()
                for row in global_records.fetchall():
                    word_clicks, phrase_clicks = row
                    if word_clicks:
                        all_words.update(word_clicks)
                    if phrase_clicks:
                        all_phrases.update(phrase_clicks)

                unclear_stmt = (
                    select(
                        SentenceLearningRecord.sentence_index,
                        SentenceLearningRecord.initial_response,
                        SentenceLearningRecord.unclear_choice,
                        SentenceLearningRecord.interaction_log,
                    )
                    .where(SentenceLearningRecord.user_id == user_id)
                    .where(SentenceLearningRecord.source_id == source_id)
                    .where(SentenceLearningRecord.initial_response == "unclear")
                )
                unclear_records = await db.execute(unclear_stmt)

                unclear_sentences = []
                for row in unclear_records.fetchall():
                    sentence_index, _, unclear_choice, interaction_log = row
                    max_stage = 0
                    if interaction_log:
                        for event in interaction_log:
                            if event.get("action") == "simplify_stage":
                                stage = event.get("stage", 0)
                                if stage > max_stage:
                                    max_stage = stage
                    unclear_sentences.append(
                        {
                            "sentence_index": sentence_index,
                            "unclear_choice": unclear_choice,
                            "max_simplify_stage": max_stage,
                        }
                    )

                all_study_words = all_words | all_phrases
                if all_study_words:
                    mastered_stmt = (
                        select(WordProficiency.word)
                        .where(WordProficiency.user_id == user_id)
                        .where(WordProficiency.status == "mastered")
                    )
                    mastered_result = await db.execute(mastered_stmt)
                    mastered_words = {
                        row[0].lower() for row in mastered_result.fetchall()
                    }
                    all_study_words = {
                        word
                        for word in all_study_words
                        if word.lower() not in mastered_words
                    }

                overlay_cached = {
                    "study_highlights": list(all_study_words),
                    "unclear_sentences": unclear_sentences,
                }
                await cache_service.set(
                    overlay_cache_key, overlay_cached, ttl_seconds=30
                )
            except Exception as exc:
                import traceback

                traceback.print_exc()
                log_collector.log(
                    f"Study highlights fetch failed: {exc}",
                    level=LogLevel.ERROR,
                    category=LogCategory.GENERAL,
                    source=LogSource.BACKEND,
                )
                overlay_cached = {
                    "study_highlights": [],
                    "unclear_sentences": [],
                }

        result["study_highlights"] = overlay_cached.get("study_highlights", [])
        result["unclear_sentences"] = overlay_cached.get("unclear_sentences", [])

        try:
            cursor_result = await db.execute(
                select(ContentProgressCursor.position_seconds).where(
                    ContentProgressCursor.user_id == user_id,
                    ContentProgressCursor.source_type == SourceType.EPUB.value,
                    ContentProgressCursor.content_id == source_id,
                )
            )
            cursor_row = cursor_result.first()
            if cursor_row:
                resume_count = max(int(float(cursor_row.position_seconds or 0.0)), 0)
                resume_sentence_index = max(resume_count - 1, 0)
                metadata = dict(result.get("metadata") or {})
                metadata["resume_sentence_index"] = resume_sentence_index
                metadata["resume_progress_count"] = resume_count
                result["metadata"] = metadata
        except Exception as exc:
            log_collector.log(
                f"Reading cursor fetch failed: {exc}",
                level=LogLevel.WARN,
                category=LogCategory.GENERAL,
                source=LogSource.BACKEND,
            )

        return result

    except (IndexError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def get_epub_image(filename: str, image_path: str):
    """Serve an image from an EPUB file."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        result = provider.get_image(filename, image_path)
        if result is None:
            raise HTTPException(
                status_code=404, detail=f"Image not found: {image_path}"
            )

        image_data, content_type = result
        return Response(
            content=image_data,
            media_type=content_type,
            headers={"Cache-Control": "public, max-age=86400"},
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
