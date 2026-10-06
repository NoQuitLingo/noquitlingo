# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL and native-tool fixtures
"""Private review-audio HTTP over actual SQL and local/deterministic-S3 bytes."""

import hashlib
from types import SimpleNamespace

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select

from app.api.routers.learning import podcast_review as routes
from app.api.security import auth_deps
from app.app_factory import register_exception_handlers
from app.core.db import get_async_session_factory, get_db
from app.models.auth.user_orm import User
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewClip,
    PodcastReviewClipAsset,
    PodcastReviewItem,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule
from app.services.core.auth import create_access_token
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from app.services.learning.managed_podcast_review_assets import (
    ManagedPodcastReviewAssets,
)
from tests.helpers.managed_storage import fake_s3
from tests.helpers.local_retention import (
    assert_ephemeral,
    assert_not_retained,
    assert_retained,
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_podcast_review_asset_preparation import (
    _generate_tone,
    real_media_tools,  # noqa: F401
)

pytestmark = pytest.mark.integration
_AUDIO = b"immutable review audio read-contract fixture" * 64


def headers(user_id=1):
    token, _ = create_access_token({"sub": str(user_id), "token_version": 0})
    return {"Authorization": f"Bearer {token}"}


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def clip_http(library_database, request, tmp_path):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            User,
            PodcastFeed,
            PodcastEpisode,
            PodcastClipPlan,
            PodcastReviewClipAsset,
            PodcastReviewClip,
            ReviewSchedule,
            PodcastReviewItem,
        ):
            await conn.run_sync(model.__table__.create)
    async with sessions() as db:
        db.add_all(
            [
                User(email="alice@example.test", hashed_password="unused"),
                User(email="bob@example.test", hashed_password="unused"),
            ]
        )
        feed = PodcastFeed(rss_url="https://example.test/feed", title="Review feed")
        db.add(feed)
        await db.flush()
        episode = PodcastEpisode(
            feed_id=feed.id,
            guid="review-asset",
            title="Review episode",
            audio_url="https://example.test/episode.mp3",
            duration_seconds=10,
        )
        db.add(episode)
        await db.flush()
        for user_id in ("1", "2"):
            plan = PodcastClipPlan(
                user_id=user_id,
                episode_id=episode.id,
                session_key="session",
                coverage=1,
                algorithm_version="retained",
                candidate_snapshot=[],
                status="confirmed",
            )
            db.add(plan)
            await db.flush()
            db.add(
                PodcastReviewClip(
                    plan_id=plan.id,
                    episode_id=episode.id,
                    user_id=user_id,
                    clip_key="retained",
                    candidate_key="candidate",
                    start_seconds=1,
                    end_seconds=3,
                    transcript="Retained learning text",
                    score=1,
                )
            )
        await db.commit()
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    scratch = tmp_path / "work"
    scratch.mkdir()
    files.workspaces = StorageWorkspaces(
        scratch / "preparation",
        DiskBudget(scratch, total_bytes=256 * 1024**2, min_free_bytes=0),
        files.work,
    )
    owner = ManagedPodcastReviewAssets(files, sessions)
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(routes.router)
    app.state.content_runtime = SimpleNamespace(podcast_review_assets=owner)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions

    async def db_dependency():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = db_dependency
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield owner, files, sessions, engine, provider, client, app
    finally:
        await owner.aclose()
        await files.aclose()


async def seed_asset(context, tmp_path, *, user_id="1"):
    _, files, sessions, _, _, _, _ = context
    source = tmp_path / f"owned-audio-{user_id}"
    source.write_bytes(_AUDIO)
    operation = f"test-review:{user_id}"
    published = await files.publish(
        source, operation_key=operation, content_type="audio/mp4"
    )
    async with sessions() as db:
        asset = PodcastReviewClipAsset(
            owner_user_id=user_id,
            sha256=published.receipt.sha256,
            source_sha256=published.receipt.sha256,
            relative_path=None,
            managed_object_id=published.object_id,
            mime_type="audio/mp4",
            byte_size=len(_AUDIO),
            duration_seconds=2,
        )
        db.add(asset)
        await db.flush()
        await files.attach(
            db,
            published.object_id,
            owner_kind="podcast_review_audio",
            owner_id=str(asset.id),
            role="audio",
        )
        await files.release_publication(db, operation)
        await db.commit()
        return asset.id, published.object_id


def assert_clean(files, engine):
    assert engine.pool.checkedout() == 0
    assert not files._readers and not files._publications
    assert files.workspaces.budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_every_read_is_authorized_and_metadata_reads_do_not_open_storage(
    clip_http, tmp_path, monkeypatch
):
    _, files, sessions, engine, provider, client, _ = clip_http
    asset_id, _ = await seed_asset(clip_http, tmp_path)
    url = f"/api/podcast-review/assets/{asset_id}"
    opened = []
    original = files.storage.open_read

    def open_checked(receipt, **kwargs):
        assert engine.pool.checkedout() == 0
        opened.append(kwargs)
        return original(receipt, **kwargs)

    def forbidden(*args, **kwargs):
        pytest.fail("review asset HTTP must not materialize or hash a source")

    monkeypatch.setattr(files.storage, "open_read", open_checked)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    provider.calls.clear()
    head = await client.head(url, headers=headers())
    assert head.status_code == 200 and not head.content
    assert int(head.headers["content-length"]) == len(_AUDIO)
    retention = {
        "key": f"podcast-review-audio/{asset_id}/v1",
        "revision": hashlib.sha256(_AUDIO).hexdigest(),
    }
    assert_retained(head, **retention)
    assert head.headers["content-type"] == "audio/mp4"
    etag = head.headers["etag"]
    unchanged = await client.get(url, headers={**headers(), "If-None-Match": etag})
    assert unchanged.status_code == 304
    assert_retained(unchanged, **retention, etag=etag)
    assert not opened and not provider.calls
    complete = await client.get(url, headers=headers())
    assert complete.content == _AUDIO and complete.status_code == 200
    partial = await client.get(
        url, headers={**headers(), "Range": "bytes=4-27", "If-Range": etag}
    )
    assert partial.status_code == 206 and partial.content == _AUDIO[4:28]
    assert partial.headers["content-range"] == f"bytes 4-27/{len(_AUDIO)}"
    mismatched = await client.get(
        url, headers={**headers(), "Range": "bytes=4-27", "If-Range": '"stale"'}
    )
    assert mismatched.status_code == 200 and mismatched.content == _AUDIO
    for response in (complete, partial, mismatched):
        assert_retained(response, **retention, etag=etag)
    before = len(opened)
    bad_range = await client.get(url, headers={**headers(), "Range": "bytes=999999-"})
    assert bad_range.status_code == 416
    assert_ephemeral(bad_range)
    for method in ("GET", "HEAD"):
        for auth, expected in (({}, 401), (headers(2), 404)):
            response = await client.request(
                method, url, headers={**auth, "If-None-Match": etag}
            )
            assert response.status_code == expected
            assert_not_retained(response)
    assert len(opened) == before
    async with sessions() as db:
        user = await db.get(User, 1)
        user.token_version += 1
        await db.commit()
    assert (
        await client.head(url, headers={**headers(), "If-None-Match": etag})
    ).status_code == 401
    assert len(opened) == before
    assert_clean(files, engine)


@pytest.mark.asyncio
@pytest.mark.parametrize("damage", ["reference", "retired", "legacy"])
async def test_known_incomplete_asset_never_falls_back_to_a_local_file(
    clip_http, tmp_path, damage
):
    _, files, sessions, engine, provider, client, _ = clip_http
    asset_id, object_id = await seed_asset(clip_http, tmp_path)
    retained = tmp_path / "retained.m4a"
    retained.write_bytes(b"mutable legacy bytes must not be served")
    async with sessions() as db:
        if damage == "reference":
            await db.execute(
                delete(ManagedObjectReference).where(
                    ManagedObjectReference.object_id == object_id
                )
            )
        elif damage == "retired":
            (await db.get(ManagedObject, object_id)).state = "retired"
        else:
            asset = await db.get(PodcastReviewClipAsset, asset_id)
            asset.managed_object_id, asset.relative_path = None, str(retained)
        await db.commit()
    provider.calls.clear()
    url = f"/api/podcast-review/assets/{asset_id}"
    for method in ("GET", "HEAD"):
        own = await client.request(
            method, url, headers={**headers(), "If-None-Match": "*"}
        )
        assert own.status_code == 409
        assert own.headers["cache-control"] == "private, no-store"
        assert (
            await client.request(method, url, headers=headers(2))
        ).status_code == 404
    assert (
        not provider.calls
        and retained.read_bytes() == b"mutable legacy bytes must not be served"
    )
    assert_clean(files, engine)


@pytest.mark.asyncio
async def test_retained_asset_without_a_clip_is_still_an_independent_private_owner(
    clip_http, tmp_path
):
    _, files, sessions, engine, _, client, _ = clip_http
    asset_id, object_id = await seed_asset(clip_http, tmp_path)
    async with sessions() as db:
        clip = await db.get(PodcastReviewClip, 1)
        clip.asset_id = asset_id
        await db.commit()
    async with sessions() as db:
        await db.execute(delete(PodcastReviewClip))
        await db.commit()
    url = f"/api/podcast-review/assets/{asset_id}"
    response = await client.get(url, headers=headers())
    assert response.status_code == 200 and response.content == _AUDIO
    async with sessions() as db:
        assert (await db.get(ManagedObject, object_id)).state == "ready"
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 1
        )
    assert (await client.get(url, headers=headers(2))).status_code == 404
    assert_clean(files, engine)


@pytest.mark.asyncio
async def test_real_upload_preserves_canonical_bytes_replays_and_private_logical_assets(
    clip_http, tmp_path, real_media_tools
):
    _, files, sessions, engine, _, client, _ = clip_http
    source = tmp_path / "client-cut.m4a"
    _generate_tone(real_media_tools[0], source, canonical=True)
    payload = source.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()

    async def upload(clip_id, user_id=1, data=payload):
        return await client.put(
            f"/api/podcast-review/clips/{clip_id}/asset",
            headers=headers(user_id),
            files={"audio": ("private-picked-file.m4a", data, "audio/mp4")},
            data={"source_sha256": hashlib.sha256(data).hexdigest()},
        )

    first = await upload(1)
    assert first.status_code == 200, first.text
    value = first.json()
    assert value["reused"] is False
    assert value["clip"]["status"] == "ready_new"
    assert value["clip"]["source_sha256"] == value["clip"]["asset_sha256"] == digest
    assert value["clip"]["transcript"] == "Retained learning text"
    assert not {"managed_object_id", "relative_path"}.intersection(value["clip"])
    replay = await upload(1)
    assert replay.status_code == 200 and replay.json()["reused"] is True
    assert replay.json()["clip"] == value["clip"]
    conflict = await upload(1, data=b"different verified bytes")
    assert conflict.status_code == 409
    assert (await upload(1, user_id=2)).status_code == 404
    second = await upload(2, user_id=2)
    assert second.status_code == 200, second.text
    other = second.json()["clip"]
    assert other["asset_id"] != value["clip"]["asset_id"]
    assert other["asset_url"] != value["clip"]["asset_url"]
    for clip, user_id in ((value["clip"], 1), (other, 2)):
        audio = await client.get(clip["asset_url"], headers=headers(user_id))
        assert audio.status_code == 200 and audio.content == payload
        assert (
            await client.get(clip["asset_url"], headers=headers(3 - user_id))
        ).status_code == 404
    async with sessions() as db:
        assets = (await db.scalars(select(PodcastReviewClipAsset))).all()
        assert (
            len(assets) == 2 and len({asset.managed_object_id for asset in assets}) == 1
        )
        assert all(asset.relative_path is None for asset in assets)
        first_clip = await db.get(PodcastReviewClip, 1)
        assert first_clip.upload_attempts == 1 and first_clip.status == "ready_new"
    assert_clean(files, engine)


@pytest.mark.asyncio
async def test_local_profile_read_admission_stays_bound_to_the_exact_sidecar(
    clip_http, tmp_path, monkeypatch
):
    _, files, _, engine, _, client, _ = clip_http
    asset_id, _ = await seed_asset(clip_http, tmp_path, user_id="local:review-fixture")
    monkeypatch.setattr(auth_deps.settings, "DATABASE_URL", str(engine.url))
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", str(engine.url.database)
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "review-fixture"
    )
    url = f"/api/podcast-review/assets/{asset_id}"
    for method in ("GET", "HEAD"):
        own = await client.request(
            method, url, headers={"X-Lumora-Local-Profile-Id": "review-fixture"}
        )
        expected = 200 if engine.dialect.name == "sqlite" else 401
        assert own.status_code == expected
        if expected == 200:
            retention = {
                "key": f"podcast-review-audio/{asset_id}/v1",
                "revision": hashlib.sha256(_AUDIO).hexdigest(),
            }
            assert_retained(own, **retention)
            conditional = await client.request(
                method,
                url,
                params={"local_profile_id": "review-fixture"},
                headers={"If-None-Match": own.headers["etag"]},
            )
            assert conditional.status_code == 304
            assert_retained(conditional, **retention, etag=own.headers["etag"])
        wrong = await client.request(
            method, url, params={"local_profile_id": "another-profile"}
        )
        assert wrong.status_code == 401
        assert_not_retained(wrong)
        assert (await client.request(method, url, headers=headers())).status_code == 404
    assert_clean(files, engine)


@pytest.mark.asyncio
async def test_upload_failures_persist_safe_codes_without_publishing_audio(
    clip_http, real_media_tools
):
    _, files, sessions, engine, provider, client, _ = clip_http
    payload = b"not-a-real-audio-file"
    for digest, expected in (
        ("0" * 64, "upload_hash_mismatch"),
        (hashlib.sha256(payload).hexdigest(), "upload_decode_unsupported"),
    ):
        failed = await client.put(
            "/api/podcast-review/clips/1/asset",
            headers=headers(),
            files={"audio": ("private-native-path.m4a", payload, "audio/mp4")},
            data={"source_sha256": digest},
        )
        assert failed.status_code == 422, failed.text
        assert "private-native-path" not in failed.text
        async with sessions() as db:
            clip = await db.get(PodcastReviewClip, 1)
            assert clip.status == "upload_failed" and clip.upload_error == expected
            assert clip.asset_id is None
    async with sessions() as db:
        assert (await db.get(PodcastReviewClip, 1)).upload_attempts == 2
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 0
    inventory = await client.get("/api/podcast-review/inventory", headers=headers())
    assert inventory.status_code == 200
    assert inventory.json()["pending_sync_count"] == 0
    assert inventory.json()["upload_failed_count"] == 1
    assert inventory.json()["new_count"] == 0
    assert not [call for call in provider.calls if call[0] == "put"]
    assert_clean(files, engine)


@pytest.mark.asyncio
async def test_missing_runtime_fails_closed_without_legacy_reads(clip_http):
    _, _, _, _, _, client, app = clip_http
    app.state.content_runtime = None
    for method in ("GET", "HEAD"):
        unavailable = await client.request(
            method, "/api/podcast-review/assets/1", headers=headers()
        )
        assert unavailable.status_code == 503
        assert unavailable.headers["cache-control"] == "private, no-store"
    response = await client.put(
        "/api/podcast-review/clips/1/asset",
        headers=headers(),
        files={"audio": ("clip.m4a", b"input", "audio/mp4")},
        data={"source_sha256": hashlib.sha256(b"input").hexdigest()},
    )
    assert response.status_code == 503 and response.json()["retryable"] is True
