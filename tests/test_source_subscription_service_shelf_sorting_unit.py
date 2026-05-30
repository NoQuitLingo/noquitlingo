from datetime import datetime

import pytest
from sqlalchemy import inspect

from app.models.orm import ContentSource, SourceItem, UserSourceSubscription
from app.services.content.subscription import source_subscription_service


@pytest.mark.asyncio
async def test_list_shelf_items_prioritizes_published_at_desc_over_updated_at(
    db_session,
):
    source = ContentSource(
        source_id="awesome-english-ebooks-01_atlantic",
        source_type="reading",
        title="The Atlantic",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-order-test",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add_all(
        [
            SourceItem(
                source_db_id=source.id,
                item_id="atlantic-2026-01-02.epub",
                title="The Atlantic 2026-01-02",
                item_type="book",
                status="active",
                detail_json={"published_at": "2026-01-02"},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2024, 1, 1, 0, 0, 0),
            ),
            SourceItem(
                source_db_id=source.id,
                item_id="atlantic-2025-05-02.epub",
                title="The Atlantic 2025-05-02",
                item_type="book",
                status="active",
                detail_json={"published_at": "2025-05-02"},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2026, 1, 2, 0, 0, 0),
            ),
        ]
    )
    await db_session.commit()

    items = await source_subscription_service.list_shelf_items(
        db_session,
        user_id="user-order-test",
        subscription_id=subscription.id,
    )

    assert [item.title for item in items[:2]] == [
        "The Atlantic 2026-01-02",
        "The Atlantic 2025-05-02",
    ]


@pytest.mark.asyncio
async def test_list_shelf_items_falls_back_to_date_in_title_when_published_at_missing(
    db_session,
):
    source = ContentSource(
        source_id="awesome-english-ebooks-01_wired",
        source_type="reading",
        title="Wired",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-order-title-fallback",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add_all(
        [
            SourceItem(
                source_db_id=source.id,
                item_id="wired-2026-02-01.epub",
                title="Wired 2026-02-01",
                item_type="book",
                status="active",
                detail_json={},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2024, 1, 1, 0, 0, 0),
            ),
            SourceItem(
                source_db_id=source.id,
                item_id="wired-2025-12-20.epub",
                title="Wired 2025-12-20",
                item_type="book",
                status="active",
                detail_json={},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2026, 1, 2, 0, 0, 0),
            ),
        ]
    )
    await db_session.commit()

    items = await source_subscription_service.list_shelf_items(
        db_session,
        user_id="user-order-title-fallback",
        subscription_id=subscription.id,
    )

    assert [item.title for item in items[:2]] == [
        "Wired 2026-02-01",
        "Wired 2025-12-20",
    ]


@pytest.mark.asyncio
async def test_list_shelf_items_supports_rfc2822_published_at(db_session):
    source = ContentSource(
        source_id="awesome-english-ebooks-01_economist",
        source_type="reading",
        title="The Economist",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-order-rfc",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add_all(
        [
            SourceItem(
                source_db_id=source.id,
                item_id="econ-2026-01-02.epub",
                title="The Economist Jan 2026",
                item_type="book",
                status="active",
                detail_json={"published_at": "Fri, 02 Jan 2026 08:00:00 GMT"},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2024, 1, 1, 0, 0, 0),
            ),
            SourceItem(
                source_db_id=source.id,
                item_id="econ-2025-12-20.epub",
                title="The Economist Dec 2025",
                item_type="book",
                status="active",
                detail_json={"published_at": "Sat, 20 Dec 2025 08:00:00 GMT"},
                capabilities_json={"reading": "native"},
                resources_json={},
                updated_at=datetime(2026, 1, 2, 0, 0, 0),
            ),
        ]
    )
    await db_session.commit()

    items = await source_subscription_service.list_shelf_items(
        db_session,
        user_id="user-order-rfc",
        subscription_id=subscription.id,
    )

    assert [item.item_id for item in items[:2]] == [
        "econ-2026-01-02.epub",
        "econ-2025-12-20.epub",
    ]


@pytest.mark.asyncio
async def test_list_shelf_items_omits_cover_column_for_lightweight_requests(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="awesome-english-ebooks-06-lightweight",
        source_type="reading",
        title="Lightweight Source",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-lightweight-cover",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="lightweight-2026-01-02.epub",
            title="Lightweight 2026-01-02",
            cover_url="data:image/jpeg;base64," + "a" * 4096,
            item_type="book",
            status="active",
            detail_json={"published_at": "2026-01-02"},
            capabilities_json={"reading": "native"},
            resources_json={},
        )
    )
    await db_session.commit()

    unloaded_states: list[bool] = []
    original_build = source_subscription_service.build_shelf_item

    def capture_unloaded_cover(item, *, include_cover=True):
        unloaded_states.append("cover_url" in inspect(item).unloaded)
        return original_build(item, include_cover=include_cover)

    monkeypatch.setattr(
        source_subscription_service,
        "build_shelf_item",
        capture_unloaded_cover,
    )

    items = await source_subscription_service.list_shelf_items(
        db_session,
        user_id="user-lightweight-cover",
        subscription_id=subscription.id,
        include_cover=False,
    )

    assert items[0].cover_url is None
    assert unloaded_states == [True]


@pytest.mark.asyncio
async def test_list_shelf_items_does_not_refresh_empty_sources(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-pure-shelf",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.commit()

    async def fail_refresh(*_args, **_kwargs):
        raise AssertionError("shelf reads must not refresh source items")

    monkeypatch.setattr(
        source_subscription_service,
        "refresh_source_items_for_subscription",
        fail_refresh,
    )

    items = await source_subscription_service.list_shelf_items(
        db_session,
        user_id="user-pure-shelf",
        subscription_id=subscription.id,
    )

    assert items == []
