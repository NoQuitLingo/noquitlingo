import hashlib

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.content.plain_text_local_service import import_plain_text_content
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()


class PlainTextImportRequest(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    text: str = Field(min_length=1)
    fileName: str | None = Field(default=None, max_length=260)
    mimeType: str | None = Field(default=None, max_length=120)


@router.post("/api/content/plain-text/import")
async def import_plain_text(
    req: PlainTextImportRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    result = await import_plain_text_content(
        db,
        user_id=user_id,
        title=req.title,
        text=req.text,
        file_name=req.fileName,
        mime_type=req.mimeType,
    )
    normalized_text = req.text.strip()
    unit = result.get("unit") or {}
    item = result.get("item") or {}
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="metadata_only_resource",
        domain="content",
        entity_type="plain_text_content",
        entity_id=str(unit.get("source_id") or item.get("id") or ""),
        operation="import",
        payload={
            "item_id": item.get("id"),
            "source_id": unit.get("source_id"),
            "source_type": unit.get("source_type") or "plain_text",
            "title": item.get("title"),
            "filename": item.get("filename") or req.fileName,
            "mime_type": req.mimeType or "text/plain",
            "size_bytes": len(normalized_text.encode("utf-8")),
            "text_hash": hashlib.sha256(normalized_text.encode("utf-8")).hexdigest(),
            "sentence_count": unit.get("sentence_count"),
            "word_count": unit.get("word_count"),
            "body_upload_policy": "never_by_default",
        },
    )
    return result
