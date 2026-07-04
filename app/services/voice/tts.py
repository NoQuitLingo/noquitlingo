"""
TTS Service - Text-to-Speech using Deepgram API (Primary) with Edge TTS fallback.
"""

import httpx
import edge_tts
import logging

from app.config import settings

logger = logging.getLogger(__name__)


class TTSProviderUnavailable(RuntimeError):
    pass


class TTSService:
    def __init__(self):
        # Deepgram voice options (Aura models)
        self.default_deepgram_voice = "aura-asteria-en"  # Female, natural
        # Edge TTS voice (fallback)
        self.default_edge_voice = "en-US-AndrewMultilingualNeural"

    async def generate_audio(self, text: str, voice: str = None) -> bytes:
        """
        Generate MP3 audio from text.

        Uses the configured provider. Auto mode keeps the historical behavior:
        Deepgram first when configured, then Edge TTS fallback.
        """
        provider = self._normalize_provider(settings.DEFAULT_TTS_PROVIDER)

        if provider == "disabled":
            raise TTSProviderUnavailable(
                "TTS provider is disabled. Configure a voice provider to enable speech synthesis."
            )

        if provider == "edge":
            return await self._generate_edge(text, voice)

        if provider == "deepgram":
            if not settings.DEEPGRAM_API_KEY:
                raise RuntimeError(
                    "Deepgram TTS provider selected but DEEPGRAM_API_KEY is not configured"
                )
            try:
                return await self._generate_deepgram(text, voice)
            except Exception as e:
                self._log_deepgram_failure(
                    e,
                    provider=provider,
                    voice=voice,
                    text_length=len(text),
                    fallback=False,
                )
                raise

        # Auto mode: try Deepgram first when available, then fall back to Edge TTS.
        if settings.DEEPGRAM_API_KEY:
            try:
                return await self._generate_deepgram(text, voice)
            except Exception as e:
                self._log_deepgram_failure(
                    e,
                    provider=provider,
                    voice=voice,
                    text_length=len(text),
                    fallback=True,
                )

        # Fallback to Edge TTS
        return await self._generate_edge(text, voice)

    def _normalize_provider(self, provider: str) -> str:
        normalized = (provider or "auto").strip().lower()
        if normalized == "edge_tts":
            normalized = "edge"
        if normalized not in {"auto", "edge", "deepgram", "disabled"}:
            raise ValueError(
                f"Unsupported DEFAULT_TTS_PROVIDER={provider!r}; expected auto, edge, deepgram, or disabled"
            )
        return normalized

    def _log_deepgram_failure(
        self,
        error: Exception,
        *,
        provider: str,
        voice: str | None,
        text_length: int,
        fallback: bool,
    ) -> None:
        action = "falling back to Edge TTS" if fallback else "not falling back"
        error_message = str(error) or "<empty>"
        logger.warning(
            "Deepgram TTS failed, %s provider=%s voice=%s text_length=%s "
            "error_type=%s error=%s",
            action,
            provider,
            voice or self.default_deepgram_voice,
            text_length,
            type(error).__name__,
            error_message,
            exc_info=True,
        )

    async def _generate_deepgram(self, text: str, voice: str = None) -> bytes:
        """Generate audio using Deepgram TTS API."""
        voice_model = voice or self.default_deepgram_voice

        url = f"https://api.deepgram.com/v1/speak?model={voice_model}&encoding=mp3"
        headers = {
            "Authorization": f"Token {settings.DEEPGRAM_API_KEY}",
            "Content-Type": "application/json",
        }
        payload = {"text": text}

        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(url, headers=headers, json=payload)

            if response.status_code != 200:
                body = response.text.strip() or "<empty>"
                raise RuntimeError(
                    f"Deepgram TTS failed status={response.status_code} body={body}"
                )

            return response.content

    async def _generate_edge(self, text: str, voice: str = None) -> bytes:
        """Generate audio using Edge TTS (fallback)."""
        voice = voice or self.default_edge_voice
        communicate = edge_tts.Communicate(text, voice)

        audio_data = b""
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio_data += chunk["data"]

        return audio_data

    async def get_available_voices(self):
        """List available voices."""
        return {
            "deepgram": [
                "aura-asteria-en",  # US Female
                "aura-luna-en",  # US Female
                "aura-stella-en",  # US Female
                "aura-athena-en",  # UK Female
                "aura-hera-en",  # US Female
                "aura-orion-en",  # US Male
                "aura-arcas-en",  # US Male
                "aura-perseus-en",  # US Male
                "aura-helios-en",  # UK Male
            ],
            "edge_tts": await edge_tts.list_voices(),
        }


tts_service = TTSService()
