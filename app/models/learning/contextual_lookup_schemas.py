from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from noquitlingo_dictionary.schemas.artifact import is_valid_source_id

from app.models.core.language_schemas import ExplanationLocale
from app.models.learning.teaching_schemas import TeachingRequest

ContextualLookupSceneKind = Literal[
    "reading",
    "sentence_study",
    "podcast",
    "audiobook",
    "review",
    "pdf",
    "comic",
]

ShortText = Annotated[str, Field(min_length=1, max_length=600)]
OptionalIndex = Annotated[int | None, Field(ge=0)]
OptionalSeconds = Annotated[float | None, Field(ge=0)]

MAX_CONTEXTUAL_LOOKUP_TURNS = 10
MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES = (MAX_CONTEXTUAL_LOOKUP_TURNS - 1) * 2


class StrictLookupModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ContextualLookupOrigin(StrictLookupModel):
    source_term: Annotated[str, Field(min_length=1, max_length=200)]
    relation: Annotated[str | None, Field(default=None, max_length=200)]


class ContextualLookupTarget(StrictLookupModel):
    kind: Literal["lexical", "sentence"] = "lexical"
    text: Annotated[str, Field(min_length=2, max_length=1200)]
    key_word: Annotated[str | None, Field(default=None, max_length=200)]
    lookup_origin: ContextualLookupOrigin | None = None
    stage: Annotated[int | None, Field(default=None, ge=1, le=4)]

    @model_validator(mode="after")
    def validate_target(self):
        if self.kind == "lexical" and len(self.text) > 200:
            raise ValueError("lexical target supports at most 200 characters")
        if self.kind == "sentence" and (
            self.key_word is not None or self.lookup_origin is not None
        ):
            raise ValueError("sentence target cannot carry lexical identity")
        return self


class ContextualLookupSource(StrictLookupModel):
    type: Annotated[str, Field(min_length=1, max_length=100)]
    id: Annotated[str | None, Field(default=None, max_length=600)]
    locator_id: Annotated[str | None, Field(default=None, max_length=600)]
    title: Annotated[str | None, Field(default=None, max_length=600)]
    chapter_title: Annotated[str | None, Field(default=None, max_length=600)]
    revision: Annotated[str | None, Field(default=None, max_length=200)]


class ContextualLookupSelection(StrictLookupModel):
    sentence: Annotated[str, Field(min_length=1, max_length=1200)]
    sentence_index: OptionalIndex = None
    segment_index: OptionalIndex = None
    page_index: OptionalIndex = None
    start_seconds: OptionalSeconds = None
    end_seconds: OptionalSeconds = None
    position_seconds: OptionalSeconds = None

    @model_validator(mode="after")
    def validate_time_range(self):
        if (
            self.start_seconds is not None
            and self.end_seconds is not None
            and self.end_seconds < self.start_seconds
        ):
            raise ValueError("end_seconds must not be less than start_seconds")
        return self


class ContextualLookupSnippet(StrictLookupModel):
    text: ShortText
    index: OptionalIndex = None
    start_seconds: OptionalSeconds = None
    end_seconds: OptionalSeconds = None

    @model_validator(mode="after")
    def validate_time_range(self):
        if (
            self.start_seconds is not None
            and self.end_seconds is not None
            and self.end_seconds < self.start_seconds
        ):
            raise ValueError("end_seconds must not be less than start_seconds")
        return self


class ContextualLookupScene(StrictLookupModel):
    kind: ContextualLookupSceneKind
    snippets: Annotated[list[ContextualLookupSnippet], Field(min_length=1)]

    @model_validator(mode="after")
    def validate_scene_bounds(self):
        limits = {
            "reading": 10,
            "sentence_study": 3,
            "podcast": 7,
            "audiobook": 7,
            "review": 3,
            "pdf": 1,
            "comic": 1,
        }
        if len(self.snippets) > limits[self.kind]:
            raise ValueError(
                f"{self.kind} scene supports at most {limits[self.kind]} snippets"
            )
        if sum(len(snippet.text) for snippet in self.snippets) > 4000:
            raise ValueError("scene snippet text exceeds the 4000 character budget")
        return self


class ContextualLookupContext(StrictLookupModel):
    version: Literal[1]
    target: ContextualLookupTarget
    source: ContextualLookupSource | None = None
    selection: ContextualLookupSelection
    scene: ContextualLookupScene


class ContextualLookupHistoryMessage(StrictLookupModel):
    role: Literal["user", "assistant"]
    content: Annotated[str, Field(min_length=1, max_length=8000)]


class ContextualLookupTurnRequest(StrictLookupModel, TeachingRequest):
    context: ContextualLookupContext
    explanation_locale: ExplanationLocale
    dictionary_source_ids: Annotated[
        list[str], Field(default_factory=list, max_length=4)
    ]
    initial_explanation: Annotated[str, Field(default="", max_length=3000)]
    history: Annotated[
        list[ContextualLookupHistoryMessage],
        Field(default_factory=list, max_length=MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES),
    ]
    question: Annotated[str, Field(min_length=1, max_length=1000)]

    @field_validator("dictionary_source_ids")
    @classmethod
    def normalize_dictionary_source_ids(cls, values: list[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for value in values:
            source_id = str(value or "").strip()
            if not source_id or not is_valid_source_id(source_id):
                raise ValueError("dictionary source id is invalid")
            if source_id in seen:
                continue
            seen.add(source_id)
            normalized.append(source_id)
        return normalized

    @model_validator(mode="after")
    def validate_history_and_budgets(self):
        if self.history:
            for index, message in enumerate(self.history):
                expected_role = "user" if index % 2 == 0 else "assistant"
                if message.role != expected_role:
                    raise ValueError(
                        "history must alternate user and assistant, starting with user"
                    )
            if self.history[-1].role != "assistant":
                raise ValueError("history must end with an assistant message")

        history_chars = sum(len(message.content) for message in self.history)
        if history_chars > 8000:
            raise ValueError("history text exceeds the 8000 character budget")

        normalized_questions = [
            " ".join(message.content.lower().split())
            for message in self.history
            if message.role == "user"
        ]
        current_question = " ".join(self.question.lower().split())
        if len(normalized_questions) != len(set(normalized_questions)):
            raise ValueError("history contains a duplicate user question")
        if current_question in normalized_questions:
            raise ValueError("question must not already be present in history")
        if len(normalized_questions) + 1 > MAX_CONTEXTUAL_LOOKUP_TURNS:
            raise ValueError(
                f"follow-up conversation supports at most {MAX_CONTEXTUAL_LOOKUP_TURNS} turns"
            )

        if _count_text_chars(self.model_dump(mode="json")) > 16000:
            raise ValueError("request text exceeds the 16000 character budget")
        return self


def _count_text_chars(value: object) -> int:
    if isinstance(value, str):
        return len(value)
    if isinstance(value, list):
        return sum(_count_text_chars(item) for item in value)
    if isinstance(value, dict):
        return sum(_count_text_chars(item) for item in value.values())
    return 0
