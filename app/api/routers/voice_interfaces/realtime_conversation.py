"""Authenticated WebSocket mapping for Realtime Conversation Protocol V1."""

from collections.abc import Callable

from fastapi import APIRouter, WebSocket

from app.api.security.websocket_auth import require_websocket_auth
from app.services.voice.realtime_conversation.configured import (
    build_configured_realtime_conversation_module,
)
from app.services.voice.realtime_conversation.module import RealtimeConversationModule

router = APIRouter()

ConversationModuleFactory = Callable[[], RealtimeConversationModule]
conversation_module_factory: ConversationModuleFactory = (
    build_configured_realtime_conversation_module
)


@router.websocket("/api/voice/conversation/ws")
async def realtime_conversation_websocket(websocket: WebSocket) -> None:
    """Run one backend-owned provider session for an authenticated client."""

    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return

    await websocket.accept()
    module = conversation_module_factory()
    await module.run(websocket, user_id=user_id)
