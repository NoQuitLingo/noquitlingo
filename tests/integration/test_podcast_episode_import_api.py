import asyncio
from contextlib import asynccontextmanager, suppress
from datetime import timedelta

import pytest
from fastapi import FastAPI, Header
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import podcast_feed_routes as routes
from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import Base, get_db
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.services.content.podcast.podcast_episode_import import (
    PodcastEpisodeImportWorker,
)
from app.services.content.podcast.podcast_feed_fetch import (
    FeedFetchError,
    FetchedFeedDocument,
)
from app.services.content.podcast.podcast_feed_refresh_runner import (
    PodcastFeedRefreshRunner,
)
from app.services.content.podcast.podcast_service import PodcastService

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]
_RSS_URL = "https://publisher.example.test/feed.xml"
_RSS = b"""<rss version="2.0"><channel><title>Publisher title</title>
    <item><title>First episode</title><guid>one</guid>
    <enclosure url="https://media.example.test/first.mp3" type="audio/mpeg" />
    </item></channel></rss>"""
_EMPTY_RSS = (
    b'<rss version="2.0"><channel><title>Publisher title</title></channel></rss>'
)


class Publisher:
    def __init__(self):
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.calls = []
        self.response = _RSS

    @asynccontextmanager
    async def client(self):
        yield object()

    async def fetch(self, _client, rss_url, *, max_body_bytes):
        self.calls.append(rss_url)
        self.started.set()
        await self.release.wait()
        if isinstance(self.response, Exception):
            raise self.response
        return FetchedFeedDocument(body=self.response)


@pytest.fixture
async def podcast_api(tmp_path, monkeypatch):
    file = tmp_path / "podcast.sqlite"
    url = f"sqlite+aiosqlite:///{file.as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.25)
    install_sqlite_pragmas(engine, database_url=url)
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as connection:
        await connection.run_sync(
            lambda connection: Base.metadata.create_all(
                connection,
                tables=[
                    PodcastFeed.__table__,
                    PodcastFeedSubscription.__table__,
                    PodcastEpisode.__table__,
                    PodcastEpisodeProgress.__table__,
                    DesktopLocalMutation.__table__,
                ],
            )
        )
    publisher = Publisher()
    runner = PodcastFeedRefreshRunner(session_factory=factory, fetcher=publisher)
    service = PodcastService(artwork_prewarm_scheduler=lambda **_: 0)
    service.feed.refresh_runner = runner
    monkeypatch.setattr(routes, "podcast_service", service)
    monkeypatch.setattr(settings, "LUMORALINGO_LOCAL_DATABASE_PATH", str(file))

    async def session():
        async with factory() as db:
            yield db

    async def test_user(x_fixture_user: str = Header(default="local:first")):
        return x_fixture_user

    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[routes.get_current_user_id] = test_user
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as api:
            yield api, factory, publisher, runner
    finally:
        await engine.dispose()


async def follow(api, rss_url=_RSS_URL, user="local:first"):
    response = await api.post(
        "/subscribe",
        json={"rss_url": rss_url, "title": "Discovery title"},
        headers={"x-fixture-user": user},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def test_follow_commits_before_publisher_and_two_accounts_share_an_import(
    podcast_api,
):
    api, factory, publisher, runner = podcast_api
    first = await follow(api)
    feed_id = first["id"]
    assert (first["title"], first["episode_import_status"]) == (
        "Discovery title",
        "pending",
    )
    assert publisher.calls == []
    async with factory() as db:
        mutation = await db.scalar(select(DesktopLocalMutation))
        assert mutation.operation == "subscribe"
        assert mutation.payload_json["rss_url"] == _RSS_URL
        assert "episode_import_status" not in mutation.payload_json

    worker = PodcastEpisodeImportWorker(factory, runner)
    task = asyncio.create_task(worker.run_next())
    try:
        await asyncio.wait_for(publisher.started.wait(), 2)
        # Reaching these real API reads/writes while fetch is held proves the
        # one-connection pool was returned. A second worker also cannot refetch.
        second = await follow(
            api, "https://PUBLISHER.example.test:443/feed.xml#link", "local:second"
        )
        assert second["id"] == feed_id
        assert (await api.get("/feeds")).json()[0]["episode_import_status"] == "pending"
        assert await runner.select_due_feed_ids(max_age_seconds=1) == []
        await runner.refresh_one(feed_id, reason="manual")
        preview = await api.post("/preview", json={"rss_url": _RSS_URL})
        assert preview.json()["feed"]["episode_import_status"] == "pending"
        assert not await PodcastEpisodeImportWorker(factory, runner).run_next()
        assert publisher.calls == [_RSS_URL]
    finally:
        publisher.release.set()
        await task

    for user in ("local:first", "local:second"):
        detail = (
            await api.get(f"/feed/{feed_id}", headers={"x-fixture-user": user})
        ).json()
        assert detail["is_subscribed"] is True
        assert detail["feed"]["episode_import_status"] == "ready"
        assert detail["feed"]["title"] == "Publisher title"
        assert [episode["guid"] for episode in detail["episodes"]] == ["one"]


async def test_failed_import_keeps_subscription_and_retry_can_finish_empty(podcast_api):
    api, factory, publisher, runner = podcast_api
    feed_id = (await follow(api))["id"]
    worker = PodcastEpisodeImportWorker(factory, runner)
    publisher.response = FeedFetchError("rss_unreachable", "fixture")
    publisher.release.set()
    assert await worker.run_next()
    failed = (await api.get(f"/feed/{feed_id}")).json()
    assert failed["is_subscribed"] is True
    assert failed["feed"]["episode_import_status"] == "failed"
    assert (await follow(api))["episode_import_status"] == "failed"
    retry_path = f"/feed/{feed_id}/episode-import/retry"
    assert (
        await api.post(retry_path, headers={"x-fixture-user": "local:stranger"})
    ).status_code == 404
    assert not await worker.run_next()
    assert (await api.post(retry_path)).json()["episode_import_status"] == "pending"
    publisher.response = _EMPTY_RSS
    assert await worker.run_next()
    empty = (await api.get(f"/feed/{feed_id}")).json()
    assert empty["feed"]["episode_import_status"] == "ready"
    assert empty["total_episodes"] == 0 and empty["episodes"] == []
    assert publisher.calls == [_RSS_URL, _RSS_URL]


async def test_graceful_stop_keeps_import_pending_for_the_next_runtime(podcast_api):
    api, factory, publisher, runner = podcast_api
    feed_id = (await follow(api))["id"]
    task = asyncio.create_task(PodcastEpisodeImportWorker(factory, runner).run_next())
    try:
        await asyncio.wait_for(publisher.started.wait(), 2)
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task

    saved = (await api.get(f"/feed/{feed_id}")).json()
    assert saved["is_subscribed"] is True
    assert saved["feed"]["episode_import_status"] == "pending"
    publisher.release.set()
    assert await PodcastEpisodeImportWorker(factory, runner).run_next()
    finished = (await api.get(f"/feed/{feed_id}")).json()
    assert finished["feed"]["episode_import_status"] == "ready"
    assert [episode["guid"] for episode in finished["episodes"]] == ["one"]


async def test_restarted_worker_reclaims_lease_and_fences_the_old_owner(podcast_api):
    api, factory, publisher, runner = podcast_api
    feed_id = (await follow(api))["id"]
    clock = utc_now()
    old_worker = PodcastEpisodeImportWorker(factory, runner, clock=lambda: clock)
    publisher.response = _RSS.replace(b"Publisher title", b"Superseded").replace(
        b"<guid>one</guid>", b"<guid>stale</guid>"
    )
    abandoned = asyncio.create_task(old_worker.run_next())
    try:
        await asyncio.wait_for(publisher.started.wait(), 2)
        new_publisher = Publisher()
        new_publisher.release.set()
        new_runner = PodcastFeedRefreshRunner(
            session_factory=factory, fetcher=new_publisher
        )
        restarted = PodcastEpisodeImportWorker(factory, new_runner, clock=lambda: clock)
        assert not await restarted.run_next()
        clock += timedelta(minutes=5)
        assert await restarted.run_next()
    finally:
        publisher.release.set()
        await abandoned
    detail = (await api.get(f"/feed/{feed_id}")).json()
    assert detail["feed"]["episode_import_status"] == "ready"
    assert detail["feed"]["title"] == "Publisher title"
    assert [episode["guid"] for episode in detail["episodes"]] == ["one"]
