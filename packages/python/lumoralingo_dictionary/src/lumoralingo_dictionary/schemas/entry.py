from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class DictionaryAudioRef(BaseModel):
    original_path: str | None = Field(
        None, description="Original dictionary audio/resource path when available."
    )
    api_url: str | None = Field(
        None, description="Runtime URL for serving the audio/resource when available."
    )
    media_type: str | None = Field(None, description="Media type if known.")


class DictionaryAssetRef(BaseModel):
    type: Literal["audio", "image", "video", "stylesheet", "script", "font", "other"]
    role: str | None = Field(
        None, description="Display or semantic role, e.g. illustration."
    )
    original_path: str | None = Field(
        None, description="Original dictionary resource path when available."
    )
    api_url: str | None = Field(
        None, description="Runtime URL for serving the resource when available."
    )
    media_type: str | None = Field(None, description="Media type if known.")
    caption: str | None = None
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryPronunciation(BaseModel):
    value: str = Field(..., description="IPA, phonetic text, or source pronunciation.")
    region: str | None = Field(None, description="Pronunciation region, e.g. uk/us.")
    system: str | None = Field(None, description="Pronunciation system, e.g. ipa.")
    audio: DictionaryAudioRef | None = None


class DictionaryForm(BaseModel):
    form: str
    label: str | None = None
    tags: list[str] = Field(default_factory=list)
    audio: DictionaryAudioRef | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryDefinition(BaseModel):
    text: str
    translation: str | None = None
    language: str | None = None
    labels: list[str] = Field(default_factory=list)


class DictionaryExample(BaseModel):
    text: str
    translation: str | None = None
    audio: DictionaryAudioRef | None = None
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryNote(BaseModel):
    text: str
    translation: str | None = None
    examples: list[DictionaryExample] = Field(default_factory=list)


class DictionaryRelatedTerm(BaseModel):
    term: str
    relation: str | None = None
    definition: str | None = None
    translation: str | None = None
    labels: list[str] = Field(default_factory=list)


class DictionaryLink(BaseModel):
    type: Literal[
        "cross_reference", "see_also", "related", "external", "resource", "entry"
    ]
    label: str | None = None
    target: str | None = Field(
        None, description="Normalized target word or entry key when available."
    )
    href: str | None = Field(None, description="Original source link target.")
    relation: str | None = None
    source_text: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryPhrase(BaseModel):
    phrase: str
    type: Literal["phrase", "idiom", "phrasal_verb", "collocation"] = "phrase"
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[str] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionarySense(BaseModel):
    index: int | None = None
    part_of_speech: str | None = None
    grammar: str | None = None
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[str] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    collocations: list[DictionaryPhrase] = Field(default_factory=list)
    related_terms: list[DictionaryRelatedTerm] = Field(default_factory=list)
    note: DictionaryNote | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryEntry(BaseModel):
    source_id: str
    word: str
    headword: str
    pronunciations: list[DictionaryPronunciation] = Field(default_factory=list)
    audio: list[DictionaryAudioRef] = Field(default_factory=list)
    forms: list[DictionaryForm] = Field(default_factory=list)
    senses: list[DictionarySense] = Field(default_factory=list)
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[str] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    assets: list[DictionaryAssetRef] = Field(default_factory=list)
    links: list[DictionaryLink] = Field(default_factory=list)
    phrases: list[DictionaryPhrase] = Field(default_factory=list)
    idioms: list[DictionaryPhrase] = Field(default_factory=list)
    collocations: list[DictionaryPhrase] = Field(default_factory=list)
    related_terms: list[DictionaryRelatedTerm] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)
