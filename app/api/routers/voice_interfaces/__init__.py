from fastapi import APIRouter

from .deepgram import router as deepgram_router
from .interactive_synthesis import router as interactive_synthesis_router
from .realtime_caption import router as realtime_caption_router
from .realtime_conversation import router as realtime_conversation_router
from .speech_synthesis import router as speech_synthesis_router
from .voice_lab import router as voice_lab_router

router = APIRouter()
router.include_router(realtime_caption_router)
router.include_router(realtime_conversation_router)
router.include_router(voice_lab_router)
router.include_router(deepgram_router, tags=["websocket"])
router.include_router(speech_synthesis_router)
router.include_router(interactive_synthesis_router)

from app.config import settings

if settings.LIVE_ASSISTANT_DEV_ENABLED and settings.USAGE_ENFORCEMENT == "self_hosted":
    from .live_assistant import router as live_assistant_router

    router.include_router(live_assistant_router)

__all__ = ["router"]
