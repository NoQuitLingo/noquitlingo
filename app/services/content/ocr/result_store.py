from __future__ import annotations

from sqlalchemy import desc, select

from app.models.content.content_orm import ContentOcrResultRecord
from app.models.content.content_schemas import ContentOcrResult


_UNVERSIONED_DOCUMENT_REVISION = "unversioned"


def _resolved_document_revision(resolved) -> str:
    return (
        str(getattr(resolved, "document_revision", "") or "").strip()
        or _UNVERSIONED_DOCUMENT_REVISION
    )


def _result_document_revision(result: ContentOcrResult) -> str:
    return str(result.document_revision or "").strip() or _UNVERSIONED_DOCUMENT_REVISION


class ContentOcrResultStore:
    async def get_latest(
        self, db, *, user_id: str, resolved
    ) -> ContentOcrResult | None:
        if not hasattr(db, "execute"):
            return None
        result = await db.execute(
            select(ContentOcrResultRecord)
            .where(
                ContentOcrResultRecord.user_id == user_id,
                ContentOcrResultRecord.source_id == resolved.source_id,
                ContentOcrResultRecord.target_kind == resolved.target.kind,
                ContentOcrResultRecord.target_id == resolved.target.id,
                ContentOcrResultRecord.document_revision
                == _resolved_document_revision(resolved),
            )
            .order_by(
                desc(ContentOcrResultRecord.generated_at),
                desc(ContentOcrResultRecord.id),
            )
        )
        record = result.scalars().first()
        if record is None:
            return None
        return ContentOcrResult.model_validate(record.result_json)

    async def save(
        self,
        db,
        *,
        user_id: str,
        result: ContentOcrResult,
    ) -> ContentOcrResult:
        if not hasattr(db, "execute"):
            return result

        document_revision = _result_document_revision(result)
        existing_result = await db.execute(
            select(ContentOcrResultRecord).where(
                ContentOcrResultRecord.user_id == user_id,
                ContentOcrResultRecord.source_id == result.source_id,
                ContentOcrResultRecord.target_kind == result.target.kind,
                ContentOcrResultRecord.target_id == result.target.id,
                ContentOcrResultRecord.document_revision == document_revision,
                ContentOcrResultRecord.schema_version == result.schema_version,
                ContentOcrResultRecord.engine_signature == result.engine_signature,
                ContentOcrResultRecord.normalization_signature
                == result.normalization_signature,
            )
        )
        record = existing_result.scalar_one_or_none()
        payload = result.model_dump(mode="json")
        if record is None:
            record = ContentOcrResultRecord(
                user_id=user_id,
                source_type=result.source_type,
                source_id=result.source_id,
                target_kind=result.target.kind,
                target_id=result.target.id,
                target_index=result.target.index,
                document_revision=document_revision,
                status=result.status,
                schema_version=result.schema_version,
                engine_signature=result.engine_signature,
                normalization_signature=result.normalization_signature,
                result_json=payload,
                generated_at=result.generated_at,
            )
            db.add(record)
        else:
            record.source_type = result.source_type
            record.target_index = result.target.index
            record.status = result.status
            record.result_json = payload
            record.generated_at = result.generated_at
        await db.commit()
        return result
