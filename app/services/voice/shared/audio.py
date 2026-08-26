"""Canonical audio values and narrow PCM helpers for voice modules."""

from dataclasses import dataclass


@dataclass(frozen=True)
class AudioFormat:
    encoding: str
    sample_rate_hz: int
    channels: int

    def as_protocol_dict(self) -> dict[str, int | str]:
        return {
            "encoding": self.encoding,
            "sample_rate_hz": self.sample_rate_hz,
            "channels": self.channels,
        }


CANONICAL_PCM_FORMAT = AudioFormat(
    encoding="pcm_s16le",
    sample_rate_hz=24_000,
    channels=1,
)

CONVERSATION_INPUT_PCM_FORMAT = AudioFormat(
    encoding="pcm_s16le",
    sample_rate_hz=16_000,
    channels=1,
)


class InvalidPCM16ChunkError(ValueError):
    """Raised when a PCM16 stream ends in the middle of a sample."""


class PCM16ChunkNormalizer:
    """Preserve provider chunk order while returning sample-aligned PCM16 bytes."""

    def __init__(self) -> None:
        self._carry = b""

    def feed(self, chunk: bytes) -> bytes:
        if not isinstance(chunk, bytes):
            raise TypeError("PCM chunks must be bytes")
        if not chunk:
            return b""

        combined = self._carry + chunk
        aligned_size = len(combined) - (len(combined) % 2)
        self._carry = combined[aligned_size:]
        return combined[:aligned_size]

    def finish(self) -> bytes:
        if self._carry:
            self._carry = b""
            raise InvalidPCM16ChunkError("PCM16 stream ended with a partial sample")
        return b""
