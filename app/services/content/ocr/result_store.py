from __future__ import annotations

from sqlalchemy import desc, func, select

from app.db.upsert import insert_for_session, on_conflict_do_update_for_session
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
        payload = ContentOcrResult.model_validate(record.result_json)
        if (payload.source_context or {}).get("language_hint") != getattr(
            resolved, "language_hint", None
        ):
            return None
        if (
            record.document_revision != _UNVERSIONED_DOCUMENT_REVISION
            and _result_document_revision(payload) != record.document_revision
        ):
            return None
        return payload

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
        payload = result.model_dump(mode="json")
        stmt = insert_for_session(db, ContentOcrResultRecord).values(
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
        stmt = on_conflict_do_update_for_session(
            stmt,
            db,
            constraint="uq_content_ocr_results_versioned_target",
            index_elements=[
                "user_id",
                "source_id",
                "target_kind",
                "target_id",
                "document_revision",
                "schema_version",
                "engine_signature",
                "normalization_signature",
            ],
            set_={
                "source_type": stmt.excluded.source_type,
                "target_index": stmt.excluded.target_index,
                "status": stmt.excluded.status,
                "result_json": stmt.excluded.result_json,
                "generated_at": stmt.excluded.generated_at,
                "updated_at": func.now(),
            },
        )
        await db.execute(stmt)
        await db.commit()
        return result
