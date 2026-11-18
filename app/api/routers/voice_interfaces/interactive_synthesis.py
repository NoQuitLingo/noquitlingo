"""Authenticated API mapping for Interactive Speech Synthesis Protocol V1."""

from contextlib import suppress

from fastapi import APIRouter, Depends, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState

from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
from app.models.voice.interactive_synthesis_schemas import (
    InteractiveTTSAudioSchema,
    InteractiveTTSProfileCatalogSchema,
    InteractiveTTSProfileSchema,
)
from app.services.voice.shared.audio import CANONICAL_PCM_FORMAT
from app.services.voice.shared.errors import VoiceError
from app.services.voice.speech_synthesis.interactive.configured import (
    ConfiguredInteractiveTTSProfileResolver,
    interactive_tts_module,
    interactive_tts_profile_resolver,
)
from app.services.voice.speech_synthesis.interactive.module import (
    InteractiveSpeechSynthesisModule,
)
from app.services.voice.speech_synthesis.interactive.protocol import PROTOCOL_VERSION

router = APIRouter(
    prefix="/api/voice/synthesis/interactive",
    tags=["interactive-speech-synthesis"],
)


def get_interactive_tts_module() -> InteractiveSpeechSynthesisModule:
    return interactive_tts_module


def get_interactive_tts_profile_resolver() -> ConfiguredInteractiveTTSProfileResolver:
    return interactive_tts_profile_resolver


@router.get("/profiles", response_model=InteractiveTTSProfileCatalogSchema)
async def list_interactive_tts_profiles(
    user_id: str = Depends(get_current_user_id),
) -> InteractiveTTSProfileCatalogSchema:
    resolver = get_interactive_tts_profile_resolver()
    profiles = resolver.list_safe_profiles(user_id)
    from app.services.usage.runtime import get_usage_runtime
    from app.services.core.observability import ApplicationError

    runtime = get_usage_runtime()
    if runtime.hosted:
        try:
            providers = {
                p.binding.provider
                for p in runtime.service.offered_profiles("interactive_speech")
                if p.binding.account_ref == runtime.settings.USAGE_PROVIDER_ACCOUNT_REF
            }
            profiles = [
                p
                for p in profiles
                if resolver.resolve(user_id, p.id).provider_id in providers
            ]
        except ApplicationError:
            profiles = []
    visible_profile_ids = {profile.id for profile in profiles}
    default_profile_id = resolver.default_profile_id
    if default_profile_id not in visible_profile_ids:
        default_profile_id = None
    return InteractiveTTSProfileCatalogSchema(
        protocol_version=PROTOCOL_VERSION,
        default_profile_id=default_profile_id,
        profiles=[
            InteractiveTTSProfileSchema(**profile.as_protocol_dict())
            for profile in profiles
        ],
        audio=InteractiveTTSAudioSchema(**CANONICAL_PCM_FORMAT.as_protocol_dict()),
    )


class _StarletteInteractiveTTSConnection:
    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket

    async def receive_text(self) -> str:
        message = await self._websocket.receive()
        message_type = message.get("type")
        if message_type == "websocket.disconnect":
            raise WebSocketDisconnect(code=int(message.get("code") or 1000))
        text = message.get("text")
        if not isinstance(text, str):
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="Interactive TTS accepts JSON text control frames only",
            )
        return text

    async def send_json(self, payload: dict[str, object]) -> None:
        await self._websocket.send_json(payload)

    async def send_bytes(self, payload: bytes) -> None:
        await self._websocket.send_bytes(payload)

    async def close(self, code: int = 1000, reason: str = "") -> None:
        if self._websocket.application_state == WebSocketState.DISCONNECTED:
            return
        with suppress(RuntimeError):
            await self._websocket.close(code=code, reason=reason)


@router.websocket("/ws")
async def interactive_tts_websocket(websocket: WebSocket) -> None:
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return

    await websocket.accept()
    connection = _StarletteInteractiveTTSConnection(websocket)
    await get_interactive_tts_module().run(connection, user_id=user_id)
