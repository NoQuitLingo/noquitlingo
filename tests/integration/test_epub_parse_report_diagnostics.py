# ruff: noqa: F811 -- shared isolated SQL/storage fixture
import gzip
import json

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import func, select

from app.api.deps.auth import UserAccessContext, get_current_user_access
from app.api.deps.content_runtime import get_managed_files
from app.api.routers.content_interfaces.content_diagnostics import router
from app.core.db import get_db
from app.models.orm import ContentParseReport
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.reading.epub_import_builder import INDEX_NAME, PACK_NAME
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_epub_managed_import import (
    activate,
    prepare_input,
    publication_scope,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_diagnostic_reads_existing_report_resource_without_a_second_database_body(
    publications, tmp_path
):
    files, sessions, ids, _ = publications
    scratch = tmp_path / "diagnostic-work"
    scratch.mkdir()
    budget = DiskBudget(scratch, total_bytes=128 * 1024**2, min_free_bytes=0)
    files.workspaces = StorageWorkspaces(scratch / "preparation", budget, files.work)
    source, _, identity, output = await prepare_input(publications, tmp_path)
    index_report = json.loads((output / INDEX_NAME).read_bytes())["parse_report"]
    expected = json.loads(gzip.decompress((output / PACK_NAME).read_bytes()))[
        "payload"
    ]["parse_report"]
    async with publication_scope(publications, source, identity, output) as candidate:
        await activate(sessions, ids[1], candidate)
        revision = candidate.spec.revision
    # Canonical bytes exclude their own address; the publication revision binds
    # that field without a self-referential artifact hash.
    assert index_report == {**expected, "artifact_key": revision}
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        assert "epub_parse_report" not in item.detail_json
        assert "epub_parse_report_id" not in item.detail_json
        assert item.detail_json["epub_parse_warning_count"] == len(
            expected.get("warnings", [])
        )
        assert (
            await db.scalar(select(func.count()).select_from(ContentParseReport)) == 0
        )
    app = FastAPI()
    app.include_router(router)

    async def db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current_user_access] = lambda: UserAccessContext(
        "alice", True
    )
    app.dependency_overrides[get_managed_files] = lambda: files
    async with AsyncClient(
        transport=ASGITransport(app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/diagnostics/epub-parse-report",
            params={"item_id": ids[1], "document_revision": revision},
        )
        assert response.status_code == 200
        assert response.json() == expected
        assert "private" in response.headers["cache-control"]
    assert budget.used_bytes == files.read_cache.used_bytes == 0
