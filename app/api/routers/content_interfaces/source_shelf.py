from fastapi import APIRouter, Depends, HTTPException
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
)
from app.services.content.podcast import podcast_transcription_service
from app.services.content.subscription import source_subscription_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()

READING_INDEX_IN_PROGRESS_STATUSES = {"discovered", "queued", "indexing"}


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
    except podcast_transcription_service.TranscriptionCapacityExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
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
            detail = item.detail_json if isinstance(item.detail_json, dict) else {}
            source_format = str(detail.get("source_format") or "").lower()
            is_plain_text_item = source_format == "plain_text"
            is_local_item = source_subscription_service.is_local_epub_source_item(item)
            index_status = detail.get("index_status")
            if is_plain_text_item:
                pass
            elif is_local_item:
                if index_status in READING_INDEX_IN_PROGRESS_STATUSES:
                    raise ValueError("Book is still being indexed")
                if index_status == "failed":
                    raise ValueError("Book couldn't be indexed")
                if not isinstance(detail.get("local_book_id"), str):
                    raise ValueError("Local book source cannot be verified")
                if (
                    index_status == "too_many_units"
                    and req.mode == LearningMode.SENTENCE_STUDY
                ):
                    raise ValueError("Book is too large for Sentence Study indexing")
            elif not is_local_item:
                has_download = await source_subscription_service.has_user_completed_native_download(
                    db, user_id=user_id, item_db_id=item.id
                )
                if not has_download:
                    raise ValueError("Item is not downloaded yet")
            else:
                if isinstance(detail.get("local_book_id"), str):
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
                else:
                    raise ValueError("Local book source cannot be verified")

        return source_subscription_service.build_open_payload(item, req.mode)
    except podcast_transcription_service.TranscriptionCapacityExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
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

        _ = await source_subscription_service.get_source_item_for_native_download_or_raise(
            db, item_db_id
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
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="metadata_only_resource",
            domain="content",
            entity_type="native_download",
            entity_id=str(item.download_id),
            operation="record",
            payload={
                "download_id": item.download_id,
                "source_id": item.source_id,
                "item_db_id": item.item_db_id,
                "item_id": item.item_id,
                "title": item.title,
                "mode": item.mode.value if item.mode else None,
                "storage_backend": item.storage_backend,
                "status": item.status,
                "progress_bytes": item.progress_bytes,
                "total_bytes": item.total_bytes,
                "body_upload_policy": "never_by_default",
            },
        )
        if item.status == "completed" and item.local_path:
            await record_desktop_local_mutation_if_enabled(
                db,
                user_id=user_id,
                mutation_class="local_only_artifact",
                domain="content",
                entity_type="native_download_file",
                entity_id=str(item.download_id),
                operation="cache_complete",
                payload={
                    "download_id": item.download_id,
                    "source_id": item.source_id,
                    "item_id": item.item_id,
                    "mode": item.mode.value if item.mode else None,
                    "storage_backend": item.storage_backend,
                    "status": item.status,
                    "bytes": item.progress_bytes,
                    "has_local_path": True,
                    "body_upload_policy": "never_by_default",
                },
            )
        return DownloadCreateResponse(download=item)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
