"""One wire projection for live progress reads, writes and pending resolution."""

import hashlib
import json

from app.core.datetime_utils import ensure_utc_datetime
from app.models.content.content_schemas import ContentAnchor, ContentProgressResponse
from app.services.learning.progress_activity import progress_activity_at


def project_content_progress(
    *,
    requested_source_type: str,
    requested_source_id: str,
    progress,
    document_revision: str | None = None,
) -> ContentProgressResponse:
    version = None
    if requested_source_type in {"comic", "pdf"} and document_revision:

        def instant(name):
            value = ensure_utc_datetime(getattr(progress, name, None))
            return value.isoformat() if value else None

        version = hashlib.sha256(
            json.dumps(
                [
                    requested_source_type,
                    requested_source_id,
                    document_revision,
                    None
                    if progress is None
                    else [
                        getattr(progress, "id", None),
                        progress.anchor_kind,
                        progress.anchor_index,
                        instant("updated_at"),
                        instant("last_activity_at"),
                        bool(getattr(progress, "is_completed", False)),
                        instant("completed_at"),
                    ],
                ],
                separators=(",", ":"),
            ).encode()
        ).hexdigest()
    if progress is None:
        return ContentProgressResponse(
            source_type=requested_source_type,
            source_id=requested_source_id,
            document_revision=document_revision,
            progress_version=version,
        )
    return ContentProgressResponse(
        source_type=progress.source_type,
        source_id=progress.source_id,
        document_revision=document_revision,
        progress_version=version,
        anchor=ContentAnchor(kind=progress.anchor_kind, index=progress.anchor_index),
        updated_at=progress_activity_at(progress),
        is_completed=bool(getattr(progress, "is_completed", False)),
        completed_at=getattr(progress, "completed_at", None),
    )
