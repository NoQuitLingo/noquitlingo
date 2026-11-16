"""Private host lifecycle protocol; never exposed through public Gateway routes."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class DeploymentCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    instance_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class DeploymentStatus(BaseModel):
    protocol: int
    instance_id: str
    slot: Literal["app", "blue", "green"]
    release: str
    phase: Literal["starting", "serving", "draining", "stopped"]
    overlap: bool
    http_active: int
    websocket_active: int
    background_jobs: int
    resource_work: int
    producers_active: int
    ingress_retired: bool
    can_stop: bool
