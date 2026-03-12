from fastapi import APIRouter

from .aui_debug import router as aui_debug_router
from .aui_input import router as aui_input_router
from .aui_websocket import router as aui_websocket_router

router = APIRouter()
router.include_router(aui_debug_router)
router.include_router(aui_input_router, prefix="/api/aui", tags=["AUI Input"])
router.include_router(aui_websocket_router, tags=["AUI WebSocket"])

__all__ = ["router"]
