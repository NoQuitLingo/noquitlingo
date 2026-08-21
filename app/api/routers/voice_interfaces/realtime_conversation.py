"""Authenticated WebSocket mapping for Realtime Conversation Protocol V1."""

from collections.abc import Callable

from fastapi import APIRouter, WebSocket
from pydantic import BaseModel

from app.api.security.websocket_auth import require_websocket_auth
from app.services.voice.realtime_conversation.configured import (
    build_configured_realtime_conversation_module,
)
from app.services.voice.realtime_conversation.legacy_gemini import (
    LegacyGeminiConversationSession,
)
from app.services.voice.realtime_conversation.module import RealtimeConversationModule

router = APIRouter()

ConversationModuleFactory = Callable[[], RealtimeConversationModule]
conversation_module_factory: ConversationModuleFactory = (
    build_configured_realtime_conversation_module
)


class VoiceTokenRequest(BaseModel):
    topic: str
    mission_context: str
    tense: str


@router.websocket("/api/voice/conversation/ws")
async def realtime_conversation_websocket(websocket: WebSocket) -> None:
    """Run one backend-owned provider session for an authenticated client."""

    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return

    await websocket.accept()
    module = conversation_module_factory()
    await module.run(websocket, user_id=user_id)


@router.websocket("/ws/voice")
async def legacy_mobile_conversation_websocket(websocket: WebSocket) -> None:
    """Keep the pre-V1 Mobile protocol available during its PCM migration."""

    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return
    await websocket.accept()
    await LegacyGeminiConversationSession(websocket).run()


@router.post("/api/voice/token")
async def api_voice_token(payload: VoiceTokenRequest) -> dict[str, str]:
    """Return the proxy route retained for older Voice Lab bootstrap callers."""

    del payload
    return {"url": "/api/voice/conversation/ws", "token": "proxy"}
