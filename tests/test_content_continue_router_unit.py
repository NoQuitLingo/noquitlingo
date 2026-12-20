import pytest

from app.api.routers.content_interfaces import content_continue


@pytest.fixture(autouse=True)
def membership_snapshot(monkeypatch):
    async def token(db, *, user_id):
        assert db == "request-db" and user_id == "u1"
        return "members-v1"

    async def visibility(db, user_id):
        assert db == "request-db" and user_id == "u1"
        return content_continue.ContinueVisibilityState(revision=4)

    monkeypatch.setattr(content_continue, "continue_membership_cache_token", token)
    monkeypatch.setattr(content_continue, "read_continue_visibility", visibility)


class _FakeCacheService:
    async def get_version(self, domain, user_id):
        assert domain == "content"
        assert user_id == "u1"
        return 7

    def namespaced(self, *parts):
        return ":".join(parts)


class _FakeSessionContext:
    def __init__(self, db):
        self.db = db

    async def __aenter__(self):
        return self.db

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _MissSwrCache:
    def __init__(self):
        self.set_calls = []

    async def get(self, key):
        return None, "miss"

    async def set(self, key, value, *, fresh_seconds, stale_seconds):
        self.set_calls.append((key, value, fresh_seconds, stale_seconds))


class _StaleSwrCache:
    def __init__(self):
        self.refresh_calls = []

    async def get(self, key):
        return {
            "items": [{"id": "cached"}],
            "visibility": {"revision": 4, "hidden": {}},
        }, "stale"

    async def refresh_in_background(
        self,
        key,
        refresh_fn,
        *,
        fresh_seconds,
        stale_seconds,
    ):
        self.refresh_calls.append((key, fresh_seconds, stale_seconds))
        await refresh_fn()


@pytest.mark.asyncio
async def test_continue_swr_miss_uses_request_db_session(monkeypatch):
    swr = _MissSwrCache()
    build_calls = []

    async def fake_build_continue_items(
        *, db, user_id, include_device_local, visibility
    ):
        build_calls.append((db, user_id, include_device_local, visibility.revision))
        return [{"id": "item-1", "updated_at": "2026-05-01T00:00:00"}]

    monkeypatch.setattr(content_continue, "cache_service", _FakeCacheService())
    monkeypatch.setattr(content_continue, "swr_cache", swr, raising=False)
    monkeypatch.setattr(
        content_continue,
        "build_continue_items",
        fake_build_continue_items,
    )

    response = await content_continue.get_continue_items(
        limit=5,
        include_device_local=True,
        user_id="u1",
        db="request-db",
    )

    assert response == {
        "items": [{"id": "item-1", "updated_at": "2026-05-01T00:00:00"}],
        "visibility": {"revision": 4, "hidden": {}},
    }
    assert build_calls == [("request-db", "u1", True, 4)]
    assert swr.set_calls == [
        (
            "content:continue:private-library-v1:membership:members-v1:visibility:4:u:u1:ver:7:lim:5:device_local:1",
            response,
            30,
            900,
        )
    ]


@pytest.mark.asyncio
async def test_continue_swr_stale_refresh_uses_new_db_session(monkeypatch):
    swr = _StaleSwrCache()
    build_calls = []

    async def fake_build_continue_items(
        *, db, user_id, include_device_local, visibility
    ):
        build_calls.append((db, user_id, include_device_local, visibility.revision))
        return [{"id": "refreshed"}]

    monkeypatch.setattr(content_continue, "cache_service", _FakeCacheService())
    monkeypatch.setattr(content_continue, "swr_cache", swr, raising=False)
    monkeypatch.setattr(
        content_continue,
        "AsyncSessionLocal",
        lambda: _FakeSessionContext("refresh-db"),
        raising=False,
    )
    monkeypatch.setattr(
        content_continue,
        "build_continue_items",
        fake_build_continue_items,
    )

    response = await content_continue.get_continue_items(
        limit=5,
        user_id="u1",
        db="request-db",
    )

    assert response == {
        "items": [{"id": "cached"}],
        "visibility": {"revision": 4, "hidden": {}},
    }
    assert build_calls == [("refresh-db", "u1", False, 4)]
    assert swr.refresh_calls == [
        (
            "content:continue:private-library-v1:membership:members-v1:visibility:4:u:u1:ver:7:lim:5:device_local:0",
            30,
            900,
        )
    ]
