import asyncio
from contextlib import asynccontextmanager, suppress
from datetime import timedelta

import pytest
from fastapi import FastAPI, Header
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update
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
from app.services.content.podcast.podcast_episode_import import PodcastEpisodeImporter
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
        self.started = asyncio.Queue()
        self.release = asyncio.Event()
        self.calls = []
        self.response = _RSS

    @asynccontextmanager
    async def client(self):
        yield object()

    async def fetch(self, _client, rss_url, *, max_body_bytes):
        self.calls.append(rss_url)
        self.started.put_nowait((rss_url, utc_now()))
        await self.release.wait()
        if isinstance(self.response, Exception):
            raise self.response
        return FetchedFeedDocument(body=self.response)

    async def next_request(self):
        return await asyncio.wait_for(self.started.get(), 2)


@asynccontextmanager
async def running(importer):
    task = asyncio.create_task(importer.run())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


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
    monkeypatch.setattr(settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", str(file))

    async def session():
        async with factory() as db:
            yield db

    async def test_user(x_fixture_user: str = Header(default="local:first")):
        return x_fixture_user

    importer = PodcastEpisodeImporter(factory, runner)
    app = FastAPI()
    app.state.podcast_episode_importer = importer
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[routes.get_current_user_id] = test_user
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as api:
            yield api, factory, publisher, runner, importer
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


async def wait_for_status(api, feed_id, status):
    async with asyncio.timeout(2):
        while True:
            detail = (await api.get(f"/feed/{feed_id}")).json()
            if detail["feed"]["episode_import_status"] == status:
                return detail
            await asyncio.sleep(0.01)


async def test_follow_returns_while_import_is_blocked_and_shares_the_feed(podcast_api):
    api, factory, publisher, runner, importer = podcast_api
    async with running(importer):
        first = await asyncio.wait_for(follow(api), 2)
        feed_id = first["id"]
        assert (first["title"], first["episode_import_status"]) == (
            "Discovery title",
            "pending",
        )
        rss_url, _ = await publisher.next_request()
        assert rss_url == _RSS_URL
        async with factory() as db:
            mutation = await db.scalar(select(DesktopLocalMutation))
            assert mutation.operation == "subscribe"
            assert mutation.payload_json["rss_url"] == _RSS_URL
            assert "episode_import_status" not in mutation.payload_json

        # These reads and writes must succeed while RSS holds the only import open.
        second = await follow(
            api, "https://PUBLISHER.example.test:443/feed.xml#link", "local:second"
        )
        assert (second["id"], second["episode_import_status"]) == (feed_id, "pending")
        assert (await api.get("/feeds")).json()[0]["episode_import_status"] == "pending"
        assert await runner.select_due_feed_ids(max_age_seconds=1) == []
        await runner.refresh_one(feed_id, reason="manual")
        preview = await api.post("/preview", json={"rss_url": _RSS_URL})
        assert preview.json()["feed"]["episode_import_status"] == "pending"
        publisher.release.set()
        await wait_for_status(api, feed_id, "ready")

        for user in ("local:first", "local:second"):
            detail = (
                await api.get(f"/feed/{feed_id}", headers={"x-fixture-user": user})
            ).json()
            assert detail["is_subscribed"] is True
            assert detail["feed"]["title"] == "Publisher title"
            assert [episode["guid"] for episode in detail["episodes"]] == ["one"]
    assert publisher.calls == [_RSS_URL]


async def test_two_different_feeds_import_while_a_third_waits(podcast_api):
    api, factory, publisher, _, importer = podcast_api
    urls = [f"{_RSS_URL}?feed={i}" for i in range(3)]
    async with running(importer):
        feeds = [await follow(api, url) for url in urls]
        started = {(await publisher.next_request())[0] for _ in range(2)}
        assert started == set(urls[:2])
        async with factory() as db:
            waiting = await db.get(PodcastFeed, feeds[2]["id"])
            assert waiting.episode_import_status == "pending"
            assert waiting.episode_import_token is None

        publisher.release.set()
        assert (await publisher.next_request())[0] == urls[2]
        for feed in feeds:
            await wait_for_status(api, feed["id"], "ready")


async def test_failed_import_keeps_subscription_and_retry_can_finish_empty(podcast_api):
    api, _, publisher, _, importer = podcast_api
    publisher.response = FeedFetchError("rss_unreachable", "fixture")
    publisher.release.set()
    async with running(importer):
        feed_id = (await follow(api))["id"]
        failed = await wait_for_status(api, feed_id, "failed")
        assert failed["is_subscribed"] is True
        assert (await follow(api))["episode_import_status"] == "failed"
        retry_path = f"/feed/{feed_id}/episode-import/retry"
        assert (
            await api.post(retry_path, headers={"x-fixture-user": "local:stranger"})
        ).status_code == 404
        publisher.response = _EMPTY_RSS
        assert (await api.post(retry_path)).json()["episode_import_status"] == "pending"
        empty = await wait_for_status(api, feed_id, "ready")
        assert empty["total_episodes"] == 0 and empty["episodes"] == []
    assert publisher.calls == [_RSS_URL, _RSS_URL]


async def test_graceful_stop_keeps_import_pending_for_the_next_runtime(podcast_api):
    api, factory, publisher, runner, importer = podcast_api
    async with running(importer):
        feed_id = (await follow(api))["id"]
        await publisher.next_request()

    saved = (await api.get(f"/feed/{feed_id}")).json()
    assert saved["is_subscribed"] is True
    assert saved["feed"]["episode_import_status"] == "pending"
    publisher.release.set()
    async with running(PodcastEpisodeImporter(factory, runner)):
        finished = await wait_for_status(api, feed_id, "ready")
    assert [episode["guid"] for episode in finished["episodes"]] == ["one"]


async def test_restart_waits_for_lease_expiry_and_fences_old_owner(
    podcast_api, monkeypatch
):
    api, factory, publisher, runner, importer = podcast_api
    publisher.response = _RSS.replace(b"Publisher title", b"Superseded").replace(
        b"<guid>one</guid>", b"<guid>stale</guid>"
    )
    old_result = asyncio.get_running_loop().create_future()
    refresh_one = runner.refresh_one

    async def record_old_result(*args, **kwargs):
        result = await refresh_one(*args, **kwargs)
        old_result.set_result(result)
        return result

    monkeypatch.setattr(runner, "refresh_one", record_old_result)
    async with running(importer):
        feed_id = (await follow(api))["id"]
        await publisher.next_request()
        # Simulate a restart just before the previous claim expires.
        lease_expiry = utc_now() + timedelta(milliseconds=250)
        async with factory() as db:
            await db.execute(
                update(PodcastFeed)
                .where(PodcastFeed.id == feed_id)
                .values(episode_import_due_at=lease_expiry)
            )
            await db.commit()
        new_publisher = Publisher()
        new_publisher.release.set()
        new_runner = PodcastFeedRefreshRunner(
            session_factory=factory, fetcher=new_publisher
        )
        async with running(PodcastEpisodeImporter(factory, new_runner)):
            _, started_at = await new_publisher.next_request()
            assert started_at >= lease_expiry
            await wait_for_status(api, feed_id, "ready")

        publisher.release.set()
        assert (await asyncio.wait_for(old_result, 2)).status == "skipped"
        detail = (await api.get(f"/feed/{feed_id}")).json()
        assert detail["feed"]["title"] == "Publisher title"
        assert [episode["guid"] for episode in detail["episodes"]] == ["one"]
