"""Add user token version for account session revocation.

Revision ID: d8f4a2c7e9b1
Revises: c2a7e4f9b6d1
Create Date: 2026-08-24 08:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d8f4a2c7e9b1"
down_revision: Union[str, Sequence[str], None] = "c2a7e4f9b6d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "token_version",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
    )


def downgrade() -> None:
    op.drop_column("users", "token_version")
