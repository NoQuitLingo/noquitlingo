"""Bound the provider request context; storage locators never enter public DTOs."""

from pydantic import BaseModel, Field, field_validator


class GenerateImageRequest(BaseModel):
    word: str = Field(min_length=1, max_length=100)
    sentence: str = Field(min_length=1, max_length=32768)
    image_prompt: str = Field(min_length=1, max_length=8192)

    @field_validator("word")
    @classmethod
    def safe_word_segment(cls, value: str) -> str:
        if (
            not value.strip()
            or value in {".", ".."}
            or any(c in "/\\" or ord(c) < 32 or 127 <= ord(c) <= 159 for c in value)
        ):
            raise ValueError("Use a word or phrase")
        return value


class GenerateImageResponse(BaseModel):
    image_url: str
