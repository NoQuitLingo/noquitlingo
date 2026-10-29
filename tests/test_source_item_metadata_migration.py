"""Retained inventory/children and generated values across the schema conversion."""

import pytest
import sqlalchemy as sa

from app.db.source_item_metadata_v1 import (
    downgrade_source_item_metadata_v1,
    upgrade_source_item_metadata_v1,
)


def exercise_conversion(connection):
    metadata = sa.MetaData()
    sources = sa.Table(
        "content_sources", metadata, sa.Column("id", sa.Integer, primary_key=True)
    )
    items = sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "source_db_id",
            sa.Integer,
            sa.ForeignKey("content_sources.id"),
            nullable=False,
        ),
        sa.Column("item_id", sa.Text, nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("detail_json", sa.JSON, nullable=False),
        sa.UniqueConstraint("source_db_id", "item_id", name="uq_source_items_identity"),
        sa.Index("ix_source_items_title", "title"),
    )
    units = sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "source_item_id",
            sa.Integer,
            sa.ForeignKey("source_items.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    metadata.create_all(connection)
    detail = {
        "source_format": "epub",
        "index_status": "indexed",
        "local_book_id": "retained-book",
        "owner_user_id": "local:owner",
        "library_folder_key": "Retained shelf",
        "diagnostics": [{"text": "Retained metadata"}],
    }
    connection.execute(sources.insert().values(id=7))
    connection.execute(
        items.insert(),
        [
            {
                "id": 11,
                "source_db_id": 7,
                "item_id": "book",
                "title": "Retained title",
                "detail_json": detail,
            },
            {
                "id": 12,
                "source_db_id": 7,
                "item_id": "other",
                "title": "No projections",
                "detail_json": {"source_format": None},
            },
        ],
    )
    connection.execute(
        units.insert().values(id=15, source_item_id=11, source_id="epub:retained:0")
    )
    original = connection.execute(sa.select(items).order_by(items.c.id)).all()

    upgrade_source_item_metadata_v1(connection)
    # Also exercises databases already repaired by the earlier reviewed DDL.
    upgrade_source_item_metadata_v1(connection)

    assert connection.execute(sa.select(items).order_by(items.c.id)).all() == original
    assert connection.execute(sa.select(units)).all() == [(15, 11, "epub:retained:0")]
    assert any(
        index["name"] == "ix_source_items_title"
        for index in sa.inspect(connection).get_indexes("source_items")
    )
    assert any(
        constraint["name"] == "uq_source_items_identity"
        for constraint in sa.inspect(connection).get_unique_constraints("source_items")
    )
    columns = {
        column["name"]: column
        for column in sa.inspect(connection).get_columns("source_items")
    }
    for name in (
        "source_format",
        "index_status",
        "local_book_id",
        "plain_text_owner_user_id",
        "library_folder_key",
    ):
        assert columns[name]["computed"]["persisted"] is True
    projection_query = sa.text(
        "SELECT source_format, index_status, local_book_id, plain_text_owner_user_id, library_folder_key "
        "FROM source_items ORDER BY id"
    )
    assert connection.execute(projection_query).all() == [
        ("epub", "indexed", "retained-book", "local:owner", "Retained shelf"),
        (None, None, None, None, None),
    ]
    updated = {
        **detail,
        "source_format": "plain_text",
        "owner_user_id": "new-owner",
        "library_folder_key": None,
    }
    connection.execute(
        items.update().where(items.c.id == 11).values(detail_json=updated)
    )
    assert connection.execute(projection_query).first() == (
        "plain_text",
        "indexed",
        "retained-book",
        "new-owner",
        None,
    )

    retained = connection.execute(sa.select(items).order_by(items.c.id)).all()
    downgrade_source_item_metadata_v1(connection)
    assert connection.execute(sa.select(items).order_by(items.c.id)).all() == retained
    assert connection.execute(sa.select(units)).all() == [(15, 11, "epub:retained:0")]
    upgrade_source_item_metadata_v1(connection)
    assert connection.execute(projection_query).first() == (
        "plain_text",
        "indexed",
        "retained-book",
        "new-owner",
        None,
    )


def test_existing_sqlite_inventory_keeps_metadata_children_and_live_projections():
    engine = sa.create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            exercise_conversion(connection)
            assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    finally:
        engine.dispose()


def test_sqlite_inventory_rebuild_requires_exclusive_schema_owner():
    engine = sa.create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.exec_driver_sql(
                "CREATE TABLE source_items (id INTEGER PRIMARY KEY, detail_json JSON NOT NULL)"
            )
            with pytest.raises(RuntimeError, match="SQLite schema owner"):
                upgrade_source_item_metadata_v1(connection)
            assert [
                column["name"]
                for column in sa.inspect(connection).get_columns("source_items")
            ] == ["id", "detail_json"]
    finally:
        engine.dispose()
