from typing import Literal

from pydantic import BaseModel


class PodcastAudioPolicy(BaseModel):
    relay_allowed: bool


class PodcastRssPolicy(BaseModel):
    fetch_mode: Literal["server"]


class BetaPolicy(BaseModel):
    opt_in_available: bool


class ClientPolicyResponse(BaseModel):
    podcast_audio: PodcastAudioPolicy
    podcast_rss: PodcastRssPolicy
    beta: BetaPolicy
