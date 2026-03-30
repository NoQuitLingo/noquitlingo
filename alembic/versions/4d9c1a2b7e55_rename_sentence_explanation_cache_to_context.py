"""rename_sentence_explanation_cache_to_context

Revision ID: 4d9c1a2b7e55
Revises: 3ab4d2e6f901
Create Date: 2026-03-30 13:20:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "4d9c1a2b7e55"
down_revision: Union[str, Sequence[str], None] = "3ab4d2e6f901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
            IF to_regclass('public.context_explanation_cache') IS NULL
               AND to_regclass('public.sentence_explanation_cache') IS NOT NULL THEN
                ALTER TABLE sentence_explanation_cache RENAME TO context_explanation_cache;
            END IF;
        END
        $$;
        """
    )

    op.execute(
        """
        DO $$
        BEGIN
            IF to_regclass('public.idx_sentence_explain_hash') IS NOT NULL
               AND to_regclass('public.idx_context_explain_hash') IS NULL THEN
                ALTER INDEX idx_sentence_explain_hash RENAME TO idx_context_explain_hash;
            END IF;

            IF to_regclass('public.ix_sentence_explanation_cache_cache_key') IS NOT NULL
               AND to_regclass('public.ix_context_explanation_cache_cache_key') IS NULL THEN
                ALTER INDEX ix_sentence_explanation_cache_cache_key RENAME TO ix_context_explanation_cache_cache_key;
            END IF;

            IF to_regclass('public.idx_sentence_explain_style_model_prompt') IS NOT NULL
               AND to_regclass('public.idx_context_explain_style_model_prompt') IS NULL THEN
                ALTER INDEX idx_sentence_explain_style_model_prompt RENAME TO idx_context_explain_style_model_prompt;
            END IF;
        END
        $$;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
            IF to_regclass('public.idx_context_explain_hash') IS NOT NULL
               AND to_regclass('public.idx_sentence_explain_hash') IS NULL THEN
                ALTER INDEX idx_context_explain_hash RENAME TO idx_sentence_explain_hash;
            END IF;

            IF to_regclass('public.ix_context_explanation_cache_cache_key') IS NOT NULL
               AND to_regclass('public.ix_sentence_explanation_cache_cache_key') IS NULL THEN
                ALTER INDEX ix_context_explanation_cache_cache_key RENAME TO ix_sentence_explanation_cache_cache_key;
            END IF;

            IF to_regclass('public.idx_context_explain_style_model_prompt') IS NOT NULL
               AND to_regclass('public.idx_sentence_explain_style_model_prompt') IS NULL THEN
                ALTER INDEX idx_context_explain_style_model_prompt RENAME TO idx_sentence_explain_style_model_prompt;
            END IF;

            IF to_regclass('public.sentence_explanation_cache') IS NULL
               AND to_regclass('public.context_explanation_cache') IS NOT NULL THEN
                ALTER TABLE context_explanation_cache RENAME TO sentence_explanation_cache;
            END IF;
        END
        $$;
        """
    )
