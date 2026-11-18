from datetime import date
from typing import Literal
from pydantic import BaseModel, Field


class PodcastLocalSnapshot(BaseModel):
    seq: int = Field(ge=1)
    client_ts_ms: int = Field(ge=946684800000, le=4102444800000)
    position_seconds: float = Field(ge=0, le=10000000, allow_inf_nan=False)
    playback_rate: float = Field(ge=0.25, le=4, allow_inf_nan=False)
    is_playing: bool
    is_interacting: bool = False
    reason: Literal["heartbeat", "pause", "hidden", "pagehide", "end", "manual"]


class PodcastLocalActivityRequest(BaseModel):
    event_id: str = Field(
        min_length=1, max_length=128, pattern=r"^local:[a-zA-Z0-9_-]+:[0-9]+$"
    )
    episode_id: int = Field(gt=0)
    listening_mode: Literal["normal", "intensive"]
    timezone: str = Field(min_length=1, max_length=100)
    local_date: date
    previous: PodcastLocalSnapshot
    current: PodcastLocalSnapshot


class PodcastLocalActivityResponse(BaseModel):
    status: Literal["ok"] = "ok"
    event_id: str
