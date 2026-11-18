"""SQL-only exact-input evidence for explicitly requested generated-text reuse.

Callers own live membership, verified managed receipts, engine-profile policy,
job/selection fencing and the transaction. Neither a client hash nor an imported
subtitle can populate this registry. Reading evidence never selects it for a user,
returns another user's job, or hydrates timed text. Full-recording documents retain
absolute times when subsequently bound to multiple M4B chapters.
"""

from dataclasses import asdict, dataclass
import re

from sqlalchemy import select

from app.models.content.audiobook_transcript_orm import (
    AudiobookGeneratedTranscript as Evidence,
    AudiobookTranscriptDocument as Document,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptPublicationError,
    _document_reference,
    _insert,
)

_SHA256 = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class GeneratedTranscriptIdentity:
    audio_sha256: str
    audio_size: int
    language: str
    generation_profile: str
    # Current engines receive the whole recording, even for clipped M4B chapters.
    # Future clipped-input support needs explicit coverage/version semantics.
    coverage_kind: str = "whole_recording"

    def __post_init__(self):
        if (
            not isinstance(self.audio_sha256, str)
            or _SHA256.fullmatch(self.audio_sha256) is None
            or type(self.audio_size) is not int
            or not 0 < self.audio_size <= 2**63 - 1
            or not isinstance(self.language, str)
            or not 1 <= len(self.language) <= 35
            or self.language != self.language.strip()
            or not isinstance(self.generation_profile, str)
            or _SHA256.fullmatch(self.generation_profile) is None
            or self.coverage_kind != "whole_recording"
        ):
            raise TranscriptPublicationError()


async def record_generated_transcript(
    db,
    *,
    identity: GeneratedTranscriptIdentity,
    document: TranscriptDocumentReference,
) -> None:
    """Append evidence in the same fenced transaction as successful publication.

    Exact replay leaves the first timestamp unchanged. Regeneration adds evidence,
    never rewrites a document or the choices of other accounts. A failed/stale job
    must roll back this evidence along with its contextual publication.
    """
    if await _document_reference(db, document.id) != document:
        raise TranscriptPublicationError()
    await db.execute(
        _insert(db, Evidence)
        .values(**asdict(identity), document_id=document.id)
        .on_conflict_do_nothing(
            index_elements=[column.name for column in Evidence.__table__.primary_key]
        )
    )


async def reusable_generated_transcript(
    db, *, identity: GeneratedTranscriptIdentity
) -> TranscriptDocumentReference | None:
    """Choose compatible evidence for a new explicit request, not a reader default.

    Only exact verified recording, coverage, requested-language policy and profile
    match. This may share bytes between editions, but never their chapter bindings.
    Imported defaults and unproven historical/RSS publications are not candidates.
    """
    row = (
        await db.execute(
            select(
                Document.id,
                Document.size_bytes,
                Document.segment_count,
                Document.format_version,
            )
            .select_from(Evidence)
            .outerjoin(Document, Document.id == Evidence.document_id)
            .where(
                *(
                    getattr(Evidence, key) == value
                    for key, value in asdict(identity).items()
                )
            )
            .order_by(Evidence.created_at.desc(), Evidence.document_id.desc())
            .limit(1)
        )
    ).one_or_none()
    return TranscriptDocumentReference(*row) if row is not None else None
