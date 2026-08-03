from fastapi import APIRouter

from .audiobook import router as audiobook_router
from .books import router as books_router
from .content import router as content_router
from .content_annotations import router as content_annotations_router
from .content_notes import router as content_notes_router
from .content_index import router as content_index_router
from .content_player import router as content_player_router
from .podcast import router as podcast_router
from .podcast_download_routes import internal_router as podcast_internal_router
from .reading import router as reading_router
from .realtime_captions import router as realtime_captions_router
from .source_downloads import router as source_downloads_router
from .source_shelf import router as source_shelf_router
from .source_subscriptions import router as source_subscriptions_router
from .transcription import router as transcription_router

router = APIRouter()
router.include_router(content_router)
router.include_router(content_annotations_router)
router.include_router(content_notes_router)
router.include_router(content_index_router)
router.include_router(content_player_router)
router.include_router(books_router, prefix="/api")
router.include_router(reading_router)
router.include_router(audiobook_router)
router.include_router(podcast_router)
router.include_router(podcast_internal_router)
router.include_router(realtime_captions_router)
router.include_router(source_subscriptions_router)
router.include_router(source_shelf_router)
router.include_router(source_downloads_router)
router.include_router(transcription_router)

__all__ = ["router"]
