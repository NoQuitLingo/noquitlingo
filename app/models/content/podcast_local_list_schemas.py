from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.models.content.podcast_schemas import PodcastPlaylistResponse


class PodcastLocalListCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(
        min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    kind: Literal["favorite", "playlist"]
    action: Literal["set", "create", "rename", "delete", "add", "remove", "move"]
    playlist_id: str | None = Field(
        default=None, min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9_-]+$"
    )
    episode_id: int | None = Field(default=None, ge=1)
    favorite: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=512)
    direction: Literal["up", "down"] | None = None

    @model_validator(mode="after")
    def validate_command(self):
        if self.kind == "favorite":
            if (
                self.action != "set"
                or self.episode_id is None
                or self.favorite is None
                or self.playlist_id is not None
                or self.name is not None
                or self.direction is not None
            ):
                raise ValueError("Invalid favorite command")
        else:
            if (
                not self.playlist_id
                or self.action == "set"
                or self.favorite is not None
            ):
                raise ValueError("Invalid playlist command")
            if (self.action in ("create", "rename")) != (self.name is not None):
                raise ValueError("Invalid playlist name")
            if self.name is not None:
                self.name = self.name.strip()
                if not self.name:
                    raise ValueError("Invalid playlist name")
            if (self.action in ("add", "remove", "move")) != (
                self.episode_id is not None
            ):
                raise ValueError("Invalid playlist episode")
            if (self.action == "move") != (self.direction is not None):
                raise ValueError("Invalid playlist move")
        return self


class PodcastLocalListReceipt(BaseModel):
    operation_id: str
    playlist: PodcastPlaylistResponse | None = None
    episode_id: int | None = None
    favorite: bool | None = None
    deleted: bool = False
