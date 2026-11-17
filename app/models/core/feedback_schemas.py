"""Small, content-explicit feedback contract; credentials never enter metadata."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class FeedbackContext(BaseModel):
    model_config = ConfigDict(extra="forbid", str_max_length=128)

    platform: Literal["web", "ios", "android", "desktop"] = "web"
    app_version: str = ""
    app_build: str = ""
    os_version: str = ""
    locale: str = ""


class FeedbackCapability(BaseModel):
    enabled: bool
    max_message_chars: int = 5000
    max_screenshots: int = 3
    max_screenshot_bytes: int = 5 * 1024 * 1024
    retention_days: int = 30


class FeedbackReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    received: Literal[True]
