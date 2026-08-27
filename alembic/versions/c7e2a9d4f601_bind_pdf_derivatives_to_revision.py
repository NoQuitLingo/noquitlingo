"""Bind PDF annotations and OCR derivatives to document revisions.

Revision ID: c7e2a9d4f601
Revises: e9a4c7d2b6f1
Create Date: 2026-08-27 02:05:00.000000
"""

import json
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "c7e2a9d4f601"
down_revision: Union[str, Sequence[str], None] = "e9a4c7d2b6f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_ANNOTATION_REVISION_INDEX = "idx_content_annotations_user_source_revision"
_OCR_TARGET_CONSTRAINT = "uq_content_ocr_results_versioned_target"
_OCR_LOOKUP_INDEX = "idx_content_ocr_results_lookup"
_UNVERSIONED_REVISION = "unversioned"


def _normalize_revision(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    digest = normalized.removeprefix("sha256:")
    if (
        not normalized.startswith("sha256:")
        or len(digest) != 64
        or any(char not in "0123456789abcdef" for char in digest)
    ):
        return None
    return normalized


def _unique_active_revision(connection, source_id: str) -> str | None:
    revisions = (
        connection.execute(
            sa.text(
                """
            SELECT DISTINCT source_items.checksum
            FROM source_item_units
            JOIN source_items
              ON source_items.id = source_item_units.source_item_id
            WHERE source_item_units.source_id = :source_id
              AND source_item_units.source_type = 'pdf'
              AND source_item_units.status = 'active'
              AND source_items.status = 'active'
            """
            ),
            {"source_id": source_id},
        )
        .scalars()
        .all()
    )
    normalized_values = [_normalize_revision(value) for value in revisions]
    if not normalized_values or any(value is None for value in normalized_values):
        return None
    normalized = {value for value in normalized_values if value is not None}
    return next(iter(normalized)) if len(normalized) == 1 else None


def _backfill_pdf_annotation_revisions() -> None:
    connection = op.get_bind()
    metadata = sa.MetaData()
    annotations = sa.Table("content_annotations", metadata, autoload_with=connection)
    source_ids = (
        connection.execute(
            sa.select(annotations.c.source_id)
            .where(
                annotations.c.source_type == "pdf",
                annotations.c.document_revision.is_(None),
            )
            .distinct()
        )
        .scalars()
        .all()
    )
    for source_id in source_ids:
        revision = _unique_active_revision(connection, source_id)
        if revision is None:
            continue
        connection.execute(
            sa.update(annotations)
            .where(
                annotations.c.source_type == "pdf",
                annotations.c.source_id == source_id,
                annotations.c.document_revision.is_(None),
            )
            .values(document_revision=revision)
        )


def _backfill_pdf_ocr_revisions() -> None:
    connection = op.get_bind()
    metadata = sa.MetaData()
    results = sa.Table("content_ocr_results", metadata, autoload_with=connection)
    rows = connection.execute(
        sa.select(results.c.id, results.c.source_id, results.c.result_json).where(
            results.c.source_type == "pdf"
        )
    ).all()
    for row in rows:
        payload = row.result_json
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except (TypeError, ValueError):
                payload = None
        payload_dict = dict(payload) if isinstance(payload, dict) else None
        revision = _normalize_revision(
            payload_dict.get("document_revision") if payload_dict else None
        ) or _unique_active_revision(connection, row.source_id)
        if revision is None:
            continue
        values: dict[str, object] = {"document_revision": revision}
        if payload_dict is not None:
            payload_dict["document_revision"] = revision
            values["result_json"] = payload_dict
        connection.execute(
            sa.update(results).where(results.c.id == row.id).values(**values)
        )


def upgrade() -> None:
    with op.batch_alter_table("content_annotations") as batch_op:
        batch_op.add_column(sa.Column("document_revision", sa.Text(), nullable=True))
        batch_op.create_index(
            _ANNOTATION_REVISION_INDEX,
            ["user_id", "source_id", "document_revision"],
            unique=False,
        )

    # Existing PDF highlights were created against the then-current indexed
    # file. Preserve only an unambiguous, syntactically valid active checksum.
    # Orphaned and malformed mappings stay NULL and therefore fail closed.
    _backfill_pdf_annotation_revisions()

    with op.batch_alter_table("content_ocr_results") as batch_op:
        batch_op.add_column(
            sa.Column(
                "document_revision",
                sa.Text(),
                nullable=False,
                server_default=_UNVERSIONED_REVISION,
            )
        )
        batch_op.drop_constraint(_OCR_TARGET_CONSTRAINT, type_="unique")
        batch_op.create_unique_constraint(
            _OCR_TARGET_CONSTRAINT,
            [
                "user_id",
                "source_id",
                "target_kind",
                "target_id",
                "document_revision",
                "schema_version",
                "engine_signature",
                "normalization_signature",
            ],
        )
        batch_op.drop_index(_OCR_LOOKUP_INDEX)
        batch_op.create_index(
            _OCR_LOOKUP_INDEX,
            [
                "user_id",
                "source_id",
                "target_kind",
                "target_id",
                "document_revision",
            ],
            unique=False,
        )

    _backfill_pdf_ocr_revisions()


def downgrade() -> None:
    # The predecessor schema cannot represent multiple revisions of the same
    # OCR signature. Keep the newest row deterministically before restoring its
    # narrower unique key instead of letting downgrade fail mid-migration.
    op.execute(
        sa.text(
            """
            DELETE FROM content_ocr_results
            WHERE id IN (
                SELECT id
                FROM (
                    SELECT
                        id,
                        row_number() OVER (
                            PARTITION BY
                                user_id,
                                source_id,
                                target_kind,
                                target_id,
                                schema_version,
                                engine_signature,
                                normalization_signature
                            ORDER BY generated_at DESC, id DESC
                        ) AS revision_rank
                    FROM content_ocr_results
                ) AS ranked_results
                WHERE revision_rank > 1
            )
            """
        )
    )

    with op.batch_alter_table("content_ocr_results") as batch_op:
        batch_op.drop_index(_OCR_LOOKUP_INDEX)
        batch_op.create_index(
            _OCR_LOOKUP_INDEX,
            ["user_id", "source_id", "target_kind", "target_id"],
            unique=False,
        )
        batch_op.drop_constraint(_OCR_TARGET_CONSTRAINT, type_="unique")
        batch_op.create_unique_constraint(
            _OCR_TARGET_CONSTRAINT,
            [
                "user_id",
                "source_id",
                "target_kind",
                "target_id",
                "schema_version",
                "engine_signature",
                "normalization_signature",
            ],
        )
        batch_op.drop_column("document_revision")

    with op.batch_alter_table("content_annotations") as batch_op:
        batch_op.drop_index(_ANNOTATION_REVISION_INDEX)
        batch_op.drop_column("document_revision")
