from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import sqlalchemy as sa


def _load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "a6d9e3f1b742_lexical_mastery_clean_cut.py"
    )
    spec = spec_from_file_location("lexical_mastery_clean_cut", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_tables(connection: sa.Connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "word_proficiency",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("word", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
    )
    sa.Table(
        "user_mastered_lexical_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("item_type", sa.Text, nullable=False),
        sa.Column("canonical_text", sa.Text, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "item_type", "canonical_text"),
    )
    metadata.create_all(connection)


def test_backfill_preserves_legacy_mastered_highlight_exclusions():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    earlier = datetime(2026, 5, 8, 2, 16, tzinfo=timezone.utc)
    later = datetime(2026, 6, 25, 7, 55, tzinfo=timezone.utc)

    with engine.begin() as connection:
        _create_tables(connection)
        connection.execute(
            sa.text(
                """
                INSERT INTO word_proficiency
                    (id, user_id, word, status, first_seen_at, last_seen_at)
                VALUES
                    (1, '1', ' The ', 'mastered', :earlier, :earlier),
                    (2, '1', 'THE', 'mastered', :later, :later),
                    (3, '1', 'Take\u00a0Care', 'mastered', :earlier, :later),
                    (4, '1', 'Learner’s Choice', 'mastered', :earlier, :later),
                    (5, '1', 'banana', 'learning', :earlier, :later),
                    (6, '2', 'Other', 'mastered', :earlier, :later)
                """
            ),
            {"earlier": earlier, "later": later},
        )

        migration._backfill_legacy_mastery(connection)

        rows = connection.execute(
            sa.text(
                """
                SELECT user_id, item_type, canonical_text
                FROM user_mastered_lexical_items
                ORDER BY user_id, item_type, canonical_text
                """
            )
        ).all()

    assert rows == [
        ("1", "phrase", "learner's choice"),
        ("1", "phrase", "take care"),
        ("1", "word", "the"),
        ("2", "word", "other"),
    ]
