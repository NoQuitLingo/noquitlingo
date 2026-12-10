"""Gemini Live adapter for the provider-neutral conversation seam."""

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import suppress
from typing import Any

from google.genai import types

from app.services.voice.shared.errors import (
    ProviderAuthError,
    ProviderProtocolError,
    ProviderRateLimitedError,
    ProviderUnavailableError,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata

from .models import (
    ConversationAudioChunk,
    ConversationProviderEvent,
    ConversationResponseTerminal,
    ConversationTranscriptDelta,
    ConversationUsage,
    GeminiConversationSettings,
    RealtimeConversationProviderSession,
)

logger = logging.getLogger(__name__)

ConnectFactory = Callable[[GeminiConversationSettings], Any]


def build_gemini_live_config(settings: GeminiConversationSettings) -> dict[str, Any]:
    """Build the backend-owned Google Live setup for automatic-VAD sessions."""

    return {
        **(
            {"max_output_tokens": settings.max_output_tokens}
            if settings.max_output_tokens is not None
            else {}
        ),
        "response_modalities": ["AUDIO"],
        "speech_config": {
            "voice_config": {
                "prebuilt_voice_config": {
                    "voice_name": settings.voice_name,
                }
            }
        },
        "input_audio_transcription": {},
        "output_audio_transcription": {},
        "system_instruction": {"parts": [{"text": settings.system_instruction}]},
        "realtime_input_config": {
            "automatic_activity_detection": {"disabled": False},
            "activity_handling": "START_OF_ACTIVITY_INTERRUPTS",
        },
        "context_window_compression": {"sliding_window": {}},
    }


class GeminiConversationAdapter:
    provider_id = "gemini"

    def __init__(
        self,
        *,
        client: Any | None,
        connect_factory: ConnectFactory | None = None,
    ) -> None:
        self._client = client
        self._connect_factory = connect_factory

    async def open(
        self,
        settings: GeminiConversationSettings,
        metadata: ProviderSessionMetadata,
    ) -> RealtimeConversationProviderSession:
        if not isinstance(settings, GeminiConversationSettings):
            raise ProviderProtocolError(
                "Gemini conversation adapter received incompatible settings"
            )
        if self._client is None and self._connect_factory is None:
            raise ProviderAuthError("Gemini conversation credentials are unavailable")

        try:
            manager = self._build_connection(settings)
            provider_session = await manager.__aenter__()
        except Exception as exc:
            raise _map_provider_error(exc) from exc

        logger.info(
            "Gemini conversation provider opened: session_id=%s profile_id=%s",
            metadata.session_id,
            metadata.profile_id,
        )
        return GeminiConversationProviderSession(
            provider_session=provider_session,
            connection_manager=manager,
            session_id=metadata.session_id,
        )

    def _build_connection(self, settings: GeminiConversationSettings) -> Any:
        if self._connect_factory is not None:
            return self._connect_factory(settings)
        return self._client.aio.live.connect(
            model=settings.model,
            config=build_gemini_live_config(settings),
        )


class GeminiConversationProviderSession:
    def __init__(
        self,
        *,
        provider_session: Any,
        connection_manager: Any,
        session_id: str,
    ) -> None:
        self._provider_session = provider_session
        self._connection_manager = connection_manager
        self._session_id = session_id
        self._closed = False
        self._close_lock = asyncio.Lock()

    async def send_audio(self, pcm16_16khz_mono: bytes) -> None:
        if self._closed:
            raise ProviderUnavailableError("Gemini conversation session is closed")
        try:
            await self._provider_session.send_realtime_input(
                audio={
                    "data": pcm16_16khz_mono,
                    "mime_type": "audio/pcm;rate=16000",
                }
            )
        except Exception as exc:
            raise _map_provider_error(exc) from exc

    async def finish_input(self) -> None:
        if self._closed:
            return
        try:
            await self._provider_session.send_realtime_input(audio_stream_end=True)
        except Exception as exc:
            raise _map_provider_error(exc) from exc

    async def interrupt(self, *, played_output_ms: int | None = None) -> None:
        del played_output_ms
        if self._closed:
            return
        # Google permits activity_start only when automatic VAD is disabled. There
        # is no separate cancel command for an automatic-VAD response. The core
        # has already invalidated playback; provider-side barge-in is triggered by
        # the next detected user activity, or the reset watchdog closes the session.

    async def events(self) -> AsyncIterator[ConversationProviderEvent]:
        try:
            while not self._closed:
                saw_message = False
                async for response in self._provider_session.receive():
                    saw_message = True
                    for event in _normalize_server_message(response):
                        yield event
                if not saw_message and not self._closed:
                    raise ProviderUnavailableError(
                        "Gemini conversation event stream ended unexpectedly"
                    )
        except asyncio.CancelledError:
            raise
        except (ProviderAuthError, ProviderProtocolError, ProviderUnavailableError):
            raise
        except Exception as exc:
            if self._closed:
                return
            raise _map_provider_error(exc) from exc

    async def close(self) -> None:
        async with self._close_lock:
            if self._closed:
                return
            self._closed = True
            try:
                await self._connection_manager.__aexit__(None, None, None)
            except Exception as exc:
                logger.debug(
                    "Gemini conversation close failed: session_id=%s error_type=%s",
                    self._session_id,
                    type(exc).__name__,
                )
                with suppress(Exception):
                    await self._provider_session.close()


def _turn_complete(content: Any) -> bool:
    # Match Live receive(): a turn boundary need not end the whole interaction.
    status = getattr(content, "interaction_status", None)
    if status is None or status == types.InteractionStatus.INTERACTION_STATUS_UNSPECIFIED:
        return bool(getattr(content, "turn_complete", False))
    return status == types.InteractionStatus.IDLE


def _normalize_server_message(
    response: Any, *, visual_input: bool = False
) -> list[ConversationProviderEvent]:
    events: list[ConversationProviderEvent] = []
    usage = getattr(response, "usage_metadata", None)
    if usage is not None:
        quantities = {
            f"{kind}_{direction}_tokens": 0
            for kind in ("text", "audio")
            for direction in ("input", "output")
        }
        for field, direction in (
            ("prompt_tokens_details", "input"),
            ("response_tokens_details", "output"),
        ):
            details = getattr(usage, field, None)
            if details is None:
                raise ProviderProtocolError(
                    "Gemini usage modality details are incomplete"
                )
            for detail in details:
                modality = str(getattr(detail, "modality", "")).lower().split(".")[-1]
                count = getattr(detail, "token_count", None)
                if visual_input and direction == "input" and modality in {"image", "video"}:
                    quantities.setdefault(f"{modality}_input_tokens", 0)
                if (
                    f"{modality}_{direction}_tokens" not in quantities
                    or type(count) is not int
                    or count < 0
                ):
                    raise ProviderProtocolError("Unsupported Gemini usage modality")
                quantities[f"{modality}_{direction}_tokens"] += count
        thoughts = getattr(usage, "thoughts_token_count", None) or 0
        if type(thoughts) is not int or thoughts < 0:
            raise ProviderProtocolError("Invalid Gemini reasoning usage")
        quantities["text_output_tokens"] += thoughts
        events.append(ConversationUsage(quantities))
    server_content = getattr(response, "server_content", None)
    if server_content is None:
        return events
    input_transcription = getattr(server_content, "input_transcription", None)
    input_text = getattr(input_transcription, "text", None)
    if isinstance(input_text, str) and input_text:
        events.append(ConversationTranscriptDelta(role="user", text=input_text))

    output_transcription = getattr(server_content, "output_transcription", None)
    output_text = getattr(output_transcription, "text", None)
    has_output_transcription = isinstance(output_text, str) and bool(output_text)
    if has_output_transcription:
        events.append(ConversationTranscriptDelta(role="assistant", text=output_text))

    model_turn = getattr(server_content, "model_turn", None)
    for part in getattr(model_turn, "parts", None) or []:
        inline_data = getattr(part, "inline_data", None)
        audio_data = getattr(inline_data, "data", None)
        if isinstance(audio_data, bytes) and audio_data:
            if visual_input and not str(getattr(inline_data, "mime_type", "")).startswith("audio/pcm"):
                raise ProviderProtocolError("Unexpected Gemini output modality")
            events.append(ConversationAudioChunk(audio_data))

        part_text = getattr(part, "text", None)
        is_thought = bool(getattr(part, "thought", False))
        if (
            not has_output_transcription
            and isinstance(part_text, str)
            and part_text
            and not is_thought
        ):
            events.append(ConversationTranscriptDelta(role="assistant", text=part_text))

    if bool(getattr(server_content, "interrupted", False)):
        events.append(ConversationResponseTerminal(status="interrupted"))
    elif _turn_complete(server_content):
        events.append(ConversationResponseTerminal(status="completed"))
    return events


def _map_provider_error(exc: Exception):
    if isinstance(
        exc,
        (
            ProviderAuthError,
            ProviderProtocolError,
            ProviderRateLimitedError,
            ProviderUnavailableError,
        ),
    ):
        return exc

    status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    try:
        status_code = int(status)
    except (TypeError, ValueError):
        status_code = None
    if status_code in {401, 403}:
        return ProviderAuthError("Gemini conversation authorization failed")
    if status_code == 429:
        return ProviderRateLimitedError("Gemini conversation rate limit reached")
    if status_code is not None and status_code >= 500:
        return ProviderUnavailableError("Gemini conversation provider unavailable")
    return ProviderProtocolError(f"Gemini conversation failure ({type(exc).__name__})")
