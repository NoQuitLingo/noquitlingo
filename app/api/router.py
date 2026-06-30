from fastapi import APIRouter

from app.api.routers.ai_tools import router as ai_tools_router
from app.api.routers.content_interfaces import router as content_interfaces_router
from app.api.routers.core import router as core_router
from app.api.routers.learning import router as learning_router
from app.api.routers.voice_interfaces import router as voice_interfaces_router
from app.config import settings

api_router = APIRouter()

api_router.include_router(core_router)
api_router.include_router(content_interfaces_router)
api_router.include_router(learning_router)
api_router.include_router(voice_interfaces_router)
api_router.include_router(ai_tools_router)

if settings.AUI_ENABLED:
    from app.api.routers.aui import router as aui_router

    api_router.include_router(aui_router)
