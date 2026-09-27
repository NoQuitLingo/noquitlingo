from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.content.library_entry_schemas import (
    ImportedLibraryKind,
    LibraryEntryRemovalResponse,
)
from app.services.content.core.library_commands import remove_imported_library_entry
from app.services.content.core.library_entries import LibraryEntryError
from app.services.core.observability import ApplicationError


router = APIRouter(prefix="/api/content/library-entries", tags=["content-library"])


@router.delete("/{kind}/{item_id}", response_model=LibraryEntryRemovalResponse)
async def remove_library_entry(
    kind: ImportedLibraryKind,
    item_id: Annotated[str, Path(min_length=1, max_length=256)],
    response: Response,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> LibraryEntryRemovalResponse:
    """Remove only this account's inclusion; retain learning history and shared bytes."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return await remove_imported_library_entry(
            session_factory,
            user_id=user_id,
            kind=kind,
            item_id=item_id,
        )
    except LibraryEntryError:
        raise ApplicationError(
            code="library.not_found",
            status_code=404,
            safe_message="Library item not found.",
        ) from None
