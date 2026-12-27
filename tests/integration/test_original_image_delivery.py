# ruff: noqa: F811 -- reuse the delivery and SQL dialect fixtures
"""Live original-image transport, real SQL/receipts, only the S3 SDK is fake."""

import asyncio
from dataclasses import replace
from datetime import timedelta
import gzip
from hashlib import sha256
from io import BytesIO
from random import Random
from threading import Event
from types import SimpleNamespace
from urllib.parse import urlencode
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import jwt
from PIL import Image
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
)
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core import content_delivery
from app.services.content.core.content_delivery import ContentDelivery
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    withdraw_content_entry,
)
from app.services.content.core.zip_members import ZipMemberArchive, ZipMemberLimits
from app.services.core import auth
from app.services.core.source_id import build_epub_source_id
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_content_delivery import (
    BACKEND_SECRET,
    PREFIX,
    assert_private,
    assert_signed_ticket,
    delivery,  # noqa: F401
    resolved,
    user_headers,
)
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401

pytestmark = pytest.mark.integration
LIMIT = 2 * 1024**2
ACCEPT = "X-NoQuitLingo-Accept-Delivery"
MEDIA_TYPE = "application/vnd.noquitlingo.delivery+json"


def server_only(rt):
    owner = ContentDelivery(
        rt.files,
        rt.sessions,
        rt.config.model_copy(update={"CONTENT_DELIVERY_BACKEND": "server"}),
    )
    rt.owners.append(owner)
    rt.owner = rt.app.state.content_runtime.delivery = owner


@pytest_asyncio.fixture(loop_scope="function")
async def library_database(shared_database):
    """Reuse schema ownership/PG safety, exercising every new flow with pool=1."""
    original, _ = shared_database
    options = {}
    if original.dialect.name == "postgresql":
        async with original.connect() as connection:
            schema = await connection.scalar(text("SELECT current_schema()"))
        options = {
            "server_settings": {"search_path": schema, "statement_timeout": "10000"}
        }
    engine = create_async_engine(
        original.url, pool_size=1, max_overflow=0, connect_args=options
    )
    if original.dialect.name == "sqlite":
        install_sqlite_pragmas(engine, database_url=str(original.url))
    try:
        yield (
            engine,
            async_sessionmaker(engine, expire_on_commit=False, autoflush=False),
        )
    finally:
        await engine.dispose()


@pytest_asyncio.fixture(loop_scope="function")
async def image_runtime(delivery):
    delivery.files.workspaces = StorageWorkspaces(
        delivery.root / "image-responses",
        DiskBudget(delivery.root, total_bytes=128 * 1024**2, min_free_bytes=0),
        delivery.files.work,
    )
    return delivery


def pixels(media="image/png"):
    output = BytesIO()
    with Image.new("RGB", (64, 80), "teal") as image:
        image.save(
            output,
            format={
                "image/png": "PNG",
                "image/jpeg": "JPEG",
                "image/webp": "WEBP",
                "image/gif": "GIF",
            }[media],
        )
    return output.getvalue()


async def publish_image(
    rt, *, kind="comic", packing="deflate", media="image/png", payload=None
):
    """Reuse runtime/auth/receipt harness; import-qualify one exact ZIP image map.

    Lightweight EPUB context maps are not read by this transport. A sparse unit
    index deliberately proves image admission does not invent chapter zero.
    """
    payload = pixels(media) if payload is None else payload
    operation = "image-delivery-" + uuid4().hex
    source = rt.root / (operation + ".zip")
    name = "private/原始-image.bin"
    with ZipFile(
        source, "w", compression=ZIP_STORED if packing == "stored" else ZIP_DEFLATED
    ) as archive:
        archive.writestr("unrelated.txt", b"not part of the selected image")
        archive.writestr(name, payload)
    member = WholeObjectDelivery()
    if packing != "whole":
        with ZipMemberArchive(
            source, limits=ZipMemberLimits(10, 64 * 1024**2, 65 * 1024**2, 10000)
        ) as archive:
            member = archive.qualify(name)
        assert member is not None
    variant = (
        "pages/0" if kind == "comic" else "images/" + sha256(name.encode()).hexdigest()
    )
    fragment = gzip.compress(b"{}", mtime=0)
    objects = {}
    for key, data in {
        "source": source.read_bytes(),
        "resources": b"{}",
        **({"image": payload} if packing == "whole" else {}),
        **({"canonical": fragment * 3, "map": b"{}"} if kind == "epub" else {}),
    }.items():
        path = rt.root / (operation + "-" + key)
        path.write_bytes(data)
        objects[key] = await rt.files.publish(
            path,
            operation_key=operation + "/" + key,
            content_type="application/octet-stream",
        )
    image_object = objects["image" if packing == "whole" else "source"]
    revision = (
        "sha256:" + objects["source"].receipt.sha256
        if kind == "comic"
        else objects["canonical"].receipt.sha256
    )
    reference = "original-" + uuid4().hex
    source_id = (
        f"comic:{reference}:0"
        if kind == "comic"
        else build_epub_source_id(reference, 7)
    )
    async with rt.sessions() as db:
        source_db_id = rt.source_id
        if kind == "comic":
            source_row = await db.scalar(
                select(ContentSource).where(
                    ContentSource.source_id == "builtin:visual-reading:local"
                )
            )
            if source_row is None:
                source_row = ContentSource(
                    source_id="builtin:visual-reading:local",
                    source_type="visual-reading",
                    title="Comics",
                    status="active",
                )
                db.add(source_row)
                await db.flush()
            source_db_id = source_row.id
        item = SourceItem(
            source_db_id=source_db_id,
            item_id=reference,
            title="Original images",
            item_type="comic_book" if kind == "comic" else "book",
            status="active",
            checksum=revision,
            active_epub_artifact_key=revision if kind == "epub" else None,
            detail_json={
                "storage_mode": "managed",
                "source_format": kind,
                "document_revision": revision,
            },
        )
        db.add(item)
        await db.flush()
        db.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id=source_id,
                source_type=kind,
                unit_index=0 if kind == "comic" else 7,
                title="Indexed unit",
                progress_unit="page" if kind == "comic" else "sentence",
                progress_total=1,
                status="active",
                detail_json={
                    "document_revision" if kind == "comic" else "artifact_key": revision
                },
            )
        )
        await db.flush()
        resources = [
            ContentResourceSpec(
                key="source",
                role="source",
                object_id=objects["source"].object_id,
                media_type="application/zip",
                delivery=WholeObjectDelivery(),
            ),
            ContentResourceSpec(
                key="resources",
                role="resource_manifest",
                object_id=objects["resources"].object_id,
                media_type="application/json",
                delivery=WholeObjectDelivery(),
            ),
            ContentResourceSpec(
                key=variant,
                role="image",
                object_id=image_object.object_id,
                media_type=media,
                delivery=member,
            ),
        ]
        if kind == "epub":
            resources.extend(
                [
                    ContentResourceSpec(
                        key="canonical",
                        role="canonical",
                        object_id=objects["canonical"].object_id,
                        media_type="application/gzip",
                        delivery=WholeObjectDelivery(),
                    ),
                    ContentResourceSpec(
                        key="map",
                        role="member_map",
                        object_id=objects["map"].object_id,
                        media_type="application/json",
                        delivery=WholeObjectDelivery(),
                    ),
                ]
            )
            for i, (key, role) in enumerate(
                (
                    ("package", "package"),
                    ("report", "parse_report"),
                    ("chapters/7", "chapter"),
                )
            ):
                resources.append(
                    ContentResourceSpec(
                        key=key,
                        role=role,
                        object_id=objects["canonical"].object_id,
                        media_type="application/json",
                        delivery=GzipMemberDelivery(
                            offset=i * len(fragment),
                            length=len(fragment),
                            decoded_length=2,
                            sha256=sha256(b"{}").hexdigest(),
                        ),
                    )
                )
        spec = ContentPublicationSpec(
            kind=kind,
            revision=revision,
            build_fingerprint="a" * 64,
            resources=tuple(resources),
            units=(
                ContentUnitSpec(
                    source_id=source_id,
                    unit_index=0 if kind == "comic" else 7,
                    resource_key="resources" if kind == "comic" else "chapters/7",
                ),
            ),
        )
        publication = await prepare_content_publication(
            db, item_id=item.id, operation_key=operation, spec=spec
        )
        for key in objects:
            await rt.files.release_publication(db, operation + "/" + key)
        await activate_content_publication(
            db, item_id=item.id, publication_id=publication, user_id=str(rt.users[0].id)
        )
        await db.commit()
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    return SimpleNamespace(
        item_id=item.id,
        variant=variant,
        revision=revision,
        payload=payload,
        member=member,
        image_object=image_object,
        objects=objects,
        publication_id=publication,
        source_id=source_id,
        source_db_id=source_db_id,
        spec=spec,
    )


def image_url(image, **query):
    return f"{PREFIX}/image/{image.item_id}/{image.variant}?" + urlencode(
        {"revision": image.revision, **query}
    )


def private_image(response):
    assert_private(response)
    assert ACCEPT.lower() in {
        value.strip().lower() for value in response.headers["vary"].split(",")
    }
    assert "location" not in response.headers


def released(rt):
    assert (
        rt.engine.pool.checkedout() == 0
        and not rt.files._readers
        and not rt.owner._operations
    )
    assert rt.files.workspaces.budget.used_bytes == 0
    assert not list(rt.files.workspaces.root.iterdir())


def forbidden(*args, **kwargs):
    pytest.fail(
        "original delivery must not resolve again, hydrate, read a manifest or decode pixels"
    )


def forbid_legacy(rt, monkeypatch):
    from app.services.content.comic import managed_comic_read
    from app.services.content_providers.epub_provider import EpubProvider

    monkeypatch.setattr(rt.files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    monkeypatch.setattr(managed_comic_read, "_manifest", forbidden)
    monkeypatch.setattr(managed_comic_read, "_display_image", forbidden)
    monkeypatch.setattr(EpubProvider, "resolve_filename", forbidden)
    monkeypatch.setattr(Image, "open", forbidden)


async def resolve_image(rt, image, *, headers=None, **fields):
    return await rt.client.post(
        PREFIX + "/resolve",
        headers=user_headers(rt.users[0]) if headers is None else headers,
        json={
            "selection": {
                "kind": "original-image",
                "item_id": image.item_id,
                "variant": image.variant,
            },
            **fields,
        },
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["local", "s3", "b2"], indirect=True)
@pytest.mark.parametrize("kind", ["epub", "comic"])
@pytest.mark.parametrize("packing", ["whole", "stored", "deflate"])
async def test_server_original_is_one_admission_no_resolver_or_optional_optimization(
    image_runtime, monkeypatch, kind, packing
):
    rt = image_runtime
    image = await publish_image(rt, kind=kind, packing=packing)
    if rt.backend == "b2":
        server_only(rt)
    forbid_legacy(rt, monkeypatch)
    monkeypatch.setattr(rt.owner, "resolve", forbidden)
    monkeypatch.setattr(rt.owner, "server_response", forbidden)
    monkeypatch.setattr(rt.owner.security, "mint", forbidden)
    original = content_delivery.resolve_content_resource
    selections = []

    async def counted(*args, **kwargs):
        selections.append(kwargs)
        return await original(*args, **kwargs)

    monkeypatch.setattr(content_delivery, "resolve_content_resource", counted)
    for extra in ({}, {ACCEPT: "v3"}):
        selections.clear()
        rt.provider.calls.clear()
        response = await rt.client.get(
            image_url(image), headers={**user_headers(rt.users[0]), **extra}
        )
        private_image(response)
        assert response.status_code == 200 and response.content == image.payload
        assert response.headers["content-type"] == "image/png"
        assert response.headers["content-encoding"] == "identity"
        assert response.headers["accept-ranges"] == (
            "bytes" if packing == "whole" else "none"
        )
        assert [s.get("resource_key") for s in selections] == (
            [image.variant] if kind == "epub" else [image.variant, None]
        )
        if kind == "comic":
            assert selections[1]["source_id"] == image.source_id
        assert [call[0] for call in rt.provider.calls] == (
            [] if rt.backend == "local" else ["get"]
        )
        released(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "comic"])
@pytest.mark.parametrize("packing", ["whole", "stored", "deflate"])
@pytest.mark.parametrize("media", ["image/jpeg", "image/png", "image/webp"])
@pytest.mark.parametrize("delivery", ["b2", "cos"], indirect=True)
async def test_negotiation_ticket_and_fallback_bind_exact_original_and_physical_receipt(
    image_runtime, monkeypatch, kind, packing, media
):
    rt = image_runtime
    image = await publish_image(rt, kind=kind, packing=packing, media=media)
    forbid_legacy(rt, monkeypatch)
    headers = user_headers(rt.users[0], expires=timedelta(seconds=120))
    verified = auth.verify_token(headers["Authorization"].removeprefix("Bearer "))
    response = await rt.client.get(image_url(image), headers={**headers, ACCEPT: "v3"})
    private_image(response)
    assert response.headers["content-type"] == MEDIA_TYPE
    result = resolved(response)
    assert result["selection"] == {
        "kind": "original-image",
        "item_id": image.item_id,
        "variant": image.variant,
        "revision": image.revision,
    }
    claims = rt.owner.security.verify(result["read"]["capability"])
    assert claims.token_version == 7
    assert claims.expires_at == result["read"]["expires_at"]
    assert 0 <= verified.expires_at - claims.expires_at <= 2
    ticket = assert_signed_ticket(
        rt, result, image.image_object.receipt, member=image.member
    )
    assert ticket.context is None and not rt.provider.calls
    rt.provider.signings.clear()  # Explicit resolution is a separate issuance.
    explicit = resolved(await resolve_image(rt, image))
    assert (
        explicit["selection"] == result["selection"]
        and explicit["validator"] == result["validator"]
    )
    assert_signed_ticket(rt, explicit, image.image_object.receipt, member=image.member)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Forced server/HEAD/304 must do no extra work.
    forced = resolved(await resolve_image(rt, image, preference="server"))
    assert forced["read"] == result["server"]
    assert not rt.provider.calls and not rt.provider.signings
    for url in (
        image_url(image, validator=result["validator"]),
        result["server"]["url"],
    ):
        for method, conditional in (
            ("HEAD", None),
            ("GET", 'W/"' + result["validator"] + '"'),
        ):
            response = await rt.client.request(
                method,
                url,
                headers={
                    **headers,
                    "Range": "bytes=1-7",
                    **({"If-None-Match": conditional} if conditional else {}),
                },
            )
            assert response.status_code == (
                304 if conditional else 206 if packing == "whole" else 200
            )
            assert not response.content
            assert response.headers["etag"] == '"' + result["validator"] + '"'
    assert not rt.provider.calls and not rt.provider.signings
    internal = ticket.authority.model_dump()
    assert internal["object_size"] == image.image_object.receipt.size_bytes
    assert internal["object_sha256"] == image.image_object.receipt.sha256
    assert internal["status_code"] == 200 and internal["body_length"] == len(
        image.payload
    )
    assert internal["cache_mode"] == "complete-image"
    assert internal["headers"]["Accept-Ranges"] == (
        "bytes" if packing == "whole" else "none"
    )
    assert internal["headers"]["Cache-Control"] == "private, max-age=0"
    assert internal["headers"]["X-NoQuitLingo-Local-Retention"] == "v1"
    assert internal["headers"]["Content-Encoding"] == "identity"
    assert internal["headers"]["X-Content-Type-Options"] == "nosniff"
    if packing != "whole":
        assert internal["representation"] == "zip-member-image-v1"
        assert internal["member"] == image.member.model_dump()
    else:
        assert (
            internal["representation"] == "whole-original-image-v1"
            and "member" not in internal
        )
    assert "Content-Range" not in internal["headers"]
    for method, condition in (
        ("GET", None),
        ("HEAD", None),
        ("GET", "*"),
        ("HEAD", "*"),
    ):
        rt.provider.calls.clear()
        fallback = await rt.client.request(
            method,
            result["server"]["url"],
            headers={
                **headers,
                "Range": "bytes=1-7",
                **({"If-None-Match": condition} if condition else {}),
            },
        )
        assert fallback.status_code == (
            304 if condition else 206 if packing == "whole" else 200
        )
        expected = (
            b""
            if condition or method == "HEAD"
            else image.payload[1:8]
            if packing == "whole"
            else image.payload
        )
        assert fallback.content == expected
        assert not rt.provider.signings
        if condition or method == "HEAD":
            assert not rt.provider.calls
        else:
            assert [call[0] for call in rt.provider.calls] == ["get"]
        assert (
            rt.owner.security.verify(result["read"]["capability"]).authority
            == ticket.authority
        )
    server = await rt.client.get(
        result["server"]["url"], headers={**headers, "Range": "bytes=1-7"}
    )
    assert server.status_code == (206 if packing == "whole" else 200)
    assert server.content == (
        image.payload[1:8] if packing == "whole" else image.payload
    )
    assert "member" not in response.text
    released(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "comic"])
@pytest.mark.parametrize("packing", ["whole", "deflate"])
@pytest.mark.parametrize("large", [False, True])
async def test_large_or_non_edge_media_remains_server_supported(
    image_runtime, kind, packing, large
):
    rt = image_runtime
    media = "image/png" if large else "image/gif"
    payload = pixels(media) + (Random(19).randbytes(LIMIT + 1) if large else b"")
    image = await publish_image(
        rt, kind=kind, packing=packing, media=media, payload=payload
    )
    result = resolved(await resolve_image(rt, image))
    assert result["read"] == result["server"]
    assert not rt.provider.calls and not rt.provider.signings
    response = await rt.client.get(
        image_url(image), headers={**user_headers(rt.users[0]), ACCEPT: "v3"}
    )
    private_image(response)
    assert response.status_code == 200 and response.content == payload
    assert response.headers["content-type"] == media
    assert not rt.provider.signings
    released(rt)


@pytest.mark.asyncio
async def test_transferred_and_decoded_edge_limits_are_independent(image_runtime):
    rt = image_runtime
    # Incompressible decoded size exactly at the ceiling yields a larger span.
    payload = Random(81).randbytes(LIMIT)
    image = await publish_image(rt, payload=payload)
    assert image.member.decoded_length == LIMIT and image.member.length > LIMIT
    result = resolved(await resolve_image(rt, image))
    assert result["read"] == result["server"]
    # Conversely a tiny compressed span cannot admit an oversized decoded image.
    image = await publish_image(rt, payload=pixels() + b"0" * LIMIT)
    assert image.member.length < LIMIT < image.member.decoded_length
    result = resolved(await resolve_image(rt, image))
    assert result["read"] == result["server"]
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status",
    [
        ("withdrawn", 404),
        ("foreign", 404),
        ("inactive-account", 401),
        ("epoch", 401),
        ("inactive-source", 404),
        ("inactive-item", 404),
        ("inactive-unit", 404),
        ("unmanaged", 404),
        ("stale-unit", 404),
        ("stale-index", 404),
        ("revision", 409),
        ("validator", 409),
        ("replaced", 409),
    ],
)
async def test_all_original_reads_recheck_live_admission_before_conditionals(
    image_runtime, change, status
):
    rt = image_runtime
    image = await publish_image(rt)
    result = resolved(await resolve_image(rt, image))
    assert_signed_ticket(rt, result, image.image_object.receipt, member=image.member)
    assert not rt.provider.calls
    rt.provider.signings.clear()
    headers = user_headers(rt.users[0])
    warm = await rt.client.get(image_url(image), headers=headers)
    assert warm.content == image.payload
    assert not rt.provider.signings
    rt.provider.calls.clear()  # Measure only denial after the successful warm read.
    query = {"revision": image.revision, "validator": result["validator"]}
    async with rt.sessions() as db:
        item = await get_source_item_content(db, image.item_id)
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == item.id)
        )
        user = await db.get(User, rt.users[0].id)
        if change == "withdrawn":
            await withdraw_content_entry(db, item_id=item.id, user_id=str(user.id))
        elif change == "inactive-account":
            user.is_active = False
        elif change == "epoch":
            user.token_version += 1
        elif change == "inactive-source":
            (await db.get(ContentSource, item.source_db_id)).status = "inactive"
        elif change == "inactive-item":
            item.status = "inactive"
        elif change == "inactive-unit":
            unit.status = "inactive"
        elif change == "unmanaged":
            item.detail_json = {**item.detail_json, "storage_mode": "legacy"}
        elif change == "stale-unit":
            unit.detail_json = {"document_revision": "sha256:" + "f" * 64}
        elif change == "stale-index":
            item.detail_json = {
                **item.detail_json,
                "document_revision": "sha256:" + "f" * 64,
            }
        elif change == "replaced":
            replacement = await prepare_content_publication(
                db,
                item_id=item.id,
                operation_key="replace-image",
                spec=image.spec.model_copy(update={"build_fingerprint": "b" * 64}),
            )
            await activate_content_publication(
                db, item_id=item.id, publication_id=replacement, user_id=str(user.id)
            )
        await db.commit()
    if change == "foreign":
        headers = user_headers(rt.users[2])
    elif change in {"revision", "validator"}:
        query[change] = ("sha256:" if change == "revision" else "") + "f" * 64
    fresh = await resolve_image(
        rt,
        image,
        headers=headers,
        selection={
            "kind": "original-image",
            "item_id": image.item_id,
            "variant": image.variant,
            "revision": query["revision"],
        },
        expected_validator=query["validator"],
    )
    assert fresh.status_code == status, fresh.text
    for method in ("GET", "HEAD"):
        for conditional in ({}, {"If-None-Match": "*"}):
            for url in (
                image_url(image, **query),
                result["server"]["url"].split("?")[0] + "?" + urlencode(query),
            ):
                denied = await rt.client.request(
                    method, url, headers={**headers, **conditional, ACCEPT: "v3"}
                )
                assert denied.status_code == status, denied.text
                assert_private(denied)
                if "/image/" in url:
                    private_image(denied)
    assert not rt.provider.calls and not rt.provider.signings
    released(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fault",
    ["wrong-role", "wrong-domain-key", "source-span", "gzip-member", "foreign-unit"],
)
async def test_logical_kind_role_and_unit_maps_cannot_select_other_resources(
    image_runtime, fault
):
    rt = image_runtime
    image = await publish_image(rt)
    async with rt.sessions() as db:
        row = await db.scalar(
            select(ContentPublicationResource).where(
                ContentPublicationResource.publication_id == image.publication_id,
                ContentPublicationResource.resource_key == image.variant,
            )
        )
        if fault == "wrong-role":
            row.role = "cover"
        elif fault == "wrong-domain-key":
            row.resource_key = image.variant = "images/" + "a" * 64
        elif fault == "source-span":
            row.delivery_json = {
                **row.delivery_json,
                "offset": image.image_object.receipt.size_bytes,
            }
        elif fault == "gzip-member":
            row.delivery_json = {
                "kind": "gzip_member",
                "offset": 0,
                "length": 1,
                "decoded_length": 1,
                "sha256": "a" * 64,
            }
        else:
            mapped = await db.scalar(
                select(ContentPublicationUnit).where(
                    ContentPublicationUnit.publication_id == image.publication_id
                )
            )
            mapped.source_id = "comic:foreign:0"
        await db.commit()
    for method in ("GET", "HEAD"):
        response = await rt.client.request(
            method,
            image_url(image),
            headers={**user_headers(rt.users[0]), ACCEPT: "v3", "If-None-Match": "*"},
        )
        private_image(response)
        assert response.status_code == 404
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        ("bucket", "wrong-bucket"),
        ("location", "https://s3.us-east-005.backblazeb2.com"),
        ("sha256", "f" * 64),
    ],
)
async def test_member_receipt_must_be_exact_before_signing_or_conditional(
    image_runtime, field, value
):
    rt = image_runtime
    image = await publish_image(rt)
    result = resolved(await resolve_image(rt, image))
    assert_signed_ticket(rt, result, image.image_object.receipt, member=image.member)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Corrupt receipt must not authorize a new source.
    async with rt.sessions() as db:
        obj = await db.get(ManagedObject, image.image_object.object_id)
        obj.receipt_json = replace(
            image.image_object.receipt, **{field: value}
        ).to_dict()
        await db.commit()
    assert (await resolve_image(rt, image)).status_code == 502
    for method in ("GET", "HEAD"):
        denied = await rt.client.request(
            method,
            result["server"]["url"],
            headers={**user_headers(rt.users[0]), "If-None-Match": "*"},
        )
        assert denied.status_code == 502 and value not in denied.text
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_metadata_controls_are_bounded_unambiguous_and_private_even_on_errors(
    image_runtime,
):
    rt = image_runtime
    image = await publish_image(rt)
    headers = user_headers(rt.users[0])
    url = image_url(image)
    invalid = [
        url.split("?")[0],
        image_url(image, revision="private/path"),
        image_url(image, validator="bad"),
        url + "&revision=" + image.revision,
        url + "&validator=" + "a" * 64 + "&validator=" + "a" * 64,
        url + "&access_token=a&access_token=b",
        url + "&token=" + "x" * 8193,
    ]
    for item in ("0", "01", "-1", str(2**31), "9" * 50):
        invalid.append(url.replace(f"/image/{image.item_id}/", f"/image/{item}/"))
    for variant in (
        "pages/00",
        "pages/10000",
        "pages/0/extra",
        "images/" + "A" * 64,
        "document",
        "cover-thumb",
    ):
        invalid.append(url.replace(image.variant, variant))
    for target in invalid:
        response = await rt.client.get(target, headers=headers)
        assert response.status_code == 422, response.text
        private_image(response)
        assert "private/path" not in response.text
    accepted = await rt.client.head(url, headers={**headers, ACCEPT: "v3"})
    assert accepted.status_code == 200 and not accepted.content
    private_image(accepted)
    for key, value in (
        (ACCEPT, "v1"),
        (ACCEPT, "v2"),
        (ACCEPT, ""),
        (ACCEPT, "unknown"),
        ("Range", "x" * 1025),
        ("If-None-Match", "x" * 8193),
        ("If-Range", "x" * 8193),
    ):
        response = await rt.client.get(url, headers={**headers, key: value})
        assert response.status_code == 422, (key, value, response.status_code)
        private_image(response)
    for key, value in (
        (ACCEPT, "v3"),
        ("Range", "bytes=0-1"),
        ("If-None-Match", "*"),
        ("If-Range", "x"),
        ("Authorization", "Bearer invalid"),
    ):
        response = await rt.client.get(
            url, headers=[*headers.items(), (key, value), (key, value)]
        )
        assert response.status_code == 422
        private_image(response)
    for identity in ({}, {"Authorization": "Bearer bad"}):
        response = await rt.client.head(url, headers=identity)
        assert response.status_code == 401
        private_image(response)
    rt.app.state.content_runtime.delivery = None
    response = await rt.client.get(url, headers=headers)
    assert response.status_code == 503
    private_image(response)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_member_ranges_are_ignored_and_metadata_never_mints_or_reads(
    image_runtime, monkeypatch
):
    rt = image_runtime
    image = await publish_image(rt)
    monkeypatch.setattr(rt.owner.security, "mint", forbidden)
    headers = {**user_headers(rt.users[0]), ACCEPT: "v3"}
    for range_value in ("bytes=1-4", "bytes=0-1,8-9", "bytes=999999-", "invalid"):
        for method, condition in (("HEAD", None), ("GET", "*"), ("HEAD", "*")):
            response = await rt.client.request(
                method,
                image_url(image),
                headers={
                    **headers,
                    "Range": range_value,
                    **({"If-None-Match": condition} if condition else {}),
                },
            )
            private_image(response)
            assert response.status_code == (304 if condition else 200)
            assert response.headers["accept-ranges"] == "none"
            assert response.headers.get("content-length") == (
                None if condition else str(len(image.payload))
            )
            assert not response.content
    assert not rt.provider.calls and not rt.provider.signings
    for range_value in ("bytes=1-4", "invalid"):
        response = await rt.client.get(
            image_url(image),
            headers={**user_headers(rt.users[0]), "Range": range_value},
        )
        assert response.status_code == 200 and response.content == image.payload
    released(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("refresh", [False, True])
async def test_asset_auth_preserves_original_epoch_and_only_access_token_expiry(
    image_runtime, monkeypatch, refresh
):
    rt = image_runtime
    image = await publish_image(rt)
    token, _ = auth.create_refresh_token(
        {"sub": str(rt.users[0].id), "token_version": 7}
    )
    legacy = jwt.encode(
        {"sub": str(rt.users[0].id), "token_version": 7, "type": "access"},
        BACKEND_SECRET,
        algorithm="HS256",
    )
    for identity in (
        {"Cookie": "refresh_token=" + token},
        {"Authorization": "Bearer " + legacy},
    ):
        response = await rt.client.get(
            image_url(image), headers={**identity, ACCEPT: "v3"}
        )
        assert response.status_code == 200 and response.content == image.payload
    assert not rt.provider.signings
    rt.provider.calls.clear()  # Legacy/refresh identities used ordinary server bytes.
    access = user_headers(rt.users[0])["Authorization"].removeprefix("Bearer ")
    for alias in ("token", "access_token"):
        response = await rt.client.get(
            image_url(image, **{alias: access}), headers={ACCEPT: "v3"}
        )
        assert response.headers["content-type"] == MEDIA_TYPE
        assert_signed_ticket(
            rt, resolved(response), image.image_object.receipt, member=image.member
        )
        assert not rt.provider.calls
        rt.provider.signings.clear()
    original = rt.owner.image_response

    async def change_after_auth(actor, *args, **kwargs):
        assert actor.token_version == 7
        assert (actor.token_expires_at is None) is refresh
        async with rt.sessions() as db:
            (await db.get(User, rt.users[0].id)).token_version = 8
            await db.commit()
        return await original(actor, *args, **kwargs)

    rt.provider.calls.clear()
    monkeypatch.setattr(rt.owner, "image_response", change_after_auth)
    monkeypatch.setattr(rt.owner.security, "mint", forbidden)
    identity = (
        {"Cookie": "refresh_token=" + token} if refresh else user_headers(rt.users[0])
    )
    response = await rt.client.get(
        image_url(image), headers={**identity, ACCEPT: "v3", "If-None-Match": "*"}
    )
    private_image(response)
    assert response.status_code == 401
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("operation_kind", ["stream", "sign"])
async def test_pool_one_and_cancellation_drain_original_transport_ownership(
    image_runtime, monkeypatch, operation_kind
):
    rt = image_runtime
    image = await publish_image(rt)
    result = resolved(await resolve_image(rt, image))
    assert_signed_ticket(rt, result, image.image_object.receipt, member=image.member)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Cancellation measures only the selected later stage.
    entered, release = Event(), Event()
    owner = rt.provider if operation_kind == "sign" else rt.files.storage
    method = "generate_presigned_url" if operation_kind == "sign" else "open_read"
    original = getattr(owner, method)

    def blocked(*args, **kwargs):
        assert rt.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(10), "original-image provider barrier not released"
        return original(*args, **kwargs)

    monkeypatch.setattr(owner, method, blocked)
    if operation_kind == "sign":
        task = asyncio.create_task(resolve_image(rt, image))
    else:
        task = asyncio.create_task(
            rt.client.get(image_url(image), headers=user_headers(rt.users[0]))
        )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert rt.engine.pool.size() == 1 and rt.engine.pool.checkedout() == 0
        async with rt.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        for _ in range(2):
            task.cancel()
            await asyncio.sleep(0)
        assert not task.done()
        assert rt.files._readers and rt.files.work._admitted > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 5)
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
    released(rt)
    assert rt.files.work._admitted == 0


@pytest.mark.asyncio
async def test_missing_provider_body_is_private_and_never_falls_back(image_runtime):
    rt = image_runtime
    image = await publish_image(rt)
    receipt = image.image_object.receipt
    del rt.provider.objects[(receipt.key, receipt.version_id)]
    response = await rt.client.get(image_url(image), headers=user_headers(rt.users[0]))
    assert response.status_code == 404
    private_image(response)
    assert len(rt.provider.calls) == 1 and not rt.provider.signings
    released(rt)


def test_image_get_is_public_and_head_hidden():
    from fastapi import FastAPI
    from app.api.routers.content_interfaces.content_delivery import router

    app = FastAPI()
    app.include_router(router)
    assert set(app.openapi()["paths"][PREFIX + "/image/{item_id}/{variant}"]) == {"get"}
