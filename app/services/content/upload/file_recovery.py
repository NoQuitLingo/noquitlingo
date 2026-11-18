"""Startup-only reconciliation of upload-owned component preparation references.

The durable upload generation is the owner, not a filename or an upload claim.
Run before resuming jobs/opening upload admission, after the old App has stopped.
This releases abandoned preparation holds; it never grants access, changes domain
readiness, retries a failed intake, or deletes provider bytes.
"""

from dataclasses import dataclass
import re

from sqlalchemy import and_, exists, func, or_, select

from app.core.db import AsyncSessionFactory
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_upload_orm import (
    ContentUploadAsset as Asset,
    ContentUploadClaim as Claim,
    ContentUploadSession as Session,
)
from app.models.core.managed_storage_orm import ManagedObjectPublication as Publication
from app.services.core.managed_files import ManagedFiles

# These keys are emitted by prepare_content_files for received upload generations.
# Operator imports and future domains have independent owners and must not be swept.
_COMPONENT = re.compile(
    r"(epub|pdf|comic|audiobook)-import:upload:"
    r"([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):[0-9a-f]{64}"
)
_ACTIVE = ("queued", "validating", "publishing", "indexing")
_PAGE_SIZE = 128


@dataclass(frozen=True)
class PreparationRecovery:
    scanned: int = 0
    released: int = 0


async def release_abandoned_upload_preparations(
    files: ManagedFiles, session_factory: AsyncSessionFactory
) -> PreparationRecovery:
    """Keyset-page only upload component holds; preserve current resumable intent.

    Each page has its own short transaction, with object locks acquired in the
    same sorted order as normal preparation teardown. SQL failure propagates so
    the App does not open upload admission with unknown recovery state.
    """
    after = None
    scanned = released = 0
    while True:
        async with session_factory() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            query = select(Publication.operation_key, Publication.object_id).where(
                Publication.state.in_(("pending", "ready")),
                or_(
                    *(
                        Publication.operation_key.startswith(f"{kind}-import:upload:")
                        for kind in ("epub", "pdf", "comic", "audiobook")
                    )
                ),
            )
            if after is not None:
                query = query.where(Publication.operation_key > after)
            rows = (
                await db.execute(
                    query.order_by(Publication.operation_key).limit(_PAGE_SIZE)
                )
            ).all()
            if not rows:
                return PreparationRecovery(scanned=scanned, released=released)
            after = rows[-1].operation_key
            scanned += len(rows)
            candidates = {
                row.operation_key: match.groups()
                for row in rows
                if (match := _COMPONENT.fullmatch(row.operation_key)) is not None
            }
            tokens = {token for _, token in candidates.values()}
            protected = set()
            if tokens:
                generation = func.coalesce(Asset.processing_id, Asset.id)
                session_owned = exists(
                    select(Session.id)
                    .join(Claim, Claim.id == Session.claim_id)
                    .where(
                        Session.id == generation,
                        Session.content_kind == Asset.content_kind,
                        Session.status == "finalizing",
                        Claim.asset_id == Asset.id,
                    )
                    .correlate(Asset)
                )
                owners = (
                    await db.execute(
                        select(generation, Asset.content_kind, Asset.format).where(
                            or_(
                                Asset.processing_id.in_(tokens),
                                and_(
                                    Asset.processing_id.is_(None), Asset.id.in_(tokens)
                                ),
                            ),
                            Asset.status.in_(_ACTIVE),
                            or_(
                                Asset.content_kind == "reading",
                                and_(
                                    Asset.content_kind.in_(("audiobook", "comic")),
                                    session_owned,
                                ),
                            ),
                        )
                    )
                ).all()
                for token, kind, format_name in owners:
                    component_kind = (
                        ("pdf" if format_name == "pdf" else "epub")
                        if kind == "reading"
                        else kind
                    )
                    protected.add((component_kind, token))
            for row in sorted(
                rows, key=lambda value: (value.object_id, value.operation_key)
            ):
                owner = candidates.get(row.operation_key)
                if owner is not None and owner not in protected:
                    await files.abandon_publication(db, row.operation_key)
                    released += 1
            await db.commit()
