# ruff: noqa: F811 -- shared parameterized fixture owners
"""Real product routes read packed EPUB units and exact images, not local archives."""

import gzip
import hashlib
import json
from urllib.parse import quote

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import select

from app.api.routers.content_interfaces import content_bundle
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.core.content_publications import (
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.index.content_index_query_service import (
    resolve_indexed_epub_unit_resource,
)
from app.services.content_providers.epub.artifact_codec import artifact_from_envelope
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_reading_upload import reading_upload, uploaded  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_epub_import_builder import image_book
from tests.helpers.local_retention import (
    assert_ephemeral,
    assert_not_retained,
    assert_retained,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("alternate_codec", [False, True])
async def test_packed_chapter_and_image_routes_preserve_projection_without_sources(
    reading_upload, tmp_path, monkeypatch, alternate_codec
):
    module, files, sessions, store, provider = reading_upload
    source, expected_image = image_book(
        tmp_path / "source.epub", alternate_codec=alternate_codec
    )
    accepted = await module.accept(
        user_id="alice", upload=uploaded("private.epub", source.read_bytes())
    )
    await module._process_asset(accepted.asset_id)
    source.unlink()
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        assert asset.status == "ready"
        item_id = asset.source_item_id
        source_ids = list(
            await db.scalars(
                select(SourceItemUnit.source_id)
                .where(SourceItemUnit.source_item_id == item_id)
                .order_by(SourceItemUnit.unit_index)
            )
        )
        indexed = await resolve_indexed_epub_unit_resource(
            db, source_ids[0], user_id="alice"
        )
        canonical = await resolve_content_resource(
            db, user_id="alice", item_id=item_id, resource_key="canonical"
        )
        selected = await resolve_content_resource(
            db, user_id="alice", item_id=item_id, source_id=source_ids[0]
        )
        package = await resolve_content_resource(
            db, user_id="alice", item_id=item_id, resource_key="package"
        )
        directory = await resolve_content_resource(
            db, user_id="alice", item_id=item_id, resource_key="resources"
        )
    # Whole canonical is an independent test oracle, never the ordinary route.
    encoded = await files.read_range(
        canonical.resource.object_id, start=0, end=canonical.object_size - 1
    )
    artifact = artifact_from_envelope(json.loads(gzip.decompress(encoded)))
    expected_bundle = EpubProvider()._bundle_from_load_result(
        EpubLoadResult(
            indexed.filename,
            artifact.package,
            artifact.articles,
            artifact.parse_report,
            artifact,
        ),
        file_ref=indexed.filename,
        requested_filename=indexed.filename,
        chapter_index=0,
    )
    expected = content_bundle._build_core_bundle_payload(
        expected_bundle, include_sentences=True
    )
    logical_image = next(
        block.image_path for block in expected_bundle.blocks if block.image_path
    )
    assert logical_image == "Images/封面.png"  # Existing OPF-relative block identity.
    image_key = hashlib.sha256(
        f"{artifact.package.opf_dir}/{logical_image}".encode("utf-8")
    ).hexdigest()
    expected["metadata"]["image_delivery_urls"] = {
        logical_image: (
            f"/api/content/delivery/image/{item_id}/images/{image_key}"
            f"?revision={indexed.artifact_key}"
        )
    }
    assert not list(store.incoming_root.iterdir())
    assert not list(store.managed_root.rglob("content.epub"))

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "managed chapter/image reads may not parse, scan, materialize or verify whole files"
        )

    monkeypatch.setattr(EpubProvider, "_load_epub", forbidden)
    monkeypatch.setattr(EpubProvider, "_load_access_epub", forbidden)
    monkeypatch.setattr(EpubProvider, "resolve_filename", forbidden)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    original = files.storage.read_range
    ranges = []

    def checked(receipt, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        ranges.append((receipt.sha256, kwargs["start"], kwargs["end"]))
        return original(receipt, **kwargs)

    monkeypatch.setattr(files.storage, "read_range", checked)
    app = product_app(module, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {"source_id": source_ids[0]}
        core = await client.get("/api/content/reading/core", params=query)
        assert core.status_code == 200, core.text
        from app.services.content.core.reading_cache_projection import (
            project_reading_core,
        )

        assert core.json() == project_reading_core(expected, source_ids[0]).model_dump(
            mode="json", exclude_none=True
        )
        retention = {
            "key": f"chapter-core/{quote(source_ids[0], safe='')}/core-sentences",
            "revision": indexed.artifact_key,
        }
        assert_retained(core, **retention)
        assert set(ranges) == {
            (
                selected.object_sha256,
                selected.resource.delivery.offset,
                selected.resource.delivery.offset
                + selected.resource.delivery.length
                - 1,
            ),
            (
                package.object_sha256,
                package.resource.delivery.offset,
                package.resource.delivery.offset + package.resource.delivery.length - 1,
            ),
            (directory.object_sha256, 0, directory.object_size - 1),
        }
        assert len(ranges) == 3  # No neighboring chapter, source, map or parse report.
        before = len(ranges)
        for endpoint in (
            "/api/content/reading/core",
            "/api/content/bundle",
            "/api/content/reading/state",
        ):
            warm = await client.get(endpoint, params=query)
            assert warm.status_code == 200, warm.text
            if endpoint == "/api/content/reading/core":
                assert_retained(warm, **retention, etag=core.headers["etag"])
            else:
                assert_ephemeral(warm)
            if endpoint != "/api/content/reading/state":
                assert (
                    warm.json()["metadata"]["image_delivery_urls"]
                    == expected["metadata"]["image_delivery_urls"]
                )
        assert len(ranges) == before
        for payload_key in ("blocks", "full_text", "sentences", "sentence_count"):
            bundle = await client.get("/api/content/bundle", params=query)
            assert bundle.json()[payload_key] == expected[payload_key]
        unchanged = await client.get(
            "/api/content/reading/core",
            params=query,
            headers={"If-None-Match": core.headers["etag"]},
        )
        assert unchanged.status_code == 304
        assert_retained(unchanged, **retention, etag=core.headers["etag"])
        image_path = next(
            block.image_path for block in expected_bundle.blocks if block.image_path
        )
        image_query = {
            **query,
            "path": image_path,
            "document_revision": indexed.artifact_key,
        }
        head = await client.head("/api/content/asset", params=image_query)
        assert head.status_code == 200 and head.content == b""
        assert int(head.headers["content-length"]) == len(expected_image)
        assert len(ranges) == before
        image = await client.get("/api/content/asset", params=image_query)
        assert image.status_code == 200, image.text
        assert image.content == expected_image
        assert len(ranges) == before + 1
        stale = await client.get(
            "/api/content/asset", params={**image_query, "document_revision": "f" * 64}
        )
        assert stale.status_code == 409
        for endpoint in (
            "/api/content/reading/core",
            "/api/content/bundle",
            "/api/content/reading/state",
            "/api/content/asset",
        ):
            foreign = await client.get(
                endpoint, params=image_query, headers={"x-user": "bob"}
            )
            assert foreign.status_code == 404, foreign.text
            assert_not_retained(foreign)
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=item_id, user_id="alice")
            await db.commit()
        before = len(ranges)
        for endpoint in (
            "/api/content/reading/core",
            "/api/content/bundle",
            "/api/content/reading/state",
            "/api/content/asset",
        ):
            revoked = await client.get(
                endpoint,
                params=image_query,
                headers={"If-None-Match": core.headers["etag"]},
            )
            assert revoked.status_code == 404, revoked.text
            assert_not_retained(revoked)
        assert len(ranges) == before
    assert not files._readers and files.read_cache._users == 0
    assert files.read_cache.used_bytes == files.read_cache._retained
