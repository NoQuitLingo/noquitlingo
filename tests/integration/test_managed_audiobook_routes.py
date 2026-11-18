# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Received HTTP upload -> real ordinary media routes, SQLite/PG x local/fake S3."""

import asyncio
from pathlib import Path
import shutil
from threading import Event
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode, urlsplit

from fastapi import FastAPI, HTTPException, Request
from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import select, text
from starlette.middleware.gzip import GZipMiddleware

from app.api.deps.auth import get_current_user_id, get_optional_current_user_id
from app.api.routers.content_interfaces import audiobook, content_uploads
from app.app_factory import register_exception_handlers
from app.core.db import get_async_session_factory
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.audiobook.audiobook_playback_token_service import (
    create_audiobook_playback_token,
    verify_audiobook_playback_token,
)
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.test_audiobook_import import audiobook_input

pytestmark = pytest.mark.integration
AUTH = {"x-user": "alice"}


def product_app(audio):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(content_uploads.router)
    app.include_router(audiobook.router)
    app.add_middleware(GZipMiddleware, minimum_size=1)
    app.state.content_upload_module = audio.module
    app.state.content_runtime = SimpleNamespace(files=audio.files)

    def optional_user(request: Request):
        return request.headers.get("x-user")

    def user(request: Request):
        account = optional_user(request)
        if not account:
            raise HTTPException(401, "Authentication required")
        return account

    app.dependency_overrides[get_current_user_id] = user
    app.dependency_overrides[get_optional_current_user_id] = optional_user
    app.dependency_overrides[get_async_session_factory] = lambda: audio.sessions
    return app


async def uploaded(client, audio, tmp_path, *, cover=True):
    inputs, expected = audiobook_input(tmp_path, "folder" if cover else "file")
    received = {
        item.relative_path: Path(item.physical_path).read_bytes() for item in inputs
    }
    response = await client.post(
        "/api/content/uploads/sessions",
        headers=AUTH,
        json={
            "content_kind": "audiobook",
            "input_kind": "folder" if cover else "file",
            "name": "private-picker-name",
            "files": [
                {"relative_path": name, "size_bytes": len(payload)}
                for name, payload in received.items()
            ],
        },
    )
    assert response.status_code == 201, response.text
    session = response.json()
    session_url = f"/api/content/uploads/sessions/{session['session_id']}"
    for item in session["files"]:
        response = await client.patch(
            f"{session_url}/files/{item['file_id']}",
            headers={
                **AUTH,
                "Upload-Offset": "0",
                "Content-Type": "application/offset+octet-stream",
            },
            content=received[item["relative_path"]],
        )
        assert response.status_code == 200, response.text
    response = await client.post(f"{session_url}/complete", headers=AUTH)
    assert response.status_code == 202, response.text
    await audio.module._finalize_session(session["session_id"])
    response = await client.get(session_url, headers=AUTH)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "linked", response.text
    ready = response.json()["upload"]
    assert ready["status"] == "ready", response.text
    # Destroy all sources of accidental legacy-path success before ANY media read.
    for path in (
        tmp_path / "inputs",
        audio.store.session_root,
        audio.store.work_root,
        audio.store.managed_audiobook_root,
    ):
        shutil.rmtree(path)
    # The drained live workspace must already contain no preparation bytes.
    # Keep its identity-bound session directory; replacing an active owner's
    # directory is not cache eviction and must be refused by scratch recovery.
    assert not list(audio.files.workspaces.root.iterdir())
    assert audio.budget.used_bytes == 0
    return ready, expected


def forbid(*args, **kwargs):
    raise AssertionError(
        "managed media used legacy discovery, verification or materialization"
    )


def guard_reads(audio, monkeypatch):
    monkeypatch.setattr(audiobook, "get_audiobook_provider", forbid)
    monkeypatch.setattr(audio.files, "materialize", forbid)
    monkeypatch.setattr(audio.files.storage, "verify", forbid)
    monkeypatch.setattr(audio.files.storage.local, "local_path", forbid)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbid)
    opens = []
    original = audio.files.storage.open_read

    def checked(receipt, **kwargs):
        assert audio.engine.pool.checkedout() == 0
        opens.append((receipt, kwargs))
        return original(receipt, **kwargs)

    monkeypatch.setattr(audio.files.storage, "open_read", checked)
    audio.provider.calls.clear()
    return opens


def assert_private(response):
    assert response.headers["cache-control"] == "private, no-store"
    assert "location" not in response.headers
    assert "synthetic-bucket" not in str(response.headers)
    assert "private-picker-name" not in str(response.headers)


@pytest.mark.asyncio
async def test_upload_to_audio_cover_and_media_capabilities_without_any_original(
    audio, tmp_path, monkeypatch
):
    app = product_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, expected = await uploaded(client, audio, tmp_path)
        root = f"/api/content/audiobook/{ready['item_id']}"
        opens = guard_reads(audio, monkeypatch)
        # Cold HEAD is SQL/receipt metadata only: not even a directory or S3 HEAD.
        etags = {}
        for route, payload, media_type in (
            ("audio", expected["1.wav"], "audio/wav"),
            ("cover", expected["cover.png"], "image/png"),
        ):
            response = await client.head(f"{root}/{route}", headers=AUTH)
            assert response.status_code == 200, response.text
            assert response.content == b""
            assert int(response.headers["content-length"]) == len(payload)
            assert response.headers["content-type"] == media_type
            etags[route] = response.headers["etag"]
            unchanged = await client.get(
                f"{root}/{route}", headers={**AUTH, "If-None-Match": etags[route]}
            )
            assert unchanged.status_code == 304 and unchanged.content == b""
            assert "content-length" not in unchanged.headers
            assert_private(response)
            assert_private(unchanged)
        assert not opens and not audio.provider.calls
        capability = await client.get(f"{root}/media-access", headers=AUTH)
        assert capability.status_code == 200, capability.text
        assert_private(capability)
        urls = capability.json()
        assert set(urls) == {"audio_url", "cover_url", "expires_in"}
        for purpose in ("audio", "cover"):
            token = parse_qs(urlsplit(urls[f"{purpose}_url"]).query)["media_token"][0]
            claims = verify_audiobook_playback_token(
                token, book_id=ready["item_id"], purpose=purpose, track_index=0
            )
            async with audio.sessions() as db:
                item = await db.get(SourceItem, ready["source_item_id"])
                assert claims.package_revision == item.checksum
        # Only the bounded directory may be read to create capabilities.
        assert all(receipt.content_type == "application/json" for receipt, _ in opens)
        opens.clear()
        audio.provider.calls.clear()
        monkeypatch.setattr(audio.files.storage, "read_range", forbid)
        for purpose, payload in (
            ("audio", expected["1.wav"]),
            ("cover", expected["cover.png"]),
        ):
            url = urls[f"{purpose}_url"]
            head = await client.head(url, headers={"Range": "bytes=2-14"})
            assert head.status_code == 206 and head.content == b""
            assert head.headers["content-length"] == "13"
            assert head.headers["etag"] == etags[purpose]
            before = len(opens)
            for method, headers, status, content in (
                (
                    "GET",
                    {"Range": "bytes=2-14", "If-Range": etags[purpose]},
                    206,
                    payload[2:15],
                ),
                ("GET", {"Range": "bytes=-7"}, 206, payload[-7:]),
                ("GET", {"Range": "bytes=2-", "If-Range": '"stale"'}, 200, payload),
                ("GET", {}, 200, payload),
            ):
                response = await client.request(method, url, headers=headers)
                assert response.status_code == status, response.text
                assert response.content == content
                assert int(response.headers["content-length"]) == len(content)
                assert response.headers["etag"] == etags[purpose]
                assert response.headers["content-encoding"] == "identity"
                assert_private(response)
            assert opens[before][1] == {"start": 2, "end": 14}
            assert opens[before + 1][1] == {
                "start": len(payload) - 7,
                "end": len(payload) - 1,
            }
            assert len(opens) == before + 4
            invalid = await client.get(url, headers={"Range": "bytes=0-2,4-5"})
            assert invalid.status_code == 416
            assert invalid.headers["content-range"] == f"bytes */{len(payload)}"
            assert_private(invalid)
        second = await client.get(f"{root}/audio?track=1", headers=AUTH)
        assert second.content == expected["2.wav"]
        assert audio.files._readers == {}
        assert audio.engine.pool.checkedout() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("retire", ["entry", "asset", "source", "publication", "unit"])
async def test_warm_capabilities_readmission_denies_without_provider_work(
    audio, tmp_path, monkeypatch, retire
):
    app = product_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        root = f"/api/content/audiobook/{ready['item_id']}"
        opens = guard_reads(audio, monkeypatch)
        capability = await client.get(f"{root}/media-access", headers=AUTH)
        assert capability.status_code == 200, capability.text
        urls = capability.json()
        etag = (await client.get(urls["audio_url"])).headers["etag"]
        if retire == "entry":
            await audio.remove(ready["item_id"])
        else:
            async with audio.sessions() as db:
                if retire == "asset":
                    (
                        await db.get(ContentUploadAsset, ready["asset_id"])
                    ).status = "removed"
                elif retire == "source":
                    (await db.scalar(select(ContentSource))).status = "inactive"
                elif retire == "publication":
                    (await db.scalar(select(ContentPublication))).state = "retired"
                else:
                    (
                        await db.scalar(
                            select(SourceItemUnit).where(SourceItemUnit.unit_index == 0)
                        )
                    ).status = "inactive"
                await db.commit()
        before, calls = len(opens), len(audio.provider.calls)
        routes = [urls["audio_url"]]
        if retire != "unit":
            routes.append(urls["cover_url"])
        for url in routes:
            for method, headers in (
                ("GET", {}),
                ("HEAD", {}),
                ("GET", {"If-None-Match": etag}),
                ("GET", {"Range": "bytes=0-4", "If-Range": etag}),
            ):
                response = await client.request(method, url, headers=headers)
                assert response.status_code == 404, response.text
                assert "etag" not in response.headers
                assert_private(response)
        denied = await client.get(f"{root}/media-access", headers=AUTH)
        assert denied.status_code == 404
        assert_private(denied)
        assert len(opens) == before and len(audio.provider.calls) == calls


@pytest.mark.asyncio
async def test_invalid_foreign_unversioned_and_stale_capabilities_fail_before_bytes(
    audio, tmp_path, monkeypatch
):
    app = product_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        root = f"/api/content/audiobook/{ready['item_id']}"
        opens = guard_reads(audio, monkeypatch)
        capability = await client.get(f"{root}/media-access", headers=AUTH)
        assert capability.status_code == 200, capability.text
        urls = capability.json()
        old_etag = (await client.head(urls["audio_url"])).headers["etag"]
        before, calls = len(opens), len(audio.provider.calls)
        for purpose in ("audio", "cover"):
            legacy, _ = create_audiobook_playback_token(
                user_id="alice", book_id=ready["item_id"], purpose=purpose
            )
            wrong, _ = create_audiobook_playback_token(
                user_id="alice",
                book_id="another-book",
                purpose=purpose,
                package_revision="f" * 64,
            )
            for method in ("HEAD", "GET"):
                for url, headers in (
                    (urls[f"{purpose}_url"], {"x-user": "bob"}),
                    (f"{root}/{purpose}", {"x-user": "bob"}),
                    (f"{root}/{purpose}", {}),
                    (f"{root}/{purpose}?media_token=invalid", AUTH),
                    (f"{root}/{purpose}?media_token=", AUTH),
                    (f"{root}/{purpose}?media_token={legacy}", AUTH),
                    (f"{root}/{purpose}?media_token={wrong}", AUTH),
                ):
                    denied = await client.request(
                        method, url, headers={**headers, "Range": "bytes=0-4"}
                    )
                    assert denied.status_code == 404, denied.text
                    assert_private(denied)
        # Simulate the index/current-publication pointer moving to a new accepted
        # package. Old audio and cover grants must not bind to the new revision.
        async with audio.sessions() as db:
            item = await get_source_item_content(db, ready["source_item_id"])
            item.checksum = "f" * 64
            # A missing storage flag is NOT permission to use legacy file paths.
            item.detail_json = {
                k: v for k, v in item.detail_json.items() if k != "storage_mode"
            }
            (await db.scalar(select(ContentPublication))).revision = item.checksum
            for unit in await db.scalars(
                select(SourceItemUnit).options(source_unit_content_options())
            ):
                unit.detail_json = {
                    **unit.detail_json,
                    "package_fingerprint": item.checksum,
                }
            await db.commit()
        for url in (urls["audio_url"], urls["cover_url"]):
            for method, headers in (
                ("HEAD", {}),
                ("GET", {"If-None-Match": old_etag}),
                ("GET", {"Range": "bytes=0-4"}),
            ):
                denied = await client.request(method, url, headers=headers)
                assert denied.status_code == 404, denied.text
                assert_private(denied)
        fresh = await client.head(f"{root}/audio", headers=AUTH)
        assert fresh.status_code == 200 and fresh.headers["etag"] != old_etag
        assert len(opens) == before and len(audio.provider.calls) == calls


@pytest.mark.asyncio
async def test_media_access_without_cover_and_safe_provider_failure(
    audio, tmp_path, monkeypatch, caplog
):
    app = product_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path, cover=False)
        root = f"/api/content/audiobook/{ready['item_id']}"
        opens = guard_reads(audio, monkeypatch)

        def failed(*args, **kwargs):
            raise RuntimeError(
                "https://private.invalid/bucket/key?secret=provider-secret"
            )

        with monkeypatch.context() as failure:
            # Capability metadata now uses the bounded file-backed directory
            # lane, not the retired in-memory read_range decoder.
            failure.setattr(audio.files.storage, "open_read", failed)
            response = await client.get(f"{root}/media-access", headers=AUTH)
            assert response.status_code == 503
            assert_private(response)
            assert "provider-secret" not in response.text + caplog.text
            assert "private.invalid" not in response.text + caplog.text
        capability = await client.get(f"{root}/media-access", headers=AUTH)
        assert capability.status_code == 200, capability.text
        assert capability.json()["cover_url"] is None
        before = len(opens)
        cover = await client.get(f"{root}/cover", headers=AUTH)
        assert cover.status_code == 404 and len(opens) == before
        assert_private(cover)

        monkeypatch.setattr(audio.files.storage, "open_read", failed)
        response = await client.get(capability.json()["audio_url"])
        assert response.status_code == 503
        assert_private(response)
        assert "provider-secret" not in response.text + caplog.text
        assert "private.invalid" not in response.text + caplog.text
        assert audio.files._readers == {}


@pytest.mark.asyncio
async def test_stream_disconnect_drains_open_and_releases_pool_and_byte_lease(
    audio, tmp_path, monkeypatch
):
    app = product_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, expected = await uploaded(client, audio, tmp_path)
        root = f"/api/content/audiobook/{ready['item_id']}/audio"
        guard_reads(audio, monkeypatch)
        entered, release = Event(), Event()
        original = audio.files.storage.open_read
        closed = []

        def blocked(*args, **kwargs):
            assert audio.engine.pool.checkedout() == 0
            entered.set()
            assert release.wait(10)
            stream = original(*args, **kwargs)
            close = stream.close

            def tracked_close():
                close()
                closed.append(True)

            stream.close = tracked_close
            return stream

        monkeypatch.setattr(audio.files.storage, "open_read", blocked)
        disconnected = asyncio.Event()

        async def receive():
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            assert message["type"] != "http.response.body"

        operation = asyncio.create_task(
            app(
                {
                    "type": "http",
                    "method": "GET",
                    "path": root,
                    "raw_path": root.encode(),
                    "query_string": urlencode({"track": 0}).encode(),
                    "root_path": "",
                    "scheme": "http",
                    "http_version": "1.1",
                    "server": ("test", 80),
                    "client": ("127.0.0.1", 1),
                    "headers": [(b"x-user", b"alice")],
                    "asgi": {"spec_version": "2.4"},
                },
                receive,
                send,
            )
        )
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            assert audio.engine.pool.checkedout() == 0
            disconnected.set()
            async with asyncio.timeout(2):
                async with audio.sessions() as db:
                    assert await db.scalar(text("SELECT 1")) == 1
            assert not operation.done(), "disconnect released a still-opening body"
        finally:
            release.set()
            await asyncio.wait_for(operation, 5)
        assert closed == [True]
        assert audio.files._readers == {}
        assert audio.files.work._admitted == 0
        monkeypatch.setattr(audio.files.storage, "open_read", original)
        reusable = await client.get(root, headers={**AUTH, "Range": "bytes=1-15"})
        assert (
            reusable.status_code == 206 and reusable.content == expected["1.wav"][1:16]
        )
