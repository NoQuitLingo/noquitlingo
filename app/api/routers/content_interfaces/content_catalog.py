from typing import Optional
import hashlib
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import SourceType
from app.services.core.cache_service import cache_service
from app.services.content import source_subscription_service
from app.services.content import content_catalog_service
from app.services.content import visual_reading_library_service
from app.services.content_providers.comic.provider import ComicProvider

router = APIRouter()


@router.get("/api/content/catalog/{source_type}")
async def get_content_catalog(
    source_type: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return provider catalog for a source type."""
    if source_type == SourceType.COMIC.value:
        provider = ComicProvider()
        items = await visual_reading_library_service.build_visual_reading_catalog(
            db=db,
            user_id=user_id,
            provider=provider,
        )
        return {"source_type": source_type, "items": items}

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    allowed_filenames = (
        await source_subscription_service.list_accessible_epub_filenames(
            db, user_id=user_id
        )
    )
    allowed_hash = hashlib.sha1(
        "|".join(sorted(allowed_filenames)).encode("utf-8")
    ).hexdigest()[:12]
    cache_key = cache_service.namespaced(
        "content",
        "catalog",
        "u",
        user_id,
        "st",
        source_type,
        "allow",
        allowed_hash,
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    data = list_epub_books(allowed_filenames=allowed_filenames)
    response = {
        "source_type": source_type,
        "items": data.get("books", []),
    }
    await cache_service.set(cache_key, response, ttl_seconds=300)
    return response


@router.get("/api/content/units/{source_type}/{item_id}")
async def get_content_units(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return units (chapters/articles/tracks) for a catalog item."""
    if source_type == SourceType.COMIC.value:
        provider = ComicProvider()
        resolved = provider.resolve_item_reference(item_id)
        if not resolved:
            raise HTTPException(status_code=404, detail="Comic not found or not accessible")
        return provider.get_units(resolved)

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    data = list_epub_articles(filename=resolved)
    return {
        "source_type": source_type,
        "item_id": resolved,
        "title": next(
            (
                item.get("title")
                for item in list_epub_books().get("books", [])
                if item.get("id") == resolved or item.get("filename") == resolved
            ),
            None,
        ),
        "total_units": data.get("total_articles", 0),
        "toc": data.get("toc", []),
        "units": data.get("articles", []),
    }


@router.get("/api/content/units/{source_type}/{item_id}/with-status")
async def get_content_units_with_status(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return units plus reading/study status for a catalog item."""
    if source_type == SourceType.COMIC.value:
        provider = ComicProvider()
        resolved = provider.resolve_item_reference(item_id)
        if not resolved:
            raise HTTPException(status_code=404, detail="Comic not found or not accessible")
        return provider.get_units(resolved)

    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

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
        resolved,
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    data = await list_epub_articles_with_status(
        filename=resolved, user_id=user_id, db=db
    )
    response = {
        "source_type": source_type,
        "item_id": resolved,
        "total_units": data.get("total_articles", 0),
        "toc": data.get("toc", []),
        "units": data.get("articles", []),
    }
    await cache_service.set(cache_key, response, ttl_seconds=60)
    return response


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
                return {"filename": None, "total_articles": 0, "articles": [], "toc": []}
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

            preview_sentences = provider.split_sentences(full_text)
            preview = (
                preview_sentences[0] if preview_sentences else full_text[:200] + "..."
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
