"""Product-safe profile values shared by voice APIs and clients."""

from dataclasses import dataclass


@dataclass(frozen=True)
class ProviderSessionMetadata:
    """Credential-free identity passed from a voice module to its adapter."""

    session_id: str
    trace_id: str
    user_id: str
    profile_id: str
    secret_ref: str


@dataclass(frozen=True)
class SafeVoiceProfile:
    id: str
    display_name: str
    locale: str | None
    voice_display_name: str

    def as_protocol_dict(self) -> dict[str, str | None]:
        return {
            "id": self.id,
            "display_name": self.display_name,
            "locale": self.locale,
            "voice_display_name": self.voice_display_name,
        }
