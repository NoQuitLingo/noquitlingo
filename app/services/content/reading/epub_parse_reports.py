"""Persist diagnostic history without hydrating it during library reads."""

from sqlalchemy import select

from app.core.datetime_utils import utc_now
from app.db.content_parse_reports_v1 import report_identity, warning_count
from app.db.upsert import insert_for_session
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_parse_report_orm import ContentParseReport
from app.models.content.content_publication_orm import (
    ContentPublicationResource,
    ContentPublication,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
)


async def retain_parse_report(db, item, report, *, operation_key, revision=None):
    """Caller owns the transaction; an identical replay retains the same row."""
    identity = report_identity(item.id, operation_key, revision, report)
    await db.execute(
        insert_for_session(db, ContentParseReport)
        .values(
            id=identity,
            source_item_id=item.id,
            operation_key=operation_key,
            document_revision=revision,
            report_json=report,
            created_at=utc_now(),
        )
        .on_conflict_do_nothing(index_elements=[ContentParseReport.id])
    )
    return identity


async def attach_parse_report(
    db,
    item,
    detail,
    report,
    *,
    candidate=False,
    operation_key=None,
    revision=None,
    managed=False,
):
    """Keep only small controls in hot metadata, never a second report body."""
    prefix = "" if candidate else "epub_"
    detail.pop(prefix + "parse_report", None)
    detail.pop(prefix + "parse_report_id", None)
    detail.pop(prefix + "parse_warning_count", None)
    if not isinstance(report, dict):
        return
    detail[prefix + "parse_warning_count"] = warning_count(report)
    if not managed:
        detail[prefix + "parse_report_id"] = await retain_parse_report(
            db,
            item,
            report,
            operation_key=operation_key
            or ("candidate:" if candidate else "index:")
            + str(
                detail.get("fingerprint")
                or detail.get("index_fingerprint")
                or item.checksum
                or "unknown"
            ),
            revision=revision,
        )


async def resolve_parse_report(db, *, user_id, item_id, revision=None, report_id=None):
    """Admin/local diagnostics call this after capability admission.

    Historical report IDs are explicitly item-bound. Current managed reports use
    the ordinary live membership/revision owner, not a provider/object shortcut.
    """
    if report_id is not None:
        report = await db.scalar(
            select(ContentParseReport.report_json).where(
                ContentParseReport.source_item_id == item_id,
                ContentParseReport.id == report_id,
            )
        )
        if report is None:
            raise ContentPublicationError("content.not_found")
        return report
    row = (
        await db.execute(
            select(
                SourceItem.active_epub_artifact_key,
                SourceItem.detail_json["epub_parse_report_id"]
                .as_string()
                .label("report_id"),
            )
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                SourceItem.id == item_id,
                SourceItem.status == "active",
                ContentSource.status == "active",
                ContentSource.source_id == "builtin:reading:local",
            )
        )
    ).first()
    if row is None:
        raise ContentPublicationError("content.not_found")
    if revision is None or revision != row.active_epub_artifact_key:
        raise ContentPublicationError("content.revision_changed")
    resource_exists = await db.scalar(
        select(ContentPublicationResource.publication_id)
        .join(
            ContentPublication,
            ContentPublication.id == ContentPublicationResource.publication_id,
        )
        .where(
            ContentPublication.source_item_id == item_id,
            ContentPublication.state == "active",
            ContentPublicationResource.resource_key == "parse_report",
        )
    )
    if resource_exists is not None:
        return await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item_id,
            resource_key="parse_report",
            expected_revision=revision,
        )
    if row.report_id is None:
        raise ContentPublicationError("content.not_found")
    report = await db.scalar(
        select(ContentParseReport.report_json).where(
            ContentParseReport.id == row.report_id,
            ContentParseReport.source_item_id == item_id,
            ContentParseReport.document_revision == revision,
        )
    )
    if report is None:
        raise ContentPublicationError("content.not_found")
    return report
