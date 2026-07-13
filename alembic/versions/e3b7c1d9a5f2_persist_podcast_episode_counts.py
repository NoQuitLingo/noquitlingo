"""persist podcast episode counts and remove inline cover payloads

Revision ID: e3b7c1d9a5f2
Revises: d7a2c9e4b611
Create Date: 2026-07-13 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e3b7c1d9a5f2"
down_revision: Union[str, Sequence[str], None] = "d7a2c9e4b611"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _remove_inline_cover_payloads() -> None:
    bind = op.get_bind()
    source_items = sa.table(
        "source_items",
        sa.column("id", sa.Integer()),
        sa.column("detail_json", sa.JSON()),
    )
    rows = bind.execute(
        sa.select(source_items.c.id, source_items.c.detail_json)
    ).all()
    updates: list[dict[str, object]] = []
    unsafe_item_ids: list[int] = []
    for item_id, detail_raw in rows:
        if not isinstance(detail_raw, dict):
            continue
        original_cover_url = detail_raw.get("original_cover_url")
        if not (
            isinstance(original_cover_url, str)
            and original_cover_url.lstrip().startswith("data:image/")
        ):
            continue
        cover_metadata = detail_raw.get("cover")
        if not (
            isinstance(cover_metadata, dict)
            and isinstance(cover_metadata.get("thumbnail_asset_key"), str)
            and cover_metadata["thumbnail_asset_key"].strip()
        ):
            unsafe_item_ids.append(int(item_id))
            continue
        next_detail = dict(detail_raw)
        next_detail.pop("original_cover_url", None)
        updates.append({"target_id": item_id, "next_detail": next_detail})

    if unsafe_item_ids:
        raise RuntimeError(
            "Cannot remove inline cover payloads without cached thumbnail metadata; "
            f"source_item_ids={unsafe_item_ids[:20]}"
        )

    if updates:
        bind.execute(
            sa.update(source_items)
            .where(source_items.c.id == sa.bindparam("target_id"))
            .values(detail_json=sa.bindparam("next_detail")),
            updates,
        )


def upgrade() -> None:
    op.add_column(
        "podcast_feeds",
        sa.Column(
            "episode_count",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
    )
    op.execute(
        """
        UPDATE podcast_feeds
        SET episode_count = (
            SELECT COUNT(*)
            FROM podcast_episodes
            WHERE podcast_episodes.feed_id = podcast_feeds.id
        )
        """
    )
    _remove_inline_cover_payloads()


def downgrade() -> None:
    # Removed inline image payloads are intentionally not restored.
    op.drop_column("podcast_feeds", "episode_count")
