"""Opt-in GPT-Live audio path measurements. Never retain media or wire payloads."""

import logging
import math
import sys
import time
from array import array
from collections import Counter
from dataclasses import dataclass

from websockets.exceptions import ConnectionClosed

from app.services.core.observability import log_event


def _age_ms(now: float, then: float | None) -> int | None:
    return None if then is None else round((now - then) * 1000)


def _local_ping_timeout(error: BaseException | None) -> bool | None:
    # Starlette and Uvicorn can wrap the transport error twice as a generic
    # disconnect. Only classify a locally initiated close, never a peer echo.
    for _ in range(4):
        if error is None:
            break
        if isinstance(error, ConnectionClosed):
            if error.sent is None or error.rcvd_then_sent is True:
                return None
            return (
                error.sent.code == 1011
                and error.sent.reason == "keepalive ping timeout"
            )
        error = error.__cause__ or error.__context__
    return None


@dataclass
class _Pcm:
    bytes_per_ms: int
    last_at: float | None = None
    packets: int = 0
    size: int = 0
    largest: int = 0
    nonzero: int = 0
    peak: int = 0
    energy: int = 0
    max_gap_ms: int = 0

    def add(self, pcm: bytes | bytearray):
        now = time.monotonic()
        self.max_gap_ms = max(self.max_gap_ms, _age_ms(now, self.last_at) or 0)
        self.last_at = now
        self.packets += 1
        self.size += len(pcm)
        self.largest = max(self.largest, len(pcm))
        samples = array("h", pcm)
        if sys.byteorder != "little":
            samples.byteswap()
        peak = max(-min(samples), max(samples))
        if peak:
            self.nonzero += 1
            self.peak = max(self.peak, peak)
            self.energy += math.sumprod(samples, samples)

    def take(self, now: float) -> dict:
        # Keep the last packet clock across windows, even when a whole window is empty.
        fields = {
            "packets": self.packets,
            "bytes": self.size,
            "ms": round(self.size / self.bytes_per_ms),
            "max_packet_ms": round(self.largest / self.bytes_per_ms),
            "nonzero_packets": self.nonzero,
            "peak": self.peak,
            "rms": round(math.sqrt(self.energy / (self.size // 2)), 1)
            if self.size
            else 0,
            "max_gap_ms": self.max_gap_ms,
            "age_ms": _age_ms(now, self.last_at),
        }
        self.packets = self.size = self.largest = self.max_gap_ms = 0
        self.nonzero = self.peak = self.energy = 0
        return fields


class LiveDiagnostics:
    def __init__(self, model: str):
        self.model = model
        self.started = self.since = time.monotonic()
        self.mic = _Pcm(32)  # 16 kHz mono PCM16; all other stages run at 24 kHz.
        self.upstream_mic = _Pcm(48)
        self.provider_audio = _Pcm(48)
        self.client_audio = _Pcm(48)
        self.attached = self.pumping = False
        self.control_at: float | None = None
        self.control: str | None = None
        self.client_write_at: float | None = None
        self.last_append_at: float | None = None
        self.last_event_at: float | None = None
        self.last_camera_write: float | None = None
        self.controls: Counter[str] = Counter()
        self.events: Counter[str] = Counter()
        self._reset_window()

    def _reset_window(self):
        self.controls.clear()
        self.events.clear()
        self.max_control_ms = self.max_write_ms = 0
        self.max_append_ms = self.max_late_ms = 0
        self.peak_queue_ms = self.dropped_ms = self.quiet_dropped_ms = 0
        self.silence_catchup_ms = 0
        self.fill_bytes = self.appends = 0
        self.mic_wire_bytes = self.output_wire_bytes = 0

    def event(self, name: str, **fields):
        log_event(
            logging.getLogger(__name__),
            f"assistant.live.{name}",
            fields={
                "model": self.model,
                "elapsed_ms": _age_ms(time.monotonic(), self.started),
                **fields,
            },
        )

    def failure(self, stage: str, exc: Exception):
        # SDK exceptions and WebSocket close reasons may contain the original payload.
        close = getattr(exc, "rcvd", None)
        code = close.code if close else getattr(exc, "code", None)
        details = {}
        if stage == "client_write":
            details["client_write_ms"] = _age_ms(time.monotonic(), self.client_write_at)
            details["local_ping_timeout"] = _local_ping_timeout(exc)
        self.event(
            "failure",
            stage=stage,
            error_type=type(exc).__name__,
            code=code if isinstance(code, int) else None,
            **details,
        )

    def camera_written(self, jpeg_bytes: int):
        self.last_camera_write = time.monotonic()
        self.event("camera_written", jpeg_bytes=jpeg_bytes)

    def response_started(self, camera_writes: int):
        # This is write timing, not proof that the model used an image.
        self.event(
            "response_started",
            camera_writes=camera_writes,
            camera_age_ms=_age_ms(time.monotonic(), self.last_camera_write),
        )

    def begin_control(self, kind: str):
        self.controls[kind] += 1
        self.control = kind
        self.control_at = time.monotonic()

    def end_control(self):
        elapsed = _age_ms(time.monotonic(), self.control_at)
        self.max_control_ms = max(self.max_control_ms, elapsed or 0)
        self.control = self.control_at = None

    def appended(
        self, pcm: bytes | bytearray, frame_bytes: int, late: float, send_time: float
    ):
        self.last_append_at = time.monotonic()
        self.appends += 1
        self.fill_bytes += frame_bytes - len(pcm)
        if pcm:
            self.upstream_mic.add(pcm)
        self.max_late_ms = max(self.max_late_ms, round(late * 1000))
        self.max_append_ms = max(self.max_append_ms, round(send_time * 1000))

    def provider_event(self, kind: str):
        self.last_event_at = time.monotonic()
        # Only count known protocol categories, never arbitrary upstream strings.
        if kind not in (
            "session.output_audio.delta",
            "session.input_transcript.delta",
            "session.output_transcript.delta",
            "session.usage.updated",
            "session.updated",
            "session.closed",
            "response.event",
            "error",
        ):
            kind = "other"
        self.events[kind] += 1

    def wrote(self, value):
        elapsed = _age_ms(time.monotonic(), self.client_write_at)
        self.max_write_ms = max(self.max_write_ms, elapsed or 0)
        if isinstance(value, bytes):
            self.client_audio.add(value)
        elif value.type == "transcript.delta":
            self.events[f"sent.{value.role}_caption"] += 1

    def report(self, **state):
        now = time.monotonic()
        self.event(
            "activity",
            window_ms=_age_ms(now, self.since),
            mic=self.mic.take(now),
            mic_wire_bytes=self.mic_wire_bytes,
            output_wire_bytes=self.output_wire_bytes,
            upstream_mic=self.upstream_mic.take(now),
            appends=self.appends,
            fill_ms=round(self.fill_bytes / 48),
            append_age_ms=_age_ms(now, self.last_append_at),
            max_append_ms=self.max_append_ms,
            max_pacer_late_ms=self.max_late_ms,
            peak_queue_ms=self.peak_queue_ms,
            silence_catchup_ms=self.silence_catchup_ms,
            dropped_ms=self.dropped_ms,
            quiet_dropped_ms=self.quiet_dropped_ms,
            provider_audio=self.provider_audio.take(now),
            provider_event_age_ms=_age_ms(now, self.last_event_at),
            client_audio=self.client_audio.take(now),
            client_write_pending_ms=_age_ms(now, self.client_write_at),
            max_client_write_ms=self.max_write_ms,
            attached=self.attached,
            pumping=self.pumping,
            controls=dict(self.controls),
            pending_control=self.control,
            pending_control_ms=_age_ms(now, self.control_at),
            max_control_ms=self.max_control_ms,
            events=dict(self.events),
            **state,
        )
        self.since = now
        self._reset_window()
