"""Temporary compatibility bridge for the pre-V1 Mobile voice client.

New Web/Desktop clients must use Realtime Conversation Protocol V1 at
``/api/voice/conversation/ws``. This bridge exists only until Mobile records and
plays the canonical binary PCM protocol.
"""

import asyncio
import base64
import logging
from contextlib import suppress
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from app.config import settings
from app.services.core.llm import llm_service

logger = logging.getLogger(__name__)


class LegacyGeminiConversationSession:
    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket
        self._connected = True
        self._write_lock = asyncio.Lock()

    async def run(self) -> None:
        try:
            config = await self._websocket.receive_json()
            voice_name = str(config.get("voiceName") or "Puck")
            system_instruction = str(
                config.get("systemInstruction") or "You are a helpful AI assistant."
            )
            if (
                len(voice_name.encode("utf-8")) > 128
                or len(system_instruction.encode("utf-8")) > 8 * 1024
            ):
                await self._websocket.close(
                    code=1009, reason="Legacy voice config too large"
                )
                return
            if llm_service.voice_client is None:
                await self._websocket.close(
                    code=1011, reason="Conversation provider unavailable"
                )
                return

            async with llm_service.voice_client.aio.live.connect(
                model=settings.GEMINI_VOICE_MODEL_NAME,
                config={
                    "response_modalities": ["AUDIO"],
                    "speech_config": {
                        "voice_config": {
                            "prebuilt_voice_config": {"voice_name": voice_name}
                        }
                    },
                    "input_audio_transcription": {},
                    "output_audio_transcription": {},
                    "system_instruction": {"parts": [{"text": system_instruction}]},
                },
            ) as provider:
                await self._send_json({"type": "server_ready"})
                await self._run_duplex(provider)
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.warning(
                "Legacy Gemini conversation ended: error_type=%s",
                type(exc).__name__,
            )
        finally:
            self._connected = False
            with suppress(Exception):
                await self._websocket.close()

    async def _run_duplex(self, provider: Any) -> None:
        tasks = {
            asyncio.create_task(self._send_loop(provider)),
            asyncio.create_task(self._receive_loop(provider)),
        }
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        for task in done:
            try:
                task.result()
            except WebSocketDisconnect:
                return

    async def _send_loop(self, provider: Any) -> None:
        while self._connected:
            message = await self._websocket.receive_json()
            if message.get("type") != "audio":
                continue
            encoded = message.get("data")
            if not isinstance(encoded, str) or len(encoded) > 8 * 1024 * 1024:
                continue
            try:
                audio = base64.b64decode(encoded, validate=True)
            except ValueError:
                continue
            mime_type = str(message.get("mimeType") or "audio/pcm")
            if mime_type not in {"audio/pcm", "audio/wav", "audio/aac"}:
                continue
            await provider.send_realtime_input(
                audio={"data": audio, "mime_type": mime_type}
            )

    async def _receive_loop(self, provider: Any) -> None:
        while self._connected:
            async for response in provider.receive():
                content = getattr(response, "server_content", None)
                if content is None:
                    continue
                await self._forward_transcription(
                    getattr(content, "input_transcription", None),
                    is_user=True,
                )
                await self._forward_transcription(
                    getattr(content, "output_transcription", None),
                    is_user=False,
                )
                model_turn = getattr(content, "model_turn", None)
                for part in getattr(model_turn, "parts", None) or []:
                    inline_data = getattr(part, "inline_data", None)
                    audio = getattr(inline_data, "data", None)
                    if isinstance(audio, bytes) and audio:
                        await self._send_json(
                            {
                                "type": "audio",
                                "data": base64.b64encode(audio).decode("ascii"),
                            }
                        )
                if bool(getattr(content, "turn_complete", False)):
                    await self._send_json({"type": "turnComplete"})
                if bool(getattr(content, "interrupted", False)):
                    await self._send_json({"type": "interrupted"})

    async def _forward_transcription(
        self, transcription: Any, *, is_user: bool
    ) -> None:
        text = getattr(transcription, "text", None)
        if isinstance(text, str) and text:
            await self._send_json(
                {"type": "transcript", "text": text, "isUser": is_user}
            )

    async def _send_json(self, payload: dict[str, object]) -> None:
        async with self._write_lock:
            await self._websocket.send_json(payload)
