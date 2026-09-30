# ruff: noqa: F811 -- shared parameterized SQL/storage fixtures
"""Real avatar routes/authentication over local/S3 and SQLite/PostgreSQL."""

from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest

from app.api.routers.core import auth
from app.app_factory import register_exception_handlers
from app.core.db import get_async_session_factory, get_db
from app.models.auth.user_orm import User
from app.services.core.auth import create_access_token
from app.services.core.avatar_preparation import MAX_AVATAR_BYTES
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_user_avatars import avatar_runtime, assert_clean  # noqa: F401
from tests.test_avatar_preparation import image_bytes

pytestmark = pytest.mark.integration


def avatar_app(owner, sessions):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(auth.router)
    app.state.content_runtime = SimpleNamespace(avatars=owner, files=owner.files)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions

    async def db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    return app


def headers(user_id=1):
    token, _ = create_access_token({"sub": str(user_id), "token_version": 0})
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_avatar_read_head_conditional_and_range_always_admit_live_account(
    avatar_runtime, monkeypatch
):
    owner, files, sessions, engine, provider = avatar_runtime
    alice, bob = headers(), headers(2)
    async with AsyncClient(
        transport=ASGITransport(app=avatar_app(owner, sessions)), base_url="http://test"
    ) as client:
        result = await client.post(
            "/api/auth/me/avatar",
            headers=alice,
            files={"file": ("private-picker-name.png", image_bytes(), "image/png")},
        )
        assert result.status_code == 200, result.text
        assert "object" not in result.json()
        url = result.json()["avatar_url"]
        opened = []
        original = files.storage.open_read

        def checked(receipt, **kwargs):
            assert engine.pool.checkedout() == 0
            opened.append(kwargs)
            return original(receipt, **kwargs)

        def forbidden(*args, **kwargs):
            pytest.fail("ordinary avatar read hashed/materialized legacy input")

        monkeypatch.setattr(files.storage, "open_read", checked)
        monkeypatch.setattr(files, "materialize", forbidden)
        monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
        provider.calls.clear()
        head = await client.head(url, headers=alice)
        assert head.status_code == 200 and not head.content
        etag = head.headers["etag"]
        assert head.headers["cache-control"] == "private, no-store"
        assert not opened and not provider.calls
        not_modified = await client.get(url, headers={**alice, "If-None-Match": etag})
        assert not_modified.status_code == 304
        assert not opened and not provider.calls
        complete = await client.get(url, headers=alice)
        assert complete.status_code == 200
        assert len(complete.content) == int(head.headers["content-length"])
        partial = await client.get(url, headers={**alice, "Range": "bytes=2-14"})
        assert partial.status_code == 206 and partial.content == complete.content[2:15]
        before = len(opened)
        for method in ("GET", "HEAD"):
            for identity, expected in (({}, 401), (bob, 404)):
                denied = await client.request(
                    method, url, headers={**identity, "If-None-Match": etag}
                )
                assert denied.status_code == expected
            assert len(opened) == before
        async with sessions() as db:
            user = await db.get(User, 1)
            user.token_version += 1
            await db.commit()
        assert (
            await client.head(url, headers={**alice, "If-None-Match": etag})
        ).status_code == 401
        assert len(opened) == before
    assert_clean(files)


@pytest.mark.asyncio
async def test_known_legacy_avatar_is_not_served_even_if_public_file_exists(
    avatar_runtime, tmp_path, monkeypatch
):
    owner, files, sessions, _, _ = avatar_runtime
    avatar_key = str(uuid4())
    monkeypatch.setattr(auth.settings, "USER_HOME", tmp_path)
    legacy = tmp_path / "avatars"
    legacy.mkdir()
    original = legacy / f"{avatar_key}.webp"
    original.write_bytes(b"private retained legacy bytes")
    async with sessions() as db:
        user = await db.get(User, 1)
        user.avatar_key = avatar_key
        await db.commit()
    async with AsyncClient(
        transport=ASGITransport(app=avatar_app(owner, sessions)), base_url="http://test"
    ) as client:
        url = f"/api/auth/avatars/{avatar_key}"
        for method in ("GET", "HEAD"):
            assert (await client.request(method, url)).status_code == 401
            assert (
                await client.request(method, url, headers=headers(2))
            ).status_code == 404
            own = await client.request(
                method, url, headers={**headers(), "If-None-Match": "*"}
            )
            assert own.status_code == 409
    assert original.read_bytes() == b"private retained legacy bytes"
    assert_clean(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid", ["empty", "corrupt", "oversize"])
async def test_invalid_upload_preserves_current_avatar_and_cleans_workspace(
    avatar_runtime, invalid
):
    owner, files, sessions, _, _ = avatar_runtime
    async with AsyncClient(
        transport=ASGITransport(app=avatar_app(owner, sessions)), base_url="http://test"
    ) as client:
        first = await client.post(
            "/api/auth/me/avatar",
            headers=headers(),
            files={"file": ("first.png", image_bytes(), "image/png")},
        )
        assert first.status_code == 200, first.text
        payload = {
            "empty": b"",
            "corrupt": b"not an image",
            "oversize": b"x" * (MAX_AVATAR_BYTES + 1),
        }[invalid]
        failed = await client.post(
            "/api/auth/me/avatar",
            headers=headers(),
            files={"file": ("secret-picker-location.png", payload, "image/png")},
        )
        assert failed.status_code == (413 if invalid == "oversize" else 400), (
            failed.text
        )
        assert "secret-picker-location" not in failed.text
        me = await client.get("/api/auth/me", headers=headers())
        assert me.json()["avatar_url"] == first.json()["avatar_url"]
        assert (
            await client.get(first.json()["avatar_url"], headers=headers())
        ).status_code == 200
    assert_clean(files)
