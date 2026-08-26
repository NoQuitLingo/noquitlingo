"""Safe HTTP discovery models for interactive speech-synthesis profiles."""

from pydantic import BaseModel, ConfigDict


class InteractiveTTSProfileSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    display_name: str
    locale: str | None
    voice_display_name: str


class InteractiveTTSAudioSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    encoding: str
    sample_rate_hz: int
    channels: int


class InteractiveTTSProfileCatalogSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    protocol_version: int
    default_profile_id: str | None
    profiles: list[InteractiveTTSProfileSchema]
    audio: InteractiveTTSAudioSchema
