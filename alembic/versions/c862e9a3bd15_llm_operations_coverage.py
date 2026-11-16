"""Attest LLM instrumentation without rewriting retained service counters.

Revision ID: c862e9a3bd15
Revises: b641c8f2a903
"""

from alembic import op
from app.db.llm_operations_schema import (
    downgrade_llm_operations,
    upgrade_llm_operations,
)

revision = "c862e9a3bd15"
down_revision = "b641c8f2a903"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_llm_operations(op.get_bind())


def downgrade() -> None:
    downgrade_llm_operations(op.get_bind())
