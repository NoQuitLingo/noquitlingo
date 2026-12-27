# ruff: noqa: F811 -- imported real SQL/JWT fixtures
"""Packed EPUB chapter tickets over real publication, SQL and managed bytes.

Only the storage SDK is synthetic. No source hydration, admission/decoder/context
substitutes, Worker, browser, live provider or production qualification is used.
"""

import asyncio
import base64
from dataclasses import replace
import gzip
from hashlib import sha256
import json
import shutil
from threading import Event
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
import pytest_asyncio
from sqlalchemy import select, text

from app.api.routers.content_interfaces import content_bundle
from app.core.db import get_db
from app.models.auth.user_orm import User
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublicationResource
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.content_delivery import ContentDelivery, DeliveryActor
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    withdraw_content_entry,
)
from app.services.content.core.managed_resource_read import decoded_size
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading.epub_import_builder import (
    PACK_NAME,
    build_epub_import_candidate,
)
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.content.reading.managed_epub_read import resolve_managed_epub_read
from app.services.content_providers.epub.artifact_codec import artifact_from_envelope
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core import auth
from app.services.core.managed_storage import fingerprint
from app.services.core.s3_storage import S3ObjectStream
from app.services.core.source_id import build_epub_source_id
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)
from tests.integration.test_content_delivery import (
    BACKEND_SECRET,
    B2_ORIGIN,
    SIGNED_URL,
    assert_private,
    assert_signed_ticket,
    delivery,  # noqa: F401
    resolved,
    user_headers,
)
from tests.integration.test_epub_managed_import import activate, publication_scope
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration
CORE = "/api/content/reading/core"
ACCEPT = {"X-NoQuitLingo-Accept-Delivery": "v3"}


def extent(resource):
    member = resource.resource.delivery
    start, end = (
        (0, resource.object_size - 1)
        if member.kind == "object"
        else (member.offset, member.offset + member.length - 1)
    )
    return resource.object_sha256, start, end


@pytest_asyncio.fixture(loop_scope="function")
async def chapter_book(delivery, request, monkeypatch):
    rt = delivery
    filename, reference = "private-chapter-input.epub", "chapter-delivery-book"
    large = getattr(request, "param", "small") == "large"
    prose = "We follow the story together. This is a readable chapter. " * 6
    if large:
        # Readable prose with deterministic variation: neither a ZIP bomb nor a
        # giant code/hash paragraph discarded by the existing readability policy.
        words = (
            "garden forest river meadow mountain valley ocean island "
            "morning evening summer winter bird flower cloud sunlight"
        ).split()
        prose = "</p><p>".join(
            prose
            + "This part describes "
            + " ".join(
                words[int(char, 16)]
                for char in sha256(str(index).encode()).hexdigest()[:20]
            )
            + "."
            for index in range(1000)
        )
    source = write_epub_fixture(
        rt.root / filename,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id=f"chapter-{index}",
                    href=f"chapter-{index}.xhtml",
                    title=f"Chapter {index}",
                    body=f"<h1>Chapter {index}</h1><p>{prose}</p>",
                )
                for index in range(1 if large else 3)
            ]
        ),
    )
    identity = fingerprint(source)
    output = rt.root / "epub-candidate"
    await rt.files.work.run(
        build_epub_import_candidate, source, output, filename=filename
    )
    # Frozen whole-canonical oracle is created only during initial publication.
    artifact = artifact_from_envelope(
        json.loads(gzip.decompress((output / PACK_NAME).read_bytes()))
    )
    async with rt.sessions() as db:
        item = SourceItem(
            source_db_id=rt.source_id,
            item_id=reference,
            title="Chapter delivery fixture",
            item_type="book",
            status="processing",
            checksum="sha256:" + identity.sha256,
            detail_json={
                "source_format": "epub",
                "storage_mode": "managed",
                "local_book_id": reference,
                "filename": filename,
            },
        )
        db.add(item)
        await db.commit()
    publications = (rt.files, rt.sessions, (item.id,), rt.provider)
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(
            rt.sessions, item.id, candidate, user=str(rt.users[0].id)
        )
        source_ids = tuple(entry["source_id"] for entry in candidate.index.entries)
    source.unlink()
    shutil.rmtree(output)
    async with rt.sessions() as db:
        reads = tuple(
            [
                await resolve_managed_epub_read(
                    db, user_id=str(rt.users[0].id), source_id=sid
                )
                for sid in source_ids
            ]
        )
    assert len(reads) == (1 if large else 3)
    load = EpubLoadResult(
        filename, artifact.package, artifact.articles, artifact.parse_report, artifact
    )
    expected = {}
    for index, sid in enumerate(source_ids):
        bundle = EpubProvider()._bundle_from_load_result(
            load, file_ref=filename, requested_filename=filename, chapter_index=index
        )
        for include in (False, True):
            expected[index, include] = project_reading_core(
                build_core_bundle_payload(bundle, include), sid
            ).model_dump(mode="json", exclude_none=True)
    # The many-token large fixture needs the product's default 4 GiB work
    # allowance, not this fixture's small-book 256 MiB ceiling. Its completed
    # output is small; conservative SQLite/intermediate reservations still count.
    budget = DiskBudget(
        rt.root,
        total_bytes=4 * 1024**3 if large else 256 * 1024**2,
        min_free_bytes=0,
    )
    rt.files.workspaces = StorageWorkspaces(
        rt.root / "reader-work", budget, rt.files.work
    )

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "published chapters must not hydrate or repair source files"
        )

    for name in ("resolve_filename", "_load_epub", "_load_access_epub"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    monkeypatch.setattr(rt.files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    opens = []
    permitted = {
        extent(resource)
        for read in reads
        for resource in (read.directory, read.package, read.chapter)
    }
    original_open = rt.files.storage.open_read

    def checked_open(receipt, *, start=None, end=None):
        assert rt.engine.pool.checkedout() == 0
        observed = receipt.sha256, start, end
        assert observed in permitted, "unexpected source, whole-pack or neighbor read"
        opens.append(observed)
        return original_open(receipt, start=start, end=end)

    monkeypatch.setattr(rt.files.storage, "open_read", checked_open)
    for method in ("read", "close"):
        original = getattr(S3ObjectStream, method)

        def checked_io(*args, _original=original, **kwargs):
            assert rt.engine.pool.checkedout() == 0
            return _original(*args, **kwargs)

        monkeypatch.setattr(S3ObjectStream, method, checked_io)

    async def request_db():
        async with rt.sessions() as db:
            yield db

    rt.app.dependency_overrides[get_db] = request_db
    rt.app.include_router(content_bundle.router)
    headers = tuple(user_headers(user) for user in rt.users)
    actors = []
    for user, current in zip(rt.users, headers):
        claims = auth.verify_token(current["Authorization"].removeprefix("Bearer "))
        assert claims.expires_at is not None and claims.token_version > 0
        actors.append(
            DeliveryActor(str(user.id), claims.token_version, claims.expires_at)
        )
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    yield SimpleNamespace(
        rt=rt,
        item_id=item.id,
        publication_id=publication_id,
        source_ids=source_ids,
        reads=reads,
        expected=expected,
        filename=filename,
        reference=reference,
        opens=opens,
        headers=headers,
        actors=actors,
    )
    assert rt.engine.pool.checkedout() == 0
    assert not rt.files._readers and rt.files.read_cache._users == 0
    assert rt.files.read_cache.used_bytes == rt.files.read_cache._retained
    assert budget.used_bytes == 0 and not list(rt.files.workspaces.root.iterdir())


async def negotiate(book, index=0, *, user=0, include=True, requested=None, owner=None):
    rt = book.rt
    requested = requested or book.source_ids[index]
    async with rt.sessions() as db:
        read = await resolve_managed_epub_read(
            db, user_id=str(rt.users[user].id), source_id=requested
        )
    assert read is not None
    response = await (owner or rt.owner).negotiate_chapter(
        book.actors[user],
        read,
        requested_source_id=requested,
        include_sentences=include,
    )
    assert response is not None
    assert response.status_code == 200
    assert_private(response)
    assert response.media_type == "application/vnd.noquitlingo.chapter-delivery+json"
    return json.loads(response.body)


async def assert_chapter_ticket(book, resolution, *, signings=None):
    read = book.reads[0]
    async with book.rt.files.lease(read.chapter.resource.object_id) as receipt:
        ticket = assert_signed_ticket(
            book.rt,
            resolution,
            receipt,
            member=read.chapter.resource.delivery,
            signings=signings,
        )
    assert ticket.context is not None
    assert ticket.context.encoding == "gzip"
    assert ticket.expires_at <= book.actors[0].token_expires_at
    return ticket


def assert_shared_context_reads(book):
    assert book.opens == [
        extent(book.reads[0].directory),
        extent(book.reads[0].package),
    ]
    assert [call[0] for call in book.rt.provider.calls] == ["get", "get"]


def ticket_context(ticket):
    encoded = ticket.context.data
    body = gzip.decompress(
        base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    )
    assert len(body) == ticket.context.decoded_length
    assert sha256(body).hexdigest() == ticket.context.sha256
    return body


def changed_query(url, **changes):
    parsed = urlsplit(url)
    values = {key: value[0] for key, value in parse_qs(parsed.query).items()}
    return parsed.path + "?" + urlencode({**values, **changes})


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["b2", "cos"], indirect=True)
async def test_negotiation_reads_shared_context_and_ticket_signs_the_exact_member(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    assert set(result) == {"version", "selection", "binding", "read", "server"}
    assert len(result["binding"]) == 64 and "validator" not in result
    assert result["selection"] == {
        "kind": "chapter-core",
        "item_id": book.item_id,
        "variant": "core-sentences",
        "revision": book.reads[0].indexed.artifact_key,
        "source_id": book.source_ids[0],
        "requested_source_id": book.source_ids[0],
    }
    assert result["server"]["authorization"] == "session"
    assert result["server"]["capability"] is None
    assert result["read"]["authorization"] == "capability"
    assert result["read"]["expires_at"] <= book.actors[0].token_expires_at
    ticket = await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    public = json.dumps(result)
    async with rt.files.lease(book.reads[0].chapter.resource.object_id) as receipt:
        pass
    for secret in (
        BACKEND_SECRET,
        SIGNED_URL,
        B2_ORIGIN,
        receipt.key,
        receipt.bucket,
        book.filename,
        book.reads[0].chapter.resource.object_id,
        book.headers[0]["Authorization"].removeprefix("Bearer "),
    ):
        assert secret not in public
    member = book.reads[0].chapter.resource.delivery
    exact_range = f"bytes={member.offset}-{member.offset + member.length - 1}"
    plan = ticket.authority.model_dump(mode="json")
    assert plan["representation"] == "packed-gzip-chapter-core-v1"
    assert plan["cache_mode"] == "complete-chapter"
    assert not {"status_code", "headers", "body_length"} & set(plan)
    assert len(plan["cache_key"]) == len(plan["context_key"]) == 64
    assert plan["object_size"] == receipt.size_bytes
    assert plan["object_sha256"] == receipt.sha256
    assert plan["member"] == member.model_dump(mode="json")
    assert plan["controls"] == {
        "artifact_key": book.reads[0].indexed.artifact_key,
        "item_id": book.item_id,
        "filename": book.filename,
        "chapter_index": 0,
        "source_id": book.source_ids[0],
        "requested_source_id": book.source_ids[0],
        "classification_sentence_count": book.reads[
            0
        ].indexed.classification_sentence_count,
        "include_sentences": True,
    }
    assert plan["source"]["headers"] == {"If-Match": receipt.etag, "Range": exact_range}
    assert plan["source"]["url"].startswith(SIGNED_URL + "&")
    assert plan["source"]["expires_at"] == result["read"]["expires_at"]
    assert len(rt.provider.signings) == 1
    book.opens.clear()
    rt.provider.calls.clear()
    rt.provider.signings.clear()  # Renewal signs once but reuses context bytes.
    renewed = resolved(
        await rt.client.get(
            result["server"]["url"], headers={**book.headers[0], **ACCEPT}
        )
    )
    assert renewed["selection"] == result["selection"]
    assert renewed["binding"] == result["binding"]
    assert renewed["server"] == result["server"]
    assert renewed["read"]["authorization"] == "capability"
    await assert_chapter_ticket(book, renewed)
    assert not book.opens and not rt.provider.calls


@pytest.mark.asyncio
async def test_context_reads_only_shared_resources_and_reuses_bytes_not_account_permission(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    alice = await negotiate(book)
    ticket = await assert_chapter_ticket(book, alice)
    assert_shared_context_reads(book)
    alice_plan = ticket.authority.model_dump()
    first = ticket_context(ticket)
    body = json.loads(first)
    assert body["artifact_key"] == book.reads[0].indexed.artifact_key
    assert set(body) == {
        "format",
        "format_version",
        "artifact_key",
        "item_id",
        "source_item_id",
        "articles",
        "toc",
        "image_aliases",
    }
    assert all(
        not {"blocks", "full_text", "sentences"} & set(row) for row in body["articles"]
    )
    async with rt.sessions() as db:
        await activate_content_publication(
            db,
            item_id=book.item_id,
            publication_id=book.publication_id,
            user_id=str(rt.users[1].id),
        )
        await db.commit()
    bob = await negotiate(book, user=1)
    bob_plan = rt.owner.security.verify(
        bob["read"]["capability"]
    ).authority.model_dump()
    other = await negotiate(book, 1, user=1, include=False)
    other_plan = rt.owner.security.verify(
        other["read"]["capability"]
    ).authority.model_dump()
    assert bob["read"]["capability"] != alice["read"]["capability"]
    assert bob_plan["cache_key"] == alice_plan["cache_key"] != other_plan["cache_key"]
    assert (
        alice_plan["context_key"]
        == bob_plan["context_key"]
        == other_plan["context_key"]
    )
    for resolution in (bob, other):
        assert (
            ticket_context(rt.owner.security.verify(resolution["read"]["capability"]))
            == first
        )
    assert_shared_context_reads(book)
    assert len(rt.provider.signings) == 3
    async with rt.sessions() as db:
        await withdraw_content_entry(
            db, item_id=book.item_id, user_id=str(rt.users[0].id)
        )
        await db.commit()
    signs = len(rt.provider.signings)
    for extra in (ACCEPT, {"If-None-Match": "*"}):
        denied = await rt.client.get(
            alice["server"]["url"], headers={**book.headers[0], **extra}
        )
        assert denied.status_code == 404
    assert len(book.opens) == 2 and len(rt.provider.signings) == signs
    renewed = resolved(
        await rt.client.get(
            other["server"]["url"], headers={**book.headers[1], **ACCEPT}
        )
    )
    assert (
        ticket_context(rt.owner.security.verify(renewed["read"]["capability"])) == first
    )
    assert len(book.opens) == 2 and len(rt.provider.signings) == signs + 1


@pytest.mark.asyncio
@pytest.mark.parametrize("include", [False, True])
async def test_server_matches_frozen_ordinary_core_and_hashes_complete_body_before_304(
    chapter_book, include
):
    book, rt = chapter_book, chapter_book.rt
    query = {"source_id": book.source_ids[0], "include_sentences": str(include).lower()}
    negotiated = await rt.client.get(
        CORE, params=query, headers={**book.headers[0], **ACCEPT}
    )
    result = resolved(negotiated)
    assert negotiated.headers["content-type"].startswith(
        "application/vnd.noquitlingo.chapter-delivery+json"
    )
    await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    server = await rt.client.get(
        result["server"]["url"],
        headers={**book.headers[0], "If-None-Match": '"' + result["binding"] + '"'},
    )
    assert server.status_code == 200, server.text
    assert_private(server)
    assert server.json() == book.expected[0, include]
    assert (
        server.headers["etag"]
        == f'W/"reading-core-v1-{sha256(server.content).hexdigest()}"'
    )
    assert result["binding"] not in server.headers["etag"]
    ordinary = await rt.client.get(CORE, params=query, headers=book.headers[0])
    assert ordinary.status_code == 200 and ordinary.json() == server.json()
    for url, params, etag in (
        (result["server"]["url"], None, server.headers["etag"]),
        (CORE, query, ordinary.headers["etag"]),
    ):
        conditional = await rt.client.get(
            url,
            params=params,
            headers={**book.headers[0], **ACCEPT, "If-None-Match": etag},
        )
        assert conditional.status_code == 304 and not conditional.content
    for headers in (
        {},
        {"X-NoQuitLingo-Delivery-Service": "removed-callback-credential"},
        {"Authorization": "Bearer " + result["read"]["capability"]},
    ):
        denied = await rt.client.get(result["server"]["url"], headers=headers)
        assert denied.status_code == 401
    foreign = await rt.client.get(
        result["server"]["url"], headers={**book.headers[2], "If-None-Match": "*"}
    )
    assert foreign.status_code == 404 and "etag" not in foreign.headers


@pytest.mark.asyncio
async def test_alias_echo_sentence_variant_and_filename_are_bound_without_retargeting(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    canonical = await negotiate(book)
    alias = build_epub_source_id(book.reference, 0)
    async with rt.sessions() as db:
        target = (
            (
                await db.execute(
                    select(
                        SourceItemUnit.source_id,
                        SourceItemUnit.unit_index,
                        SourceItemUnit.title,
                        SourceItemUnit.progress_unit,
                        SourceItemUnit.progress_total,
                        SourceItemUnit.detail_json,
                    ).where(
                        SourceItemUnit.source_item_id == book.item_id,
                        SourceItemUnit.source_id == book.source_ids[0],
                    )
                )
            )
            .mappings()
            .one()
        )
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "epub_unit_aliases": build_epub_unit_alias_payload(
                [{**target, "source_id": alias}], [target]
            ),
        }
        await db.commit()
    aliased = await negotiate(book, requested=alias)
    plain = await negotiate(book, requested=alias, include=False)
    assert len({value["binding"] for value in (canonical, aliased, plain)}) == 3
    assert aliased["selection"]["source_id"] == book.source_ids[0] != alias
    assert aliased["selection"]["requested_source_id"] == alias
    plan = rt.owner.security.verify(
        aliased["read"]["capability"]
    ).authority.model_dump()
    # The original alias need no longer resolve: the issued canonical target is immutable.
    async with rt.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.item_id = "changed-alias"
        item.detail_json = {**item.detail_json, "local_book_id": "changed-alias"}
        await db.commit()
    response = await rt.client.get(aliased["server"]["url"], headers=book.headers[0])
    assert response.status_code == 200, response.text
    assert response.json() == {**book.expected[0, True], "requested_source_id": alias}
    async with rt.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "filename": "renamed.epub",
            "epub_filename": "renamed.epub",
        }
        await db.commit()
    for extra in ({}, ACCEPT, {"If-None-Match": "*"}):
        rejected = await rt.client.get(
            aliased["server"]["url"], headers={**book.headers[0], **extra}
        )
        assert rejected.status_code == 409
    renewed = await negotiate(book)
    assert renewed["binding"] != canonical["binding"]
    updated = rt.owner.security.verify(
        renewed["read"]["capability"]
    ).authority.model_dump()
    assert updated["controls"]["filename"] == "renamed.epub"
    assert updated["context_key"] == plan["context_key"]
    assert updated["cache_key"] != plan["cache_key"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status",
    [("withdraw", 404), ("inactive", 401), ("epoch", 401), ("unit", 404), ("map", 409)],
)
async def test_live_admission_precedes_warm_context_renewal_and_server_conditionals(
    chapter_book, change, status
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    ticket = await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    assert ticket_context(ticket)
    async with rt.sessions() as db:
        if change == "withdraw":
            await withdraw_content_entry(
                db, item_id=book.item_id, user_id=str(rt.users[0].id)
            )
        elif change in {"inactive", "epoch"}:
            user = await db.get(User, rt.users[0].id)
            if change == "inactive":
                user.is_active = False
            else:
                user.token_version += 1
        elif change == "unit":
            unit = await db.scalar(
                select(SourceItemUnit).where(
                    SourceItemUnit.source_id == book.source_ids[0]
                )
            )
            unit.status = "inactive"
        else:
            row = await db.get(
                ContentPublicationResource,
                (book.publication_id, book.reads[0].chapter.resource.key),
            )
            row.delivery_json = {**row.delivery_json, "sha256": "f" * 64}
        await db.commit()
    before, signs = len(book.opens), len(rt.provider.signings)
    responses = [
        await rt.client.get(
            result["server"]["url"], headers={**book.headers[0], **extra}
        )
        for extra in ({}, ACCEPT, {"If-None-Match": "*"})
    ]
    for response in responses:
        assert response.status_code == status, response.text
        assert_private(response)
        assert "etag" not in response.headers
    assert len(book.opens) == before and len(rt.provider.signings) == signs


@pytest.mark.asyncio
async def test_wrong_revision_binding_and_source_do_not_open_provider_bodies(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    book.opens.clear()
    rt.provider.calls.clear()
    rt.provider.signings.clear()  # Measure only rejected renewal/server requests.
    for changes, status in (
        ({"revision": "f" * 64}, 409),
        ({"binding": "f" * 64}, 409),
        ({"source_id": book.source_ids[1]}, 409),
        ({"source_id": build_epub_source_id("absent", 0)}, 404),
    ):
        for extra in ({}, ACCEPT, {"If-None-Match": "*"}):
            denied = await rt.client.get(
                changed_query(result["server"]["url"], **changes),
                headers={**book.headers[0], **extra},
            )
            assert denied.status_code == status, denied.text
            assert_private(denied)
    assert not book.opens and not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("malformation", ["unsupported", "out-of-bounds"])
async def test_invalid_persisted_member_maps_fail_closed_without_legacy_reads(
    chapter_book, malformation
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    book.opens.clear()
    rt.provider.calls.clear()
    rt.provider.signings.clear()  # Invalid persisted maps must reject before IO.
    async with rt.sessions() as db:
        row = await db.get(
            ContentPublicationResource,
            (book.publication_id, book.reads[0].chapter.resource.key),
        )
        row.delivery_json = (
            {"kind": "object"}
            if malformation == "unsupported"
            else {**row.delivery_json, "length": book.reads[0].chapter.object_size + 1}
        )
        await db.commit()
    for extra in ({}, ACCEPT, {"If-None-Match": "*"}):
        response = await rt.client.get(
            result["server"]["url"], headers={**book.headers[0], **extra}
        )
        assert response.status_code == 404, response.text
        assert_private(response)
    assert not book.opens and not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "endpoint,change,status",
    [
        ("negotiation", "withdraw", 404),
        ("negotiation", "epoch", 401),
        ("server", "withdraw", 404),
        ("server", "epoch", 401),
    ],
)
async def test_http_rechecks_after_real_byte_work_before_emitting_ticket_or_core(
    chapter_book, monkeypatch, endpoint, change, status
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    await assert_chapter_ticket(book, result)
    assert_shared_context_reads(book)
    if endpoint == "negotiation":
        # Issuance warms context. Own a genuinely cold cache for the byte-work
        # barrier, draining the old owner rather than editing its private counts.
        previous_cache = rt.files.read_cache
        await previous_cache.aclose()
        assert previous_cache.used_bytes == 0
        rt.files.read_cache = StorageReadCache()
    book.opens.clear()
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    entered, release = Event(), Event()
    target = extent(
        book.reads[0].directory if endpoint == "negotiation" else book.reads[0].chapter
    )
    original = rt.files.storage.open_read

    def blocked(receipt, *, start=None, end=None):
        if (receipt.sha256, start, end) == target:
            assert rt.engine.pool.checkedout() == 0
            entered.set()
            assert release.wait(10), "HTTP work barrier was not released"
        return original(receipt, start=start, end=end)

    monkeypatch.setattr(rt.files.storage, "open_read", blocked)
    operation = asyncio.create_task(
        rt.client.get(
            result["server"]["url"],
            headers={
                **book.headers[0],
                **(ACCEPT if endpoint == "negotiation" else {"If-None-Match": "*"}),
            },
        )
    )
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        assert not operation.done() and rt.engine.pool.checkedout() == 0
        async with rt.sessions() as db:
            assert await asyncio.wait_for(db.scalar(text("SELECT 1")), 2) == 1
            if change == "withdraw":
                await withdraw_content_entry(
                    db, item_id=book.item_id, user_id=str(rt.users[0].id)
                )
            else:
                (await db.get(User, rt.users[0].id)).token_version += 1
            await db.commit()
        release.set()
        response = await asyncio.wait_for(operation, 10)
        assert response.status_code == status, response.text
        assert_private(response)
        assert "etag" not in response.headers
        assert {"blocks", "articles", "read", "capability"}.isdisjoint(response.json())
    finally:
        release.set()
        await asyncio.gather(operation, return_exceptions=True)
    assert target in book.opens
    if endpoint == "negotiation":
        assert_shared_context_reads(book)
        assert len(rt.provider.signings) == 1
        member = book.reads[0].chapter.resource.delivery
        assert (
            rt.provider.signings[0][1]["Range"]
            == f"bytes={member.offset}-{member.offset + member.length - 1}"
        )
        assert 0 < rt.provider.signings[0][2] <= 300
    else:
        assert not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["local", "s3", "b2"], indirect=True)
async def test_disabled_local_unsupported_provider_and_expiryless_actors_keep_server_lane(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    selected = await negotiate(book) if rt.backend == "b2" else None
    if selected is not None:
        await assert_chapter_ticket(book, selected)
        assert_shared_context_reads(book)
        book.opens.clear()
        rt.provider.calls.clear()
        rt.provider.signings.clear()
    disabled = ContentDelivery(
        rt.files,
        rt.sessions,
        rt.config.model_copy(
            update={
                "CONTENT_DELIVERY_BACKEND": "server",
                "CONTENT_DELIVERY_DEPLOYMENT_ID": "",
            }
        ),
    )
    rt.owners.append(disabled)
    checks = [
        (disabled, book.actors[0]),
        (rt.owner, replace(book.actors[0], token_expires_at=None)),
    ]
    if rt.backend != "b2":
        checks.append((rt.owner, book.actors[0]))
    for owner, actor in checks:
        assert (
            await owner.negotiate_chapter(
                actor,
                book.reads[0],
                requested_source_id=book.source_ids[0],
                include_sentences=True,
            )
            is None
        )
    assert not book.opens and not rt.provider.calls and not rt.provider.signings
    if selected is not None:
        rt.app.state.content_runtime.delivery = disabled
        fallback = await rt.client.get(
            selected["server"]["url"], headers={**book.headers[0], **ACCEPT}
        )
        assert fallback.status_code == 200 and fallback.json() == book.expected[0, True]
    response = await rt.client.get(
        CORE,
        params={"source_id": book.source_ids[0]},
        headers={**book.headers[0], **ACCEPT},
    )
    assert response.status_code == 200 and response.json() == book.expected[0, True]


@pytest.mark.asyncio
@pytest.mark.parametrize("chapter_book", ["large"], indirect=True)
async def test_over_one_mib_publication_selects_real_server_core_without_narrowing_content_support(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    read = book.reads[0]
    assert (
        sum(
            decoded_size(resource)
            for resource in (read.directory, read.package, read.chapter)
        )
        > 1024**2
    )
    assert (
        await rt.owner.negotiate_chapter(
            book.actors[0],
            read,
            requested_source_id=book.source_ids[0],
            include_sentences=True,
        )
        is None
    )
    assert not book.opens and not rt.provider.calls and not rt.provider.signings
    response = await rt.client.get(
        CORE,
        params={"source_id": book.source_ids[0]},
        headers={**book.headers[0], **ACCEPT},
    )
    assert response.status_code == 200, response.text[:1000]
    assert response.json() == book.expected[0, True]
    assert response.headers["content-type"].startswith("application/json")
