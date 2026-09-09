"""One wire projection for live progress reads, writes and pending resolution."""

from app.models.content.content_schemas import ContentAnchor, ContentProgressResponse
from app.services.learning.progress_activity import progress_activity_at


def project_content_progress(
    *,
    requested_source_type: str,
    requested_source_id: str,
    progress,
    document_revision: str | None = None,
) -> ContentProgressResponse:
    if progress is None:
        return ContentProgressResponse(
            source_type=requested_source_type,
            source_id=requested_source_id,
            document_revision=document_revision,
        )
    return ContentProgressResponse(
        source_type=progress.source_type,
        source_id=progress.source_id,
        document_revision=document_revision,
        anchor=ContentAnchor(kind=progress.anchor_kind, index=progress.anchor_index),
        updated_at=progress_activity_at(progress),
        is_completed=bool(getattr(progress, "is_completed", False)),
        completed_at=getattr(progress, "completed_at", None),
    )
