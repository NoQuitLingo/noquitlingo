"""Add the PostgreSQL local-source shelf page index.

Revision ID: 7a8fbc15fcab
Revises: e4b8c2d7f1a9
Create Date: 2026-08-19 22:13:23.267345
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "7a8fbc15fcab"
down_revision: Union[str, Sequence[str], None] = "e4b8c2d7f1a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_INDEX_NAME = "idx_source_items_local_shelf_page"

# Keep this expression aligned with the fixed visibility/rank expressions in
# source_summary_service. The index avoids repeatedly detoasting large EPUB
# diagnostics in detail_json while counting and ordering a local shelf page.
_POSTGRESQL_CREATE_INDEX_SQL = f"""
CREATE INDEX {_INDEX_NAME}
ON source_items (
    source_db_id,
    (
        CASE
            WHEN trim(detail_json ->> 'index_status') = 'failed'
                 AND lower(coalesce((detail_json ->> 'index_error')::varchar, ''))
                     LIKE '%drm%'
                THEN 100
            WHEN trim(detail_json ->> 'index_status') = 'pending_materialization'
                THEN 90
            WHEN trim(detail_json ->> 'index_status') = 'failed'
                THEN 85
            WHEN trim(detail_json ->> 'index_status') = 'too_many_units'
                THEN 80
            WHEN trim(detail_json ->> 'index_status')
                 IN ('discovered', 'queued', 'indexing', 'pending')
                THEN 20
            ELSE 0
        END
    ),
    created_at DESC NULLS LAST,
    id DESC
)
WHERE status = 'active'
  AND item_type = 'book'
  AND trim(detail_json ->> 'local_book_id') IS NOT NULL
  AND trim(detail_json ->> 'local_book_id') <> ''
  AND lower(trim(detail_json ->> 'source_format')) IS NOT NULL
  AND lower(trim(detail_json ->> 'source_format')) <> ''
  AND lower(trim(detail_json ->> 'source_format')) <> 'plain_text'
"""


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(sa.text(_POSTGRESQL_CREATE_INDEX_SQL))


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(sa.text(f"DROP INDEX IF EXISTS {_INDEX_NAME}"))
