# ruff: noqa: F811 -- shared real SQL/storage fixture owners
"""Retained canonical preparation -> existing publication -> exact private reads.

This is the relocation prerequisite, not the later operator journal/cutover CLI.
The test installs the already indexed rows once and never calls index activation.
"""

from datetime import datetime, timezone
from functools import partial
import gzip
import hashlib
import shutil

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import select, text, update

from app.api.routers.content_interfaces import content_bundle
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.learning.learning_orm import ContentProgress
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.library_entries import include_verified_item
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading.epub_import_builder import PACK_NAME
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content.reading.epub_index_builder import (
    build_epub_artifact_index_candidate,
)
from app.services.content.reading.epub_relocation import build_epub_relocation_candidate
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.content.reading.managed_epub_read import resolve_managed_epub_read
from app.services.content_providers.epub.artifact_codec import (
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import fingerprint
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_epub_artifact_access import _build
from tests.test_epub_import_builder import image_book
from tests.test_epub_relocation_missing_images import MISSING_PATH, with_missing_image

pytestmark = pytest.mark.integration


async def retained_book(
    publications, tmp_path, *, alternate_codec=False, missing_image=False
):
    files, sessions, ids, _ = publications
    source, image = image_book(
        tmp_path / "retained.epub", alternate_codec=alternate_codec
    )
    identity = fingerprint(source)
    artifact = await files.work.run(_build, source)
    if missing_image:
        artifact = with_missing_image(artifact, referenced=True)
    filename = "retained-alias.epub"
    index = build_epub_artifact_index_candidate(artifact, filename=filename)
    encoded = b"".join(iter_artifact_envelope_bytes(artifact))
    canonical = tmp_path / "old-canonical.json.gz"
    canonical.write_bytes(gzip.compress(encoded, mtime=123))
    legacy = build_epub_source_id(artifact.source_item_id, 7, unit_model_version=2)
    aliases = build_epub_unit_alias_payload(
        [{**index.entries[0], "source_id": legacy, "unit_index": 7}],
        list(index.entries),
    )
    instant = datetime(2020, 3, 4, 5, 6, 7, tzinfo=timezone.utc)
    async with sessions.kw["bind"].begin() as connection:
        await connection.run_sync(ContentProgress.__table__.create, checkfirst=True)
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item.active_epub_artifact_key = artifact.artifact_key
        item.checksum = "sha256:" + identity.sha256
        item.detail_json = {
            "source_format": "epub",
            "local_book_id": "retained-local-identity",
            "filename": filename,
            "epub_filename": filename,
            "indexed_epub_book_id": artifact.source_item_id,
            "epub_unit_aliases": aliases,
            "operator_metadata": {"retained": True},
        }
        item.created_at = item.updated_at = instant
        for entry in index.entries:
            db.add(
                SourceItemUnit(
                    source_item_id=item.id,
                    created_at=instant,
                    updated_at=instant,
                    **entry,
                )
            )
        db.add(
            ContentProgress(
                user_id="alice",
                source_type="epub",
                source_id=index.entries[0]["source_id"],
                anchor_kind="sentence",
                anchor_index=1,
                created_at=instant,
                updated_at=instant,
                last_activity_at=instant,
            )
        )
        await db.flush()
        await include_verified_item(db, user_id="alice", item_id=item.id)
        await db.commit()
    expected = {}
    provider = EpubProvider()
    for entry in index.entries:
        bundle = provider._bundle_from_load_result(
            EpubLoadResult(
                filename,
                artifact.package,
                artifact.articles,
                artifact.parse_report,
                artifact,
            ),
            file_ref=filename,
            requested_filename=filename,
            chapter_index=entry["unit_index"],
        )
        payload = content_bundle._build_core_bundle_payload(
            bundle, include_sentences=True
        )
        # New transport hints are not old learning/content identity. Freeze their
        # expected binding independently of the relocation candidate.
        hints = {}
        for block in bundle.blocks:
            if block.image_path and block.image_path != MISSING_PATH:
                key = hashlib.sha256(
                    f"{artifact.package.opf_dir}/{block.image_path}".encode("utf-8")
                ).hexdigest()
                hints[block.image_path] = (
                    f"/api/content/delivery/image/{ids[1]}/images/{key}"
                    f"?revision={artifact.artifact_key}"
                )
        if hints:
            payload["metadata"]["image_delivery_urls"] = hints
        expected[entry["source_id"]] = project_reading_core(
            payload, entry["source_id"]
        ).model_dump(mode="json", exclude_none=True)
    return source, canonical, identity, artifact, index, image, expected, filename


async def preserved_rows(sessions, item_id):
    async with sessions() as db:
        item = dict(
            (
                await db.execute(
                    select(SourceItem.__table__).where(SourceItem.id == item_id)
                )
            )
            .one()
            ._mapping
        )
        detail = dict(item["detail_json"])
        detail.pop("storage_mode", None)
        item["detail_json"] = detail
        catalog = dict(item["catalog_metadata_json"])
        catalog.pop("storage_mode", None)
        item["catalog_metadata_json"] = catalog
        return (
            item,
            tuple(
                await db.execute(
                    select(SourceItemUnit.__table__).order_by(SourceItemUnit.id)
                )
            ),
            tuple(
                await db.execute(
                    select(ContentProgress.__table__).order_by(ContentProgress.id)
                )
            ),
            tuple(
                await db.execute(
                    text("SELECT * FROM retained_learning ORDER BY user_id")
                )
            ),
        )


def candidate_scope(files, sessions, source, identity, output, operation):
    return publish_epub_candidate(
        files,
        sessions,
        operation_key=operation,
        original_path=source,
        original_identity=identity,
        original_media_type="application/epub+zip",
        render_path=source,
        output_dir=output,
    )


async def activate_without_reindex(sessions, item_id, candidate, operation):
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=candidate.spec
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=None
        )
        # Publish/lock first: populate_existing must not discard an unflushed
        # physical-mode edit. Keep historical index timestamps explicitly.
        item = await get_source_item_content(db, item_id)
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id == item_id)
            .values(
                detail_json={**item.detail_json, "storage_mode": "managed"},
                updated_at=item.updated_at,
            )
        )
        await db.commit()
    async with sessions() as db:
        assert (await get_source_item_content(db, item_id)).detail_json[
            "storage_mode"
        ] == "managed"
    return publication_id


@pytest.mark.asyncio
@pytest.mark.parametrize("alternate_codec", [False, True])
@pytest.mark.parametrize("missing_image", [False, True])
async def test_retained_epub_publishes_without_reindex_and_reads_without_legacy_files(
    publications, tmp_path, monkeypatch, alternate_codec, missing_image
):
    files, sessions, ids, _ = publications
    (
        source,
        canonical,
        identity,
        artifact,
        index,
        image,
        expected,
        filename,
    ) = await retained_book(
        publications,
        tmp_path,
        alternate_codec=alternate_codec,
        missing_image=missing_image,
    )
    before = await preserved_rows(sessions, ids[1])
    old_canonical = canonical.read_bytes()
    output = tmp_path / "relocation"
    operation = "approved-retained-item"
    publish = files.storage.publish

    def checked_publish(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", checked_publish)
    await files.work.run(
        partial(
            build_epub_relocation_candidate,
            artifact_key=artifact.artifact_key,
            filename=filename,
            entries=index.entries,
            parse_quality_status=index.parse_quality_status,
            parse_report=dict(index.parse_report),
        ),
        canonical,
        source,
        output,
    )
    assert canonical.read_bytes() == old_canonical
    assert fingerprint(source) == identity
    assert gzip.decompress((output / PACK_NAME).read_bytes()) == gzip.decompress(
        old_canonical
    )
    async with candidate_scope(
        files, sessions, source, identity, output, operation
    ) as candidate:
        assert candidate.index.entries == index.entries
        publication_id = await activate_without_reindex(
            sessions, ids[1], candidate, operation
        )
    assert await preserved_rows(sessions, ids[1]) == before
    async with candidate_scope(
        files, sessions, source, identity, output, operation
    ) as replay:
        assert (
            await activate_without_reindex(sessions, ids[1], replay, operation)
            == publication_id
        )
    assert await preserved_rows(sessions, ids[1]) == before
    async with sessions() as db:
        source_read = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="source"
        )
        admitted = await resolve_managed_epub_read(
            db, user_id="alice", source_id=index.entries[0]["source_id"]
        )
        assert admitted is not None and admitted.indexed.managed_item_id == ids[1]
    # Simulate loss of old local inputs only after publication. The production
    # preparation/publisher never removes these operator-owned originals.
    source.unlink()
    canonical.unlink()
    shutil.rmtree(output)

    def forbidden(*args, **kwargs):
        raise AssertionError("relocated reads consulted legacy files or parser")

    for name in ("_load_epub", "_load_access_epub", "resolve_filename"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    monkeypatch.setattr(files, "materialize", forbidden)
    read_range = files.storage.read_range
    reads = []

    def checked_read(receipt, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        reads.append(receipt.sha256)
        return read_range(receipt, **kwargs)

    monkeypatch.setattr(files.storage, "read_range", checked_read)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, files, sessions)),
        base_url="http://test",
    ) as client:
        for source_id, oracle in expected.items():
            actual = await client.get(
                "/api/content/reading/core", params={"source_id": source_id}
            )
            assert actual.status_code == 200, actual.text
            assert actual.json() == oracle
        assert source_read.object_sha256 not in reads
        query = {
            "source_id": index.entries[0]["source_id"],
            "path": "Images/封面.png",
            "document_revision": artifact.artifact_key,
        }
        head = await client.head("/api/content/asset", params=query)
        assert head.status_code == 200 and head.content == b""
        assert int(head.headers["content-length"]) == len(image)
        actual = await client.get("/api/content/asset", params=query)
        assert actual.status_code == 200 and actual.content == image
        if missing_image:
            previous = len(reads)
            for alias in (MISSING_PATH, "Images/absent.png", "absent.png"):
                for method in ("GET", "HEAD"):
                    missing = await client.request(
                        method, "/api/content/asset", params={**query, "path": alias}
                    )
                    assert missing.status_code == 404
            assert len(reads) == previous  # No fabricated mapping or provider fallback.
        foreign = await client.get(
            "/api/content/asset", params=query, headers={"x-user": "bob"}
        )
        assert foreign.status_code == 404
        async with sessions() as db:
            await withdraw_content_entry(db, user_id="alice", item_id=ids[1])
            await db.commit()
        previous = len(reads)
        denied = await client.get(
            "/api/content/reading/core", params={"source_id": query["source_id"]}
        )
        assert denied.status_code == 404
        assert len(reads) == previous
    assert await preserved_rows(sessions, ids[1]) == before
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
async def test_prepared_relocation_transaction_failure_preserves_legacy_state(
    publications, tmp_path
):
    files, sessions, ids, _ = publications
    source, canonical, identity, artifact, index, _, _, filename = await retained_book(
        publications, tmp_path
    )
    before = await preserved_rows(sessions, ids[1])
    output = tmp_path / "relocation"
    await files.work.run(
        partial(
            build_epub_relocation_candidate,
            artifact_key=artifact.artifact_key,
            filename=filename,
            entries=index.entries,
            parse_quality_status=index.parse_quality_status,
            parse_report=dict(index.parse_report),
        ),
        canonical,
        source,
        output,
    )
    with pytest.raises(RuntimeError, match="injected relocation rollback"):
        async with candidate_scope(
            files, sessions, source, identity, output, "rollback-test"
        ) as candidate:
            async with sessions() as db:
                if db.get_bind().dialect.name == "sqlite":
                    await begin_sqlite_write(db)
                publication_id = await prepare_content_publication(
                    db,
                    item_id=ids[1],
                    operation_key="rollback-test",
                    spec=candidate.spec,
                )
                await activate_content_publication(
                    db, item_id=ids[1], publication_id=publication_id, user_id=None
                )
                raise RuntimeError("injected relocation rollback")
    assert await preserved_rows(sessions, ids[1]) == before
    assert fingerprint(source) == identity and canonical.is_file()
    async with sessions() as db:
        assert (await db.scalars(select(ContentPublication))).all() == []
        item = await get_source_item_content(db, ids[1])
        assert "storage_mode" not in item.detail_json
    assert not files._readers and sessions.kw["bind"].pool.checkedout() == 0
