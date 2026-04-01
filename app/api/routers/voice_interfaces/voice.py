from fastapi import APIRouter, WebSocket
from pydantic import BaseModel
from app.config import settings
from app.services.voice.voice_session import VoiceSession
from app.api.security.websocket_auth import require_websocket_auth

router = APIRouter()

# Voice Config - Use model from user's reference
VOICE_MODEL_NAME = settings.GEMINI_VOICE_MODEL_NAME


class VoiceTokenRequest(BaseModel):
    topic: str
    mission_context: str
    tense: str


from app.services.core.log_collector import log_collector, LogLevel, LogCategory


@router.websocket("/ws/voice")
async def websocket_endpoint(websocket: WebSocket):
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return

    await websocket.accept()
    log_collector.log(
        f"WS: Client Connected (Delegating to VoiceSession), user_id={user_id}",
        level=LogLevel.INFO,
        category=LogCategory.LIFECYCLE,
        source="backend",
    )

    session = VoiceSession(websocket)
    await session.run()


@router.post("/api/voice/token")
async def api_voice_token(payload: VoiceTokenRequest):
    return {"url": "/ws/voice", "token": "proxy"}
