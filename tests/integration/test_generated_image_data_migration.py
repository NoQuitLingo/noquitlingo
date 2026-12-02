"""Offline BLOB conversion on actual SQLite/optional PostgreSQL x local/fake S3.

Only fresh-worker admission is controlled for most cases; tiny real validation
still runs through files.work. One representative uses the real fresh process.
No external provider, application lifespan, schema upgrade or generation calls.
"""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
from threading import Event, get_ident
from types import SimpleNamespace
from uuid import UUID, uuid4

from httpx import ASGITransport, AsyncClient
import pytest

from tests.helpers.postgres import postgres_test_url
import pytest_asyncio
from sqlalchemy import delete, event, func, inspect, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.ai_tools.cache_orm import GeneratedImage as Image
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication as Publication,
    ManagedObjectReference as Reference,
)
from app.services.ai_tools import generated_image_migration as migration_module
from app.services.ai_tools.generated_image_migration import (
    GeneratedImageMigration,
    GeneratedImageMigrationError as MigrationError,
)
from app.services.ai_tools.generated_image_preparation import (
    IMAGE_WORKSPACE_BYTES,
    MAX_IMAGE_BYTES,
    validate_generated_image,
)
from app.services.core.managed_storage import StorageError, fingerprint
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import run_in_fresh_process
from scripts import migrate_generated_images as command
from tests.helpers.generated_images import IMAGE_TABLES, make_owner, raster
from tests.integration.test_managed_generated_images import bearer, image_app

pytestmark = pytest.mark.integration
MATRIX = [
    "sqlite-local",
    "sqlite-s3",
    pytest.param("postgresql-local", marks=pytest.mark.postgres),
    pytest.param("postgresql-s3", marks=pytest.mark.postgres),
]
STAMP = datetime(2020, 3, 4, 5, 6, 7, 123456, tzinfo=timezone.utc)
SENTENCE = "They take off at noon."


def sha(payload):
    return hashlib.sha256(payload).hexdigest()


@pytest_asyncio.fixture(loop_scope="function")
async def runtime(request, tmp_path, monkeypatch):
    backend, storage = getattr(request, "param", "sqlite-local").split("-")
    admin = None
    schema = None
    if backend == "postgresql":
        raw = postgres_test_url()
        url = make_url(raw)
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"localhost", "127.0.0.1", "::1"}
        assert any(v in (url.database or "").lower() for v in ("test", "rehearsal"))
        schema = "generated_image_migration_" + uuid4().hex
        admin = create_async_engine(url)
        async with admin.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine = create_async_engine(
            url,
            pool_size=1,
            max_overflow=0,
            connect_args={
                "server_settings": {"search_path": schema, "statement_timeout": "10000"}
            },
        )
    else:
        url = f"sqlite+aiosqlite:///{(tmp_path / 'images.db').as_posix()}"
        engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5)
        install_sqlite_pragmas(engine, database_url=url)
    owner = files = None
    try:
        async with engine.begin() as conn:
            for table in (*IMAGE_TABLES, User.__table__):
                await conn.run_sync(table.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        owner, files, provider = make_owner(tmp_path, sessions, storage=storage)
        owner.config.ENABLE_IMAGE_GENERATION = False
        rt = SimpleNamespace(
            engine=engine,
            sessions=sessions,
            owner=owner,
            files=files,
            provider=provider,
            puts=[],
            native_calls=[],
            payload=raster(),
            ids=[UUID(int=1), UUID(int=2)],
        )
        rt.migration = GeneratedImageMigration(files, sessions, page_size=1)
        async with sessions() as db:
            db.add_all(
                [
                    Image(
                        id=key,
                        word=word,
                        context_hash=owner.get_context_hash(SENTENCE),
                        sentence=SENTENCE,
                        image_prompt="Retained private scene prompt.",
                        image_data=rt.payload,
                        mime_type="image/png",
                        model="historical-model",
                        created_at=STAMP,
                    )
                    for key, word in zip(rt.ids, ("take off", "climb up"), strict=True)
                ]
            )
            await db.commit()
        loop_thread = get_ident()
        work = files.work.run

        async def outside_sql(fn, *args, **kwargs):
            assert engine.pool.checkedout() == 0, "storage/native/file wait held SQL"
            return await work(fn, *args, **kwargs)

        def validate(fn, path):
            assert get_ident() != loop_thread and engine.pool.checkedout() == 0
            return fn(path)

        async def native(fn, path, **limits):
            assert fn is validate_generated_image
            assert limits["workspace"].root == path.parent
            assert limits["workspace"].max_bytes == IMAGE_WORKSPACE_BYTES
            assert limits["timeout_seconds"] == 30
            assert limits["max_rss_bytes"] == 768 * 1024**2
            rt.native_calls.append(True)
            return await files.work.run(validate, fn, path)

        publish = files.storage.publish

        def counted(*args, **kwargs):
            assert engine.pool.checkedout() == 0 and get_ident() != loop_thread
            rt.puts.append(True)
            return publish(*args, **kwargs)

        async def forbidden_generation(*_):
            pytest.fail("Offline conversion/cache read must never generate")

        monkeypatch.setattr(files.work, "run", outside_sql)
        monkeypatch.setattr(files.storage, "publish", counted)
        monkeypatch.setattr(migration_module, "run_in_fresh_process", native)
        monkeypatch.setattr(owner, "_call_zhipu_api", forbidden_generation)
        yield rt
    finally:
        if owner:
            await owner.aclose()
        if files:
            await files.aclose()
        await engine.dispose()
        if admin:
            async with admin.begin() as conn:
                await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


async def rows(rt):
    """Bounded diagnostic snapshot, including only a tiny inline prefix."""
    async with rt.sessions() as db:
        return [
            dict(row)
            for row in (
                await db.execute(
                    select(
                        *(c for c in Image.__table__.columns if c.name != "image_data"),
                        func.length(Image.image_data).label("byte_size"),
                        func.substr(Image.image_data, 1, 64).label("prefix"),
                    ).order_by(Image.id)
                )
            ).mappings()
        ]


async def inline(rt, key):
    async with rt.sessions() as db:
        return await db.scalar(select(Image.image_data).where(Image.id == key))


async def one(rt):
    async with rt.sessions() as db:
        await db.execute(delete(Image).where(Image.id.in_(rt.ids[1:])))
        await db.commit()
    rt.ids = rt.ids[:1]


async def change(rt, key, **values):
    async with rt.sessions() as db:
        await db.execute(update(Image).where(Image.id == key).values(**values))
        await db.commit()


async def apply_reviewed(migration, preview=None):
    preview = preview or await migration.run()
    return await migration.run(
        apply=True, expected_fingerprint=preview.fingerprint, acknowledge_offline=True
    )


async def clean(rt, *, retained=()):
    async with rt.sessions() as db:
        holds = set(
            await db.scalars(
                select(Publication.operation_key).where(
                    Publication.state.in_(("pending", "ready"))
                )
            )
        )
        assert holds == set(retained)
    assert not rt.migration._running
    assert rt.files.workspaces.budget.used_bytes == 0
    assert not list(rt.files.workspaces.root.iterdir())
    assert not rt.files._publications and not rt.files._readers
    assert rt.files.work._admitted == rt.files.work._resources == 0
    assert rt.engine.pool.checkedout() == 0


async def unlinked(rt):
    async with rt.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
        assert (
            await db.scalar(
                select(func.count())
                .select_from(Image)
                .where(Image.managed_object_id.is_not(None))
            )
            == 0
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_exact_bytes_metadata_ids_index_and_global_authenticated_cache(runtime):
    rt = runtime
    async with rt.engine.connect() as conn:
        indexes = await conn.run_sync(
            lambda c: inspect(c).get_indexes("generated_images")
        )
    before = await rows(rt)
    async with rt.sessions() as db:
        users = [
            User(email=f"{name}@example.test", hashed_password="unused", is_active=True)
            for name in ("alice", "bob")
        ]
        db.add_all(users)
        await db.commit()
        user_ids = [u.id for u in users]
    app = image_app(rt.owner, rt.sessions)
    url = f"/api/generated-images/take%20off?context_hash={before[0]['context_hash']}"
    body = {"word": "take off", "sentence": SENTENCE, "image_prompt": "Do not generate"}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(url)).status_code == 401
        assert (await client.get(url, headers=bearer(user_ids[0]))).status_code == 409
        assert (
            await client.post(
                "/api/generated-images/generate", json=body, headers=bearer(user_ids[0])
            )
        ).status_code == 409
        preview = await rt.migration.run()
        assert (
            preview.counts.candidates
            == preview.counts.verified
            == preview.counts.remaining
            == 2
        )
        assert not preview.complete and not preview.counts.blocked
        rt.migration.page_size = 256
        assert (await rt.migration.run()).fingerprint == preview.fingerprint
        assert not rt.puts and not rt.provider.calls
        await unlinked(rt)
        result = await apply_reviewed(rt.migration, preview)
        assert (
            result.complete
            and result.counts.migrated == 2
            and not result.counts.remaining
        )
        after = await rows(rt)
        assert len({row["managed_object_id"] for row in after}) == 1
        for old, new in zip(before, after, strict=True):
            assert new == {
                **old,
                "byte_size": None,
                "prefix": None,
                "managed_object_id": new["managed_object_id"],
            }
            assert await inline(rt, old["id"]) is None
            admitted = await rt.owner.resolve(old["word"], old["context_hash"])
            assert (admitted.sha256, admitted.size_bytes, admitted.media_type) == (
                sha(rt.payload),
                len(rt.payload),
                "image/png",
            )
            assert (
                await rt.files.read_range(
                    admitted.object_id, start=0, end=len(rt.payload) - 1
                )
                == rt.payload
            )
        for uid in user_ids:
            response = await client.get(url, headers=bearer(uid))
            assert response.status_code == 200 and response.content == rt.payload
            assert response.headers["cache-control"] == "private, no-store"
            assert (
                await client.post(
                    "/api/generated-images/generate", json=body, headers=bearer(uid)
                )
            ).status_code == 200
        assert (await client.get(url)).status_code == 401
    async with rt.sessions() as db:
        refs = list(await db.scalars(select(Reference)))
        assert {(r.owner_kind, r.owner_id, r.role) for r in refs} == {
            ("generated_image", str(key), "image") for key in rt.ids
        }
    async with rt.engine.connect() as conn:
        assert (
            await conn.run_sync(lambda c: inspect(c).get_indexes("generated_images"))
            == indexes
        )
    assert len(rt.puts) == 1
    assert (await apply_reviewed(rt.migration)).complete
    assert len(rt.puts) == 1 and await rows(rt) == after
    output = json.dumps(result.to_dict())
    assert len(output) < 512
    assert all(
        v not in output
        for v in (
            "take off",
            SENTENCE,
            "private scene",
            str(rt.ids[0]),
            "receipt",
            "location",
        )
    )
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_other_domain_mime_dedup_and_linked_rows_are_never_repaired(
    runtime, tmp_path
):
    rt = runtime
    path = tmp_path / "other"
    path.write_bytes(rt.payload)
    published = await rt.files.publish(
        path,
        operation_key="independent-candidate",
        content_type="application/octet-stream",
    )
    async with rt.sessions() as db:
        db.add(
            Image(
                id=UUID(int=3),
                word="incomplete",
                context_hash="old-context",
                sentence="Retained",
                image_prompt="Retained",
                mime_type="image/png",
                model="old",
                image_data=None,
                managed_object_id=published.object_id,
                created_at=STAMP,
            )
        )
        await db.commit()
    result = await apply_reviewed(rt.migration)
    assert result.complete and result.counts.migrated == 2 and len(rt.puts) == 1
    admitted = await rt.owner.resolve("take off", rt.owner.get_context_hash(SENTENCE))
    assert (
        admitted.object_id == published.object_id and admitted.media_type == "image/png"
    )
    with pytest.raises(ApplicationError) as caught:
        await rt.owner.resolve("incomplete", "old-context")
    assert caught.value.status_code == 409
    async with rt.sessions() as db:
        assert (await db.get(Publication, "independent-candidate")).state == "ready"
        assert not await db.scalar(
            select(Reference).where(Reference.owner_id == str(UUID(int=3)))
        )
    await clean(rt, retained=("independent-candidate",))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "damage",
    [
        "empty",
        "malformed",
        "overlimit",
        "text-blob",
        "mime-mismatch",
        "word-empty",
        "context-empty",
        "sentence-bound",
        "prompt-nul-bound",
        "model-bound",
        "stamp-invalid",
    ],
)
async def test_invalid_legacy_blocks_all_application_without_hydration_or_repair(
    runtime, damage
):
    rt = runtime
    key = rt.ids[0]
    values = {}
    if damage == "empty":
        values["image_data"] = b""
    elif damage == "malformed":
        values["image_data"] = b"not a raster"
    elif damage == "mime-mismatch":
        values["mime_type"] = "image/jpeg"
    elif damage == "word-empty":
        values["word"] = ""
    elif damage == "context-empty":
        values["context_hash"] = ""
    elif damage == "sentence-bound":
        values["sentence"] = "s" * 100_000
    elif damage == "prompt-nul-bound":
        values["image_prompt"] = "private\x00" + "p" * 100_000
    elif damage == "model-bound":
        values["model"] = "m" * 100_000
    if values:
        await change(rt, key, **values)
    else:
        statement, params = {
            "overlimit": ("image_data=zeroblob(:size)", {"size": MAX_IMAGE_BYTES + 1}),
            "text-blob": ("image_data=:data", {"data": "not a BLOB\x00hidden"}),
            "stamp-invalid": ("created_at=:stamp", {"stamp": "invalid stamp"}),
        }[damage]
        async with rt.sessions() as db:
            await db.execute(
                text(f"UPDATE generated_images SET {statement} WHERE id=:key"),
                {**params, "key": key.hex},
            )
            await db.commit()
    upper, _ = await rt.migration._bounds()
    page = await rt.migration._page(None, upper)
    if damage in {"sentence-bound", "prompt-nul-bound", "model-bound"}:
        name = {
            "sentence-bound": "sentence",
            "prompt-nul-bound": "image_prompt",
            "model-bound": "model",
        }[damage]
        assert (
            getattr(page[0], name) is None
        )  # CASE refused before DB driver hydration.
    # Raw capped metadata snapshot avoids decoding the deliberately invalid timestamp.
    before = [tuple(row) for row in page]
    if damage == "overlimit":
        assert page[0].byte_size == MAX_IMAGE_BYTES + 1
    preview = await rt.migration.run()
    assert (
        preview.counts.candidates == 2
        and preview.counts.verified == preview.counts.invalid == 1
    )
    assert not (await apply_reviewed(rt.migration, preview)).complete
    assert [tuple(row) for row in await rt.migration._page(None, upper)] == before
    if damage == "empty":
        assert await inline(rt, key) == b""
    if damage == "malformed":
        assert await inline(rt, key) == b"not a raster"
    assert not rt.puts and not rt.provider.calls
    await unlinked(rt)
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        ("id", UUID(int=99)),
        ("word", "new word"),
        ("context_hash", "new-context"),
        ("sentence", "Different sentence."),
        ("image_prompt", "Different prompt."),
        ("mime_type", "image/webp"),
        ("model", "another-model"),
        ("created_at", STAMP + timedelta(microseconds=1)),
        ("image_data", b"short"),
        ("managed_object_id", "published"),
    ],
    ids=[
        "uuid",
        "word",
        "context",
        "sentence",
        "prompt",
        "mime",
        "model",
        "created",
        "length",
        "link",
    ],
)
async def test_every_metadata_guard_fenced_after_provider_wait(
    runtime, monkeypatch, field, value
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    publish = rt.files.publish

    async def changed(*args, **kwargs):
        result = await publish(*args, **kwargs)
        values = {field: value}
        if field == "managed_object_id":
            values.update(managed_object_id=result.object_id, image_data=None)
        await change(rt, rt.ids[0], **values)
        return result

    monkeypatch.setattr(rt.files, "publish", changed)
    result = await apply_reviewed(rt.migration, preview)
    assert not result.complete and result.counts.failed == 1
    async with rt.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
    current = (await rows(rt))[0]
    if field not in {"managed_object_id", "image_data"}:
        assert current[field] == value and await inline(rt, current["id"]) == rt.payload
    assert (await rt.migration.run()).fingerprint != preview.fingerprint
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_same_length_blob_change_after_publication_is_rejected_under_lock(
    runtime, monkeypatch
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    publish = rt.files.publish
    altered = rt.payload[:-1] + bytes([rt.payload[-1] ^ 1])

    async def changed(*args, **kwargs):
        published = await publish(*args, **kwargs)
        await change(rt, rt.ids[0], image_data=altered)
        return published

    monkeypatch.setattr(rt.files, "publish", changed)
    result = await apply_reviewed(rt.migration, preview)
    assert (
        not result.complete
        and result.counts.failed == 1
        and result.counts.remaining == 1
    )
    assert await inline(rt, rt.ids[0]) == altered
    await unlinked(rt)
    await clean(rt)


@pytest.mark.asyncio
async def test_bounded_substr_file_writes_and_initial_stage_drift(runtime, monkeypatch):
    rt = runtime
    await one(rt)
    data = rt.payload + b"x" * (3 * 64 * 1024)
    await change(rt, rt.ids[0], image_data=data)
    upper, _ = await rt.migration._bounds()
    image = migration_module._metadata((await rt.migration._page(None, upper))[0])
    observed, writes = [], []
    read = rt.migration._read_chunk
    write = migration_module._write_chunk
    calls = 0

    async def bounded(image, offset, count):
        nonlocal calls
        assert 0 < count <= 64 * 1024
        chunk = await read(image, offset, count)
        assert len(chunk) == count and rt.engine.pool.checkedout() == 0
        calls += 1
        if offset + count == len(data):
            # Change an already-read chunk without changing length or metadata.
            await change(rt, rt.ids[0], image_data=data[:-1] + b"y")
        return chunk

    def bounded_write(output, chunk, digest):
        assert rt.engine.pool.checkedout() == 0 and 0 < len(chunk) <= 64 * 1024
        writes.append(len(chunk))
        return write(output, chunk, digest)

    def sql(_conn, _cursor, statement, params, _context, _many):
        observed.append(statement)
        if (
            statement.lstrip().upper().startswith("SELECT")
            and "generated_images.image_data" in statement
        ):
            assert "length(generated_images.image_data)" in statement
            assert "SELECT generated_images.image_data" not in statement
        if "substr(generated_images.image_data" in statement:
            assert "CASE WHEN" in statement

    monkeypatch.setattr(rt.migration, "_read_chunk", bounded)
    monkeypatch.setattr(migration_module, "_write_chunk", bounded_write)
    event.listen(rt.engine.sync_engine, "before_cursor_execute", sql)
    try:
        async with rt.files.workspaces.acquire(IMAGE_WORKSPACE_BYTES) as workspace:
            snapshot = await rt.migration._snapshot(image, workspace)
            assert snapshot.identity.sha256 == sha(data)
            assert snapshot.chunks == tuple(
                sha(data[i : i + 65536]) for i in range(0, len(data), 65536)
            )
            with pytest.raises(MigrationError, match="source_changed"):
                await rt.migration._activate(image, snapshot, "unused", "unused")
    finally:
        event.remove(rt.engine.sync_engine, "before_cursor_execute", sql)
    assert calls == len(writes) == 4
    assert any("substr(generated_images.image_data" in sql for sql in observed)
    assert observed.count("BEGIN IMMEDIATE") >= 8
    # The activation starts its writer before the metadata SELECT (and keeps it
    # through all chunk checks); no worker assertion is relaxed for this phase.
    start = max(
        i for i, statement in enumerate(observed) if statement == "BEGIN IMMEDIATE"
    )
    assert "generated_images.id" in observed[start + 1]
    assert any("substr(generated_images.image_data" in s for s in observed[start + 2 :])
    await unlinked(rt)
    await clean(rt)


@pytest.mark.asyncio
async def test_sql_paging_and_private_inventory_cap(runtime, monkeypatch):
    rt = runtime
    async with rt.sessions() as db:
        await db.execute(
            Image.__table__.insert(),
            [
                dict(
                    id=UUID(int=i),
                    word=f"word-{i}",
                    context_hash="ctx",
                    sentence="s",
                    image_prompt="p",
                    mime_type="image/png",
                    model="old",
                    image_data=rt.payload,
                    created_at=STAMP,
                )
                for i in range(3, 263)
            ],
        )
        await db.commit()
    migration = GeneratedImageMigration(rt.files, rt.sessions)
    upper, count = await migration._bounds()
    first = await migration._page(None, upper)
    second = await migration._page(first[-1].id, upper)
    third = await migration._page(second[-1].id, upper)
    assert count == 262 and tuple(map(len, (first, second, third))) == (128, 128, 6)
    migration.page_size = 256
    assert len(await migration._page(None, upper)) == 256
    monkeypatch.setattr(migration_module, "_INVENTORY_BYTES", 1)
    with pytest.raises(MigrationError, match="inventory_too_large"):
        await migration.run()
    assert not rt.puts
    await unlinked(rt)
    await clean(rt)


@pytest.mark.asyncio
async def test_approval_source_database_target_and_attempt_are_bound(runtime):
    rt = runtime
    migration = rt.migration
    preview = await migration.run()
    for args in (
        {"apply": True},
        {"apply": True, "expected_fingerprint": preview.fingerprint},
        {"apply": True, "acknowledge_offline": True},
    ):
        with pytest.raises(MigrationError, match="approval_required"):
            await migration.run(**args)
    with pytest.raises(MigrationError, match="inventory_changed"):
        await migration.run(
            apply=True, acknowledge_offline=True, expected_fingerprint="0" * 64
        )
    for options in (
        {"attempt_id": str(uuid4())},
        {"source_identity": "explicit private database"},
    ):
        other = GeneratedImageMigration(rt.files, rt.sessions, **options)
        assert (await other.run()).fingerprint != preview.fingerprint
        with pytest.raises(MigrationError, match="inventory_changed"):
            await apply_reviewed(other, preview)
    source = await migration._source_identity()
    digest = migration._inventory_digest(source).hexdigest()
    default = rt.files.storage.default
    rt.files.storage.default = "s3" if default == "local" else "local"
    assert migration._inventory_digest(source).hexdigest() != digest
    rt.files.storage.default = default

    def sessions(url):
        @asynccontextmanager
        async def factory():
            yield SimpleNamespace(get_bind=lambda: SimpleNamespace(url=make_url(url)))

        return factory

    a = GeneratedImageMigration(
        rt.files, sessions("postgresql://user:secret@localhost/a?token=private")
    )
    b = GeneratedImageMigration(
        rt.files, sessions("postgresql://other:changed@localhost/a?token=new")
    )
    c = GeneratedImageMigration(
        rt.files, sessions("postgresql://user:secret@localhost/b")
    )
    assert await a._source_identity() == await b._source_identity()
    assert await a._source_identity() != await c._source_identity()
    assert not rt.puts and not rt.provider.calls
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_crash_receipt_resume_never_puts_again_or_belongs_to_runtime_recovery(
    runtime, tmp_path
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    operation = f"generated-image-migration:{rt.ids[0].hex}:{sha(rt.payload)}"
    path = tmp_path / "crashed-input"
    path.write_bytes(rt.payload)
    oid, created, intent = await rt.files._reserve(
        operation, fingerprint(path), "image/png"
    )
    assert created
    await rt.files.work.run(rt.files.storage.publish, path, intent)
    assert await rt.owner.recover() == 0
    restarted = GeneratedImageMigration(rt.files, rt.sessions)
    result = await apply_reviewed(restarted, preview)
    assert result.complete and result.counts.migrated == 1 and len(rt.puts) == 1
    assert (await rows(rt))[0]["managed_object_id"] == oid
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_partial_terminal_attempt_and_explicit_new_reviewed_attempt(
    runtime, monkeypatch
):
    rt = runtime
    await change(rt, rt.ids[1], image_data=raster(color="blue"))
    attempt = str(uuid4())
    migration = GeneratedImageMigration(rt.files, rt.sessions, attempt_id=attempt)
    preview = await migration.run()
    publish = rt.files.storage.publish

    def ambiguous(*args, **kwargs):
        receipt = publish(*args, **kwargs)
        if len(rt.puts) == 2:
            raise StorageError("storage.upload_failed")
        return receipt

    monkeypatch.setattr(rt.files.storage, "publish", ambiguous)
    result = await apply_reviewed(migration, preview)
    assert (
        not result.complete
        and result.counts.migrated
        == result.counts.failed
        == result.counts.remaining
        == 1
    )
    assert await inline(rt, rt.ids[1]) == raster(color="blue")
    monkeypatch.setattr(rt.files.storage, "publish", publish)
    fresh = await migration.run()
    assert fresh.fingerprint != preview.fingerprint
    assert not (await apply_reviewed(migration, fresh)).complete and len(rt.puts) == 2
    async with rt.sessions() as db:
        failed = await db.scalar(
            select(Publication).where(Publication.state == "failed")
        )
        old = {c.name: getattr(failed, c.name) for c in Publication.__table__.columns}
        assert (await db.get(ManagedObject, failed.object_id)).state == "retired"
    next_attempt = str(uuid4())
    retry = GeneratedImageMigration(rt.files, rt.sessions, attempt_id=next_attempt)
    approved = await retry.run()
    assert approved.fingerprint != fresh.fingerprint
    with pytest.raises(MigrationError, match="inventory_changed"):
        await apply_reviewed(retry, fresh)
    assert (await apply_reviewed(retry, approved)).complete and len(rt.puts) == 3
    async with rt.sessions() as db:
        failed = await db.get(Publication, old["operation_key"])
        assert {
            c.name: getattr(failed, c.name) for c in Publication.__table__.columns
        } == old
        operation = f"generated-image-migration:{rt.ids[1].hex}:{sha(raster(color='blue'))}:{UUID(next_attempt).hex}"
        assert (await db.get(Publication, operation)).state == "released"
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "ambiguous", [False, True], ids=["rollback", "committed-but-error"]
)
async def test_atomic_activation_unknown_database_error_and_ambiguous_commit(
    runtime, monkeypatch, ambiguous
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    original = rt.migration._sessions

    @asynccontextmanager
    async def sessions():
        async with original() as db:
            commit, execute = db.commit, db.execute
            activating = False

            async def track(statement, *args, **kwargs):
                nonlocal activating
                if (
                    getattr(statement, "is_update", False)
                    and statement.table.name == "generated_images"
                ):
                    activating = True
                return await execute(statement, *args, **kwargs)

            async def fail():
                if activating:
                    if ambiguous:
                        await commit()
                    raise OperationalError(
                        "private SQL",
                        {"private": "payload"},
                        RuntimeError("private path/provider"),
                    )
                await commit()

            db.execute, db.commit = track, fail
            yield db

    monkeypatch.setattr(rt.migration, "_sessions", sessions)
    with pytest.raises(MigrationError) as caught:
        await apply_reviewed(rt.migration, preview)
    assert str(caught.value) == "generated_image_migration.operation_failed"
    async with rt.sessions() as db:
        image = await db.get(Image, rt.ids[0])
        refs = list(await db.scalars(select(Reference)))
        assert bool(image.managed_object_id) == bool(refs) == ambiguous
        assert image.image_data == (None if ambiguous else rt.payload)
        if ambiguous:
            assert refs[0].object_id == image.managed_object_id
    await clean(rt)
    monkeypatch.setattr(rt.migration, "_sessions", original)
    assert (await apply_reviewed(rt.migration)).complete and len(rt.puts) == 1


@pytest.mark.asyncio
async def test_one_failed_activation_keeps_independent_candidate_and_other_image(
    runtime, tmp_path, monkeypatch
):
    rt = runtime
    path = tmp_path / "candidate"
    path.write_bytes(rt.payload)
    published = await rt.files.publish(
        path, operation_key="unrelated", content_type="image/png"
    )
    preview = await rt.migration.run()
    activate = rt.migration._activate

    async def fail_first(image, *args):
        if UUID(image.id) == rt.ids[0]:
            raise MigrationError("generated_image_migration.source_changed")
        return await activate(image, *args)

    monkeypatch.setattr(rt.migration, "_activate", fail_first)
    result = await apply_reviewed(rt.migration, preview)
    assert (
        not result.complete
        and result.counts.failed
        == result.counts.migrated
        == result.counts.remaining
        == 1
    )
    assert await inline(rt, rt.ids[0]) == rt.payload
    async with rt.sessions() as db:
        assert (await db.get(Publication, "unrelated")).state == "ready"
        assert (await db.get(ManagedObject, published.object_id)).state == "ready"
        refs = list(await db.scalars(select(Reference)))
        assert len(refs) == 1 and refs[0].owner_id == str(rt.ids[1])
    await clean(rt, retained=("unrelated",))


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["stage", "native", "provider"])
async def test_repeated_cancellation_drains_work_without_sql_or_workspace_escape(
    runtime, monkeypatch, phase
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    entered, release = Event(), Event()
    if phase == "provider":
        target, name = rt.files.storage, "publish"
    elif phase == "stage":
        target, name = migration_module, "_write_chunk"
    else:
        # This function is passed to controlled native admission and files.work.
        target, name = migration_module, "validate_generated_image"
    original = getattr(target, name)

    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(15), "controlled work was not released"
        return original(*args, **kwargs)

    if phase == "native":

        async def native(fn, path, **limits):
            return await rt.files.work.run(fn, path)

        monkeypatch.setattr(migration_module, "run_in_fresh_process", native)
    monkeypatch.setattr(target, name, blocked)
    task = asyncio.create_task(apply_reviewed(rt.migration, preview))
    try:
        assert await asyncio.to_thread(entered.wait, 15)
        assert rt.engine.pool.checkedout() == 0
        assert len(await asyncio.wait_for(rows(rt), 2)) == 1
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and rt.files.workspaces.budget.used_bytes > 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await inline(rt, rt.ids[0]) == rt.payload
    await unlinked(rt)
    await clean(rt)
    monkeypatch.setattr(target, name, original)
    assert (await apply_reviewed(rt.migration, preview)).complete and len(rt.puts) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["inventory", "activation"])
async def test_provisional_checkout_and_commit_are_shielded_through_repeated_cancel(
    runtime, monkeypatch, phase
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    entered, release = asyncio.Event(), asyncio.Event()
    original, publish = rt.migration._sessions, rt.files.publish
    gate, exits = phase == "inventory", []

    async def published(*args, **kwargs):
        nonlocal gate
        result = await publish(*args, **kwargs)
        gate = True
        return result

    @asynccontextmanager
    async def sessions():
        nonlocal gate
        delayed = gate
        if delayed:
            gate = False
            entered.set()
            await release.wait()
        async with original() as db:
            try:
                yield db
            finally:
                if delayed:
                    exits.append(True)

    monkeypatch.setattr(rt.migration, "_sessions", sessions)
    monkeypatch.setattr(rt.files, "publish", published)
    task = asyncio.create_task(apply_reviewed(rt.migration, preview))
    try:
        await asyncio.wait_for(entered.wait(), 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert exits == [True]
    assert bool((await rows(rt))[0]["managed_object_id"]) == (phase == "activation")
    async with rt.sessions() as db:
        assert bool(await db.scalar(select(Reference))) == (phase == "activation")
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "format,mime", [("JPEG", "image/jpeg"), ("WEBP", "image/webp")]
)
async def test_other_supported_rasters_keep_exact_bytes_and_declared_mime(
    runtime, format, mime
):
    rt = runtime
    await one(rt)
    payload = raster(format=format)
    await change(rt, rt.ids[0], image_data=payload, mime_type=mime)
    assert (await apply_reviewed(rt.migration)).complete
    admitted = await rt.owner.resolve("take off", rt.owner.get_context_hash(SENTENCE))
    assert admitted.media_type == mime and admitted.sha256 == sha(payload)
    assert (
        await rt.files.read_range(admitted.object_id, start=0, end=len(payload) - 1)
        == payload
    )
    await clean(rt)


@pytest.mark.asyncio
@pytest.mark.parametrize("damage", ["size", "sha", "receipt", "journal"])
async def test_activation_rechecks_published_object_and_receipt(
    runtime, monkeypatch, damage
):
    rt = runtime
    await one(rt)
    preview = await rt.migration.run()
    publish = rt.files.publish

    async def changed(*args, **kwargs):
        published = await publish(*args, **kwargs)
        async with rt.sessions() as db:
            obj = await db.get(ManagedObject, published.object_id)
            if damage == "size":
                obj.size_bytes += 1
            elif damage == "sha":
                obj.sha256 = "0" * 64
            elif damage == "receipt":
                obj.receipt_json = {**obj.receipt_json, "sha256": "0" * 64}
            else:
                journal = await db.get(Publication, kwargs["operation_key"])
                journal.state = "failed"
            await db.commit()
        return published

    monkeypatch.setattr(rt.files, "publish", changed)
    result = await apply_reviewed(rt.migration, preview)
    assert not result.complete and result.counts.failed == 1
    assert await inline(rt, rt.ids[0]) == rt.payload
    await unlinked(rt)
    await clean(rt)


@pytest.mark.asyncio
async def test_real_fresh_worker_preserves_raster_and_rejects_corruption(
    runtime, monkeypatch
):
    rt = runtime
    await one(rt)
    monkeypatch.setattr(migration_module, "run_in_fresh_process", run_in_fresh_process)
    assert (await apply_reviewed(rt.migration)).complete
    row = (await rows(rt))[0]
    assert (
        await rt.files.read_range(
            row["managed_object_id"], start=0, end=len(rt.payload) - 1
        )
        == rt.payload
    )
    async with rt.sessions() as db:
        db.add(
            Image(
                id=UUID(int=9),
                word="malformed",
                context_hash="ctx",
                sentence="s",
                image_prompt="p",
                mime_type="image/png",
                model="old",
                image_data=rt.payload[:24],
                created_at=STAMP,
            )
        )
        await db.commit()
    invalid = await rt.migration.run()
    assert invalid.counts.invalid == 1 and not invalid.complete
    assert len(rt.puts) == 1
    await clean(rt)


@pytest.mark.asyncio
async def test_cli_schema_readiness_and_aggregate_only_output(
    runtime, monkeypatch, capsys
):
    from app import config
    from app.core import db
    from app.services.core import configured_managed_files

    rt = runtime
    monkeypatch.setattr(
        config.settings,
        "DATABASE_URL",
        rt.engine.url.render_as_string(hide_password=False),
    )
    monkeypatch.setattr(db, "engine", rt.engine)
    monkeypatch.setattr(db, "get_async_session_factory", lambda: rt.sessions)

    async def configured(*_):
        return rt.files

    monkeypatch.setattr(configured_managed_files, "create_managed_files", configured)
    attempt = str(uuid4())
    assert await command.run(command.parse_args(["--attempt-id", attempt])) == 0
    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["counts"]["verified"] == 2 and not report["complete"]
    assert all(
        value not in output
        for value in (str(rt.engine.url), "take off", SENTENCE, attempt, str(rt.ids[0]))
    )
    assert not rt.puts and not rt.provider.calls
    await unlinked(rt)


@pytest.mark.asyncio
async def test_cli_refuses_old_schema_without_upgrading(runtime, monkeypatch, capsys):
    import sqlalchemy
    from app import config
    from app.core import db

    rt = runtime
    monkeypatch.setattr(
        config.settings,
        "DATABASE_URL",
        rt.engine.url.render_as_string(hide_password=False),
    )
    monkeypatch.setattr(db, "engine", rt.engine)
    monkeypatch.setattr(
        sqlalchemy, "inspect", lambda _: SimpleNamespace(get_table_names=lambda: [])
    )
    assert await command.run(command.parse_args([])) == 1
    assert json.loads(capsys.readouterr().out) == {
        "code": "generated_image_migration.schema_upgrade_required"
    }
    assert not rt.puts
    await unlinked(rt)


def test_cli_defaults_approval_validation_and_error_privacy(monkeypatch, capsys):
    args = command.parse_args([])
    assert not args.apply and args.page_size == 128 and args.attempt_id is None
    for attempt in ("private operator input", str(uuid4()).upper(), uuid4().hex, ""):
        with pytest.raises(MigrationError, match="invalid_attempt_id"):
            GeneratedImageMigration(None, None, attempt_id=attempt)
        with pytest.raises(SystemExit):
            command.parse_args(["--attempt-id", attempt])
        assert (
            capsys.readouterr().err == "generated_image_migration.invalid_arguments\n"
        )
    for page in (0, 257, True):
        with pytest.raises(MigrationError, match="invalid_page_size"):
            GeneratedImageMigration(None, None, page_size=page)
    for argv in (
        ["--apply"],
        ["--apply", "--expected-fingerprint", "0" * 64],
        ["--page-size", "/private/path"],
        ["--page-size", "257"],
        ["--dry-run", "--acknowledge-offline"],
        ["--dry-run", "--expected-fingerprint", "0" * 64],
    ):
        with pytest.raises(SystemExit) as caught:
            command.parse_args(argv)
        assert caught.value.code == 2
        assert (
            capsys.readouterr().err == "generated_image_migration.invalid_arguments\n"
        )
    attempt = str(uuid4())
    assert (
        command.parse_args(
            [
                "--apply",
                "--expected-fingerprint",
                "0" * 64,
                "--acknowledge-offline",
                "--attempt-id",
                attempt,
            ]
        ).attempt_id
        == attempt
    )

    async def failed(_, *, local_profile_only=False):
        raise OSError("private SQL/path/provider URL and payload")

    previous = logging.root.manager.disable
    monkeypatch.setattr(command, "run", failed)
    try:
        assert command.main([]) == 1
    finally:
        logging.disable(previous)
    assert json.loads(capsys.readouterr().out) == {
        "code": "generated_image_migration.operation_failed"
    }
