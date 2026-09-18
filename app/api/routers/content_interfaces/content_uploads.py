from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request, Response, status
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps.auth import get_current_user_access, get_current_user_id
from app.api.security.auth_deps import UserAccessContext
from app.config import settings
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.content.content_upload_schemas import (
    ContentUploadListResponse,
    ContentUploadRemovalResponse,
    ContentUploadResponse,
)
from app.services.content.upload.module import (
    ContentUploadModule,
    ContentUploadModuleError,
    build_content_upload_module,
)
from app.services.core.observability import ApplicationError


router = APIRouter(prefix="/api/content/uploads", tags=["content-uploads"])
_MULTIPART_OVERHEAD_BYTES = 1024 * 1024
_UPLOAD_REQUEST_BODY = {
    "requestBody": {
        "required": True,
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "required": ["file"],
                    "properties": {
                        "file": {"type": "string", "format": "binary"},
                    },
                    "additionalProperties": False,
                }
            }
        },
    }
}


def get_content_upload_module(
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> ContentUploadModule:
    return build_content_upload_module(session_factory)


def _application_error(exc: ContentUploadModuleError) -> ApplicationError:
    headers = (
        {"Retry-After": str(exc.retry_after)} if exc.retry_after is not None else None
    )
    return ApplicationError(
        code=exc.code,
        status_code=exc.status_code,
        safe_message=exc.safe_message,
        retryable=exc.retryable,
        headers=headers,
    )


def _invalid_upload_request() -> ApplicationError:
    return ApplicationError(
        code="content_upload.invalid_request",
        status_code=422,
        safe_message="Upload exactly one learning-content file in the file field.",
    )


def _preflight_content_length(request: Request) -> None:
    value = request.headers.get("content-length")
    if value is None:
        return
    try:
        declared_bytes = int(value)
    except ValueError as exc:
        raise _invalid_upload_request() from exc
    if declared_bytes < 0:
        raise _invalid_upload_request()
    if declared_bytes > settings.CONTENT_UPLOAD_MAX_BYTES + _MULTIPART_OVERHEAD_BYTES:
        raise ApplicationError(
            code="content_upload.too_large",
            status_code=413,
            safe_message="The content file is too large.",
        )


async def _read_single_upload(request: Request) -> UploadFile:
    content_type = request.headers.get("content-type", "")
    if not content_type.lower().startswith("multipart/form-data"):
        raise _invalid_upload_request()
    try:
        form = await request.form(max_files=1, max_fields=0)
    except StarletteHTTPException as exc:
        raise _invalid_upload_request() from exc
    parts = list(form.multi_items())
    if len(parts) != 1:
        raise _invalid_upload_request()
    field_name, value = parts[0]
    if field_name != "file" or not isinstance(value, UploadFile):
        raise _invalid_upload_request()
    if len(value.filename or "") > 1024 or len(value.content_type or "") > 256:
        await value.close()
        raise _invalid_upload_request()
    return value


@router.post(
    "",
    response_model=ContentUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        status.HTTP_200_OK: {
            "model": ContentUploadResponse,
            "description": "An identical canonical asset was already ready.",
        }
    },
    openapi_extra=_UPLOAD_REQUEST_BODY,
)
async def create_content_upload(
    request: Request,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    module: ContentUploadModule = Depends(get_content_upload_module),
) -> ContentUploadResponse:
    _preflight_content_length(request)
    upload = await _read_single_upload(request)
    try:
        result = await module.accept(user_id=user_id, upload=upload)
    except ContentUploadModuleError as exc:
        raise _application_error(exc) from exc
    finally:
        await upload.close()
    if result.reused and result.status == "ready":
        response.status_code = status.HTTP_200_OK
    return result


@router.get("/{upload_id}", response_model=ContentUploadResponse)
async def get_content_upload(
    upload_id: Annotated[str, Path(min_length=1, max_length=64)],
    access: UserAccessContext = Depends(get_current_user_access),
    module: ContentUploadModule = Depends(get_content_upload_module),
) -> ContentUploadResponse:
    try:
        return await module.get(
            user_id=access.user_id,
            upload_id=upload_id,
            allow_any_claim=access.is_admin_or_local,
        )
    except ContentUploadModuleError as exc:
        raise _application_error(exc) from exc


@router.delete(
    "/assets/{asset_id}",
    response_model=ContentUploadRemovalResponse,
)
async def remove_content_upload_asset(
    asset_id: Annotated[str, Path(min_length=1, max_length=64)],
    access: UserAccessContext = Depends(get_current_user_access),
    module: ContentUploadModule = Depends(get_content_upload_module),
) -> ContentUploadRemovalResponse:
    if not access.is_admin_or_local:
        raise ApplicationError(
            code="content_upload.admin_required",
            status_code=403,
            safe_message="Administrator access is required to remove managed content.",
        )
    try:
        return await module.remove_asset(asset_id=asset_id)
    except ContentUploadModuleError as exc:
        raise _application_error(exc) from exc


@router.get("", response_model=ContentUploadListResponse)
async def list_content_uploads(
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    cursor: Annotated[str | None, Query(max_length=1024)] = None,
    user_id: str = Depends(get_current_user_id),
    module: ContentUploadModule = Depends(get_content_upload_module),
) -> ContentUploadListResponse:
    try:
        return await module.list_for_user(
            user_id=user_id,
            limit=limit,
            cursor=cursor,
        )
    except ContentUploadModuleError as exc:
        raise _application_error(exc) from exc
