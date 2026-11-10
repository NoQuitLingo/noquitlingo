"""
Content router composition.

This module keeps backward-compatible exports while splitting endpoint logic
into focused route modules.
"""

from fastapi import APIRouter

from .content_bundle import (
    get_article_content,
    get_content_asset,
    get_content_bundle,
    get_epub_image,
    router as bundle_router,
)
from .content_continue import get_continue_items, router as continue_router
from .content_ocr import (
    get_content_ocr,
    router as ocr_router,
    scan_content_ocr,
)
from .content_progress import (
    get_content_progress,
    post_content_activity,
    put_content_progress,
    router as progress_router,
)
from .content_uploads import router as upload_router
from .content_delivery import router as delivery_router
from .content_diagnostics import router as diagnostics_router
from .library_entries import router as library_entry_router
from .plain_text import import_plain_text, router as plain_text_router
from .content_catalog import (
    get_article_status,
    get_content_catalog,
    get_content_units,
    get_content_units_with_status,
    list_epub_articles,
    list_epub_articles_with_status,
    list_epub_books,
    router as catalog_router,
)

router = APIRouter()
router.include_router(catalog_router)
router.include_router(bundle_router)
router.include_router(continue_router)
router.include_router(ocr_router)
router.include_router(progress_router)
router.include_router(upload_router)
router.include_router(library_entry_router)
router.include_router(plain_text_router)
router.include_router(delivery_router)
router.include_router(diagnostics_router)

__all__ = [
    "router",
    "get_content_catalog",
    "get_content_units",
    "get_content_units_with_status",
    "get_content_bundle",
    "get_content_asset",
    "list_epub_books",
    "list_epub_articles",
    "list_epub_articles_with_status",
    "get_article_content",
    "get_epub_image",
    "get_article_status",
    "get_continue_items",
    "get_content_ocr",
    "scan_content_ocr",
    "get_content_progress",
    "put_content_progress",
    "post_content_activity",
    "import_plain_text",
]
