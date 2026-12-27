from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator


ENTRY_SCHEMA_VERSION = "entry.v2"


def normalize_language_tag(value: str) -> str:
    """Canonicalize BCP 47 casing without inventing a script or region."""
    if not re.fullmatch(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*", value):
        raise ValueError("language must be a BCP 47 language tag")
    parts = value.split("-")
    return "-".join(
        part.lower()
        if index == 0
        else part.title()
        if len(part) == 4 and part.isalpha()
        else part.upper()
        if len(part) == 2 and part.isalpha()
        else part.lower()
        for index, part in enumerate(parts)
    )


DictionaryLanguage = Annotated[str, AfterValidator(normalize_language_tag)]


class DictionaryContentModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DictionaryTranslation(DictionaryContentModel):
    text: str = Field(min_length=1)
    language: DictionaryLanguage

    @field_validator("text")
    @classmethod
    def _text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("translation text must not be blank")
        return value


def translations_for(text: str | None, *, language: str) -> list[DictionaryTranslation]:
    """Build translations from a source whose target language is explicitly known."""
    if not text or not text.strip():
        return []
    return [DictionaryTranslation(text=text, language=language)]


class DictionaryBody(DictionaryContentModel):
    text: str
    format: Literal["plain", "markdown"] = "plain"
    language: DictionaryLanguage | None = None
    translations: list[DictionaryTranslation] = Field(default_factory=list)


class DictionaryAudioRef(DictionaryContentModel):
    original_path: str | None = Field(
        None, description="Original dictionary audio/resource path when available."
    )
    api_url: str | None = Field(
        None, description="Runtime URL for serving the audio/resource when available."
    )
    media_type: str | None = Field(None, description="Media type if known.")


class DictionaryAssetRef(DictionaryContentModel):
    type: Literal["audio", "image", "video", "stylesheet", "script", "font", "other"]
    role: str | None = Field(None, description="Display or semantic role.")
    original_path: str | None = None
    api_url: str | None = None
    media_type: str | None = None
    caption: str | None = None
    language: DictionaryLanguage | None = None
    caption_translations: list[DictionaryTranslation] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryPronunciation(DictionaryContentModel):
    value: str = Field(..., description="IPA, phonetic text, or source pronunciation.")
    region: str | None = Field(None, description="Pronunciation region, e.g. uk/us.")
    system: str | None = Field(None, description="Pronunciation system, e.g. ipa.")
    audio: DictionaryAudioRef | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryForm(DictionaryContentModel):
    form: str
    label: str | None = None
    tags: list[str] = Field(default_factory=list)
    audio: DictionaryAudioRef | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryDefinition(DictionaryContentModel):
    text: str
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    language: DictionaryLanguage | None = None
    labels: list[str] = Field(default_factory=list)


class DictionaryExample(DictionaryContentModel):
    text: str
    language: DictionaryLanguage | None = None
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    audio: DictionaryAudioRef | None = None
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryNote(DictionaryContentModel):
    text: str
    language: DictionaryLanguage | None = None
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)


class DictionaryRelatedTerm(DictionaryContentModel):
    term: str
    relation: str | None = None
    relation_level: Literal["entry", "sense", "concept"] | None = None
    definition: str | None = None
    language: DictionaryLanguage | None = None
    term_translations: list[DictionaryTranslation] = Field(default_factory=list)
    definition_translations: list[DictionaryTranslation] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryLink(DictionaryContentModel):
    type: Literal[
        "cross_reference", "see_also", "related", "external", "resource", "entry"
    ]
    label: str | None = None
    language: DictionaryLanguage | None = None
    label_translations: list[DictionaryTranslation] = Field(default_factory=list)
    target: str | None = Field(None, description="Target word or entry key.")
    href: str | None = Field(None, description="Original source link target.")
    relation: str | None = None
    source_text: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryPhrase(DictionaryContentModel):
    phrase: str
    type: Literal["phrase", "idiom", "phrasal_verb", "collocation"] = "phrase"
    language: DictionaryLanguage | None = None
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionarySense(DictionaryContentModel):
    index: int | None = None
    part_of_speech: str | None = None
    language: DictionaryLanguage | None = None
    grammar: str | None = None
    grammar_translations: list[DictionaryTranslation] = Field(default_factory=list)
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    collocations: list[DictionaryPhrase] = Field(default_factory=list)
    related_terms: list[DictionaryRelatedTerm] = Field(default_factory=list)
    note: DictionaryNote | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DictionaryEntry(DictionaryContentModel):
    source_id: str
    word: str
    headword: str
    language: DictionaryLanguage = "en"
    pronunciations: list[DictionaryPronunciation] = Field(default_factory=list)
    audio: list[DictionaryAudioRef] = Field(default_factory=list)
    forms: list[DictionaryForm] = Field(default_factory=list)
    senses: list[DictionarySense] = Field(default_factory=list)
    definitions: list[DictionaryDefinition] = Field(default_factory=list)
    translations: list[DictionaryTranslation] = Field(default_factory=list)
    examples: list[DictionaryExample] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    assets: list[DictionaryAssetRef] = Field(default_factory=list)
    links: list[DictionaryLink] = Field(default_factory=list)
    phrases: list[DictionaryPhrase] = Field(default_factory=list)
    idioms: list[DictionaryPhrase] = Field(default_factory=list)
    collocations: list[DictionaryPhrase] = Field(default_factory=list)
    related_terms: list[DictionaryRelatedTerm] = Field(default_factory=list)
    etymology: DictionaryBody | None = None
    encyclopedia: DictionaryBody | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
