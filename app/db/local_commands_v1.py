"""Frozen additive schema shared by Alembic and Desktop Local-Only."""

import sqlalchemy as sa
from app.db.types import AppDateTime


def receipt_table():
    return sa.Table(
        "local_command_receipts",
        sa.MetaData(),
        sa.Column("user_id", sa.Text(), primary_key=True),
        sa.Column("operation_id", sa.String(200), primary_key=True),
        sa.Column("domain", sa.String(64), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.Column("created_at", AppDateTime(), nullable=False),
    )


def upgrade_local_commands_v1(connection):
    receipt_table().create(connection, checkfirst=True)
