"""Bind PDF annotations and OCR derivatives to document revisions.

Revision ID: c7e2a9d4f601
Revises: e9a4c7d2b6f1
Create Date: 2026-08-27 02:05:00.000000
"""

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


def upgrade() -> None:
    with op.batch_alter_table("content_annotations") as batch_op:
        batch_op.add_column(sa.Column("document_revision", sa.Text(), nullable=True))
        batch_op.create_index(
            _ANNOTATION_REVISION_INDEX,
            ["user_id", "source_id", "document_revision"],
            unique=False,
        )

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


def downgrade() -> None:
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
