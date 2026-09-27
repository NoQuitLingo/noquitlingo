"""Resolve live Comic byte identity outside the final publication transaction."""

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.content.comic.comic_asset_service import (
    lock_indexed_comic_publication,
    resolve_indexed_comic_filename,
)
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.comic.revision import (
    ComicDocumentRevisionChanged,
    require_comic_revision,
)
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id


async def resolve_comic_progress_revision(
    db: AsyncSession,
    *,
    source_id: str,
    user_id: str,
    requested_revision: str | None,
    require_revision: bool,
    lock_for_write: bool,
) -> str:
    parsed = parse_strict_source_id(source_id)
    if parsed is None or parsed.source_type != "comic" or parsed.unit_index != 0:
        raise HTTPException(status_code=400, detail="Invalid Comic source_id.")
    if require_revision and requested_revision is None:
        raise ApplicationError(
            code="comic.revision_required",
            status_code=422,
            safe_message="A Comic document revision is required.",
        )
    filename = await resolve_indexed_comic_filename(
        db, item_id=parsed.item_id, user_id=user_id
    )
    await db.close()
    if filename is None:
        raise HTTPException(status_code=404, detail="Comic source not found.")
    provider = ComicProvider()
    try:
        manifest = await run_in_threadpool(
            provider.get_manifest,
            filename,
            item_id=parsed.item_id,
            expected_document_revision=requested_revision,
        )
        if manifest is None:
            raise FileNotFoundError()
        require_comic_revision(manifest.fingerprint, requested_revision)
        revision = manifest.fingerprint.document_revision
        if lock_for_write:
            await lock_indexed_comic_publication(
                db,
                item_id=parsed.item_id,
                user_id=user_id,
                filename=filename,
                document_revision=revision,
            )
        return revision
    except ComicDocumentRevisionChanged as exc:
        raise ApplicationError(
            code="comic.revision.changed",
            status_code=409,
            safe_message="Comic document changed; reload the document.",
        ) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Comic source not found.") from exc
