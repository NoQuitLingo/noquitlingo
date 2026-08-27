"""Add PDF annotation page-origin and UserUnit metadata.

Revision ID: d8f4a6c2e901
Revises: c7e2a9d4f601
Create Date: 2026-08-28 04:30:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "d8f4a6c2e901"
down_revision: Union[str, Sequence[str], None] = "c7e2a9d4f601"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("content_annotations") as batch_op:
        batch_op.add_column(sa.Column("page_x", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("page_y", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("page_user_unit", sa.Float(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("content_annotations") as batch_op:
        batch_op.drop_column("page_user_unit")
        batch_op.drop_column("page_y")
        batch_op.drop_column("page_x")
