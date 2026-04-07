from datetime import datetime

import pytest

from app.models.orm import ContentSource, SourceItem, UserSourceSubscription
from app.services.content import source_subscription_service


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
