# ruff: noqa: F811 -- shared database fixture
"""Real SQL/auth account-erasure contracts; PostgreSQL runs when configured."""

from types import SimpleNamespace
from datetime import timedelta
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from app.api.routers.core.auth import router
from app.app_factory import register_exception_handlers
from app.core.db import Base, get_async_session_factory, get_db
from app.core.datetime_utils import utc_now
from app.db.social_login_v1 import ACCOUNT_TABLES, install_account_write_fences
from app.models.orm import User, UserPreference, LibraryEntry, ContentSource, SourceItem
from app.models.auth.extension_auth_orm import (
    ExtensionAuthorizationCode,
    ExtensionSession,
)
from app.models.auth.social_login_orm import SocialIdentity
from app.config import settings
from app.services.core import social_providers
from tests.helpers.social_provider_fixtures import APPLE_IOS, SyntheticProviders
from app.services.content.core.content_payloads import get_source_item_content
from app.services.core.account_deletion import AccountDeletions
from app.services.core.account_write_guard import AccountWriteContextMiddleware
from app.services.core.auth import create_token_pair, get_password_hash
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration
PASSWORD = "DeleteTest123!"


@pytest_asyncio.fixture(loop_scope="function")
async def deletion_runtime(library_database, tmp_path, monkeypatch):
    engine, sessions = library_database
    monkeypatch.setattr("app.config.settings.USER_HOME", tmp_path / "home")
    monkeypatch.setattr("app.config.settings.CONTENT_ROOT", str(tmp_path / "content"))
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(
            text("CREATE TABLE user_calibrations (user_id TEXT, private_text TEXT)")
        )
        await conn.execute(
            text("CREATE TABLE user_goals (user_id TEXT, private_text TEXT)")
        )
        await conn.run_sync(install_account_write_fences)
    async with sessions() as db:
        alice = User(
            email="erase@example.test",
            hashed_password=get_password_hash(PASSWORD),
            email_verification_nonce="pending-nonce",
            email_verification_digest="a" * 64,
            email_verification_send_count=2,
        )
        bob = User(
            email="keep@example.test", hashed_password=get_password_hash(PASSWORD)
        )
        db.add_all([alice, bob])
        await db.flush()
        tokens = create_token_pair(alice)
        ids = alice.id, bob.id
        db.add_all(
            [
                UserPreference(user_id=str(alice.id), preferences_json={}),
                UserPreference(user_id=str(bob.id), preferences_json={}),
            ]
        )
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Books",
            status="active",
        )
        db.add(source)
        await db.flush()
        item = SourceItem(
            source_db_id=source.id,
            item_id="shared",
            title="Shared book",
            item_type="book",
            status="active",
            detail_json={"source_format": "epub"},
        )
        db.add(item)
        await db.flush()
        item_id = item.id
        db.add_all(
            [
                LibraryEntry(
                    user_id=str(uid),
                    source_item_id=item.id,
                    status="active",
                    updated_at=utc_now(),
                )
                for uid in ids
            ]
        )
        for name in ("user_calibrations", "user_goals"):
            await db.execute(
                text(f"INSERT INTO {name} VALUES (:owner, 'private')"),
                {"owner": str(alice.id)},
            )
        await db.commit()
    owner = AccountDeletions(sessions)
    app = FastAPI()
    app.add_middleware(AccountWriteContextMiddleware)
    register_exception_handlers(app)
    app.include_router(router)
    app.state.content_runtime = SimpleNamespace(account_deletions=owner)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client, owner, sessions, tokens, ids, item_id
    await owner.aclose()


def authorization(tokens):
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def command(password=PASSWORD, request_id=None):
    return {"current_password": password, "request_id": request_id or str(uuid4())}


@pytest.mark.asyncio
async def test_apple_erasure_requires_recent_provider_auth_and_revokes(
    deletion_runtime, monkeypatch
):
    client, worker, sessions, _, (alice, _), _ = deletion_runtime
    fake = SyntheticProviders("https://app.example.com")
    for name, value in fake.settings().items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(social_providers, "_http", fake.client)
    now = int(utc_now().timestamp())
    async with sessions() as db:
        user = await db.get(User, alice)
        user.hashed_password = "!social:apple"
        db.add(
            SocialIdentity(
                provider="apple",
                subject="fixture-subject",
                user_id=alice,
                revocation_tokens=social_providers.seal(
                    '{"' + APPLE_IOS + '":"erase-me"}'
                ),
            )
        )
        stale = create_token_pair(user, provider_auth_at=now - 301)
        fresh = create_token_pair(user, provider_auth_at=now)
        await db.commit()
    request = command(None)
    assert (
        await client.post(
            "/api/auth/account-deletion", json=request, headers=authorization(stale)
        )
    ).status_code == 403
    refreshed = await client.post(
        "/api/auth/refresh", json={"refresh_token": fresh["refresh_token"]}
    )
    assert refreshed.status_code == 200
    assert (
        await client.post(
            "/api/auth/account-deletion",
            json=request,
            headers=authorization(refreshed.json()),
        )
    ).status_code == 403
    deleted = await client.post(
        "/api/auth/account-deletion", json=request, headers=authorization(fresh)
    )
    assert deleted.status_code in {200, 202}, deleted.text
    await worker.aclose()
    assert (await worker.status(request["request_id"], alice))["status"] == "complete"
    assert fake.revoked == [(APPLE_IOS, "erase-me")]
    async with sessions() as db:
        assert await db.get(SocialIdentity, ("apple", "fixture-subject")) is None


@pytest.mark.asyncio
async def test_erasure_is_password_confirmed_isolated_and_permanent(deletion_runtime):
    client, owner, sessions, tokens, (alice, bob), item_id = deletion_runtime
    headers = authorization(tokens)
    wrong = await client.post(
        "/api/auth/account-deletion", headers=headers, json=command("wrong")
    )
    assert wrong.status_code == 400
    assert wrong.json()["error"] == "account.deletion.password"
    assert (await client.get("/api/auth/me", headers=headers)).status_code == 200
    async with sessions() as db:
        for uid in (alice, bob):
            db.add(
                ExtensionAuthorizationCode(
                    digest=str(uid).zfill(64),
                    request_id=uuid4().hex,
                    user_id=uid,
                    token_version=0,
                    client_id="extension-test",
                    redirect_uri="https://example.test/callback",
                    code_challenge="c" * 43,
                    expires_at=utc_now() + timedelta(minutes=1),
                )
            )
            db.add(
                ExtensionSession(
                    id=uuid4().hex,
                    user_id=uid,
                    token_version=0,
                    client_id="extension-test",
                    redirect_uri="https://example.test/callback",
                    refresh_digest="d" * 64,
                    created_at=utc_now(),
                    expires_at=utc_now() + timedelta(days=1),
                )
            )
        await db.commit()
    payload = command()
    response = await client.post(
        "/api/auth/account-deletion", headers=headers, json=payload
    )
    assert response.status_code in (200, 202), response.text
    await owner.aclose()
    status = await client.post("/api/auth/account-deletion/status", headers=headers)
    if status.json()["status"] != "complete":
        await owner._erase(
            payload["request_id"]
        )  # Surface a failed worker, not a polling timeout.
    assert (
        await client.post("/api/auth/account-deletion/status", headers=headers)
    ).json()["status"] == "complete"
    assert (
        await client.post("/api/auth/account-deletion", headers=headers, json=payload)
    ).json()["status"] == "complete"
    assert (await client.get("/api/auth/me", headers=headers)).json()[
        "error"
    ] == "auth.account.deleted"
    refresh = await client.post(
        "/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
    )
    assert refresh.status_code == 403
    assert refresh.json()["error"] == "auth.account.deleted"
    async with sessions() as db:
        user = await db.get(User, alice)
        assert user.deleted_at is not None and not user.is_active
        assert user.email != "erase@example.test" and user.hashed_password == "!deleted"
        assert user.email_verification_nonce is user.email_verification_digest is None
        assert user.email_verification_send_count == 0
        assert user.is_verified is False
        assert await db.get(User, bob) is not None
        assert list(await db.scalars(select(UserPreference.user_id))) == [str(bob)]
        assert await db.get(SourceItem, item_id) is not None
        assert list(await db.scalars(select(LibraryEntry.user_id))) == [str(bob)]
        assert list(await db.scalars(select(ExtensionAuthorizationCode.user_id))) == [
            bob
        ]
        assert list(await db.scalars(select(ExtensionSession.user_id))) == [bob]
        for name in ("user_goals", "user_calibrations"):
            assert await db.scalar(text(f"SELECT count(*) FROM {name}")) == 0
    async with sessions() as db:
        db.add(UserPreference(user_id=str(alice), preferences_json={}))
        with pytest.raises(IntegrityError):
            await db.commit()
    async with sessions() as db:
        with pytest.raises(IntegrityError):
            await db.execute(
                update(User).where(User.id == alice).values(is_active=True)
            )
            await db.commit()
    async with sessions() as db:
        new = User(
            email="erase@example.test", hashed_password=get_password_hash(PASSWORD)
        )
        db.add(new)
        await db.commit()
        assert new.id not in (alice, bob)


@pytest.mark.asyncio
async def test_last_admin_and_local_profile_cannot_delete(deletion_runtime):
    client, owner, sessions, tokens, (alice, _), _item = deletion_runtime
    async with sessions() as db:
        await db.execute(update(User).where(User.id == alice).values(role="admin"))
        await db.commit()
    result = await client.post(
        "/api/auth/account-deletion", headers=authorization(tokens), json=command()
    )
    assert result.status_code == 409
    assert result.json()["error"] == "account.deletion.last.admin"
    local = await client.post(
        "/api/auth/account-deletion",
        headers={"X-Lumora-Local-Profile-Id": "local-test"},
        json=command(),
    )
    assert local.status_code == 401


@pytest.mark.asyncio
async def test_file_failure_resumes_without_restoring_account(
    deletion_runtime, monkeypatch
):
    client, owner, sessions, tokens, _ids, _item = deletion_runtime
    original = owner._erase_files

    def unavailable(*_args):
        raise OSError("controlled private cleanup failure")

    monkeypatch.setattr(owner, "_erase_files", unavailable)
    result = await client.post(
        "/api/auth/account-deletion", headers=authorization(tokens), json=command()
    )
    assert result.status_code == 202
    await owner.aclose()
    monkeypatch.setattr(owner, "_erase_files", original)
    replacement = AccountDeletions(sessions)
    await replacement.recover()
    assert (await replacement.status(result.json()["request_id"], _ids[0]))[
        "status"
    ] == "complete"
    await replacement.aclose()


@pytest.mark.asyncio
async def test_private_artifacts_indirect_history_and_expired_revocation_proof(
    deletion_runtime,
):
    from datetime import timedelta
    from app.config import settings
    from app.models.orm import (
        ManagedObject,
        ManagedObjectReference,
        ReviewSchedule,
        SentenceReviewItem,
        SourceItemUnit,
    )
    from app.services.core.auth import create_access_token

    client, owner, sessions, tokens, (alice, bob), shared_id = deletion_runtime
    avatar_a, avatar_b, object_id = str(uuid4()), str(uuid4()), uuid4().hex
    async with sessions() as db:
        db.add(
            ManagedObject(
                id=object_id,
                sha256="a" * 64,
                size_bytes=10,
                backend="local",
                intent_json={},
                state="ready",
            )
        )
        await db.flush()
        for subject, key in ((alice, avatar_a), (bob, avatar_b)):
            await db.execute(
                update(User)
                .where(User.id == subject)
                .values(avatar_key=key, avatar_object_id=object_id)
            )
            db.add(
                ManagedObjectReference(
                    owner_kind="user_avatar",
                    owner_id=str(subject),
                    role="avatar",
                    object_id=object_id,
                )
            )
        schedule = ReviewSchedule(
            due_at=utc_now(), fsrs_state="learning", status="active"
        )
        db.add(schedule)
        await db.flush()
        schedule_id = schedule.id
        db.add(
            SentenceReviewItem(
                user_id=str(alice),
                schedule_id=schedule.id,
                source_id="plain_text:private:0",
                sentence_index=0,
                sentence_text="Private sentence",
                enrolled_at=utc_now(),
            )
        )
        shared = await db.get(SourceItem, shared_id)
        private = SourceItem(
            source_db_id=shared.source_db_id,
            item_id="private-text",
            title="Private title",
            item_type="book",
            status="active",
            detail_json={
                "source_format": "plain_text",
                "owner_user_id": str(alice),
                "full_text": "Private sentence",
            },
        )
        db.add(private)
        await db.flush()
        private_id = private.id
        db.add(
            SourceItemUnit(
                source_item_id=private.id,
                source_id="plain_text:private:0",
                source_type="plain_text",
                unit_index=0,
                title="Private title",
                progress_unit="sentence",
                detail_json={"full_text": "Private sentence"},
            )
        )
        await db.commit()
    avatars = settings.home_dir / "avatars"
    avatars.mkdir(parents=True)
    (avatars / f"{avatar_a}.webp").write_bytes(b"legacy private avatar")
    (avatars / f"{avatar_b}.webp").write_bytes(b"other avatar")
    diagnostics = settings.home_dir / "diagnostics" / "preview-v1" / str(alice)
    diagnostics.mkdir(parents=True)
    (diagnostics / "private.json").write_text("{}")
    response = await client.post(
        "/api/auth/account-deletion", headers=authorization(tokens), json=command()
    )
    await owner.aclose()
    assert response.status_code in (200, 202)
    assert not (avatars / f"{avatar_a}.webp").exists()
    assert (avatars / f"{avatar_b}.webp").read_bytes() == b"other avatar"
    assert not diagnostics.exists()
    async with sessions() as db:
        assert await db.get(ReviewSchedule, schedule_id) is None
        assert (
            await db.scalar(
                select(SourceItemUnit.id).where(
                    SourceItemUnit.source_item_id == private_id
                )
            )
            is None
        )
        private = await get_source_item_content(db, private_id)
        assert private.title == "Deleted content" and private.detail_json == {}
        assert (await db.get(ManagedObject, object_id)).state == "ready"
        assert list(await db.scalars(select(ManagedObjectReference.owner_id))) == [
            str(bob)
        ]
    expired, _ = create_access_token(
        {"sub": str(alice), "token_version": 0}, expires_delta=timedelta(seconds=-1)
    )
    proof = {"Authorization": f"Bearer {expired}"}
    assert (
        await client.post("/api/auth/account-deletion/status", headers=proof)
    ).json()["status"] == "complete"
    assert (await client.get("/api/auth/me", headers=proof)).status_code == 401


@pytest.mark.asyncio
async def test_image_cleanup_preserves_a_publication_after_its_snapshot(
    deletion_runtime, monkeypatch
):
    from app.models.ai_tools.cache_orm import GeneratedImage
    from app.models.orm import ManagedObject, ManagedObjectReference
    from app.services.core.managed_files import ManagedFiles

    client, owner, sessions, tokens, _ids, _item = deletion_runtime
    old_image, new_image = uuid4(), uuid4()
    old_object, new_object = uuid4().hex, uuid4().hex
    async with sessions() as db:
        db.add_all(
            [
                ManagedObject(
                    id=object_id,
                    sha256=fingerprint * 64,
                    size_bytes=10,
                    backend="local",
                    intent_json={},
                    state="ready",
                )
                for object_id, fingerprint in ((old_object, "a"), (new_object, "b"))
            ]
        )
        await db.flush()
        db.add(
            GeneratedImage(
                id=old_image,
                word="old",
                context_hash="a" * 64,
                sentence="Old cached text",
                image_prompt="Old prompt",
                managed_object_id=old_object,
            )
        )
        db.add(
            ManagedObjectReference(
                owner_kind="generated_image",
                owner_id=str(old_image),
                role="image",
                object_id=old_object,
            )
        )
        await db.commit()

    detach = ManagedFiles.detach

    async def publish_between_snapshot_and_delete(db, object_id, **kwargs):
        await detach(db, object_id, **kwargs)
        if kwargs["owner_kind"] == "generated_image":
            # Force the query gap on both engines (SQLite serializes writers).
            # This models a different flight publishing after the cache snapshot.
            db.add(
                GeneratedImage(
                    id=new_image,
                    word="new",
                    context_hash="b" * 64,
                    sentence="Another account's new cached text",
                    image_prompt="New prompt",
                    managed_object_id=new_object,
                )
            )
            db.add(
                ManagedObjectReference(
                    owner_kind="generated_image",
                    owner_id=str(new_image),
                    role="image",
                    object_id=new_object,
                )
            )
            await db.flush()

    monkeypatch.setattr(ManagedFiles, "detach", publish_between_snapshot_and_delete)
    response = await client.post(
        "/api/auth/account-deletion", headers=authorization(tokens), json=command()
    )
    await owner.aclose()
    assert (await owner.status(response.json()["request_id"], _ids[0]))[
        "status"
    ] == "complete"
    async with sessions() as db:
        assert await db.get(GeneratedImage, old_image) is None
        assert (await db.get(ManagedObject, old_object)).state == "retired"
        assert (await db.get(GeneratedImage, new_image)).managed_object_id == new_object
        assert (await db.get(ManagedObject, new_object)).state == "ready"
        assert list(await db.scalars(select(ManagedObjectReference.owner_id))) == [
            str(new_image)
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "library_database",
    [pytest.param("postgresql", marks=pytest.mark.postgres)],
    indirect=True,
)
async def test_erasure_locks_all_items_before_shared_objects(
    deletion_runtime, monkeypatch
):
    import asyncio
    import app.services.core.account_deletion as deletion_module
    from app.models.orm import ManagedObject, ManagedObjectReference

    client, owner, sessions, tokens, (alice, bob), first_item = deletion_runtime
    object_id = uuid4().hex
    async with sessions() as db:
        db.add(
            ManagedObject(
                id=object_id,
                sha256="a" * 64,
                size_bytes=10,
                backend="local",
                intent_json={},
                state="ready",
            )
        )
        await db.flush()
        await db.execute(
            update(User)
            .where(User.id == alice)
            .values(avatar_object_id=object_id, avatar_key=str(uuid4()))
        )
        db.add(
            ManagedObjectReference(
                owner_kind="user_avatar",
                owner_id=str(alice),
                role="avatar",
                object_id=object_id,
            )
        )
        first = await db.get(SourceItem, first_item)
        second = SourceItem(
            source_db_id=first.source_db_id,
            item_id="later",
            title="Later book",
            item_type="book",
            status="active",
            detail_json={"source_format": "epub"},
        )
        db.add(second)
        await db.flush()
        second_item = second.id
        db.add(
            LibraryEntry(
                user_id=str(alice), source_item_id=second_item, status="active"
            )
        )
        await db.commit()

    locking_later_item = asyncio.Event()
    lock_item = deletion_module.lock_imported_item

    async def observe_later_item(db, item_id):
        if item_id == second_item:
            locking_later_item.set()
        return await lock_item(db, item_id)

    monkeypatch.setattr(deletion_module, "lock_imported_item", observe_later_item)
    async with sessions() as writer:
        # A publisher holds this later item's domain lock and then needs shared
        # bytes. Erasure must not hold those bytes while waiting for this item.
        await lock_item(writer, second_item)
        deleting = asyncio.create_task(
            client.post(
                "/api/auth/account-deletion",
                headers=authorization(tokens),
                json=command(),
            )
        )
        try:
            await asyncio.wait_for(locking_later_item.wait(), timeout=10)
            await writer.execute(
                select(ManagedObject.id)
                .where(ManagedObject.id == object_id)
                .with_for_update()
            )
            await writer.commit()
        finally:
            await writer.rollback()
            response = await deleting
    await owner.aclose()
    assert (await owner.status(response.json()["request_id"], alice))[
        "status"
    ] == "complete"
    async with sessions() as db:
        assert (await db.get(User, bob)).is_active
        assert list(await db.scalars(select(LibraryEntry.user_id))) == [str(bob)]


@pytest.mark.asyncio
async def test_an_admitted_job_cannot_recreate_ownerless_private_cache(
    deletion_runtime,
):
    from app.models.ai_tools.cache_orm import ContextExplanationCache
    from app.services.core.account_write_guard import account_write_subject
    from app.services.core.observability import ApplicationError

    client, owner, sessions, tokens, (alice, _), _item = deletion_runtime
    await client.post(
        "/api/auth/account-deletion", headers=authorization(tokens), json=command()
    )
    await owner.aclose()
    marker = account_write_subject.set(alice)
    try:
        async with sessions() as db:
            db.add(
                ContextExplanationCache(
                    cache_key="private",
                    text="Private text",
                    sentence_preview="Private sentence",
                    style="default",
                    model_signature="test",
                    prompt_version=1,
                    explanation="Private result",
                )
            )
            with pytest.raises(ApplicationError, match="permanently deleted"):
                await db.commit()
    finally:
        account_write_subject.reset(marker)
    async with sessions() as db:
        assert await db.scalar(select(ContextExplanationCache.id)) is None


@pytest.mark.asyncio
async def test_concurrent_administrators_cannot_both_delete(deletion_runtime):
    import asyncio

    client, owner, sessions, _tokens, ids, _item = deletion_runtime
    async with sessions() as db:
        await db.execute(update(User).where(User.id.in_(ids)).values(role="admin"))
        await db.commit()
        tokens = [create_token_pair(await db.get(User, subject)) for subject in ids]
    results = await asyncio.gather(
        *(
            client.post(
                "/api/auth/account-deletion",
                headers=authorization(token),
                json=command(),
            )
            for token in tokens
        )
    )
    assert sum(result.status_code in (200, 202) for result in results) == 1
    assert sum(result.status_code == 409 for result in results) == 1
    await owner.aclose()
    async with sessions() as db:
        assert (
            len(
                list(
                    await db.scalars(
                        select(User.id).where(
                            User.role == "admin", User.is_active.is_(True)
                        )
                    )
                )
            )
            == 1
        )


def test_every_registered_owner_table_is_classified():
    owners = {
        table.name
        for table in Base.metadata.tables.values()
        if {"user_id", "owner_user_id"} & set(table.columns.keys())
    }
    assert owners <= ACCOUNT_TABLES


@pytest.mark.asyncio
async def test_account_deletion_migration_is_idempotent_and_fences_late_inserts(
    library_database,
):
    from app.db.account_deletion_v1 import (
        upgrade_account_deletion_v1,
        downgrade_account_deletion_v1,
    )

    engine, _sessions = library_database
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, is_active BOOLEAN NOT NULL, deleted_at TIMESTAMP)"
            )
        )
        await conn.execute(
            text("CREATE TABLE user_preferences (user_id TEXT PRIMARY KEY, value TEXT)")
        )
        await conn.execute(text("INSERT INTO users(id,is_active) VALUES (1,TRUE)"))
        await conn.run_sync(upgrade_account_deletion_v1)
        await conn.run_sync(upgrade_account_deletion_v1)
        await conn.execute(text("INSERT INTO user_preferences VALUES ('1', 'private')"))
        await conn.execute(
            text(
                "UPDATE users SET deleted_at=CURRENT_TIMESTAMP,is_active=FALSE WHERE id=1"
            )
        )
        await conn.execute(text("DELETE FROM user_preferences WHERE user_id='1'"))
    async with engine.begin() as conn:
        with pytest.raises(IntegrityError):
            async with conn.begin_nested():
                await conn.execute(
                    text("INSERT INTO user_preferences VALUES ('1','late')")
                )
        await conn.execute(
            text("INSERT INTO user_preferences VALUES ('local:one','local')")
        )
        await conn.execute(
            text("INSERT INTO user_preferences VALUES ('default_user','legacy')")
        )
        await conn.run_sync(downgrade_account_deletion_v1)
    async with engine.begin() as conn:
        tables = await conn.run_sync(
            lambda sync: __import__("sqlalchemy").inspect(sync).get_table_names()
        )
        assert "account_deletions" not in tables
        assert await conn.scalar(text("SELECT count(*) FROM user_preferences")) == 2
