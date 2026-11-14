# ruff: noqa: F811 -- isolated real SQL/byte adapters shared by native imports
"""Legacy Refresh stays inert; internal maintenance rebuilds authorized content."""

from types import SimpleNamespace

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import select

from app.api.deps.auth import get_current_user_id
from app.api.routers.content_interfaces.content_index import router
from app.config import settings
from app.models.content.content_orm import ContentIndexState
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import resolve_content_resource
from app.services.content.index.content_index_service import ContentIndexService
from app.services.content.index.managed_rebuild import ManagedRebuilds
from tests.integration.test_audiobook_managed_import import (
    publications as audio_publications,  # noqa: F401
)
from tests.helpers.content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_rebuild_preparation import (
    publications,  # noqa: F401
    _seed,
    _trace_byte_work,
    _assert_drained,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_public_refresh_does_not_rebuild_but_internal_maintenance_still_runs(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, provider = publications
    _, _, old_publication, _, _, _ = await _seed(publications, tmp_path, "pdf")
    async with sessions.kw["bind"].begin() as connection:
        await connection.run_sync(ContentIndexState.__table__.create)
    owner = ManagedRebuilds(files, sessions, settings)
    service = ContentIndexService(sessions, owner, settings)
    app = FastAPI()
    app.include_router(router)
    app.state.content_runtime = SimpleNamespace(content_index=service)
    app.state.content_upload_module = object()  # Successful startup admission.
    actor = {"user": "alice"}
    app.dependency_overrides[get_current_user_id] = lambda: actor["user"]
    native_reads = _trace_byte_work(files, sessions, monkeypatch)
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            before = list(provider.calls)
            response = await client.post(
                "/api/content/index/refresh?scope=reading&wait=true"
            )
            assert response.status_code == 200
            assert response.json()["results"] == {"reading": {"status": "completed"}}
            assert not native_reads and provider.calls == before
            async with sessions() as db:
                item = await get_source_item_content(db, ids[1])
                item.detail_json = {
                    **item.detail_json,
                    "managed_build_policy": "0" * 64,
                }
                await db.commit()
            response = await client.post(
                "/api/content/index/refresh?scope=pdf&wait=true"
            )
            assert response.status_code == 200
            assert response.json()["results"] == {"pdf": {"status": "completed"}}
            actor["user"] = "bob"
            response = await client.post(
                "/api/content/index/refresh?scope=all&wait=false"
            )
            assert response.status_code == 200
            assert all(
                result == {"status": "completed"}
                for result in response.json()["results"].values()
            )
            assert not native_reads and provider.calls == before
            async with sessions() as db:
                assert await db.scalar(select(ContentIndexState)) is None
                read = await resolve_content_resource(
                    db, user_id="alice", item_id=ids[1], resource_key="document"
                )
                assert read.publication_id == old_publication

            await service.refresh(scope="reading", wait=True, reason="periodic")
            assert len(native_reads) == 1
            async with sessions() as db:
                read = await resolve_content_resource(
                    db, user_id="alice", item_id=ids[1], resource_key="document"
                )
                assert read.publication_id != old_publication
                assert (await db.scalar(select(ContentIndexState))).stats_json[
                    "rebuilt"
                ] == 1
            # A public caller never receives shared totals, identifiers or failure text.
            actor["user"] = "bob"
            response = await client.get("/api/content/index/status?scope=reading")
            assert response.status_code == 200
            assert response.json()["stats"] == {"running": 0, "failed": 0}
            assert (
                response.json()["generation"] == 0
                and response.json()["last_error"] is None
            )
            assert str(ids[1]) not in response.json()["stats"]
            before = list(provider.calls)
            await client.post("/api/content/index/refresh?scope=all&wait=true")
            assert provider.calls == before and len(native_reads) == 1
            app.state.content_upload_module = None
            response = await client.post("/api/content/index/refresh")
            assert response.status_code == 503
            assert provider.calls == before
    finally:
        await service.aclose()
        await owner.aclose()
    _assert_drained(files)
