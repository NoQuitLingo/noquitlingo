import pytest
from fastapi import FastAPI, Header, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.api.routers.content_interfaces import library_entries as route
from app.app_factory import register_exception_handlers
from app.models.orm import ContentProgress, ContentSource, LibraryEntry, SourceItem
from tests.helpers.content_upload_fixtures import create_content_upload_runtime


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind,source_type,item_type,format_name",
    [
        ("reading", "reading", "book", "epub"),
        ("reading", "reading", "book", "pdf"),
        ("comic", "visual-reading", "comic_book", "cbz"),
        ("audiobook", "audiobook", "audiobook_book", "audiobook"),
    ],
)
async def test_http_removal_is_private_idempotent_and_retains_learning(
    tmp_path,
    kind,
    source_type,
    item_type,
    format_name,
):
    runtime = await create_content_upload_runtime(tmp_path)
    try:
        async with runtime.session_factory() as db:
            source = ContentSource(
                source_id=f"builtin:{source_type}:local",
                source_type=source_type,
                title="Library",
                status="active",
            )
            db.add(source)
            await db.flush()
            for name, owners in (
                ("shared", ("alice", "bob")),
                ("foreign", ("bob",)),
                ("unassigned", ()),
            ):
                item = SourceItem(
                    source_db_id=source.id,
                    item_id=name,
                    title=name,
                    item_type=item_type,
                    status="active",
                    detail_json={"source_format": format_name},
                )
                db.add(item)
                await db.flush()
                db.add_all(
                    [
                        LibraryEntry(user_id=user, source_item_id=item.id)
                        for user in owners
                    ]
                )
                if name == "shared":
                    shared_id = item.id
            db.add(
                ContentProgress(
                    user_id="alice",
                    source_type="epub",
                    source_id="epub:shared:0",
                    anchor_kind="sentence",
                    anchor_index=13,
                )
            )
            await db.commit()
        app = FastAPI()
        register_exception_handlers(app)
        app.include_router(route.router)

        async def user(x_test_user: str | None = Header(default=None)):
            if not x_test_user:
                raise HTTPException(401)
            return x_test_user

        app.dependency_overrides[route.get_current_user_id] = user
        app.dependency_overrides[route.get_async_session_factory] = lambda: (
            runtime.session_factory
        )
        path = f"/api/content/library-entries/{kind}/shared"
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.delete(path)).status_code == 401
            for denied in ("foreign", "unassigned", "unknown"):
                response = await client.delete(
                    f"/api/content/library-entries/{kind}/{denied}",
                    headers={"x-test-user": "alice"},
                )
                assert response.status_code == 404
            assert (
                await client.delete(path, headers={"x-test-user": "admin"})
            ).status_code == 404
            removed = await client.delete(path, headers={"x-test-user": "alice"})
            assert removed.status_code == 200, removed.text
            assert removed.json()["learning_data_retained"] is True
            assert removed.json()["removed_at"].endswith("Z")
            assert removed.headers["cache-control"] == "private, no-store"
            again = await client.delete(path, headers={"x-test-user": "alice"})
            assert again.json() == removed.json()
        async with runtime.session_factory() as db:
            assert dict(
                (
                    await db.execute(
                        select(LibraryEntry.user_id, LibraryEntry.status).where(
                            LibraryEntry.source_item_id == shared_id
                        )
                    )
                ).all()
            ) == {"alice": "removed", "bob": "active"}
            assert await db.scalar(select(ContentProgress.anchor_index)) == 13
            assert await db.scalar(select(func.count()).select_from(SourceItem)) == 3
            assert (await db.get(SourceItem, shared_id)).status == "active"
    finally:
        await runtime.close()
