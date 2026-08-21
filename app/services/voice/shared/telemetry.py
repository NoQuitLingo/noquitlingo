"""Secret-safe monotonic telemetry hooks for realtime voice lifecycles."""

import logging
import time
from dataclasses import dataclass, field
from typing import Protocol

logger = logging.getLogger(__name__)


class VoiceTelemetrySink(Protocol):
    def record(self, event: str, attributes: dict[str, object]) -> None: ...


class LoggingVoiceTelemetrySink:
    def record(self, event: str, attributes: dict[str, object]) -> None:
        logger.info("Voice telemetry: event=%s attributes=%s", event, attributes)


class NullVoiceTelemetrySink:
    def record(self, event: str, attributes: dict[str, object]) -> None:
        _ = event, attributes


@dataclass
class VoiceTimeline:
    sink: VoiceTelemetrySink
    session_id: str
    trace_id: str
    provider_id: str
    profile_id: str
    utterance_id: str
    dimensions: dict[str, object] = field(default_factory=dict)
    _started_at: float = field(default_factory=time.monotonic)

    def mark(self, event: str, **attributes: object) -> None:
        self.sink.record(
            event,
            {
                "session_id": self.session_id,
                "trace_id": self.trace_id,
                "provider_id": self.provider_id,
                "profile_id": self.profile_id,
                "utterance_id": self.utterance_id,
                **self.dimensions,
                "elapsed_ms": round((time.monotonic() - self._started_at) * 1000, 2),
                **attributes,
            },
        )
