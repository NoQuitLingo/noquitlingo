from typing import Annotated, Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.content_schemas import SourceType
from app.services.core.cache_service import cache_service
from app.services.content.core import content_catalog_service
from app.services.content.index import content_index_query_service

router = APIRouter()

READING_UNIT_SUMMARY_FIELDS = {
    "index",
    "title",
    "preview",
    "source_id",
    "source_type",
    "sentence_count",
    "progress_total",
    "content_profile",
    "progress_unit",
    "capabilities",
    "content_progress",
    "reading_progress",
    "study_progress",
    "status",
    "last_studied_at",
    "has_review_items",
}


def _normalize_units_response(response: dict[str, Any]) -> dict[str, Any]:
    if "units" in response or not isinstance(response.get("articles"), list):
        return response
    articles = response["articles"]
    return {
        **response,
        "total_units": response.get("total_articles", len(articles)),
        "units": articles,
    }


def _lightweight_unit_payload(unit: dict[str, Any]) -> dict[str, Any]:
    return {
        key: value for key, value in unit.items() if key in READING_UNIT_SUMMARY_FIELDS
    }


def _paginate_units_response(
    response: dict[str, Any],
    *,
    limit: int | None = None,
    offset: int = 0,
    lightweight: bool = False,
) -> dict[str, Any]:
    normalized = _normalize_units_response(response)
    units = normalized.get("units")
    if not isinstance(units, list):
        return normalized

    total_units = int(
        normalized.get("total_units") or normalized.get("total_articles") or len(units)
    )
    safe_offset = max(int(offset or 0), 0)
    safe_limit = None if limit is None else max(int(limit), 0)
    paged_units = units
    if safe_limit is not None:
        paged_units = units[safe_offset : safe_offset + safe_limit]
    elif safe_offset:
        paged_units = units[safe_offset:]

    if lightweight:
        paged_units = [_lightweight_unit_payload(unit) for unit in paged_units]

    paged = {
        **normalized,
        "total_units": total_units,
        "offset": safe_offset,
        "limit": safe_limit,
        "has_more": safe_offset + len(paged_units) < total_units,
        "units": paged_units,
    }
    if "articles" in paged:
        paged["articles"] = paged_units
    return paged


async def _list_content_units_response(
    *,
    source_type: str,
    item_id: str,
    limit: int | None = None,
    offset: int = 0,
    user_id: str,
    db: AsyncSession,
):
    if source_type in {
        SourceType.COMIC.value,
        SourceType.PDF.value,
        SourceType.PLAIN_TEXT.value,
    }:
        return await content_index_query_service.list_indexed_units(
            db=db,
            user_id=user_id,
            source_type=source_type,
            item_id=item_id,
            limit=limit,
            offset=offset,
        )

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    return await content_index_query_service.list_indexed_units(
        db,
        user_id=user_id,
        source_type=source_type,
        item_id=item_id,
        limit=limit,
        offset=offset,
    )


async def _list_content_units_with_status_response(
    *,
    source_type: str,
    item_id: str,
    mode: str | None = None,
    limit: int | None = None,
    offset: int = 0,
    user_id: str,
    db: AsyncSession,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    if source_type in {
        SourceType.COMIC.value,
        SourceType.PDF.value,
        SourceType.PLAIN_TEXT.value,
    }:
        return await content_index_query_service.list_indexed_units(
            db=db,
            user_id=user_id,
            source_type=source_type,
            item_id=item_id,
            limit=limit,
            offset=offset,
        )

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    content_ver = await cache_service.get_version("content", user_id)
    cache_key = cache_service.namespaced(
        "content",
        "units_status",
        "u",
        user_id,
        "ver",
        str(content_ver),
        "st",
        source_type,
        "item",
        item_id,
        "mode",
        mode or "",
        "limit",
        str(limit or ""),
        "offset",
        str(offset or 0),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return _normalize_units_response(cached) if isinstance(cached, dict) else cached

    try:
        response = await content_index_query_service.list_indexed_units(
            db=db,
            user_id=user_id,
            source_type=source_type,
            item_id=item_id,
            include_status=True,
            limit=limit,
            offset=offset,
            lightweight=mode == "reading",
        )
    except HTTPException as exc:
        if exc.status_code != 404 or exc.detail != "Indexed content units not ready":
            raise
        await db.close()
        fallback_filename = (
            await content_index_query_service.resolve_indexed_epub_filename(
                session_factory=session_factory,
                user_id=user_id,
                item_reference=item_id,
                allow_too_many_units=mode == "reading",
            )
        )
        if not fallback_filename:
            raise
        response = await content_catalog_service.list_epub_articles_with_status(
            filename=fallback_filename,
            user_id=user_id,
            db=db,
        )
        response = _paginate_units_response(
            response,
            limit=limit,
            offset=offset,
            lightweight=mode == "reading",
        )
    await cache_service.set(cache_key, response, ttl_seconds=60)
    return response


@router.get("/api/content/catalog/{source_type}")
async def get_content_catalog(
    source_type: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return provider catalog for a source type."""
    if source_type == SourceType.COMIC.value:
        items = await content_index_query_service.list_indexed_comic_catalog(
            db=db,
            user_id=user_id,
        )
        return {"source_type": source_type, "items": items}

    if source_type == SourceType.PDF.value:
        items = await content_index_query_service.list_indexed_pdf_catalog(
            db=db,
            user_id=user_id,
        )
        return {"source_type": source_type, "items": items}

    if source_type == SourceType.PLAIN_TEXT.value:
        items = await content_index_query_service.list_indexed_plain_text_catalog(
            db=db,
            user_id=user_id,
        )
        return {"source_type": source_type, "items": items}

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    response = {
        "source_type": source_type,
        "items": await content_index_query_service.list_indexed_epub_catalog(
            db=db,
            user_id=user_id,
        ),
    }
    return response


@router.get("/api/content/units/{source_type}")
async def get_content_units_query(
    source_type: str,
    item_id: str = Query(...),
    include_status: bool = Query(False),
    mode: str | None = Query(None),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    limit: Annotated[int | None, Query(ge=1, le=500)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Return units for arbitrary item ids through query parameters."""
    if include_status:
        return await _list_content_units_with_status_response(
            source_type=source_type,
            item_id=item_id,
            mode=mode,
            limit=limit,
            offset=offset,
            user_id=user_id,
            db=db,
            session_factory=session_factory,
        )
    return await _list_content_units_response(
        source_type=source_type,
        item_id=item_id,
        limit=limit,
        offset=offset,
        user_id=user_id,
        db=db,
    )


@router.get("/api/content/units/{source_type}/{item_id}")
async def get_content_units(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return units (chapters/articles/tracks) for a catalog item."""
    return await _list_content_units_response(
        source_type=source_type,
        item_id=item_id,
        user_id=user_id,
        db=db,
    )


@router.get("/api/content/units/{source_type}/{item_id}/with-status")
async def get_content_units_with_status(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Return units plus reading/study status for a catalog item."""
    return await _list_content_units_with_status_response(
        source_type=source_type,
        item_id=item_id,
        mode=None,
        session_factory=session_factory,
        user_id=user_id,
        db=db,
    )


def list_epub_books(allowed_filenames: Optional[set[str]] = None):
    """List all available EPUB books in the resources directory."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()
        books = provider.list_books()

        if allowed_filenames is not None:
            books = [
                book
                for book in books
                if str(book.get("filename", "")).startswith("local-cache/")
                or str(book.get("filename", "")) in allowed_filenames
            ]

        for book in books:
            item_id = book.get("id") or book.get("filename")
            cover_path = book.get("cover_path")
            if item_id and cover_path:
                encoded_path = quote(str(cover_path), safe="")
                book["thumbnail_url"] = (
                    f"/api/content/asset?source_id=epub:{item_id}:0&path={encoded_path}"
                )
            else:
                book["thumbnail_url"] = None

        return {"books": books}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def list_epub_articles(filename: Optional[str] = None):
    """List all articles/chapters in an EPUB file."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        if not filename:
            books = provider.list_books()
            if books:
                filename = books[0].get("id") or books[0]["filename"]
            else:
                return {
                    "filename": None,
                    "total_articles": 0,
                    "articles": [],
                    "toc": [],
                }
        assert filename is not None

        articles_payload = provider.get_articles(filename)
        source_item_id = provider.get_book_id(filename) or filename
        if not articles_payload:
            raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")
        toc = provider.get_toc(filename)

        articles = []
        for i, article in enumerate(articles_payload):
            full_text = article.get("full_text", "")
            if article.get("is_toc"):
                continue

            sentence_count = provider.get_block_sentence_count(article)
            content_profile = content_catalog_service.get_article_content_profile(
                article, sentence_count
            )
            progress_unit = content_catalog_service.normalize_article_progress_unit(
                article,
                content_profile,
            )
            if not content_catalog_service.should_include_article_unit(
                sentence_count, content_profile
            ):
                continue

            preview = content_catalog_service.build_article_preview(
                provider,
                article,
                full_text,
            )

            articles.append(
                {
                    "index": i,
                    "title": article.get("title", f"Chapter {i + 1}"),
                    "preview": preview,
                    "source_id": f"epub:{source_item_id}:{i}",
                    "sentence_count": sentence_count,
                    "content_profile": content_profile,
                    "progress_unit": progress_unit,
                    "capabilities": content_catalog_service.build_article_capabilities(
                        content_profile
                    ),
                }
            )

        return {
            "filename": filename,
            "total_articles": len(articles),
            "toc": toc,
            "articles": articles,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


async def list_epub_articles_with_status(
    filename: Optional[str] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """List all units with their reading/study status in a single request."""
    return await content_catalog_service.list_epub_articles_with_status(
        filename=filename,
        user_id=user_id,
        db=db,
    )


async def get_article_status(
    filename: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get combined reading and study status for all articles in an EPUB."""
    return await content_catalog_service.get_article_status(
        filename=filename,
        user_id=user_id,
        db=db,
    )
