"""Frozen lossless report extraction for Alembic and Local-Only revision 32.

Reports are diagnostic history, never serving identity or learning references.
Only their large JSON moves; item/unit IDs, revisions and timestamps stay intact.
"""

import hashlib
import json

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB


def report_identity(item_id, operation_key, revision, report):
    encoded = json.dumps(
        [item_id, operation_key, revision, report],
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("ascii")
    return hashlib.sha256(encoded).hexdigest()[:32]


def warning_count(report):
    warnings = report.get("warnings")
    return len(warnings) if isinstance(warnings, (list, dict)) else 0


def report_table(metadata):
    # Reflecting only this parent avoids importing application models/settings.
    if "source_items" not in metadata.tables:
        sa.Table(
            "source_items", metadata, sa.Column("id", sa.Integer, primary_key=True)
        )
    return sa.Table(
        "content_parse_reports",
        metadata,
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column(
            "source_item_id",
            sa.Integer,
            sa.ForeignKey("source_items.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("operation_key", sa.Text, nullable=False),
        sa.Column("document_revision", sa.Text, nullable=True),
        sa.Column(
            "report_json", sa.JSON().with_variant(JSONB(), "postgresql"), nullable=False
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Index("idx_content_parse_reports_item", "source_item_id", "created_at"),
    )


def upgrade_content_parse_reports_v1(connection):
    if connection.dialect.name not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported parse report migration dialect")
    if connection.dialect.name == "postgresql":
        connection.exec_driver_sql(
            "LOCK TABLE source_items, source_item_units IN ACCESS EXCLUSIVE MODE"
        )
    metadata = sa.MetaData()
    reports = report_table(metadata)
    reports.create(connection, checkfirst=True)
    items = sa.Table("source_items", sa.MetaData(), autoload_with=connection)
    units = sa.Table("source_item_units", sa.MetaData(), autoload_with=connection)

    def retain(item_id, operation, revision, report, created_at):
        identity = report_identity(item_id, operation, revision, report)
        existing = connection.execute(
            sa.select(reports.c.report_json).where(reports.c.id == identity)
        ).first()
        if existing is None:
            connection.execute(
                reports.insert().values(
                    id=identity,
                    source_item_id=item_id,
                    operation_key=operation,
                    document_revision=revision,
                    report_json=report,
                    created_at=created_at,
                )
            )
        elif existing.report_json != report:
            raise RuntimeError("Conflicting retained parse report")
        return identity

    after = 0
    while True:
        rows = (
            connection.execute(
                sa.select(
                    items.c.id,
                    items.c.detail_json,
                    items.c.active_epub_artifact_key,
                    items.c.updated_at,
                    items.c.created_at,
                )
                .where(items.c.id > after)
                .order_by(items.c.id)
                .limit(32)
            )
            .mappings()
            .all()
        )
        if not rows:
            break
        for row in rows:
            after = row["id"]
            detail = row["detail_json"]
            if not isinstance(detail, dict):
                continue
            detail = dict(detail)
            changed = False
            report = detail.get("epub_parse_report")
            if isinstance(report, dict):
                detail["epub_parse_report_id"] = retain(
                    after,
                    "retained:index",
                    row["active_epub_artifact_key"],
                    report,
                    row["updated_at"] or row["created_at"],
                )
                detail["epub_parse_warning_count"] = warning_count(report)
                detail.pop("epub_parse_report")
                changed = True
            candidate = detail.get("epub_artifact_candidate")
            if isinstance(candidate, dict) and isinstance(
                candidate.get("parse_report"), dict
            ):
                candidate = dict(candidate)
                report = candidate.pop("parse_report")
                candidate["parse_report_id"] = retain(
                    after,
                    "retained:candidate",
                    None,
                    report,
                    row["updated_at"] or row["created_at"],
                )
                candidate["parse_warning_count"] = warning_count(report)
                detail["epub_artifact_candidate"] = candidate
                changed = True
            if changed:
                connection.execute(
                    items.update()
                    .where(items.c.id == after)
                    .values(
                        detail_json=detail,
                        updated_at=row["updated_at"],
                    )
                )

    # Old repeated unit reports may differ from the item report. Preserve every
    # distinct value before removing it, including inactive historical units.
    after = 0
    while True:
        rows = (
            connection.execute(
                sa.select(
                    units.c.id,
                    units.c.source_item_id,
                    units.c.detail_json,
                    units.c.created_at,
                    units.c.updated_at,
                )
                .where(units.c.id > after)
                .order_by(units.c.id)
                .limit(32)
            )
            .mappings()
            .all()
        )
        if not rows:
            break
        for row in rows:
            after = row["id"]
            detail = row["detail_json"]
            if not isinstance(detail, dict) or not isinstance(
                detail.get("epub_parse_report"), dict
            ):
                continue
            detail = dict(detail)
            report = detail.pop("epub_parse_report")
            retain(
                row["source_item_id"],
                "retained:unit",
                detail.get("artifact_key"),
                report,
                row["updated_at"] or row["created_at"],
            )
            connection.execute(
                units.update()
                .where(units.c.id == after)
                .values(
                    detail_json=detail,
                    updated_at=row["updated_at"],
                )
            )


def downgrade_content_parse_reports_v1(connection):
    # Older code cannot represent multiple attempt reports without losing data.
    reports = sa.table("content_parse_reports", sa.column("id"))
    if connection.execute(sa.select(reports.c.id).limit(1)).first() is not None:
        raise RuntimeError("Retained parse reports require coordinated backup recovery")
    connection.exec_driver_sql("DROP TABLE content_parse_reports")
