"""Validate only per-request bundle decorations with the existing wire model.

Immutable chapter structure never enters this projection. The caller's account
reservation owns the input, normalized result and encoding until response exit.
"""

from collections.abc import Iterable, Mapping
from typing import Any

from app.models.content.content_schemas import ContentBundleResponse
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

RESUME_METADATA_FIELDS = (
    "resume_anchor",
    "resume_progress_current",
    "resume_progress_total",
)
BUNDLE_DECORATION_FIELDS = (
    "highlights",
    "study_highlights",
    "unclear_sentences",
    "reader_bootstrap",
    "collocation_bootstrap",
)


def project_bundle_decorations(
    state: Mapping[str, Any], *, highlights: Iterable[str] = ()
) -> tuple[dict[str, Any], int]:
    """Keep bundle null/unset behavior; do not impose ReadingState's extra schema.

    ContentBundleResponse deliberately permits extensible study/unclear fields.
    Its optional envelope fields let this projection validate just decorations,
    with no fabricated chapter/title and no large content model hydration.
    """
    metadata = state.get("metadata") or {}
    value = ContentBundleResponse.model_validate(
        {
            "metadata": {
                key: metadata[key] for key in RESUME_METADATA_FIELDS if key in metadata
            },
            "highlights": list(highlights),
            **{
                key: state[key]
                for key in BUNDLE_DECORATION_FIELDS
                if key != "highlights" and key in state
            },
        }
    ).model_dump(mode="json", exclude_unset=True)
    # Use JsonWriter's exact UTF-8 escaping and finite-number policy. Additional
    # commas/field delimiters fit in the fixed framing allowance at composition.
    encoded_size = len(canonical_json_bytes(value))
    return value, encoded_size
