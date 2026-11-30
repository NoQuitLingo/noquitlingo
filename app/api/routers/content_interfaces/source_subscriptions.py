from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.ai_consent import ai_consent_scope
from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    LibraryCollectionAIApplyRequest,
    LibraryCollectionAIApplyResponse,
    LibraryCollectionAIPendingApplyRequest,
    LibraryCollectionAIPendingPreviewRequest,
    LibraryCollectionAIPendingPreviewResponse,
    LibraryCollectionAIPreviewRequest,
    LibraryCollectionAIPreviewResponse,
    LocalSourceLibraryResponse,
)
from app.services.content.subscription import (
    library_collection_intent_service,
    source_summary_service,
)


def _private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(dependencies=[Depends(_private_response)])


def _raise_collection_intent_http_error(exc: Exception) -> None:
    if isinstance(
        exc,
        library_collection_intent_service.LibraryCollectionSourceNotFoundError,
    ):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(
        exc,
        library_collection_intent_service.LibraryCollectionAIUnavailableError,
    ):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if isinstance(
        exc,
        library_collection_intent_service.LibraryCollectionAIContextTooLargeError,
    ):
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    if isinstance(
        exc,
        library_collection_intent_service.LibraryCollectionAIResponseError,
    ):
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if isinstance(
        exc,
        (
            library_collection_intent_service.LibraryCollectionPreviewConflictError,
            library_collection_intent_service.EmptyLibraryCollectionSourceError,
        ),
    ):
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if isinstance(
        exc,
        (
            library_collection_intent_service.UnsupportedLibraryCollectionSourceError,
            library_collection_intent_service.InvalidLibraryCollectionInstructionError,
            library_collection_intent_service.InvalidLibraryCollectionPreviewError,
        ),
    ):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    raise exc


@router.get("/api/content/source-summary", response_model=ContentSourceSummaryResponse)
async def get_content_source_summary(
    collection: str | None = Query(default=None),
    preview_limit: int = Query(default=3, ge=0, le=5000),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentSourceSummaryResponse:
    try:
        return await source_summary_service.get_content_source_summary(
            db,
            user_id=user_id,
            preview_limit=preview_limit,
            collection=collection,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post(
    "/api/content/library-collections/ai/preview",
    response_model=LibraryCollectionAIPreviewResponse,
    dependencies=[ai_consent_scope("library")],
)
async def preview_ai_library_collections(
    payload: LibraryCollectionAIPreviewRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> LibraryCollectionAIPreviewResponse:
    try:
        return await library_collection_intent_service.preview_library_collections(
            session_factory,
            user_id=user_id,
            source_id=payload.source_id,
            instruction=payload.instruction,
            previous_preview=payload.previous_preview,
        )
    except library_collection_intent_service.LibraryCollectionIntentError as exc:
        _raise_collection_intent_http_error(exc)
        raise AssertionError("unreachable")


@router.post(
    "/api/content/library-collections/ai/apply",
    response_model=LibraryCollectionAIApplyResponse,
)
async def apply_ai_library_collections(
    payload: LibraryCollectionAIApplyRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LibraryCollectionAIApplyResponse:
    try:
        return await library_collection_intent_service.apply_library_collection_preview(
            db,
            user_id=user_id,
            source_id=payload.source_id,
            instruction=payload.instruction,
            inventory_fingerprint=payload.inventory_fingerprint,
            collections=payload.collections,
        )
    except library_collection_intent_service.LibraryCollectionIntentError as exc:
        _raise_collection_intent_http_error(exc)
        raise AssertionError("unreachable")


@router.post(
    "/api/content/library-collections/ai/pending/preview",
    response_model=LibraryCollectionAIPendingPreviewResponse,
    dependencies=[ai_consent_scope("library")],
)
async def preview_pending_ai_library_collections(
    payload: LibraryCollectionAIPendingPreviewRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> LibraryCollectionAIPendingPreviewResponse:
    try:
        return (
            await library_collection_intent_service.preview_pending_library_collections(
                session_factory,
                user_id=user_id,
                source_id=payload.source_id,
            )
        )
    except library_collection_intent_service.LibraryCollectionIntentError as exc:
        _raise_collection_intent_http_error(exc)
        raise AssertionError("unreachable")


@router.post(
    "/api/content/library-collections/ai/pending/apply",
    response_model=LibraryCollectionAIApplyResponse,
)
async def apply_pending_ai_library_collections(
    payload: LibraryCollectionAIPendingApplyRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LibraryCollectionAIApplyResponse:
    try:
        return await library_collection_intent_service.apply_pending_library_collection_preview(
            db,
            user_id=user_id,
            source_id=payload.source_id,
            inventory_fingerprint=payload.inventory_fingerprint,
            collection_fingerprint=payload.collection_fingerprint,
            pending_item_ids=payload.pending_item_ids,
            existing_assignments=payload.existing_assignments,
            proposed_collections=payload.proposed_collections,
        )
    except library_collection_intent_service.LibraryCollectionIntentError as exc:
        _raise_collection_intent_http_error(exc)
        raise AssertionError("unreachable")


@router.get(
    "/api/content/local-source-library", response_model=LocalSourceLibraryResponse
)
async def get_local_source_library(
    source_id: str | None = Query(default=None),
    item_id: str | None = Query(default=None, max_length=500),
    collection_key: str | None = Query(default=None),
    search_query: str | None = Query(default=None, max_length=200),
    items_limit: int | None = Query(default=None, ge=0, le=500),
    items_offset: int = Query(default=0, ge=0),
    include_collections: bool = Query(default=True),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LocalSourceLibraryResponse:
    return await source_summary_service.get_local_source_library(
        db,
        user_id=user_id,
        source_id=source_id,
        item_id=item_id,
        collection_key=collection_key,
        search_query=search_query,
        items_limit=items_limit,
        items_offset=items_offset,
        include_collections=include_collections,
    )
