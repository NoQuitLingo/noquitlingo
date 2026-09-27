"""Non-empty pre-Library-Entry schema, deliberately independent of current ORM."""

from datetime import UTC, datetime, timedelta

import sqlalchemy as sa


T0 = datetime(2026, 9, 1, tzinfo=UTC)
T1 = T0 + timedelta(days=1)


def seed_legacy_library(conn):
    metadata = sa.MetaData()
    sources = sa.Table(
        "content_sources",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
    )
    items = sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_db_id", sa.Integer, sa.ForeignKey(sources.c.id)),
        sa.Column("item_id", sa.Text),
        sa.Column("item_type", sa.Text),
        sa.Column("owner_user_id", sa.Text),
        sa.Column("detail_json", sa.JSON),
        sa.Column("status", sa.Text),
        sa.Column("active_epub_artifact_key", sa.Text),
        sa.Column("created_at", sa.DateTime(timezone=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True)),
    )
    assets = sa.Table(
        "content_upload_assets",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("source_item_id", sa.Integer, sa.ForeignKey(items.c.id)),
        sa.Column("status", sa.Text),
        sa.Column("updated_at", sa.DateTime(timezone=True)),
    )
    claims = sa.Table(
        "content_upload_claims",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("asset_id", sa.Text, sa.ForeignKey(assets.c.id)),
        sa.Column("user_id", sa.Text),
        sa.Column("original_filename", sa.Text),
        sa.Column("created_at", sa.DateTime(timezone=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True)),
    )
    units = sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_item_id", sa.Integer, sa.ForeignKey(items.c.id)),
        sa.Column("source_id", sa.Text),
    )
    progress = sa.Table(
        "retained_learning",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text),
        sa.Column("source_id", sa.Text),
        sa.Column("position", sa.Integer),
        sa.Column("last_activity_at", sa.DateTime(timezone=True)),
    )
    metadata.create_all(conn)
    conn.execute(
        sources.insert(),
        [
            {"id": 1, "source_id": "builtin:reading:local", "source_type": "reading"},
            {
                "id": 2,
                "source_id": "builtin:visual-reading:local",
                "source_type": "visual-reading",
            },
            {
                "id": 3,
                "source_id": "builtin:audiobook:local",
                "source_type": "audiobook",
            },
            {"id": 4, "source_id": "podcast:rss:private", "source_type": "podcast"},
        ],
    )
    rows = [
        (10, 1, "book", "alice", "epub", "active"),
        (11, 1, "book", "alice", "pdf", "inactive"),
        (12, 2, "comic_book", "alice", "cbz", "active"),
        (13, 3, "audiobook_book", "alice", "audiobook", "active"),
        (14, 1, "book", None, "epub", "active"),  # explicit claim owners
        (15, 1, "book", None, "pdf", "active"),  # unassigned operator book
        (16, 1, "book", None, "epub", "inactive"),  # removed upload
        (17, 1, "book", "alice", "plain_text", "active"),  # separate domain
        (18, 4, "book", "alice", "epub", "active"),  # not imported library
        (19, 1, "book", "", "epub", "active"),
        (20, 1, "book", "alice", "epub", "active"),  # owner plus removed claim
    ]
    conn.execute(
        items.insert(),
        [
            dict(
                id=i,
                source_db_id=s,
                item_id=f"stable-{i}",
                item_type=kind,
                owner_user_id=owner,
                detail_json={"source_format": fmt},
                status=status,
                active_epub_artifact_key="a" * 64,
                created_at=T0,
                updated_at=T1,
            )
            for i, s, kind, owner, fmt, status in rows
        ],
    )
    conn.execute(
        assets.insert(),
        [
            {"id": "shared", "source_item_id": 14, "status": "ready", "updated_at": T1},
            {
                "id": "removed",
                "source_item_id": 16,
                "status": "removed",
                "updated_at": T1,
            },
            {
                "id": "unlinked",
                "source_item_id": None,
                "status": "failed",
                "updated_at": T1,
            },
            {
                "id": "owned",
                "source_item_id": 20,
                "status": "removed",
                "updated_at": T1,
            },
        ],
    )
    conn.execute(
        claims.insert(),
        [
            dict(
                id=f"claim-{n}",
                asset_id=asset,
                user_id=user,
                original_filename=f"private-{n}.epub",
                created_at=T0,
                updated_at=T0,
            )
            for n, (asset, user) in enumerate(
                [
                    ("shared", "alice"),
                    ("shared", "bob"),
                    ("removed", "alice"),
                    ("unlinked", "bob"),
                    ("owned", "alice"),
                    ("owned", "bob"),
                ]
            )
        ],
    )
    conn.execute(
        units.insert(),
        [
            {"id": i + 100, "source_item_id": i, "source_id": f"epub:stable-{i}@u8:0"}
            for i, *_ in rows
        ],
    )
    conn.execute(
        progress.insert(),
        [
            {
                "id": 1,
                "user_id": "alice",
                "source_id": "epub:stable-14@u8:0",
                "position": 12,
                "last_activity_at": T0,
            },
            {
                "id": 2,
                "user_id": "bob",
                "source_id": "epub:stable-14@u8:0",
                "position": 45,
                "last_activity_at": T1,
            },
        ],
    )
    return metadata


def retained_snapshot(conn, metadata):
    return {
        table.name: conn.execute(sa.select(table).order_by(table.c.id)).all()
        for table in metadata.sorted_tables
    }


def assert_migrated_entries(conn):
    rows = conn.execute(
        sa.text(
            "SELECT user_id, source_item_id, status, removed_at FROM library_entries "
            "ORDER BY user_id, source_item_id"
        )
    ).all()
    assert [(u, i, s) for u, i, s, _ in rows] == [
        ("alice", 10, "active"),
        ("alice", 11, "active"),
        ("alice", 12, "active"),
        ("alice", 13, "active"),
        ("alice", 14, "active"),
        ("alice", 16, "removed"),
        ("alice", 20, "active"),
        ("bob", 14, "active"),
        ("bob", 20, "removed"),
    ]
    assert all(
        (removed is None) == (status == "active") for _, _, status, removed in rows
    )
