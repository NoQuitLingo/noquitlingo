from .ai_tools import router as ai_tools_router
from .aui import router as aui_router
from .content_interfaces import router as content_interfaces_router
from .core import router as core_router
from .learning import router as learning_router
from .voice_interfaces import router as voice_interfaces_router

__all__ = [
    "core_router",
    "content_interfaces_router",
    "learning_router",
    "voice_interfaces_router",
    "ai_tools_router",
    "aui_router",
]
