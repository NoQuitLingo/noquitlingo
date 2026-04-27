# Podcast Progress Authority Implementation Plan

> Superseded by `docs/plans/2026-04-27-podcast-single-current-progress.md`, which replaces the split resume/furthest model with single `position_seconds` plus sticky `is_finished`.

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make podcast progress consistent by introducing one authoritative podcast progress model with separate resume and furthest-completed positions.

**Architecture:** Add a podcast-specific progress record keyed by `(user_id, episode_id)`. Backend writes update `resume_position_seconds` as the latest accepted playback position and `furthest_position_seconds` as a high-water mark; all podcast read APIs derive resume and completion UI from that same record. Generic `content_progress_cursors` remains for EPUB/audiobook and no longer acts as podcast progress authority.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, PostgreSQL, pytest/pytest-asyncio, React/Vite TypeScript.

---

## Context

Approved design: `docs/plans/2026-04-26-podcast-progress-authority-design.md`.

Current bug source:

- `/api/content/continue` reads podcast progress from `content_progress_cursors`.
- Podcast feed list reads progress from `user_episode_states.current_position_seconds`.
- Mobile can sync a lower recent resume position, while the content cursor keeps the old high-water position.

Chosen product semantics:

- Resume uses latest intentional stop position and may move backward.
- Completion percent uses furthest reached position and should not move backward.

Do not implement a device-scoped resume model in this pass.

## Task 1: Add Progress Service Failing Tests

**Files:**

- Create: `tests/test_podcast_episode_progress_service_unit.py`
- Later create: `app/services/content/podcast_progress_service.py`
- Later modify: `app/models/content/podcast_orm.py`

**Step 1: Write the failing tests**

Create `tests/test_podcast_episode_progress_service_unit.py` with tests like:

```python
import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast_progress_service import podcast_progress_service


async def _create_episode(db_session, guid="progress-episode", duration=1000):
    feed = PodcastFeed(rss_url=f"https://example.com/{guid}.xml", title="Feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=guid,
        title="Episode",
        audio_url="https://cdn.example.com/audio.mp3",
        duration_seconds=duration,
    )
    db_session.add(episode)
    await db_session.commit()
    return episode


@pytest.mark.asyncio
async def test_progress_resume_can_decrease_but_furthest_does_not(db_session):
    episode = await _create_episode(db_session)

    first = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=850,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )
    assert first.resume_position_seconds == pytest.approx(850)
    assert first.furthest_position_seconds == pytest.approx(850)

    second = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=80,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert second.resume_position_seconds == pytest.approx(80)
    assert second.furthest_position_seconds == pytest.approx(850)
    assert second.progress_percent == 85
    assert second.is_finished is False


@pytest.mark.asyncio
async def test_progress_marks_effective_completion_at_99_percent(db_session):
    episode = await _create_episode(db_session, guid="finish-episode", duration=1000)

    progress = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=995,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert progress.resume_position_seconds == pytest.approx(995)
    assert progress.furthest_position_seconds == pytest.approx(995)
    assert progress.progress_percent == 100
    assert progress.is_finished is True
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_episode_progress_service_unit.py -v`

Expected: FAIL with `ModuleNotFoundError: No module named 'app.services.content.podcast_progress_service'` or missing ORM model.

## Task 2: Add Schema, Migration, And Minimal Service

**Files:**

- Modify: `app/models/content/podcast_orm.py`
- Create: `app/services/content/podcast_progress_service.py`
- Create: `alembic/versions/<new_revision>_add_podcast_episode_progress_table.py`

**Step 1: Add ORM model**

Add a model to `app/models/content/podcast_orm.py` near `UserEpisodeState`:

```python
class PodcastEpisodeProgress(Base):
    """Authoritative per-user podcast progress.

    resume_position_seconds is where playback resumes.
    furthest_position_seconds is the completion high-water mark.
    """

    __tablename__ = "podcast_episode_progress"
    __table_args__ = (
        UniqueConstraint("user_id", "episode_id", name="uq_podcast_episode_progress"),
        Index("idx_pep_user_updated", "user_id", "updated_at"),
        Index("idx_pep_user_episode", "user_id", "episode_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, index=True)
    episode_id: Mapped[int] = mapped_column(ForeignKey("podcast_episodes.id"))
    resume_position_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    furthest_position_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    duration_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    is_finished: Mapped[bool] = mapped_column(Boolean, default=False)
    last_mode: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    device_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    device_type: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    playback_rate: Mapped[float] = mapped_column(Float, default=1.0)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    episode: Mapped["PodcastEpisode"] = relationship("PodcastEpisode")
```

If imports are missing, extend the existing import list in the same file. Do not delete `UserEpisodeState` in this task.

**Step 2: Add Alembic migration**

Create a migration with a new revision id. Use the current head as `down_revision`.

The migration should:

- Create `podcast_episode_progress`.
- Add indexes and unique constraint.
- Backfill from `user_episode_states`, `content_progress_cursors`, and `podcast_episodes`.

Backfill SQL shape:

```sql
INSERT INTO podcast_episode_progress (
    user_id,
    episode_id,
    resume_position_seconds,
    furthest_position_seconds,
    duration_seconds,
    is_finished,
    last_mode,
    device_id,
    device_type,
    last_synced_at,
    playback_rate,
    created_at,
    updated_at
)
SELECT
    COALESCE(s.user_id, c.user_id) AS user_id,
    e.id AS episode_id,
    GREATEST(0, COALESCE(s.current_position_seconds, c.position_seconds, 0)) AS resume_position_seconds,
    GREATEST(
        0,
        COALESCE(s.current_position_seconds, 0),
        COALESCE(c.position_seconds, 0)
    ) AS furthest_position_seconds,
    GREATEST(
        0,
        COALESCE(NULLIF(c.duration_seconds, 0), 0),
        COALESCE(e.duration_seconds, 0)
    ) AS duration_seconds,
    (
        COALESCE(s.is_finished, false)
        OR COALESCE(c.is_finished, false)
        OR (
            GREATEST(COALESCE(s.current_position_seconds, 0), COALESCE(c.position_seconds, 0)) > 0
            AND GREATEST(COALESCE(NULLIF(c.duration_seconds, 0), 0), COALESCE(e.duration_seconds, 0)) > 0
            AND GREATEST(COALESCE(s.current_position_seconds, 0), COALESCE(c.position_seconds, 0))
                / GREATEST(COALESCE(NULLIF(c.duration_seconds, 0), 0), COALESCE(e.duration_seconds, 0)) >= 0.99
        )
    ) AS is_finished,
    c.last_mode,
    s.device_id,
    s.device_type,
    s.last_synced_at,
    COALESCE(s.playback_rate, 1.0),
    LEAST(COALESCE(s.created_at, now()), COALESCE(c.created_at, now())),
    GREATEST(COALESCE(s.updated_at, now()), COALESCE(c.updated_at, now()))
FROM podcast_episodes e
LEFT JOIN user_episode_states s ON s.episode_id = e.id
FULL OUTER JOIN content_progress_cursors c
    ON c.source_type = 'podcast'
    AND c.content_id = e.id::text
    AND (s.user_id IS NULL OR c.user_id = s.user_id)
WHERE COALESCE(s.user_id, c.user_id) IS NOT NULL
ON CONFLICT (user_id, episode_id) DO UPDATE SET
    resume_position_seconds = EXCLUDED.resume_position_seconds,
    furthest_position_seconds = GREATEST(
        podcast_episode_progress.furthest_position_seconds,
        EXCLUDED.furthest_position_seconds
    ),
    duration_seconds = GREATEST(
        podcast_episode_progress.duration_seconds,
        EXCLUDED.duration_seconds
    ),
    is_finished = podcast_episode_progress.is_finished OR EXCLUDED.is_finished,
    updated_at = GREATEST(podcast_episode_progress.updated_at, EXCLUDED.updated_at);
```

Adjust SQL if PostgreSQL complains about `FULL OUTER JOIN` with conditions; keep the same semantics.

**Step 3: Add progress service**

Create `app/services/content/podcast_progress_service.py`:

```python
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.podcast_orm import PodcastEpisodeProgress


@dataclass(frozen=True)
class PodcastProgressSnapshot:
    resume_position_seconds: float
    furthest_position_seconds: float
    duration_seconds: float
    progress_percent: int | None
    is_finished: bool
    last_mode: str | None


def _progress_percent(position: float, duration: float) -> int | None:
    if duration <= 0:
        return None
    return int(max(0, min(100, round((position / duration) * 100))))


class PodcastProgressService:
    async def upsert_progress(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
        position_seconds: float,
        duration_seconds: Optional[float] = None,
        is_finished: bool = False,
        last_mode: Optional[str] = None,
        device_id: Optional[str] = None,
        device_type: Optional[str] = None,
        timestamp: Optional[datetime] = None,
        playback_rate: float = 1.0,
        commit: bool = True,
    ) -> PodcastEpisodeProgress:
        timestamp = ensure_utc_datetime(timestamp) or utc_now()
        position = max(0.0, float(position_seconds or 0.0))
        duration = max(0.0, float(duration_seconds or 0.0)) if duration_seconds else 0.0

        result = await db.execute(
            select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == str(user_id),
                PodcastEpisodeProgress.episode_id == int(episode_id),
            )
        )
        progress = result.scalar_one_or_none()
        if progress is None:
            progress = PodcastEpisodeProgress(
                user_id=str(user_id),
                episode_id=int(episode_id),
                resume_position_seconds=position,
                furthest_position_seconds=position,
                duration_seconds=duration,
                is_finished=False,
            )
            db.add(progress)

        progress.resume_position_seconds = position
        progress.furthest_position_seconds = max(
            float(progress.furthest_position_seconds or 0.0), position
        )
        if duration > 0:
            progress.duration_seconds = max(float(progress.duration_seconds or 0.0), duration)
        if last_mode is not None:
            progress.last_mode = last_mode
        if device_id:
            progress.device_id = device_id
        if device_type:
            progress.device_type = device_type
        progress.last_synced_at = timestamp
        progress.playback_rate = float(playback_rate or 1.0)

        percent = _progress_percent(
            float(progress.furthest_position_seconds or 0.0),
            float(progress.duration_seconds or 0.0),
        )
        progress.is_finished = bool(progress.is_finished or is_finished or (percent is not None and percent >= 99))

        if commit:
            await db.commit()
            await db.refresh(progress)
        else:
            await db.flush()
        return progress

    async def get_progress(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> PodcastEpisodeProgress | None:
        result = await db.execute(
            select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == str(user_id),
                PodcastEpisodeProgress.episode_id == int(episode_id),
            )
        )
        return result.scalar_one_or_none()

    def snapshot(self, progress: PodcastEpisodeProgress | None) -> PodcastProgressSnapshot:
        if progress is None:
            return PodcastProgressSnapshot(0.0, 0.0, 0.0, None, False, None)
        duration = float(progress.duration_seconds or 0.0)
        furthest = float(progress.furthest_position_seconds or 0.0)
        return PodcastProgressSnapshot(
            resume_position_seconds=float(progress.resume_position_seconds or 0.0),
            furthest_position_seconds=furthest,
            duration_seconds=duration,
            progress_percent=_progress_percent(furthest, duration),
            is_finished=bool(progress.is_finished),
            last_mode=progress.last_mode,
        )


podcast_progress_service = PodcastProgressService()
```

**Step 4: Run tests**

Run: `uv run pytest tests/test_podcast_episode_progress_service_unit.py -v`

Expected: PASS.

## Task 3: Switch Podcast Write Paths To Authoritative Progress

**Files:**

- Modify: `app/services/content/podcast_playback_state_service.py`
- Modify: `app/services/content/podcast_session_service.py`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`
- Test: `tests/test_podcast_session_v2_service_unit.py`
- Test: `tests/test_podcast_playback_state_service_unit.py`

**Step 1: Write or update failing tests**

Add a test in `tests/test_podcast_session_v2_service_unit.py`:

```python
@pytest.mark.asyncio
async def test_v2_ingest_lower_position_preserves_furthest_progress(db_session):
    episode = await _create_episode(db_session, "split-progress")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=850,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=80,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    progress = await podcast_service.get_episode_state(db_session, "u1", episode.id)
    assert progress is not None
    assert progress.resume_position_seconds == pytest.approx(80)
    assert progress.furthest_position_seconds == pytest.approx(850)
```

If existing tests assert `current_position_seconds`, update them to assert `resume_position_seconds`.

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_podcast_session_v2_service_unit.py::test_v2_ingest_lower_position_preserves_furthest_progress -v`

Expected: FAIL because `get_episode_state` still returns `UserEpisodeState` or the new fields are missing.

**Step 3: Update service writes**

In `app/services/content/podcast_playback_state_service.py`:

- Import `podcast_progress_service`.
- Change `update_episode_state` to call `podcast_progress_service.upsert_progress(...)`.
- Stop calling `upsert_progress_cursor` for `source_type="podcast"`.
- Return the new progress model.
- Change `get_episode_state` and `get_last_position` to read the new progress model.

Keep `UserEpisodeState` writes only if a legacy test or endpoint still needs it, but no read path should use it as podcast progress authority after Task 4.

In `app/services/content/podcast_session_service.py`:

- Remove podcast `upsert_progress_cursor` calls from `start_listening_session_v2` and legacy `start_listening_session`.
- On session start, optionally set `last_mode` through `podcast_progress_service.upsert_progress` with existing resume position if an episode progress row exists. Do not change position to `0` on start.

In `app/api/routers/content_interfaces/podcast_session_routes.py`:

- `GET /episode/{episode_id}/position` should return `position_seconds`, `resume_position_seconds`, `furthest_position_seconds`, `progress_percent`, and `is_finished` from the new progress snapshot.
- `/position/sync` should update the new progress model.
- `/position/resolve` should prefer server progress when online unless local is explicitly accepted by sync. Do not let local timestamp alone overwrite server progress before playback.

**Step 4: Run focused tests**

Run:

- `uv run pytest tests/test_podcast_episode_progress_service_unit.py -v`
- `uv run pytest tests/test_podcast_session_v2_service_unit.py -v`
- `uv run pytest tests/test_podcast_playback_state_service_unit.py -v`

Expected: PASS after updating assertions to the new progress fields.

## Task 4: Switch Backend Read Paths

**Files:**

- Modify: `app/services/content/continue_items_service.py`
- Modify: `app/services/content/podcast_feed_service.py`
- Modify: `app/services/content/podcast_service.py`
- Modify: `app/services/content/podcast_favorite_service.py`
- Modify: `app/models/content/podcast_schemas.py`
- Test: `tests/test_podcast_progress_scope_unit.py`
- Test: `tests/test_podcast_feed_service_unit.py`
- Test: `tests/test_podcast_favorite_service_unit.py`

**Step 1: Write failing continue/feed test**

Add or update a test in `tests/test_podcast_progress_scope_unit.py`:

```python
@pytest.mark.asyncio
async def test_podcast_continue_uses_resume_but_progress_uses_furthest(db_session):
    user_id = "split_continue_user"
    feed = PodcastFeed(rss_url="https://example.com/split.xml", title="Feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="split-guid",
        title="Split Episode",
        audio_url="https://cdn.example.com/audio.mp3",
        duration_seconds=1000,
    )
    db_session.add(episode)
    await db_session.flush()
    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=feed.id))
    await podcast_progress_service.upsert_progress(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position_seconds=850,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
        commit=False,
    )
    await podcast_progress_service.upsert_progress(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position_seconds=80,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
        commit=False,
    )
    await db_session.commit()

    items = await continue_items_service.build_continue_items(db_session, user_id)
    podcast_item = next(item for item in items if item["source_type"] == "podcast")

    assert podcast_item["position_seconds"] == pytest.approx(80)
    assert podcast_item["progress_percent"] == 85

    feed_data = await podcast_service.get_feed_with_episodes(db_session, user_id, feed.id)
    listed = feed_data["episodes"][0]
    assert listed["resume_position_seconds"] == pytest.approx(80)
    assert listed["furthest_position_seconds"] == pytest.approx(850)
    assert listed["progress_percent"] == 85
```

**Step 2: Run failing test**

Run: `uv run pytest tests/test_podcast_progress_scope_unit.py::test_podcast_continue_uses_resume_but_progress_uses_furthest -v`

Expected: FAIL because read paths still use old tables.

**Step 3: Update schemas**

In `app/models/content/podcast_schemas.py`, extend `EpisodeResponse`:

```python
resume_position_seconds: float = 0.0
furthest_position_seconds: float = 0.0
progress_percent: Optional[int] = None
current_position: float = 0.0  # compatibility alias for resume
```

Keep `current_position` as a compatibility alias during this implementation.

**Step 4: Update feed/list/favorite/batch reads**

In `app/services/content/podcast_feed_service.py`:

- Outer join `PodcastEpisodeProgress` for the user.
- Return `current_position = progress.resume_position_seconds`.
- Return explicit `resume_position_seconds`, `furthest_position_seconds`, `progress_percent`, and `is_finished`.
- Apply `progress_filter` using `PodcastEpisodeProgress.is_finished`, not `UserEpisodeState.is_finished`.

In `app/services/content/podcast_service.py::get_episodes_batch` and `app/services/content/podcast_favorite_service.py`:

- Join/read `PodcastEpisodeProgress`.
- Return the same explicit fields.

In `app/services/content/continue_items_service.py`:

- Replace podcast `ContentProgressCursor` query with `PodcastEpisodeProgress` ordered by `updated_at DESC`.
- Keep subscription filtering.
- Return `position_seconds = resume_position_seconds`.
- Return `progress_percent = furthest_position_seconds / duration_seconds`.
- Path remains `/podcast/feed/{feed.id}?resume_episode={episode.id}` for normal mode.

**Step 5: Run focused backend tests**

Run:

- `uv run pytest tests/test_podcast_progress_scope_unit.py -v`
- `uv run pytest tests/test_podcast_feed_service_unit.py -v`
- `uv run pytest tests/test_podcast_favorite_service_unit.py -v`
- `uv run pytest tests/test_podcast_feed_routes_unit.py -v`

Expected: PASS.

## Task 5: Update Web Resume And Percent Consumers

**Files:**

- Modify: `apps/web/src/views/podcast/podcastFeedProgressFilter.ts`
- Modify: `apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Modify: `apps/web/src/utils/localProgress.ts`
- Modify: `apps/web/src/api/podcast.ts`
- Optional generated: `apps/web/src/types/schema.d.ts`

**Step 1: Update failing frontend unit test**

In `apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts`, add:

```ts
it("uses furthest progress for completion while keeping resume separate", () => {
  const snapshot = resolveEpisodeProgressSnapshot({
    episode: {
      id: 1,
      current_position: 80,
      resume_position_seconds: 80,
      furthest_position_seconds: 850,
      duration_seconds: 1000,
      is_finished: false,
    },
    isCurrentEpisode: false,
    currentTime: 0,
    duration: 0,
    localState: undefined,
    finishedEpisodes: new Set(),
  });

  expect(snapshot.position).toBe(80);
  expect(snapshot.progressPercent).toBe(85);
  expect(snapshot.isFinished).toBe(false);
});
```

**Step 2: Run test to verify failure**

Run: `pnpm --filter @lumoralingo/web test -- podcastFeedProgressFilter.test.ts`

If the repo uses a different test command, use the nearest existing web test command from `apps/web/package.json`.

Expected: FAIL because the resolver only uses `current_position`.

**Step 3: Update progress resolver**

In `apps/web/src/views/podcast/podcastFeedProgressFilter.ts`:

- Extend `EpisodeProgressLike` with `resume_position_seconds?: number`, `furthest_position_seconds?: number`, and `progress_percent?: number | null`.
- Use resume position for `position`.
- Use `progress_percent` when provided; otherwise compute from `furthest_position_seconds` and duration.
- For the current episode, use `currentTime` as resume/display position and `max(furthest_position_seconds, currentTime)` for completion percent.

**Step 4: Update local progress conflict behavior**

In `apps/web/src/utils/localProgress.ts`:

- Extend server response types with `resume_position_seconds`, `furthest_position_seconds`, and `progress_percent`.
- Online default from `getLatestPosition` should use server resume position when available.
- Do not call `/position/resolve` to let a newer local timestamp override server before playback.
- Keep local fallback only when server fetch fails.

Minimal logic:

```ts
if (server) {
  return {
    position: server.resume_position_seconds ?? server.position_seconds ?? 0,
    isFinished: Boolean(server.is_finished),
  };
}
if (local) return { position: local.position, isFinished: local.isFinished };
return { position: 0, isFinished: false };
```

**Step 5: Update view consumers**

In `PodcastFeedDetailView.tsx`, `PodcastFavoritesView.tsx`, and `PodcastDownloadsView.tsx`:

- Keep passing the full episode object to `resolveEpisodeProgressSnapshot`.
- When rendering resume actions, use `resume_position_seconds ?? current_position`.
- When rendering `% COMPLETE`, use `progressPercent` returned by the resolver.

**Step 6: Run web tests and typecheck**

Run:

- `pnpm --filter @lumoralingo/web test -- podcastFeedProgressFilter.test.ts`
- `pnpm --filter @lumoralingo/web run typecheck`

Expected: PASS.

## Task 6: Regenerate API Types And Update Any Type Drift

**Files:**

- Generated: `packages/api/src/schema.d.ts`
- Generated or copied: `apps/web/src/types/schema.d.ts`
- Modify only if needed: API client types under `packages/api/src/endpoints/`

**Step 1: Generate OpenAPI TypeScript types**

Run: `pnpm turbo gen:types`

Expected: schema files update with new podcast episode progress fields.

**Step 2: Fix type errors**

Run: `pnpm --filter @lumoralingo/web run typecheck`

Expected: PASS after updating frontend interfaces.

## Task 7: Full Verification

**Files:**

- No planned edits.

**Step 1: Run backend focused tests**

Run:

- `uv run pytest tests/test_podcast_episode_progress_service_unit.py -v`
- `uv run pytest tests/test_podcast_session_v2_service_unit.py -v`
- `uv run pytest tests/test_podcast_progress_scope_unit.py -v`
- `uv run pytest tests/test_podcast_feed_service_unit.py -v`
- `uv run pytest tests/test_podcast_favorite_service_unit.py -v`
- `uv run pytest tests/test_podcast_feed_routes_unit.py -v`

Expected: PASS.

**Step 2: Run broader smoke tests if time allows**

Run: `uv run pytest tests -k "podcast" -v`

Expected: PASS.

**Step 3: Run frontend verification**

Run:

- `pnpm --filter @lumoralingo/web run typecheck`
- `pnpm --filter @lumoralingo/web test -- podcastFeedProgressFilter.test.ts`

Expected: PASS.

**Step 4: Manual production-shaped query verification**

After applying the migration to a database with split old rows, verify:

```sql
SELECT
    e.id,
    p.resume_position_seconds,
    p.furthest_position_seconds,
    p.duration_seconds,
    round((p.furthest_position_seconds / NULLIF(p.duration_seconds, 0) * 100)::numeric, 2) AS progress_percent
FROM podcast_episode_progress p
JOIN podcast_episodes e ON e.id = p.episode_id
WHERE p.user_id = '1' AND e.id = 21198;
```

Expected for the observed production case:

- `resume_position_seconds` near the latest mobile low position.
- `furthest_position_seconds` near `6178.570429`.
- `progress_percent` near `83.94`.

## Task 8: Documentation And Cleanup

**Files:**

- Modify: `AGENTS.md`
- Modify: `docs/playbooks/podcast-system-runtime.md` if podcast runtime contracts are documented there.

**Step 1: Update durable memory**

Add a short Podcast memory contract to `AGENTS.md`:

```markdown
- Podcast progress authority is `podcast_episode_progress`: `resume_position_seconds` controls continue playback and may move backward; `furthest_position_seconds` controls completion percent and should not move backward during normal sync. Do not reintroduce podcast progress authority through `content_progress_cursors` or `user_episode_states.current_position_seconds`.
```

**Step 2: Search for stale podcast cursor usage**

Use Grep for:

- `source_type == "podcast"`
- `source_type="podcast"`
- `current_position_seconds`
- `ContentProgressCursor`

Expected: no podcast read/write path uses `content_progress_cursors` as podcast progress authority.

**Step 3: Final verification before claiming completion**

Use @verification-before-completion.

Run the focused backend and frontend commands from Task 7 and include the exact result in the final response.

## Notes For Execution

- Do not delete old tables in the first implementation unless all tests prove no route depends on them. Keeping old tables unused is acceptable for this internal migration.
- Do not add device-scoped resume in this pass.
- Do not add UI copy changes unless required by the new API fields.
- Actual git commits should only be created if the user explicitly requests commits.
