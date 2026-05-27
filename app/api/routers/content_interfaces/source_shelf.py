from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    DownloadCreateResponse,
    LearningMode,
    ModeCapabilitiesResponse,
    OpenItemRequest,
    OpenItemResponse,
    PrepareModeRequest,
    PrepareModeResponse,
    ShelfResponse,
)
from app.services.content.subscription import source_subscription_service

router = APIRouter()


@router.get("/api/subscriptions/{subscription_id}/shelf", response_model=ShelfResponse)
async def get_subscription_shelf(
    subscription_id: int,
    include_cover: bool = Query(default=False),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ShelfResponse:
    try:
        items = await source_subscription_service.list_shelf_items(
            db,
            user_id=user_id,
            subscription_id=subscription_id,
            include_cover=include_cover,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ShelfResponse(items=items)


@router.post("/api/subscriptions/{subscription_id}/refresh")
async def refresh_subscription_shelf(
    subscription_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        changed = (
            await source_subscription_service.refresh_source_items_for_subscription(
                db,
                user_id=user_id,
                subscription_id=subscription_id,
            )
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"success": True, "changed": changed}


@router.get(
    "/api/shelf/items/{item_db_id}/modes", response_model=ModeCapabilitiesResponse
)
async def get_item_modes(
    item_db_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ModeCapabilitiesResponse:
    try:
        item = await source_subscription_service.get_source_item_for_user_or_raise(
            db, user_id, item_db_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    return ModeCapabilitiesResponse(
        item_db_id=item.id,
        mode_capabilities=source_subscription_service.parse_mode_capabilities(
            item.capabilities_json
        ),
    )


@router.post(
    "/api/shelf/items/{item_db_id}/prepare-mode", response_model=PrepareModeResponse
)
async def prepare_mode(
    item_db_id: int,
    req: PrepareModeRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> PrepareModeResponse:
    try:
        item = await source_subscription_service.get_source_item_for_user_or_raise(
            db, user_id, item_db_id
        )
        response = await source_subscription_service.prepare_mode_for_item(
            db, user_id, item, req.mode
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return response


@router.post("/api/shelf/items/{item_db_id}/open", response_model=OpenItemResponse)
async def open_item(
    item_db_id: int,
    req: OpenItemRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> OpenItemResponse:
    try:
        item = await source_subscription_service.get_source_item_for_user_or_raise(
            db, user_id, item_db_id
        )
        capabilities = source_subscription_service.parse_mode_capabilities(
            item.capabilities_json
        )
        mode_state = capabilities.get(req.mode)
        if mode_state not in {
            source_subscription_service.ModeCapabilityState.NATIVE,
            source_subscription_service.ModeCapabilityState.DERIVABLE,
        }:
            raise ValueError("Unsupported mode")

        if (
            mode_state == source_subscription_service.ModeCapabilityState.DERIVABLE
            and req.mode == LearningMode.PODCAST_INTENSIVE
        ):
            _ = await source_subscription_service.prepare_mode_for_item(
                db, user_id, item, req.mode
            )

        if item.item_type == "book" and req.mode in {
            LearningMode.READING,
            LearningMode.SENTENCE_STUDY,
        }:
            is_local_item = source_subscription_service.is_local_epub_source_item(item)
            if not is_local_item:
                has_download = await source_subscription_service.has_user_completed_native_download(
                    db, user_id=user_id, item_db_id=item.id
                )
                if not has_download:
                    raise ValueError("Item is not downloaded yet")
            else:
                detail = item.detail_json if isinstance(item.detail_json, dict) else {}
                if isinstance(detail.get("local_book_id"), str) and not isinstance(
                    detail.get("epub_filename"), str
                ):
                    epub_filename = (
                        await source_subscription_service.materialize_local_book_epub(
                            db=db,
                            item=item,
                            user_id=user_id,
                        )
                    )
                    updated_detail = (
                        dict(item.detail_json)
                        if isinstance(item.detail_json, dict)
                        else {}
                    )
                    updated_detail["epub_filename"] = epub_filename
                    item.detail_json = updated_detail

        return source_subscription_service.build_open_payload(item, req.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/shelf/items/{item_db_id}/download")
async def download_native_item(
    item_db_id: int,
    mode: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> DownloadCreateResponse:
    try:
        parsed_mode: LearningMode | None
        mode_value = (mode or "").strip().lower()
        if mode_value in {"", "undefined", "null"}:
            parsed_mode = None
        else:
            parsed_mode = LearningMode(mode_value)

        _ = await source_subscription_service.get_source_item_for_user_or_raise(
            db, user_id, item_db_id
        )

        record = await source_subscription_service.start_native_download(
            db,
            user_id=user_id,
            item_db_id=item_db_id,
            mode=parsed_mode,
        )
        item = await source_subscription_service.get_download_record(
            db,
            user_id=user_id,
            download_id=record.id,
        )
        return DownloadCreateResponse(download=item)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
