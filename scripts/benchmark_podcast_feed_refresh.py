"""Deterministic Phase 1 benchmark for subscribed Podcast RSS refresh.

The parent creates a production-shaped SQLite fixture, then runs refresh in a
fresh subprocess so fixture construction does not contaminate refresh RSS/HWM.
Use ``--assert-budgets`` on a Linux host to enforce the design targets.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from app.services.content.podcast.podcast_feed_fetch import (  # noqa: E402
    FetchedFeedDocument,
)
from app.services.content.podcast.podcast_feed_refresh_runner import (  # noqa: E402
    PodcastFeedRefreshRunner,
)
from app.services.core.runtime_diagnostics import (  # noqa: E402
    capture_process_memory_snapshot,
)

_FEED_COUNT = 51
_EPISODE_COUNT = 26_733
_RSS_ENTRY_COUNT = 100
_DESCRIPTION_BYTES = 2300
_TRANSCRIPT_BYTES = 128
_PEAK_RSS_BUDGET_BYTES = 200 * 1024 * 1024
_RETAINED_RSS_BUDGET_BYTES = 50 * 1024 * 1024
_EVENT_LOOP_LAG_BUDGET_MS = 500.0


def _feed_episode_counts() -> list[int]:
    largest = [2770, 2725, 2366]
    remaining = _EPISODE_COUNT - sum(largest)
    base, extra = divmod(remaining, _FEED_COUNT - len(largest))
    return largest + [base + (index < extra) for index in range(_FEED_COUNT - 3)]


def _create_fixture(path: Path) -> None:
    connection = sqlite3.connect(path)
    try:
        connection.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE podcast_feeds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rss_url TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                description TEXT,
                author TEXT,
                image_url TEXT,
                website_url TEXT,
                category TEXT,
                itunes_id INTEGER,
                episode_count INTEGER NOT NULL DEFAULT 0,
                etag VARCHAR(255),
                last_fetched_at TIMESTAMP,
                episode_import_status VARCHAR(16) NOT NULL DEFAULT 'ready',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE podcast_feed_subscriptions (
                user_id TEXT NOT NULL,
                feed_id INTEGER NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, feed_id)
            );
            CREATE TABLE podcast_episodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                feed_id INTEGER NOT NULL,
                guid TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT,
                audio_url TEXT NOT NULL,
                file_size INTEGER,
                duration_seconds INTEGER,
                chapters JSON,
                chapters_source_url TEXT,
                image_url TEXT,
                published_at TIMESTAMP,
                transcript_text TEXT,
                transcript_status VARCHAR(20) DEFAULT 'none',
                transcript_segments JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX idx_podcast_episode_feed ON podcast_episodes(feed_id);
            CREATE INDEX idx_podcast_episode_guid ON podcast_episodes(guid);
            """
        )
        description = "D" * _DESCRIPTION_BYTES
        transcript = "T" * _TRANSCRIPT_BYTES
        episode_rows: list[tuple[Any, ...]] = []
        for feed_id, count in enumerate(_feed_episode_counts(), start=1):
            rss_url = f"https://feeds.example.com/{feed_id}.xml"
            connection.execute(
                """
                INSERT INTO podcast_feeds(id, rss_url, title, episode_count)
                VALUES (?, ?, ?, ?)
                """,
                (feed_id, rss_url, f"Feed {feed_id}", count),
            )
            connection.execute(
                """
                INSERT INTO podcast_feed_subscriptions(user_id, feed_id)
                VALUES (?, ?)
                """,
                ("benchmark-user", feed_id),
            )
            for episode_index in range(count):
                episode_rows.append(
                    (
                        feed_id,
                        f"feed-{feed_id}-episode-{episode_index}",
                        f"Episode {episode_index}",
                        description,
                        f"https://cdn.example.com/{feed_id}/{episode_index}.mp3",
                        1_000_000 + episode_index,
                        1800,
                        transcript,
                        '[{"text":"preserved"}]',
                    )
                )
                if len(episode_rows) >= 500:
                    connection.executemany(
                        """
                        INSERT INTO podcast_episodes(
                            feed_id, guid, title, description, audio_url,
                            file_size, duration_seconds, transcript_text,
                            transcript_segments, transcript_status
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
                        """,
                        episode_rows,
                    )
                    episode_rows.clear()
        if episode_rows:
            connection.executemany(
                """
                INSERT INTO podcast_episodes(
                    feed_id, guid, title, description, audio_url,
                    file_size, duration_seconds, transcript_text,
                    transcript_segments, transcript_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
                """,
                episode_rows,
            )
        connection.commit()
    finally:
        connection.close()


def _rss_item(feed_id: int, index: int, description: str) -> str:
    guid = (
        f"feed-{feed_id}-new-episode"
        if index == _RSS_ENTRY_COUNT
        else f"feed-{feed_id}-episode-{index}"
    )
    return (
        f"<item><title>Episode {index}</title>"
        f"<guid>{guid}</guid>"
        f"<description>{description}</description>"
        f"<itunes:duration>1800</itunes:duration>"
        f'<enclosure url="https://cdn.example.com/{feed_id}/{index}.mp3" '
        f'type="audio/mpeg" length="{1_000_000 + index}"/>'
        "</item>"
    )


def _rss_document(feed_id: int) -> bytes:
    description = "R" * _DESCRIPTION_BYTES
    entry_count = _RSS_ENTRY_COUNT + (1 if feed_id <= 11 else 0)
    items = "".join(
        _rss_item(feed_id, index, description) for index in range(entry_count)
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">'
        f"<channel><title>Feed {feed_id}</title>{items}</channel></rss>"
    ).encode("utf-8")


class _BenchmarkFetcher:
    @asynccontextmanager
    async def client(self):
        yield object()

    async def fetch(self, _client, rss_url: str, *, max_body_bytes: int):
        feed_id = int(rss_url.rsplit("/", 1)[-1].split(".", 1)[0])
        body = _rss_document(feed_id)
        if len(body) > max_body_bytes:
            raise RuntimeError("benchmark RSS fixture crossed the internal body limit")
        return FetchedFeedDocument(body=body)


class _RssSampler:
    def __init__(self) -> None:
        self._stop = threading.Event()
        self.peak_rss_bytes: int | None = None
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=2.0)

    def _run(self) -> None:
        while not self._stop.wait(0.01):
            rss = capture_process_memory_snapshot().rss_bytes
            if rss is not None:
                self.peak_rss_bytes = max(self.peak_rss_bytes or 0, rss)


async def _heartbeat(stop: asyncio.Event, samples: list[float]) -> None:
    loop = asyncio.get_running_loop()
    interval = 0.01
    expected = loop.time() + interval
    while not stop.is_set():
        await asyncio.sleep(interval)
        observed = loop.time()
        samples.append(max((observed - expected) * 1000.0, 0.0))
        expected = observed + interval


async def _run_child(database_path: Path) -> dict[str, Any]:
    engine = create_async_engine(f"sqlite+aiosqlite:///{database_path}")
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=_BenchmarkFetcher(),
        clock=lambda: datetime(2026, 7, 24, 12, 0, tzinfo=UTC),
    )
    baseline = capture_process_memory_snapshot()
    sampler = _RssSampler()
    sampler.peak_rss_bytes = baseline.rss_bytes
    lag_samples: list[float] = []
    stop_heartbeat = asyncio.Event()
    heartbeat = asyncio.create_task(_heartbeat(stop_heartbeat, lag_samples))
    sampler.start()
    started = time.perf_counter()
    try:
        stats = await runner.run_due(max_age_seconds=12 * 60 * 60)
        elapsed_seconds = time.perf_counter() - started
        await asyncio.sleep(0.25)
    finally:
        sampler.stop()
        stop_heartbeat.set()
        await heartbeat
        retained = capture_process_memory_snapshot()
        await engine.dispose()

    peak_increase = (
        sampler.peak_rss_bytes - baseline.rss_bytes
        if sampler.peak_rss_bytes is not None and baseline.rss_bytes is not None
        else None
    )
    retained_increase = (
        retained.rss_bytes - baseline.rss_bytes
        if retained.rss_bytes is not None and baseline.rss_bytes is not None
        else None
    )
    return {
        "feeds": _FEED_COUNT,
        "historical_episodes": _EPISODE_COUNT,
        "feeds_checked": stats.feeds_checked,
        "feeds_refreshed": stats.feeds_refreshed,
        "failed_feeds": stats.failed_feeds,
        "new_episodes": stats.new_episodes,
        "downloaded_bytes": stats.response_bytes,
        "elapsed_seconds": round(elapsed_seconds, 3),
        "peak_rss_increase_bytes": peak_increase,
        "retained_rss_increase_bytes": retained_increase,
        "max_event_loop_lag_ms": round(max(lag_samples, default=0.0), 3),
    }


def _assert_budgets(result: dict[str, Any]) -> None:
    failures: list[str] = []
    peak = result.get("peak_rss_increase_bytes")
    retained = result.get("retained_rss_increase_bytes")
    lag = float(result["max_event_loop_lag_ms"])
    if peak is not None and int(peak) >= _PEAK_RSS_BUDGET_BYTES:
        failures.append(f"peak RSS increase {peak} >= {_PEAK_RSS_BUDGET_BYTES}")
    if retained is not None and int(retained) >= _RETAINED_RSS_BUDGET_BYTES:
        failures.append(
            f"retained RSS increase {retained} >= {_RETAINED_RSS_BUDGET_BYTES}"
        )
    if lag >= _EVENT_LOOP_LAG_BUDGET_MS:
        failures.append(f"event-loop lag {lag} >= {_EVENT_LOOP_LAG_BUDGET_MS}")
    if result["feeds_refreshed"] != _FEED_COUNT:
        failures.append(
            f"refreshed feeds: {result['feeds_refreshed']} != {_FEED_COUNT}"
        )
    if result["failed_feeds"]:
        failures.append(f"failed feeds: {result['failed_feeds']}")
    if result["new_episodes"] != 11:
        failures.append(f"new episodes: {result['new_episodes']} != 11")
    if failures:
        raise SystemExit("Benchmark budget failure: " + "; ".join(failures))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--child-database", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--assert-budgets", action="store_true")
    args = parser.parse_args()

    if args.child_database:
        print(json.dumps(asyncio.run(_run_child(args.child_database))))
        return 0

    with tempfile.TemporaryDirectory(prefix="podcast-refresh-benchmark-") as temp:
        database_path = Path(temp) / "fixture.sqlite3"
        _create_fixture(database_path)
        command = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--child-database",
            str(database_path),
        ]
        completed = subprocess.run(
            command,
            check=True,
            capture_output=True,
            text=True,
        )
        output_lines = [line for line in completed.stdout.splitlines() if line.strip()]
        result = json.loads(output_lines[-1])
        print(json.dumps(result, indent=2, sort_keys=True))
        if args.assert_budgets:
            _assert_budgets(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
