from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from lumoralingo_dictionary.schemas.entry import (
    ENTRY_SCHEMA_VERSION,
    DictionaryEntry,
    DictionaryLanguage,
)


SOURCE_ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{1,79}$")

DictionarySourceKind = Literal["free", "local", "custom", "internal"]
DictionarySourceStatus = Literal["ready", "missing", "error"]
DictionaryRuntimeState = Literal[
    "ready",
    "unconfigured",
    "invalid",
    "unavailable",
]


def is_valid_source_id(source_id: str) -> bool:
    return bool(SOURCE_ID_PATTERN.fullmatch(source_id or ""))


def validate_source_id(source_id: str) -> str:
    if not is_valid_source_id(source_id):
        raise ValueError(
            "source_id must be 2-80 chars and match ^[a-z][a-z0-9_]{1,79}$"
        )
    return source_id


class DictionaryLicense(BaseModel):
    name: str | None = None
    url: str | None = None
    redistributable: bool = False


class DictionarySourceLanguages(BaseModel):
    # Unqualified legacy packages were built for English headwords. Neither
    # the definition language nor an available translation changes that index.
    headword_language: DictionaryLanguage = "en"
    entry_languages: list[DictionaryLanguage] = Field(default_factory=lambda: ["en"])
    pronunciation_languages: list[DictionaryLanguage] = Field(
        default_factory=lambda: ["en"]
    )


class DictionaryArtifactManifest(DictionarySourceLanguages):
    source_id: str
    display_name: str
    kind: DictionarySourceKind
    format: str
    artifact_version: int = 1
    artifact_file: str = "dictionary.db"
    source_hash: str | None = None
    compiler_version: str | None = None
    parser_version: str | None = None
    entry_count: int | None = None
    capabilities: list[str] = Field(default_factory=lambda: ["entry"])
    license: DictionaryLicense | None = None
    translation_languages: list[DictionaryLanguage] = Field(default_factory=list)
    is_synthetic: bool = False
    metadata: dict[str, Any] = Field(
        default_factory=lambda: {"entry_schema_version": ENTRY_SCHEMA_VERSION}
    )

    @field_validator("source_id")
    @classmethod
    def _validate_source_id(cls, value: str) -> str:
        return validate_source_id(value)

    @field_validator("capabilities")
    @classmethod
    def _validate_capabilities(cls, value: list[str]) -> list[str]:
        cleaned = [item.strip() for item in value if item and item.strip()]
        if not cleaned:
            raise ValueError("manifest capabilities must not be empty")
        return list(dict.fromkeys(cleaned))


class DictionarySourceSummary(DictionarySourceLanguages):
    source_id: str
    display_name: str
    kind: DictionarySourceKind
    format: str
    capabilities: list[str]
    status: DictionarySourceStatus
    entry_count: int | None = None
    artifact_version: int = 1
    license: DictionaryLicense | None = None
    translation_languages: list[DictionaryLanguage] = Field(default_factory=list)
    is_synthetic: bool = False


class DictionarySourceDetail(DictionarySourceSummary):
    source_hash: str | None = None
    compiler_version: str | None = None
    parser_version: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    status_detail: str | None = None


class DictionaryRuntimeIssue(BaseModel):
    code: str


class DictionaryRuntimeStatus(BaseModel):
    state: DictionaryRuntimeState = "unconfigured"
    source_count: int = 0
    queryable_source_count: int = 0
    issues: list[DictionaryRuntimeIssue] = Field(default_factory=list)

    @classmethod
    def from_sources(
        cls,
        items: list[DictionarySourceSummary],
    ) -> "DictionaryRuntimeStatus":
        queryable_source_count = sum(
            1
            for item in items
            if item.status == "ready" and "entry" in item.capabilities
        )
        if not items:
            return cls(
                state="unconfigured",
                issues=[
                    DictionaryRuntimeIssue(code="dictionary_artifacts_not_configured")
                ],
            )
        if queryable_source_count == 0 or any(item.status != "ready" for item in items):
            return cls(
                state="invalid",
                source_count=len(items),
                queryable_source_count=queryable_source_count,
                issues=[DictionaryRuntimeIssue(code="dictionary_artifacts_invalid")],
            )
        return cls(
            state="ready",
            source_count=len(items),
            queryable_source_count=queryable_source_count,
        )


class DictionarySourceListResponse(BaseModel):
    items: list[DictionarySourceSummary] = Field(default_factory=list)
    runtime: DictionaryRuntimeStatus = Field(default_factory=DictionaryRuntimeStatus)

    def for_language(self, learning_language: str) -> "DictionarySourceListResponse":
        items = [s for s in self.items if s.headword_language == learning_language]
        if len(items) == len(self.items):
            return self
        if self.runtime.state == "unavailable":
            return self.model_copy(update={"items": items})
        return DictionarySourceListResponse(items=items)

    @model_validator(mode="after")
    def _derive_runtime_when_omitted(self) -> "DictionarySourceListResponse":
        if "runtime" not in self.model_fields_set:
            self.runtime = DictionaryRuntimeStatus.from_sources(self.items)
        return self


class DictionaryLookupResponse(BaseModel):
    source_id: str
    word: str
    found: bool
    entry: DictionaryEntry | None = None
    artifact_version: int | None = None
    source_record_hash: str | None = None
    payload_size_bytes: int | None = None
    coverage: dict[str, Any] | None = None


class DictionaryMultiLookupResponse(BaseModel):
    word: str
    found: bool
    results: list[DictionaryLookupResponse] = Field(default_factory=list)


class DictionaryHtmlLookupResponse(BaseModel):
    source_id: str
    word: str
    found: bool
    html: str | None = None
    artifact_version: int | None = None
    source_record_hash: str | None = None
    html_size_bytes: int | None = None
    coverage: dict[str, Any] | None = None


class DictionaryResourceLookupResponse(BaseModel):
    source_id: str
    path: str
    found: bool
    content: bytes | None = None
    media_type: str | None = None
    content_hash: str | None = None
    content_size_bytes: int | None = None


class CoverageMetric(BaseModel):
    name: str
    source_count: int
    entry_count: int
    threshold: float = 1.0
    passed: bool
    reason: str | None = None


class CoverageReport(BaseModel):
    source_id: str
    word: str
    source_kind: Literal["html", "jsonl", "sqlite", "artifact", "unknown"] = "unknown"
    metrics: list[CoverageMetric] = Field(default_factory=list)
    exclusions: dict[str, str] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @property
    def passed(self) -> bool:
        return all(metric.passed for metric in self.metrics)
