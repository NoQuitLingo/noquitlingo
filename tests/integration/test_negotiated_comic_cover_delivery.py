# ruff: noqa: F811 -- shared SQLite/opt-in PostgreSQL fixture
"""Prepared Comic covers use the existing retained-delivery/authentication owner."""

from hashlib import sha256
import shutil
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest
import pytest_asyncio
from sqlalchemy import delete, select

from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublicationUnit
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    withdraw_content_entry,
)
from app.services.content.core.cover_resource_service import build_shelf_cover_resource
from tests.integration.test_comic_managed_import import (
    activate,
    candidate_input,
    publish_scope,
)
from tests.integration.test_content_delivery import (
    PREFIX,
    delivery,  # noqa: F401
    user_headers,
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_negotiated_cover_delivery import (
    ACCEPT,
    MEDIA_TYPE,
    private_cover,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def comic_cover(delivery, tmp_path):
    rt = delivery
    async with rt.sessions() as db:
        item = SourceItem(
            source_db_id=rt.source_id,
            item_id="managed-comic-cover",
            title="Comic",
            item_type="comic_book",
            status="processing",
        )
        db.add(item)
        await db.commit()
    harness = (rt.files, rt.sessions, (rt.source_id, item.id), rt.provider)
    source, output, summary, _ = await candidate_input(harness, tmp_path)
    async with publish_scope(harness, source, output, summary) as candidate:
        publication = await activate(
            rt.sessions, item.id, candidate, user=str(rt.users[0].id)
        )
        manifest, spec = candidate.manifest, candidate.spec
    async with rt.sessions() as db:
        item = await get_source_item_content(db, item.id)
        item.detail_json = {**item.detail_json, "storage_mode": "managed"}
        await db.commit()
        cover = build_shelf_cover_resource(item, include_cover=True)
    source.unlink()
    shutil.rmtree(output)
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    return SimpleNamespace(
        item_id=item.id,
        revision=summary.revision,
        publication_id=publication,
        spec=spec,
        manifest=manifest,
        cover=cover,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["local", "b2"], indirect=True)
async def test_comic_prepared_variants_are_retained_without_legacy_or_preparation(
    delivery, comic_cover, monkeypatch
):
    rt, comic = delivery, comic_cover
    headers = user_headers(rt.users[0])

    def forbidden(*args, **kwargs):
        pytest.fail("Prepared cover delivery must not materialize a source")

    monkeypatch.setattr(rt.files, "materialize", forbidden)
    for variant, url in (
        ("cover-thumb", comic.cover.thumbnail_url),
        ("cover-large", comic.cover.image_url),
    ):
        response = await rt.client.get(url, headers=headers)
        assert response.status_code == 200, response.text
        private_cover(response)
        assert response.headers["content-type"] == "image/webp"
        assert response.headers["x-noquitlingo-content-key"] == (
            f"book-cover/{comic.item_id}/{variant}"
        )
        assert response.headers["x-noquitlingo-content-revision"] == comic.revision
        expected = dict(comic.manifest.metadata.cover_variants.images())[variant]
        assert sha256(response.content).hexdigest() == expected.sha256
        rt.provider.calls.clear()
        for method, extra, status in (
            ("HEAD", {}, 200),
            ("GET", {"If-None-Match": response.headers["etag"]}, 304),
        ):
            metadata = await rt.client.request(
                method, url, headers={**headers, ACCEPT: "v3", **extra}
            )
            assert metadata.status_code == status and not metadata.content
            private_cover(metadata)
            assert metadata.headers["etag"] == response.headers["etag"]
        assert not rt.provider.calls
        negotiated = await rt.client.get(url, headers={**headers, ACCEPT: "v3"})
        private_cover(negotiated)
        assert negotiated.status_code == 200
        if rt.backend == "local":
            assert negotiated.content == response.content
        else:
            assert negotiated.headers["content-type"] == MEDIA_TYPE
            grant = negotiated.json()
            assert grant["selection"] == {
                "kind": "book-cover",
                "item_id": comic.item_id,
                "variant": variant,
                "revision": comic.revision,
            }
            assert grant["read"]["authorization"] == "capability"
            fallback = await rt.client.get(grant["server"]["url"], headers=headers)
            assert fallback.status_code == 200 and fallback.content == response.content
            assert fallback.headers["x-noquitlingo-local-retention"] == "v1"
        assert not rt.files._readers and rt.engine.pool.checkedout() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "foreign",
        "withdrawn",
        "document",
        "unit-missing",
        "unit-inactive",
        "unit-revision",
        "unit-alias",
        "unit-resource",
    ],
)
async def test_comic_cover_rechecks_live_single_unit_before_bytes_or_conditionals(
    delivery, comic_cover, change
):
    rt, comic = delivery, comic_cover
    headers = user_headers(rt.users[0])
    warm = await rt.client.get(comic.cover.thumbnail_url, headers=headers)
    assert warm.status_code == 200
    negotiated = await rt.client.get(
        comic.cover.thumbnail_url, headers={**headers, ACCEPT: "v3"}
    )
    assert negotiated.status_code == 200
    fallback = negotiated.json()["server"]["url"]
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    async with rt.sessions() as db:
        item = await get_source_item_content(db, comic.item_id)
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == item.id)
            .options(source_unit_content_options())
        )
        if change == "foreign":
            headers = user_headers(rt.users[2])
        elif change == "withdrawn":
            await withdraw_content_entry(
                db, item_id=item.id, user_id=str(rt.users[0].id)
            )
        elif change == "document":
            item.detail_json = {
                **item.detail_json,
                "document_revision": "sha256:" + "f" * 64,
            }
        elif change == "unit-missing":
            await db.execute(delete(SourceItemUnit).where(SourceItemUnit.id == unit.id))
        elif change == "unit-inactive":
            unit.status = "inactive"
        elif change == "unit-revision":
            unit.detail_json = {
                **unit.detail_json,
                "document_revision": "sha256:" + "f" * 64,
            }
        elif change == "unit-alias":
            unit.source_id = "comic:different-alias:0"
        else:
            mapping = await db.scalar(
                select(ContentPublicationUnit).where(
                    ContentPublicationUnit.publication_id == comic.publication_id
                )
            )
            mapping.resource_key = "cover-thumb"
        await db.commit()
    for url in (comic.cover.thumbnail_url, fallback):
        for method, extra in (
            ("GET", {}),
            ("HEAD", {}),
            ("GET", {"If-None-Match": warm.headers["etag"], ACCEPT: "v3"}),
            ("HEAD", {"If-None-Match": "*", ACCEPT: "v3"}),
        ):
            denied = await rt.client.request(method, url, headers={**headers, **extra})
            assert denied.status_code == 404, denied.text
            assert denied.headers["cache-control"] == "private, no-store"
            assert "x-noquitlingo-local-retention" not in denied.headers
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_same_document_replacement_rejects_old_cover_validator(
    delivery, comic_cover
):
    rt, comic = delivery, comic_cover
    headers = {**user_headers(rt.users[0]), ACCEPT: "v3"}
    grant = (await rt.client.get(comic.cover.thumbnail_url, headers=headers)).json()
    async with rt.sessions() as db:
        replacement = await prepare_content_publication(
            db,
            item_id=comic.item_id,
            operation_key="comic-cover-replacement",
            spec=comic.spec.model_copy(update={"build_fingerprint": "b" * 64}),
        )
        await activate_content_publication(
            db,
            item_id=comic.item_id,
            publication_id=replacement,
            user_id=str(rt.users[0].id),
        )
        await db.commit()
    query = urlencode({"revision": comic.revision, "validator": grant["validator"]})
    exact = f"{PREFIX}/cover/{comic.item_id}/cover-thumb?{query}"
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    for url in (exact, grant["server"]["url"]):
        for method in ("GET", "HEAD"):
            stale = await rt.client.request(
                method, url, headers={**headers, "If-None-Match": "*"}
            )
            assert stale.status_code == 409
            assert stale.headers["cache-control"] == "private, no-store"
    assert not rt.provider.calls and not rt.provider.signings
    current = await rt.client.get(comic.cover.thumbnail_url, headers=headers)
    assert current.status_code == 200
    assert current.json()["selection"]["revision"] == comic.revision
    assert current.json()["validator"] != grant["validator"]
