import json

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import event, select

from app.api.deps.auth import UserAccessContext, get_current_user_access
from app.api.deps.content_runtime import get_managed_files
from app.api.routers.content_interfaces.content_diagnostics import router
from app.core.db import get_db
from app.models.orm import ContentParseReport, ContentSource, LibraryEntry, SourceItem
from app.services.content.index.content_index_query_service import (
    list_indexed_epub_catalog,
)
from app.services.content.reading.epub_parse_reports import attach_parse_report


@pytest.mark.asyncio
async def test_diagnostic_report_access_is_explicit_and_bound_to_item_and_revision(
    db_session,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        item_type="book",
        title="Book",
        status="active",
        active_epub_artifact_key="a" * 64,
    )
    db_session.add(item)
    await db_session.flush()
    report = {
        "quality_status": "degraded",
        "warnings": ["image"],
        "metrics": {"useful_unit_count": 2},
    }
    detail = {"source_format": "epub"}
    await attach_parse_report(
        db_session, item, detail, report, revision="a" * 64, operation_key="index:test"
    )
    item.detail_json = detail
    await db_session.flush()
    app = FastAPI()
    app.include_router(router)
    access = UserAccessContext("operator", True)

    async def db():
        yield db_session

    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current_user_access] = lambda: access
    app.dependency_overrides[get_managed_files] = lambda: None
    async with AsyncClient(
        transport=ASGITransport(app), base_url="http://test"
    ) as client:
        path = "/api/content/diagnostics/epub-parse-report"
        history = {"item_id": item.id, "report_id": detail["epub_parse_report_id"]}
        access = UserAccessContext("member", False)
        assert (await client.get(path, params=history)).status_code == 403
        access = UserAccessContext("operator", True)
        for params in (
            {"item_id": item.id},
            {**history, "document_revision": "a" * 64},
            {"item_id": item.id, "report_id": "invalid"},
        ):
            assert (await client.get(path, params=params)).status_code == 422
        assert (
            await client.get(path, params={**history, "item_id": item.id + 1})
        ).status_code == 404
        assert (
            await client.get(
                path, params={"item_id": item.id, "document_revision": "b" * 64}
            )
        ).status_code == 409
        for params in (history, {"item_id": item.id, "document_revision": "a" * 64}):
            response = await client.get(path, params=params)
            assert response.status_code == 200
            assert response.json() == report
            assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.asyncio
async def test_epub_catalog_selects_summaries_without_hydrating_report_or_alias_graph(
    db_session,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        item_type="book",
        title="Book",
        status="active",
        active_epub_artifact_key="a" * 64,
        cover_url="https://example.test/cover.jpg",
        detail_json={
            "source_format": "epub",
            "local_book_id": "book",
            "filename": "book.epub",
            "index_status": "indexed",
            "epub_parse_quality_status": "degraded",
            "epub_parse_warning_count": 2,
            "epub_parse_report": {"large": "x" * 1024**2},
            "epub_unit_aliases": {"large": "y" * 1024**2},
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        LibraryEntry(user_id="alice", source_item_id=item.id, status="active")
    )
    await db_session.flush()
    statements = []

    def trace(_conn, _cursor, _sql, _params, context, _many):
        statements.append(context.compiled.statement)

    engine = db_session.bind.engine.sync_engine
    event.listen(engine, "before_cursor_execute", trace)
    try:
        catalog = await list_indexed_epub_catalog(db_session, "alice")
        assert await list_indexed_epub_catalog(db_session, "bob") == []
    finally:
        event.remove(engine, "before_cursor_execute", trace)
    assert len(catalog) == 1
    assert catalog[0]["id"] == "book"
    assert catalog[0]["cover_url"] == "https://example.test/cover.jpg"
    assert catalog[0]["epub_parse_warning_count"] == 2
    assert "epub_parse_report" not in catalog[0]
    assert len(json.dumps(catalog)) < 2048
    for statement in statements:
        assert not any(
            column is SourceItem.__table__.c.detail_json
            for column in statement.selected_columns
        )
        assert "epub_unit_aliases" not in statement.compile().params.values()
        assert "epub_parse_report" not in statement.compile().params.values()
    assert await db_session.scalar(select(ContentParseReport.id)) is None
