"""Pure Reading wire projections; no database, user state or cache ownership."""

import hashlib
import json
from typing import Any
from app.language_core.material import LANGUAGE_FIELDS

from app.models.content.reading_cache_schemas import (
    ReadingCoreResponse,
    ReadingStateResponse,
)

# Only provider-owned structure belongs to the reusable content representation.
# In particular, never copy resume_* or a future provider/job/auth decoration.
_CORE_METADATA = frozenset(
    (
        *LANGUAGE_FIELDS,
        "filename",
        "source_item_id",
        "source_format",
        "chapter_index",
        "total_chapters",
        "content_profile",
        "progress_unit",
        "toc",
        "capabilities",
        "has_stable_anchors",
        "anchor_version",
        "artifact_key",
        "document_revision",
        "artifact_schema_version",
        "parser_schema_version",
        "document_schema_version",
        "index_schema_version",
        "unit_model_version",
        "href",
        "document_path",
        "spine_index",
        "physical_article_index",
        "toc_href",
        "start_fragment",
        "end_fragment",
        "split_strategy",
        "physical_sentence_start",
        "physical_sentence_end",
        "physical_sentence_count",
        "logical_sentence_start",
        "logical_sentence_end",
        "document_spans",
        "image_delivery_urls",
    )
)


def reading_core_revision(payload: dict[str, Any]) -> str:
    metadata = payload.get("metadata") or {}
    if payload["source_type"] == "epub":
        # Exact database-active parsed artifact, not a user-state cache version.
        return str(metadata["artifact_key"])
    # Plain-text units have no EPUB artifact. Bind the title and original blocks,
    # independent of include_sentences and all user-owned fields.
    identity = {
        key: payload[key]
        for key in (
            "id",
            "source_type",
            "title",
            "full_text",
            "blocks",
            "sentence_count",
        )
    }
    return hashlib.sha256(
        json.dumps(
            identity, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode()
    ).hexdigest()


def project_reading_core(
    payload: dict[str, Any], requested_source_id: str | None = None
) -> ReadingCoreResponse:
    return ReadingCoreResponse.model_validate(
        {
            "requested_source_id": requested_source_id or payload["id"],
            **{
                key: payload[key]
                for key in (
                    "id",
                    "source_type",
                    "title",
                    "full_text",
                    "blocks",
                    "sentence_count",
                )
            },
            "core_revision": reading_core_revision(payload),
            "metadata": {
                key: value
                for key, value in (payload.get("metadata") or {}).items()
                if key in _CORE_METADATA
            },
            **({"sentences": payload["sentences"]} if "sentences" in payload else {}),
        }
    )


def project_reading_state(
    payload: dict[str, Any], requested_source_id: str | None = None
) -> ReadingStateResponse:
    return ReadingStateResponse.model_validate(
        {
            "requested_source_id": requested_source_id or payload["id"],
            **{
                key: payload[key]
                for key in (
                    "id",
                    "source_type",
                    "study_highlights",
                    "unclear_sentences",
                    "reader_bootstrap",
                )
            },
            "core_revision": reading_core_revision(payload),
            "metadata": payload.get("metadata") or {},
            "lookup_highlight_indices": payload.get("lookup_highlight_indices"),
            **(
                {"collocation_bootstrap": payload["collocation_bootstrap"]}
                if "collocation_bootstrap" in payload
                else {}
            ),
        }
    )
