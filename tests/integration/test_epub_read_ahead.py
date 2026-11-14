# ruff: noqa: F811 -- shared parameterized SQL/publication fixtures
"""Bounded SQL speculation, independent of HTTP/client/cache trigger wiring.

Real publication activation and exact gzip bytes on SQLite/opt-in PostgreSQL and
local/fake-S3. Synthetic canonical fragments isolate planning, not parser parity.
"""

import asyncio
import base64
from contextlib import contextmanager
from dataclasses import replace
import gzip
import hashlib
import random
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import delete, event, select, update
from sqlalchemy.exc import OperationalError

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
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
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
)
from app.services.content.core.managed_resource_read import read_resource_bytes
from app.services.content.reading.epub_read_ahead import resolve_forward_batch_end
from app.services.content.reading.managed_epub_read import resolve_managed_epub_read
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import sql_only  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def managed_book(publications, tmp_path, request):
    files, sessions, ids, provider = publications
    payloads = [f'{{"chapter":{n},"text":"Read this."}}'.encode() for n in range(7)]
    large = getattr(request, "param", None)
    if large == "decoded":
        payloads[1] = b'{"text":"' + b"x" * (1024 * 1024) + b'"}'
    elif large == "compressed":
        payloads[1] = (
            b'{"text":"'
            + base64.b64encode(random.Random(0).randbytes(150 * 1024))
            + b'"}'
        )
    packed = bytearray()
    members = []
    for payload in (*payloads, b'{"package":true}', b'{"report":true}'):
        encoded = gzip.compress(payload, compresslevel=6, mtime=0)
        members.append(
            GzipMemberDelivery(
                offset=len(packed),
                length=len(encoded),
                decoded_length=len(payload),
                sha256=hashlib.sha256(payload).hexdigest(),
            )
        )
        packed.extend(encoded)
        packed.extend(gzip.compress(b",", mtime=0))
    # Extra physical capacity lets metadata-only budget tests move optional spans
    # without changing the admitted demand or the immutable object's receipt.
    packed.extend(gzip.compress(bytes(256 * 1024), compresslevel=0, mtime=0))
    published = {}
    for name, payload in (
        ("source", b"Synthetic retained original"),
        ("canonical", packed),
        ("map", b"{}"),
    ):
        path = tmp_path / name
        path.write_bytes(payload)
        published[name] = await files.publish(
            path, operation_key=name, content_type="application/octet-stream"
        )
        path.unlink()
    item_id = ids[1]
    revision = "a" * 64
    source_ids = tuple(build_epub_source_id(f"forward-{item_id}", i) for i in range(7))
    resources = [
        ContentResourceSpec(
            key=key,
            role=role,
            object_id=published[obj].object_id,
            media_type="application/octet-stream",
            delivery=WholeObjectDelivery(),
        )
        for key, role, obj in (
            ("source", "source", "source"),
            ("canonical", "canonical", "canonical"),
            ("member-map", "member_map", "map"),
            ("resources", "resource_manifest", "map"),
        )
    ]
    resources.extend(
        ContentResourceSpec(
            key=key,
            role=role,
            object_id=published["canonical"].object_id,
            media_type="application/json",
            delivery=member,
        )
        for key, role, member in (
            *((f"chapter-{i}", "chapter", members[i]) for i in range(7)),
            ("package", "package", members[7]),
            ("report", "parse_report", members[8]),
        )
    )
    spec = ContentPublicationSpec(
        kind="epub",
        revision=revision,
        build_fingerprint="b" * 64,
        resources=tuple(resources),
        units=tuple(
            ContentUnitSpec(
                source_id=source_id, unit_index=i, resource_key=f"chapter-{i}"
            )
            for i, source_id in enumerate(source_ids)
        ),
    )
    async with sessions() as db:
        item = await db.get(SourceItem, item_id)
        item.active_epub_artifact_key = revision
        item.detail_json = {
            "local_book_id": "read-ahead-book",
            "source_format": "epub",
            "storage_mode": "managed",
            "filename": "read-ahead.epub",
        }
        db.add_all(
            SourceItemUnit(
                source_item_id=item_id,
                source_id=source_id,
                source_type="epub",
                unit_index=i,
                title=f"Chapter {i}",
                progress_unit="sentence",
                status="active",
                detail_json={"artifact_key": revision, "sentence_count": 1},
            )
            for i, source_id in enumerate(source_ids)
        )
        await db.flush()
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key="book", spec=spec
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id="alice"
        )
        for operation in published:
            await files.release_publication(db, operation)
        await db.commit()
    return SimpleNamespace(
        files=files,
        sessions=sessions,
        provider=provider,
        item_id=item_id,
        other_item_id=ids[2],
        publication_id=publication_id,
        artifact_key=revision,
        source_ids=source_ids,
        members=members,
        payloads=payloads,
        spec=spec,
        object_id=published["canonical"].object_id,
        map_object_id=published["map"].object_id,
    )


async def demand(book, index=1):
    async with book.sessions() as db:
        return await resolve_managed_epub_read(
            db, user_id="alice", source_id=book.source_ids[index]
        )


async def plan(db, book, read, **hints):
    return await resolve_forward_batch_end(
        db,
        user_id=hints.pop("user_id", "alice"),
        read=read,
        previous_source_id=hints.pop("previous_source_id", book.source_ids[0]),
        previous_revision=hints.pop("previous_revision", book.artifact_key),
        **hints,
    )


@contextmanager
def narrow_sql(db):
    queries = []

    def inspect(_connection, _cursor, sql, _params, context, _many):
        assert sql.lstrip().upper().startswith("SELECT"), sql
        statement = context.compiled.statement
        columns = list(statement.selected_columns)
        queries.append(statement)
        assert all(
            getattr(column, "name", None)
            not in {"title", "preview", "summary", "detail_json"}
            for column in columns
        )
        if any(
            getattr(column, "table", None) is ContentPublicationUnit.__table__
            for column in columns
        ):
            assert columns == [
                ContentPublicationUnit.__table__.c.source_id,
                ContentPublicationUnit.__table__.c.unit_index,
            ]
            assert statement._limit_clause.value == 2
            assert list(statement._order_by_clauses) == [
                ContentPublicationUnit.__table__.c.unit_index
            ]

    def forbid_hydration(_session, instance):
        assert not isinstance(
            instance,
            (SourceItem, SourceItemUnit, ContentSource, ContentPublicationUnit),
        )

    engine = db.bind.sync_engine
    event.listen(engine, "before_cursor_execute", inspect)
    event.listen(db.sync_session, "loaded_as_persistent", forbid_hydration)
    try:
        yield queries
    finally:
        event.remove(engine, "before_cursor_execute", inspect)
        event.remove(db.sync_session, "loaded_as_persistent", forbid_hydration)


@pytest.mark.asyncio
async def test_exact_forward_is_three_members_and_only_bounded_sql(
    managed_book, sql_only
):
    book = managed_book
    read = await demand(book)
    snapshot = replace(read)
    async with book.sessions() as db:
        async with sql_only(db):
            with narrow_sql(db) as queries:
                end = await plan(db, book, read)
            assert len(queries) == 5  # prior identity/resource, two IDs, two resources
            assert end == book.members[3].offset + book.members[3].length - 1
            assert read == snapshot
        # Foreground delivery still uses exactly the admitted chapter identity.
        assert (
            await resolve_content_resource(
                db,
                user_id="alice",
                item_id=book.item_id,
                source_id=read.source_id,
                expected_revision=book.artifact_key,
            )
            == read.chapter
        )
    async with read_resource_bytes(book.files, read.chapter, maximum=1024) as decoded:
        assert decoded == book.payloads[1]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "navigation",
    [
        "open",
        "resume",
        "same",
        "back",
        "jump",
        "missing-revision",
        "stale",
        "unknown",
        "legacy",
        "alias",
        "foreign-account",
    ],
)
async def test_only_exact_consecutive_canonical_hints_allow_speculation(
    managed_book, sql_only, navigation
):
    book = managed_book
    read = await demand(book, 2 if navigation == "jump" else 1)
    hints = {
        "open": {"previous_source_id": None, "previous_revision": None},
        "resume": {"previous_source_id": None},
        "same": {"previous_source_id": book.source_ids[1]},
        "back": {"previous_source_id": book.source_ids[2]},
        "jump": {},
        "missing-revision": {"previous_revision": None},
        "stale": {"previous_revision": "f" * 64},
        "unknown": {"previous_source_id": build_epub_source_id("missing", 0)},
        "legacy": {"previous_source_id": f"epub:forward-{book.item_id}:0"},
        "alias": {"previous_source_id": build_epub_source_id("read-ahead.epub", 0)},
        "foreign-account": {"user_id": "bob"},
    }[navigation]
    async with book.sessions() as db:
        async with sql_only(db):
            with narrow_sql(db) as queries:
                assert await plan(db, book, read, **hints) is None
            if navigation in {"open", "resume", "missing-revision", "stale"}:
                assert queries == []
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=book.item_id, source_id=read.source_id
            )
        ) == read.chapter


async def change_optional(db, book, index, change):
    unit_filter = SourceItemUnit.source_id == book.source_ids[index]
    map_filter = (
        ContentPublicationUnit.publication_id == book.publication_id,
        ContentPublicationUnit.source_id == book.source_ids[index],
    )
    if change == "missing-index":
        await db.execute(delete(SourceItemUnit).where(unit_filter))
    elif change in {
        "inactive-index",
        "index-revision",
        "index-position",
        "index-item",
        "index-type",
    }:
        values = {
            "inactive-index": {"status": "inactive"},
            "index-revision": {"detail_json": {"artifact_key": "f" * 64}},
            "index-position": {"unit_index": 99},
            "index-item": {"source_item_id": book.other_item_id},
            "index-type": {"source_type": "pdf"},
        }[change]
        await db.execute(update(SourceItemUnit).where(unit_filter).values(**values))
    elif change in {"missing-map", "missing-resource"}:
        await db.execute(delete(ContentPublicationUnit).where(*map_filter))
        if change == "missing-resource":
            await db.execute(
                delete(ContentPublicationResource).where(
                    ContentPublicationResource.publication_id == book.publication_id,
                    ContentPublicationResource.resource_key == f"chapter-{index}",
                )
            )
    elif change == "map-gap":
        await db.execute(
            update(ContentPublicationUnit).where(*map_filter).values(unit_index=99)
        )
    else:
        resource = await db.get(
            ContentPublicationResource, (book.publication_id, f"chapter-{index}")
        )
        delivery = dict(resource.delivery_json)
        if change == "wrong-role":
            resource.role = "package"
        elif change == "other-object":
            resource.object_id = book.map_object_id
            delivery.update(offset=0, length=1)
        elif change == "not-gzip":
            delivery = {"kind": "object"}
        elif change == "overlap":
            prior = book.members[index - 1]
            delivery["offset"] = prior.offset + prior.length - 1
        elif change == "reversed":
            delivery["offset"] = 0
        elif change == "past-object":
            size = await db.scalar(
                select(ManagedObject.size_bytes).where(
                    ManagedObject.id == book.object_id
                )
            )
            delivery["offset"] = size - delivery["length"] + 1
        elif change == "negative-offset":
            delivery["offset"] = -1
        elif change == "zero-length":
            delivery["length"] = 0
        elif change == "zero-decoded":
            delivery["decoded_length"] = 0
        elif change == "bad-digest":
            delivery["sha256"] = "not-a-digest"
        else:
            raise AssertionError(change)
        resource.delivery_json = delivery
    await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("index", [2, 3])
@pytest.mark.parametrize(
    "change",
    [
        "missing-index",
        "inactive-index",
        "index-revision",
        "index-position",
        "index-item",
        "index-type",
        "missing-map",
        "missing-resource",
        "map-gap",
        "wrong-role",
        "other-object",
        "not-gzip",
        "overlap",
        "reversed",
        "past-object",
        "negative-offset",
        "zero-length",
        "zero-decoded",
        "bad-digest",
    ],
)
async def test_invalid_optional_neighbor_stops_without_discarding_valid_prefix(
    managed_book, sql_only, index, change
):
    book = managed_book
    read = await demand(book)
    async with book.sessions() as db:
        await change_optional(db, book, index, change)
    async with book.sessions() as db:
        async with sql_only(db):
            end = await plan(db, book, read)
            assert end == (
                None
                if index == 2
                else book.members[2].offset + book.members[2].length - 1
            )
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=book.item_id, source_id=read.source_id
            )
            == read.chapter
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "missing-index",
        "inactive-index",
        "index-revision",
        "index-position",
        "missing-map",
        "wrong-role",
        "other-object",
        "past-object",
    ],
)
async def test_prior_must_still_be_an_exact_admitted_chapter(
    managed_book, sql_only, change
):
    book = managed_book
    read = await demand(book)
    async with book.sessions() as db:
        await change_optional(db, book, 0, change)
    async with book.sessions() as db:
        async with sql_only(db):
            assert await plan(db, book, read) is None
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=book.item_id, source_id=read.source_id
            )
            == read.chapter
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "lengths,decoded,gaps,accepted",
    [
        ((32768, 49152, 49152), (1, 1, 1), (0, 0), 2),
        ((32768, 49152, 49153), (1, 1, 1), (0, 0), 1),
        ((65536, 65537, 1), (1, 1, 1), (0, 0), 0),
        ((32768, 49152, 49152), (1, 1, 1), (1, 0), 1),
        ((10, 10, 10), (524288, 262144, 262144), (0, 0), 2),
        ((10, 10, 10), (524288, 262144, 262145), (0, 0), 1),
        ((10, 10, 10), (524288, 524289, 1), (0, 0), 0),
        ((10, 10, 10), (1, 1, 1), (8192, 8192), 2),
        ((10, 10, 10), (1, 1, 1), (8192, 8193), 1),
        ((10, 10, 10), (1, 1, 1), (16385, 0), 0),
    ],
    ids=[
        "span-exact",
        "span-shorten",
        "span-deny",
        "span-includes-gaps",
        "decoded-exact",
        "decoded-shorten",
        "decoded-deny",
        "gaps-exact",
        "gaps-cumulative",
        "gaps-deny",
    ],
)
async def test_optional_limits_are_inclusive_and_cumulative(
    managed_book, sql_only, lengths, decoded, gaps, accepted
):
    book = managed_book
    ends = []
    start = book.members[1].offset
    async with book.sessions() as db:
        for ordinal in range(3):
            resource = await db.get(
                ContentPublicationResource,
                (book.publication_id, f"chapter-{ordinal + 1}"),
            )
            resource.delivery_json = {
                **resource.delivery_json,
                "offset": start,
                "length": lengths[ordinal],
                "decoded_length": decoded[ordinal],
            }
            ends.append(start + lengths[ordinal] - 1)
            if ordinal < 2:
                start = ends[-1] + 1 + gaps[ordinal]
        await db.commit()
    read = await demand(book)
    async with book.sessions() as db:
        async with sql_only(db):
            assert await plan(db, book, read) == (ends[accepted] if accepted else None)


@pytest.mark.asyncio
@pytest.mark.parametrize("managed_book", ["decoded", "compressed"], indirect=True)
async def test_oversized_required_member_remains_an_exact_read(managed_book, sql_only):
    book = managed_book
    read = await demand(book)
    member = read.chapter.resource.delivery
    assert member.decoded_length > 1024 * 1024 or member.length > 128 * 1024
    async with book.sessions() as db:
        async with sql_only(db):
            with narrow_sql(db) as queries:
                assert await plan(db, book, read) is None
            assert queries == []
    async with read_resource_bytes(
        book.files, read.chapter, maximum=len(book.payloads[1])
    ) as decoded:
        assert decoded == book.payloads[1]


@pytest.mark.asyncio
async def test_foreign_item_cannot_prove_forward_navigation_even_with_same_bytes_and_revision(
    managed_book, sql_only
):
    book = managed_book
    read = await demand(book)
    foreign_ids = tuple(build_epub_source_id("foreign", i) for i in range(7))
    foreign_spec = book.spec.model_copy(
        update={
            "units": tuple(
                ContentUnitSpec(
                    source_id=source_id, unit_index=i, resource_key=f"chapter-{i}"
                )
                for i, source_id in enumerate(foreign_ids)
            )
        }
    )
    async with book.sessions() as db:
        other = await db.get(SourceItem, book.other_item_id)
        other.active_epub_artifact_key = book.artifact_key
        other.detail_json = {
            "local_book_id": "foreign",
            "source_format": "epub",
            "storage_mode": "managed",
            "filename": "foreign.epub",
        }
        db.add_all(
            SourceItemUnit(
                source_item_id=other.id,
                source_id=source_id,
                source_type="epub",
                unit_index=i,
                title="Foreign",
                progress_unit="sentence",
                status="active",
                detail_json={"artifact_key": book.artifact_key},
            )
            for i, source_id in enumerate(foreign_ids)
        )
        await db.flush()
        publication_id = await prepare_content_publication(
            db, item_id=other.id, operation_key="foreign", spec=foreign_spec
        )
        await activate_content_publication(
            db, item_id=other.id, publication_id=publication_id, user_id="alice"
        )
        await db.commit()
    async with book.sessions() as db:
        prior = await resolve_content_resource(
            db, user_id="alice", item_id=book.other_item_id, source_id=foreign_ids[0]
        )
        assert prior.revision == read.chapter.revision
        assert prior.resource.object_id == read.chapter.resource.object_id
        async with sql_only(db):
            assert await plan(db, book, read, previous_source_id=foreign_ids[0]) is None
            # The foreign publication also has matching future indices. Only the
            # exact demand publication's two identities may be considered.
            with narrow_sql(db) as queries:
                assert (
                    await plan(db, book, read)
                    == book.members[3].offset + book.members[3].length - 1
                )
            assert len(queries) == 5


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "withdraw",
        "item-inactive",
        "source-inactive",
        "source-type",
        "missing-publication",
        "retired-publication",
        "publication-revision",
        "active-artifact",
        "bad-artifact",
        "missing-filename",
        "not-managed",
        "object-state",
        "object-size",
        "object-sha",
        "replacement-publication",
    ],
)
async def test_live_admission_and_exact_publication_receipt_are_never_cached(
    managed_book, sql_only, change
):
    book = managed_book
    read = await demand(book)
    snapshot = replace(read)
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        if change == "withdraw":
            await db.execute(
                update(LibraryEntry)
                .where(
                    LibraryEntry.source_item_id == book.item_id,
                    LibraryEntry.user_id == "alice",
                )
                .values(status="removed", removed_at=utc_now())
            )
        elif change == "item-inactive":
            item.status = "inactive"
        elif change in {"source-inactive", "source-type"}:
            values = (
                {"status": "inactive"}
                if change == "source-inactive"
                else {"source_type": "podcast"}
            )
            await db.execute(
                update(ContentSource)
                .where(ContentSource.id == item.source_db_id)
                .values(**values)
            )
        elif change == "missing-publication":
            for model in (ContentPublicationUnit, ContentPublicationResource):
                await db.execute(
                    delete(model).where(model.publication_id == book.publication_id)
                )
            await db.execute(
                delete(ContentPublication).where(
                    ContentPublication.id == book.publication_id
                )
            )
        elif change in {"retired-publication", "publication-revision"}:
            values = (
                {"state": "retired"}
                if change == "retired-publication"
                else {"revision": "f" * 64}
            )
            await db.execute(
                update(ContentPublication)
                .where(ContentPublication.id == book.publication_id)
                .values(**values)
            )
        elif change in {"active-artifact", "bad-artifact"}:
            item.active_epub_artifact_key = (
                "f" * 64 if change == "active-artifact" else "invalid"
            )
        elif change == "missing-filename":
            item.detail_json = {
                key: value
                for key, value in item.detail_json.items()
                if key != "filename"
            }
        elif change == "not-managed":
            item.detail_json = {**item.detail_json, "storage_mode": "legacy"}
        elif change.startswith("object-"):
            values = {
                "object-state": {"state": "retired"},
                "object-size": {"size_bytes": read.chapter.object_size + 1},
                "object-sha": {"sha256": "f" * 64},
            }[change]
            await db.execute(
                update(ManagedObject)
                .where(ManagedObject.id == book.object_id)
                .values(**values)
            )
        else:
            replacement = await prepare_content_publication(
                db, item_id=book.item_id, operation_key="replacement", spec=book.spec
            )
            await activate_content_publication(
                db, item_id=book.item_id, publication_id=replacement, user_id="alice"
            )
        await db.commit()
    async with book.sessions() as db:
        async with sql_only(db):
            assert await plan(db, book, read) is None
            assert read == snapshot
    # This optional refusal does not authorize a stale demand. Its normal owner
    # still performs the required demand recheck before delivery.


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["database", "cancel"])
@pytest.mark.parametrize("stage", [1, 2, 3, 4, 5])
async def test_database_failures_and_cancellation_propagate_even_after_a_valid_prefix(
    managed_book, sql_only, monkeypatch, failure, stage
):
    book = managed_book
    read = await demand(book)
    error = (
        OperationalError("SELECT", {}, RuntimeError("injected database failure"))
        if failure == "database"
        else asyncio.CancelledError()
    )
    async with book.sessions() as db:
        async with sql_only(db):
            execute = db.execute
            calls = 0

            async def fail_at_stage(*args, **kwargs):
                nonlocal calls
                calls += 1
                if calls == stage:
                    raise error
                return await execute(*args, **kwargs)

            with monkeypatch.context() as patch:
                patch.setattr(db, "execute", fail_at_stage)
                with pytest.raises(type(error)) as caught:
                    await plan(db, book, read)
            assert caught.value is error
            assert calls == stage


@pytest.mark.asyncio
@pytest.mark.parametrize("index", [5, 6])
async def test_end_of_publication_uses_only_available_contiguous_neighbors(
    managed_book, sql_only, index
):
    book = managed_book
    read = await demand(book, index)
    async with book.sessions() as db:
        async with sql_only(db):
            end = await plan(
                db, book, read, previous_source_id=book.source_ids[index - 1]
            )
            assert end == (
                book.members[6].offset + book.members[6].length - 1
                if index == 5
                else None
            )


@pytest.mark.asyncio
async def test_planner_does_not_autoflush_or_hydrate_titles_and_details(
    managed_book, monkeypatch
):
    book = managed_book
    sentinel = "UNNEEDED-READER-BODY" * 20_000
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.title = item.summary = sentinel
        item.detail_json = {**item.detail_json, "unused-body": sentinel}
        await db.execute(
            update(SourceItemUnit)
            .where(
                SourceItemUnit.source_item_id == book.item_id,
            )
            .values(
                title=sentinel,
                preview=sentinel,
                detail_json={
                    "artifact_key": book.artifact_key,
                    "unused-body": sentinel,
                },
            )
        )
        await db.commit()
    read = await demand(book)
    async with book.sessions() as db:
        item = await db.get(SourceItem, book.item_id)
        item.status = "inactive"  # Not yet persisted; the planner must not write it.
        pending = SourceItem(
            source_db_id=item.source_db_id,
            item_id="pending",
            title="Pending",
            item_type="book",
        )
        db.add(pending)
        db.autoflush = True
        before = list(book.provider.calls)

        def forbidden(*args, **kwargs):
            raise AssertionError("planner must not flush caller-owned state")

        with monkeypatch.context() as patch:
            patch.setattr(db.sync_session, "flush", forbidden)
            with narrow_sql(db):
                assert (
                    await plan(db, book, read)
                    == book.members[3].offset + book.members[3].length - 1
                )
        assert item in db.dirty and pending in db.new and pending.id is None
        assert book.provider.calls == before
        await db.rollback()
