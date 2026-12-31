"""DashScope Fun-ASR realtime caption adapter."""

import asyncio
import json
import uuid
from contextlib import suppress
from collections.abc import Awaitable, Callable
from typing import Any

from app.services.asr import AsrRoute
from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    ProviderVoiceError,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata

from ..models import (
    CaptionEndOfUtterance,
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    FunAsrCaptionSettings,
)
from ._connection import FixedEndpointConnect
from ._events import CaptionEventStream
from .fun_asr_words import project_final_words

TASK_STARTED_TIMEOUT_SECONDS = 10.0


class FunAsrTaskFailed(ProviderProtocolError):
    """The provider explicitly terminated this task, not necessarily for free."""


def build_run_task_message(task_id: str, settings: FunAsrCaptionSettings) -> str:
    return json.dumps(
        {
            "header": {
                "action": "run-task",
                "task_id": task_id,
                "streaming": "duplex",
            },
            "payload": {
                "task_group": "audio",
                "task": "asr",
                "function": "recognition",
                "model": settings.model,
                "parameters": {
                    "format": settings.audio_format,
                    "sample_rate": settings.sample_rate_hz,
                },
                "input": {},
            },
        }
    )


def build_finish_task_message(task_id: str) -> str:
    return json.dumps(
        {
            "header": {
                "action": "finish-task",
                "task_id": task_id,
                "streaming": "duplex",
            },
            "payload": {"input": {}},
        }
    )


class FunAsrRealtimeCaptionAdapter:
    provider_id = "fun_asr"

    def __init__(
        self, *, connect=None, include_word_timing=False, consent_bound=False
    ) -> None:
        self._connect = connect or FixedEndpointConnect
        self._include_word_timing = include_word_timing
        self._consent_bound = consent_bound

    @staticmethod
    def settings_for(
        route: AsrRoute, proxy: str | bool | None
    ) -> FunAsrCaptionSettings:
        return FunAsrCaptionSettings(
            api_key=route.api_key,
            model=route.model,
            audio_format="pcm",
            sample_rate_hz=16_000,
            proxy=proxy,
            upstream_url=route.endpoint,
        )

    async def open(
        self,
        settings: FunAsrCaptionSettings,
        metadata: ProviderSessionMetadata,
        *,
        before_run_task: Callable[[], None] | None = None,
    ) -> "FunAsrRealtimeCaptionSession":
        if not isinstance(settings, FunAsrCaptionSettings) or not settings.upstream_url:
            raise ProviderProtocolError("Fun-ASR caption settings were invalid")
        try:
            upstream = await self._connect(
                settings.upstream_url,
                additional_headers={"Authorization": f"Bearer {settings.api_key}"},
                max_size=1_048_576,
                proxy=settings.proxy,
            )
        except Exception:
            raise ProviderUnavailableError(
                "Fun-ASR realtime caption connection failed"
            ) from None
        task_id = uuid.uuid4().hex
        session = FunAsrRealtimeCaptionSession(
            upstream=upstream,
            settings=settings,
            task_id=task_id,
            include_word_timing=self._include_word_timing,
            before_buffered_audio_send=metadata.before_buffered_audio_send,
        )
        try:
            if metadata.before_buffered_audio_send is not None:
                await metadata.before_buffered_audio_send()
            # A failed send may still have reached DashScope. Signal the boundary
            # before handing run-task to the socket, never on task-started.
            if before_run_task is not None:
                before_run_task()
            await session.start()
            if self._consent_bound:
                # Expose the session only when the caller can recheck consent
                # and send PCM without waiting for a later task-started event.
                await session.wait_until_started()
        except BaseException:
            await session.close()
            raise
        return session


class FunAsrRealtimeCaptionSession:
    def __init__(
        self,
        *,
        upstream: Any,
        settings: FunAsrCaptionSettings,
        task_id: str,
        include_word_timing: bool = False,
        before_buffered_audio_send: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self._before_buffered_audio_send = before_buffered_audio_send
        self._include_word_timing = include_word_timing
        self._upstream = upstream
        self._settings = settings
        self._task_id = task_id
        self._task_start_result: asyncio.Future[ProviderVoiceError | None] = (
            asyncio.get_running_loop().create_future()
        )
        self._events = CaptionEventStream()
        self._reader_task: asyncio.Task[None] | None = None
        self._finished = False
        self._closed = False
        self.termination_confirmed = False

    async def start(self) -> None:
        self._reader_task = asyncio.create_task(
            self._read_upstream(),
            name="fun-asr-caption-reader",
        )
        await self._upstream.send(build_run_task_message(self._task_id, self._settings))

    async def send_audio(self, pcm16_16khz_mono: bytes) -> None:
        if self._finished:
            return
        if not self._has_started():
            await self.wait_until_started()
            if self._before_buffered_audio_send is not None:
                await self._before_buffered_audio_send()
        await self._upstream.send(pcm16_16khz_mono)

    async def finish_input(self) -> None:
        if self._finished:
            return
        self._finished = True
        if not self._has_started():
            await self.wait_until_started()
            if self._before_buffered_audio_send is not None:
                await self._before_buffered_audio_send()
        await self._upstream.send(build_finish_task_message(self._task_id))

    def events(self):
        return self._events.events()

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        reader = self._reader_task
        self._reader_task = None
        if reader is not None:
            reader.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await reader
        with suppress(Exception):
            await self._upstream.close()
        await self._events.end()

    def _has_started(self) -> bool:
        return (
            self._task_start_result.done() and self._task_start_result.result() is None
        )

    async def wait_until_started(self) -> None:
        try:
            async with asyncio.timeout(TASK_STARTED_TIMEOUT_SECONDS):
                error = await asyncio.shield(self._task_start_result)
        except TimeoutError as exc:
            raise ProviderTimeoutError("Fun-ASR task did not start in time") from exc
        if error is not None:
            raise error

    async def _fail(self, error: ProviderVoiceError) -> None:
        if not self._task_start_result.done():
            # A provider can reject run-task before task-started ever arrives.
            self._task_start_result.set_result(error)
        await self._events.fail(error)

    async def _read_upstream(self) -> None:
        try:
            async for raw in self._upstream:
                if isinstance(raw, bytes):
                    continue
                try:
                    payload = json.loads(str(raw))
                except json.JSONDecodeError as exc:
                    raise ProviderProtocolError(
                        "Fun-ASR returned a non-JSON event"
                    ) from exc
                if not isinstance(payload, dict):
                    raise ProviderProtocolError(
                        "Fun-ASR returned an invalid event object"
                    )
                header = payload.get("header")
                header = header if isinstance(header, dict) else {}
                event_type = header.get("event")
                task_id = header.get("task_id")
                if task_id is not None and task_id != self._task_id:
                    raise ProviderProtocolError("Fun-ASR task identity mismatch")
                if event_type == "task-started":
                    if not self._task_start_result.done():
                        self._task_start_result.set_result(None)
                    continue
                if event_type == "result-generated":
                    sentence = _extract_sentence(payload)
                    if sentence is None or sentence.get("heartbeat") is True:
                        continue
                    text = sentence.get("text")
                    if not isinstance(text, str) or not text:
                        continue
                    if sentence.get("sentence_end") is True:
                        words = (
                            project_final_words(sentence)
                            if self._include_word_timing
                            else ()
                        )
                        await self._events.emit(CaptionTranscriptFinal(text, words))
                        await self._events.emit(CaptionEndOfUtterance())
                    else:
                        await self._events.emit(CaptionTranscriptSnapshot(text))
                    continue
                if event_type in {"task-finished", "task-failed"}:
                    if task_id is None:
                        raise ProviderProtocolError(
                            "Fun-ASR terminal omitted task identity"
                        )
                    self.termination_confirmed = True
                    if event_type == "task-failed":
                        raise FunAsrTaskFailed("Fun-ASR realtime task failed")
                    await self._events.emit(CaptionProviderTerminal())
                    await self._events.end()
                    return
            raise ProviderProtocolError(
                "Fun-ASR event stream ended without task-finished"
            )
        except asyncio.CancelledError:
            raise
        except ProviderProtocolError as exc:
            await self._fail(exc)
        except Exception:
            await self._fail(
                ProviderUnavailableError("Fun-ASR realtime caption stream failed")
            )


def _extract_sentence(payload: dict[str, object]) -> dict[str, object] | None:
    event_payload = payload.get("payload")
    if not isinstance(event_payload, dict):
        return None
    output = event_payload.get("output")
    if not isinstance(output, dict):
        return None
    sentence = output.get("sentence")
    return sentence if isinstance(sentence, dict) else None
